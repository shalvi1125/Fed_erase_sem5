"""Structured logging: JSON shape, context binding, and redaction of secrets and samples."""

import dataclasses
import io
import json
import logging
import re
from collections.abc import Callable
from typing import Any

import numpy as np
import pytest
import torch
from PIL import Image
from pydantic import BaseModel, SecretStr

from federase.core.logging import (
    MAX_NUMERIC_VALUES,
    REDACTED,
    configure_logging,
    experiment_context,
    get_logger,
    new_request_id,
    request_context,
)

SECRET = "hunter2-do-not-log"


@dataclasses.dataclass
class JsonLogs:
    stream: io.StringIO

    def entries(self) -> list[dict[str, Any]]:
        return [json.loads(line) for line in self.stream.getvalue().splitlines() if line]

    def last(self) -> dict[str, Any]:
        return self.entries()[-1]

    @property
    def raw(self) -> str:
        return self.stream.getvalue()


@pytest.fixture
def logs() -> JsonLogs:
    stream = io.StringIO()
    configure_logging("DEBUG", "json", stream=stream)
    return JsonLogs(stream)


def emit(**fields: Any) -> None:
    get_logger("federase.test").info("test.event", **fields)


# ---------------------------------------------------------------------- shape


def test_json_line_has_standard_fields(logs: JsonLogs) -> None:
    emit(answer=42)
    entry = logs.last()
    assert entry["event"] == "test.event"
    assert entry["level"] == "info"
    assert entry["logger"] == "federase.test"
    assert entry["answer"] == 42
    assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z", entry["timestamp"])


def test_level_filtering() -> None:
    stream = io.StringIO()
    configure_logging("WARNING", "json", stream=stream)
    log = get_logger("federase.test")
    log.info("hidden")
    log.warning("shown")
    assert [json.loads(line)["event"] for line in stream.getvalue().splitlines()] == ["shown"]


def test_configure_logging_is_idempotent() -> None:
    stream = io.StringIO()
    configure_logging("INFO", "json", stream=stream)
    configure_logging("INFO", "json", stream=stream)
    emit()
    assert len(stream.getvalue().splitlines()) == 1


def test_request_and_experiment_ids_are_bound_and_released(logs: JsonLogs) -> None:
    with request_context("req-123"), experiment_context("exp-7", round=3):
        emit()
    emit()
    inside, outside = logs.entries()
    assert (inside["request_id"], inside["experiment_id"], inside["round"]) == (
        "req-123",
        "exp-7",
        3,
    )
    assert "request_id" not in outside
    assert "experiment_id" not in outside


def test_new_request_ids_are_unique_hex() -> None:
    ids = {new_request_id() for _ in range(100)}
    assert len(ids) == 100
    assert all(re.fullmatch(r"[0-9a-f]{32}", value) for value in ids)


def test_stdlib_and_uvicorn_records_are_rendered_as_json(logs: JsonLogs) -> None:
    logging.getLogger("uvicorn.error").info(
        "Started server process", extra={"color_message": "\x1b[36mStarted\x1b[0m"}
    )
    logging.getLogger("third.party").warning("disk %s%% full", 91, extra={"api_key": SECRET})
    started, warning = logs.entries()
    assert (started["logger"], started["event"]) == ("uvicorn.error", "Started server process")
    assert "color_message" not in started
    assert warning["event"] == "disk 91% full"
    assert warning["api_key"] == REDACTED
    assert SECRET not in logs.raw


# ------------------------------------------------------------------- secrets


@pytest.mark.parametrize(
    "key",
    [
        "password",
        "db_password",
        "POSTGRES_PASSWORD",
        "api_key",
        "apiKey",
        "access_token",
        "refresh_token",
        "Authorization",
        "client_secret",
        "session_id",
        "cookie",
        "private_key",
        "totp",
        "dsn",
    ],
)
def test_values_under_secret_keys_are_redacted(logs: JsonLogs, key: str) -> None:
    emit(**{key: SECRET})
    assert logs.last()[key] == REDACTED
    assert SECRET not in logs.raw


def test_secret_types_and_nested_structures_are_redacted(logs: JsonLogs) -> None:
    class Creds(BaseModel):
        user: str
        password: SecretStr

    @dataclasses.dataclass
    class Conn:
        host: str
        token: str

    emit(
        wrapped=SecretStr(SECRET),
        nested={"db": {"user": "fe", "password": SECRET}},
        model=Creds(user="fe", password=SecretStr(SECRET)),
        dataclass_value=Conn(host="h", token=SECRET),
        items=[{"secret": SECRET}],
    )
    entry = logs.last()
    assert entry["wrapped"] == REDACTED
    assert entry["nested"] == {"db": {"user": "fe", "password": REDACTED}}
    assert entry["model"] == {"user": "fe", "password": REDACTED}
    assert entry["dataclass_value"] == {"host": "h", "token": REDACTED}
    assert SECRET not in logs.raw


