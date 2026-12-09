"""Structured logging: JSON lines, request/experiment context, and redaction.

Every record - from structlog *and* from stdlib loggers such as uvicorn or
SQLAlchemy - passes through :func:`redact_sensitive` right before rendering.
That processor enforces CLAUDE.md rule 3 ("no secrets", "no raw samples in logs"):

* Secrets: values under secret-looking keys (``password``, ``token``,
  ``api_key``, ...) and any ``SecretStr``/``SecretBytes`` become ``[REDACTED]``;
  credentials inside strings (``scheme://user:pass@``, ``Bearer ...``, JWTs,
  ``password=...``) are masked.
* Raw samples: arrays and tensors, PIL images, bytes, anything under a
  sample-like key (``image``, ``pixels``, ``batch``, ...), and purely numeric
  sequences with more than :data:`MAX_NUMERIC_VALUES` values are replaced by a
  shape/size summary. 0-d arrays (e.g. a NumPy loss value) are kept as numbers.
* Tracebacks are rendered without local variables.

Bulk numbers such as per-round metrics belong in results JSON, not in logs.
"""

import dataclasses
import enum
import logging
import re
import sys
import uuid
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import PurePath
from typing import Any, Final, TextIO

import structlog
from pydantic import BaseModel, SecretBytes, SecretStr
from structlog.typing import EventDict, Processor, WrappedLogger

from federase.core.config import LogFormat, LogLevel

__all__ = [
    "MAX_NUMERIC_VALUES",
    "REDACTED",
    "configure_logging",
    "experiment_context",
    "get_logger",
    "new_request_id",
    "redact_sensitive",
    "request_context",
]

REDACTED: Final = "[REDACTED]"
MAX_NUMERIC_VALUES: Final = 256
MAX_STRING_LENGTH: Final = 8192
MAX_DEPTH: Final = 8
_HANDLER_NAME: Final = "federase"

_SECRET_KEY_PARTS: Final = (
    "password",
    "passwd",
    "passphrase",
    "pwd",
    "secret",
    "token",
    "apikey",
    "api_key",
    "api-key",
    "authorization",
    "cookie",
    "credential",
    "private_key",
    "privatekey",
    "dsn",
    "signature",
    "totp",
    "otp_code",
    "mfa_code",
    "session_id",
    "sessionid",
)
_SAMPLE_KEYS: Final = frozenset(
    {
        "sample",
        "samples",
        "raw_sample",
        "raw_samples",
        "image",
        "images",
        "img",
        "imgs",
        "pixels",
        "pixel_values",
        "raw",
        "raw_data",
        "inputs",
        "input_tensor",
        "batch",
        "features",
        "x_batch",
        "patient_data",
    }
)
_STRING_RULES: Final[tuple[tuple[re.Pattern[str], str], ...]] = (
    # scheme://user:password@host  ->  scheme://user:[REDACTED]@host
    (
        re.compile(r"(?P<scheme>\b[a-z][a-z0-9+.\-]*://)(?P<user>[^\s:/@]*):[^\s@/]+@", re.I),
        rf"\g<scheme>\g<user>:{REDACTED}@",
    ),
    # Authorization header values
    (
        re.compile(r"\b(?P<kind>bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}", re.I),
        rf"\g<kind> {REDACTED}",
    ),
    # JSON Web Tokens
    (re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*"), REDACTED),
    # password=..., "api_key": "...", token: ... (also query strings)
    (
        re.compile(
            r"(?P<key>\b[\w-]*(?:password|passwd|secret|token|api[_-]?key)[\w-]*)"
            r"(?P<sep>[\"']?\s*[=:]\s*)(?P<val>\"[^\"]*\"|'[^']*'|[^\s&,;\"']+)",
            re.I,
        ),
        rf"\g<key>\g<sep>{REDACTED}",
    ),
    # Inline encoded images / large base64 blobs (likely raw samples)
    (re.compile(r"data:[\w/+.\-]+;base64,[A-Za-z0-9+/=]+", re.I), "[REDACTED data-uri]"),
    (re.compile(r"[A-Za-z0-9+/]{512,}={0,2}"), "[REDACTED blob]"),
)


# ----------------------------------------------------------------------- redaction


def _is_secret_key(key: str) -> bool:
    lowered = key.lower()
    return any(part in lowered for part in _SECRET_KEY_PARTS)


def _scrub(text: str) -> str:
    for pattern, replacement in _STRING_RULES:
        text = pattern.sub(replacement, text)
    if len(text) > MAX_STRING_LENGTH:
        text = f"{text[:MAX_STRING_LENGTH]}...[TRUNCATED {len(text) - MAX_STRING_LENGTH} chars]"
    return text


def _numeric_leaf_count(items: list[Any] | tuple[Any, ...]) -> int | None:
    """Count numbers in a (nested) list/tuple, or ``None`` if it holds anything else."""
    total = 0
    stack: list[list[Any] | tuple[Any, ...]] = [items]
    while stack:
        for item in stack.pop():
            if isinstance(item, bool):
                return None
            if isinstance(item, int | float):
                total += 1
            elif isinstance(item, list | tuple):
                stack.append(item)
            else:
                return None
    return total


def _describe(value: Any) -> str:
    if hasattr(value, "shape") and hasattr(value, "dtype"):
        return f"shape={tuple(value.shape)} dtype={value.dtype}"
    if isinstance(value, bytes | bytearray):
        return f"{len(value)} bytes"
    if isinstance(value, memoryview):
        return f"{value.nbytes} bytes"
    if isinstance(value, list | tuple | set | frozenset | Mapping | str):
        return f"{type(value).__name__} len={len(value)}"
    return type(value).__name__


def _redact(value: Any, key: str | None, depth: int) -> Any:
    if key is not None:
        if _is_secret_key(key):
            return REDACTED
        if key.lower() in _SAMPLE_KEYS and value is not None:
            return f"[REDACTED sample: {_describe(value)}]"
    if value is None or isinstance(value, bool | int | float):
        return value
    if isinstance(value, str):
        return _scrub(value)
    if isinstance(value, SecretStr | SecretBytes):
        return REDACTED
    if isinstance(value, bytes | bytearray | memoryview):
        return f"[REDACTED bytes: {_describe(value)}]"
    if depth >= MAX_DEPTH:
        return "[TRUNCATED: max depth]"
    if hasattr(value, "shape") and hasattr(value, "dtype"):  # NumPy, PyTorch, pandas, ...
        if tuple(value.shape) == () and hasattr(value, "item"):
            return _redact(value.item(), None, depth + 1)
        return f"[REDACTED array: {_describe(value)}]"
    if type(value).__module__.startswith("PIL."):
        size, mode = getattr(value, "size", "?"), getattr(value, "mode", "?")
        return f"[REDACTED image: size={size} mode={mode}]"
    if isinstance(value, Mapping):
        return {str(k): _redact(v, str(k), depth + 1) for k, v in value.items()}
    if isinstance(value, list | tuple | set | frozenset):
        items = list(value)
        count = _numeric_leaf_count(items)
        if count is not None and count > MAX_NUMERIC_VALUES:
            return f"[REDACTED numeric data: {count} values]"
        return [_redact(item, None, depth + 1) for item in items]
    if isinstance(value, BaseModel):
        return _redact(value.model_dump(), None, depth + 1)
    if dataclasses.is_dataclass(value) and not isinstance(value, type):
        fields = {f.name: getattr(value, f.name) for f in dataclasses.fields(value)}
        return _redact(fields, None, depth + 1)
    if isinstance(value, enum.Enum):
        return _redact(value.value, None, depth + 1)
    if isinstance(value, datetime | date):
        return value.isoformat()
    if isinstance(value, PurePath):
        return _scrub(str(value))
    if isinstance(value, BaseException):
        return _scrub(f"{type(value).__name__}: {value}")
    return _scrub(repr(value))


def _drop_color_message(_logger: WrappedLogger, _method: str, event_dict: EventDict) -> EventDict:
    """Remove uvicorn's ANSI-coloured duplicate of the message."""
    event_dict.pop("color_message", None)
    return event_dict


def redact_sensitive(_logger: WrappedLogger, _method: str, event_dict: EventDict) -> EventDict:
    """Structlog processor that removes secrets and raw sample data from an event."""
    return {key: _redact(value, key, 0) for key, value in event_dict.items()}


# ------------------------------------------------------------------------- context


def new_request_id() -> str:
    """Return a fresh random request ID (32 hex characters)."""
    return uuid.uuid4().hex


@contextmanager
def request_context(request_id: str) -> Iterator[None]:
    """Attach ``request_id`` to every log line emitted inside the block."""
    with structlog.contextvars.bound_contextvars(request_id=request_id):
        yield


@contextmanager
def experiment_context(experiment_id: str, **fields: Any) -> Iterator[None]:
    """Attach ``experiment_id`` (and optional extra fields) to every log line in the block."""
    with structlog.contextvars.bound_contextvars(experiment_id=experiment_id, **fields):
        yield


# --------------------------------------------------------------------------- setup


def get_logger(name: str | None = None) -> structlog.stdlib.BoundLogger:
    """Return a structlog logger backed by the stdlib logger ``name``."""
    logger: structlog.stdlib.BoundLogger = structlog.stdlib.get_logger(name)
    return logger


def configure_logging(
    level: LogLevel = "INFO", fmt: LogFormat = "json", *, stream: TextIO | None = None
) -> None:
    """Route structlog and stdlib logging through one redacting renderer.

    Safe to call repeatedly: the handler installed by a previous call is replaced.

    Args:
        level: Minimum level for the root logger.
        fmt: ``json`` for one JSON object per line, ``console`` for humans.
        stream: Output stream (default: ``sys.stdout``).
    """
    exception_processor: Processor = (
        structlog.processors.ExceptionRenderer(
            structlog.tracebacks.ExceptionDictTransformer(show_locals=False)
        )
        if fmt == "json"
        else structlog.processors.format_exc_info
    )
    shared: list[Processor] = [
        structlog.contextvars.merge_contextvars,
        structlog.stdlib.add_log_level,
        structlog.stdlib.add_logger_name,
        structlog.stdlib.ExtraAdder(),
        _drop_color_message,
        structlog.processors.TimeStamper(fmt="iso", utc=True),
        structlog.processors.StackInfoRenderer(),
        exception_processor,
    ]
    renderer: Processor = (
        structlog.processors.JSONRenderer()
        if fmt == "json"
        else structlog.dev.ConsoleRenderer(
            colors=False, exception_formatter=structlog.dev.plain_traceback
        )
    )
    structlog.configure(
        processors=[
            structlog.stdlib.filter_by_level,
            *shared,
            structlog.stdlib.ProcessorFormatter.wrap_for_formatter,
        ],
        logger_factory=structlog.stdlib.LoggerFactory(),
        wrapper_class=structlog.stdlib.BoundLogger,
        cache_logger_on_first_use=False,
    )
    formatter = structlog.stdlib.ProcessorFormatter(
        foreign_pre_chain=shared,
        processors=[
            structlog.stdlib.ProcessorFormatter.remove_processors_meta,
            redact_sensitive,
            renderer,
        ],
    )
    handler = logging.StreamHandler(stream if stream is not None else sys.stdout)
    handler.set_name(_HANDLER_NAME)
    handler.setFormatter(formatter)

    root = logging.getLogger()
    for existing in list(root.handlers):
        if existing.get_name() == _HANDLER_NAME:
            root.removeHandler(existing)
    root.addHandler(handler)
    root.setLevel(level)

    # uvicorn installs its own plain-text handlers; send its records through ours.
    for name in ("uvicorn", "uvicorn.error"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
    # Access lines are replaced by the request middleware's "http.request" event,
    # which carries the request ID and omits query strings.
    access_logger = logging.getLogger("uvicorn.access")
    access_logger.handlers.clear()
    access_logger.propagate = False