@pytest.mark.parametrize(
    ("message", "expected"),
    [
        (f"connect postgresql+psycopg://federase:{SECRET}@db:5432/fe", "federase:[REDACTED]@db"),
        (f"connect redis://:{SECRET}@redis:6379/0", "redis://:[REDACTED]@redis"),
        ("header Authorization: Bearer abcdefghijklmnopqrstu", "Bearer [REDACTED]"),
        ("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.c2lnbmF0dXJlLXZhbHVl", "jwt [REDACTED]"),
        (f"GET /cb?code=1&access_token={SECRET}&x=2", "access_token=[REDACTED]&x=2"),
        (f'payload {{"password": "{SECRET}"}}', '"password": [REDACTED]'),
        (f"login failed password={SECRET} user=bob", "password=[REDACTED] user=bob"),
    ],
)
def test_credentials_inside_strings_are_masked(logs: JsonLogs, message: str, expected: str) -> None:
    get_logger("federase.test").warning(message)
    assert expected in logs.last()["event"]
    assert SECRET not in logs.raw
    assert "abcdefghijklmnopqrstu" not in logs.raw
    assert "c2lnbmF0dXJlLXZhbHVl" not in logs.raw


def test_exceptions_render_without_locals_or_secrets(logs: JsonLogs) -> None:
    def connect() -> None:
        local_secret = f"local-{SECRET}"
        raise RuntimeError(f"cannot reach redis://:{SECRET}@redis:6379 ({len(local_secret)})")

    try:
        connect()
    except RuntimeError:
        get_logger("federase.test").exception("op.failed")

    entry = logs.last()
    assert SECRET not in logs.raw
    (exc,) = entry["exception"]
    assert exc["exc_type"] == "RuntimeError"
    assert "redis://:[REDACTED]@redis" in exc["exc_value"]
    assert all("locals" not in frame for frame in exc["frames"])


# ------------------------------------------------------------------- raw samples


@pytest.mark.parametrize(
    ("value", "expected_prefix"),
    [
        (np.zeros((28, 28), dtype=np.uint8), "[REDACTED array: shape=(28, 28) dtype=uint8]"),
        (torch.rand(2, 3, 28, 28), "[REDACTED array: shape=(2, 3, 28, 28) dtype=torch.float32]"),
        (b"\x89PNG\r\n", "[REDACTED bytes: 6 bytes]"),
        (list(range(MAX_NUMERIC_VALUES + 1)), "[REDACTED numeric data: 257 values]"),
        ([[0.5] * 28 for _ in range(28)], "[REDACTED numeric data: 784 values]"),
        (Image.new("L", (28, 28)), "[REDACTED image: size=(28, 28) mode=L]"),
        ("data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==", "[REDACTED data-uri]"),
        ("A" * 600, "[REDACTED blob]"),
    ],
    ids=["numpy", "torch", "bytes", "long-list", "nested-image-list", "pil", "data-uri", "base64"],
)
def test_raw_sample_data_is_summarised_not_logged(
    logs: JsonLogs, value: Any, expected_prefix: str
) -> None:
    emit(payload=value)
    assert logs.last()["payload"] == expected_prefix


@pytest.mark.parametrize("key", ["image", "pixels", "batch", "samples", "raw_data"])
def test_values_under_sample_keys_are_redacted(logs: JsonLogs, key: str) -> None:
    emit(**{key: "patient scan 0042"})
    assert logs.last()[key].startswith("[REDACTED sample:")
    assert "0042" not in logs.raw


def test_metrics_and_small_values_are_kept(logs: JsonLogs) -> None:
    emit(
        loss=np.float32(0.5),
        accuracy=torch.tensor(0.75),
        per_client=[0.9, 0.8, 0.7],
        rounds=5,
        passed=3,
        label="bloodmnist",
    )
    entry = logs.last()
    assert entry["loss"] == 0.5
    assert entry["accuracy"] == 0.75
    assert entry["per_client"] == [0.9, 0.8, 0.7]
    assert (entry["rounds"], entry["passed"], entry["label"]) == (5, 3, "bloodmnist")


def test_long_strings_are_truncated(logs: JsonLogs) -> None:
    emit(note="word " * 5000)
    assert "[TRUNCATED" in logs.last()["note"]


# ----------------------------------------------------------------------- console


def test_console_format_redacts_too(capsys: pytest.CaptureFixture[str]) -> None:
    configure_logging("INFO", "console")
    log = get_logger("federase.test")
    log.info("console.event", password=SECRET, url=f"redis://:{SECRET}@r:6379")
    try:
        raise ValueError(f"bad dsn postgresql://u:{SECRET}@h/db")
    except ValueError:
        log.exception("console.failed")
    out = capsys.readouterr().out
    assert "console.event" in out
    assert "console.failed" in out
    assert REDACTED in out
    assert SECRET not in out


def test_logger_factory_returns_bound_logger() -> None:
    log: Callable[..., Any] = get_logger("x").info
    assert callable(log)
