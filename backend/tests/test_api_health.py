"""GET /health against unreachable dependencies, and (integration) the real stack."""

import os
import re
import subprocess
import sys
from pathlib import Path

import pytest
from conftest import TEST_FERNET_KEY, SettingsFactory, closed_local_port
from fastapi.testclient import TestClient
from pydantic import SecretStr

from federase import __version__
from federase.api.app import create_app
from federase.core.config import Settings

PG_SECRET = "pg-test-hunter2"
REDIS_SECRET = "redis-test-hunter2"


@pytest.fixture
def offline_settings(settings_factory: SettingsFactory) -> Settings:
    """Settings pointing at localhost ports where nothing listens (real refusals)."""
    return settings_factory(
        postgres_host="127.0.0.1",
        postgres_port=closed_local_port(),
        redis_host="127.0.0.1",
        redis_port=closed_local_port(),
        postgres_password=PG_SECRET,
        redis_password=REDIS_SECRET,
        health_timeout_seconds=1.0,
    )


def test_health_reports_unreachable_dependencies_as_503(
    offline_settings: Settings, capsys: pytest.CaptureFixture[str]
) -> None:
    with TestClient(create_app(offline_settings)) as client:
        response = client.get("/health")

    assert response.status_code == 503
    body = response.json()
    assert body["status"] == "unavailable"
    assert body["version"] == __version__
    for component in ("database", "redis"):
        check = body["checks"][component]
        assert check["status"] == "error"
        assert isinstance(check["error"], str)
        assert check["error"]
        assert check["latency_ms"] >= 0
    logged = capsys.readouterr().out
    assert '"event": "health.check_failed"' in logged
    for text in (response.text, logged):
        assert PG_SECRET not in text
        assert REDIS_SECRET not in text


def test_every_response_carries_a_request_id(offline_settings: Settings) -> None:
    with TestClient(create_app(offline_settings)) as client:
        generated = client.get("/health").headers["X-Request-ID"]
        echoed = client.get("/health", headers={"X-Request-ID": "trace-abc-123"})
        replaced = client.get("/health", headers={"X-Request-ID": "bad id\n"})
    assert re.fullmatch(r"[0-9a-f]{32}", generated)
    assert echoed.headers["X-Request-ID"] == "trace-abc-123"
    assert re.fullmatch(r"[0-9a-f]{32}", replaced.headers["X-Request-ID"])


def test_request_log_line_has_request_id_and_no_query_string(
    offline_settings: Settings, capsys: pytest.CaptureFixture[str]
) -> None:
    with TestClient(create_app(offline_settings)) as client:
        client.get("/health?token=leak-me", headers={"X-Request-ID": "trace-req-0001"})
    logged = capsys.readouterr().out
    request_lines = [line for line in logged.splitlines() if '"event": "http.request"' in line]
    assert len(request_lines) == 1
    assert '"request_id": "trace-req-0001"' in request_lines[0]
    assert '"path": "/health"' in request_lines[0]
    assert "leak-me" not in logged


def test_docs_are_disabled_in_production(settings_factory: SettingsFactory) -> None:
    production = settings_factory(
        env="production",
        postgres_password="p" * 16,
        redis_password="r" * 16,
        frontend_origin="https://app.example.org",
    )
    with TestClient(create_app(production)) as client:
        assert client.get("/docs").status_code == 404
        assert client.get("/openapi.json").status_code == 404
    with TestClient(create_app(settings_factory())) as client:
        assert client.get("/openapi.json").status_code == 200


def test_asgi_entrypoint_builds_app_from_environment(clean_env: None, project_root: Path) -> None:
    env = {
        **os.environ,
        "FEDERASE_PROJECT_ROOT": str(project_root),
        "POSTGRES_USER": "u",
        "POSTGRES_PASSWORD": "entrypoint-password",
        "POSTGRES_DB": "d",
        "REDIS_PASSWORD": "entrypoint-redis",
        "FEDERASE_JWT_SECRET": "entrypoint-jwt-secret-0123456789abcdef",
        "FEDERASE_MFA_ENCRYPTION_KEY": TEST_FERNET_KEY,
    }
    script = "from federase.api.main import app; print(type(app).__name__, app.title)"
    result = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        check=True,
        env=env,
        timeout=120,
    )
    assert result.stdout.strip() == "FastAPI FedErase API"


# --------------------------------------------------------------- integration


@pytest.mark.integration
def test_health_ok_against_real_services(service_settings: Settings) -> None:
    with TestClient(create_app(service_settings)) as client:
        response = client.get("/health")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "ok"
    for component in ("database", "redis"):
        assert body["checks"][component]["status"] == "ok"
        assert body["checks"][component]["error"] is None


@pytest.mark.integration
@pytest.mark.parametrize(
    ("field", "component", "error"),
    [
        ("redis_password", "redis", "AuthenticationError"),
        ("postgres_password", "database", "OperationalError"),
    ],
)
def test_health_detects_wrong_credentials_against_real_services(
    service_settings: Settings, field: str, component: str, error: str
) -> None:
    wrong = service_settings.model_copy(update={field: SecretStr("definitely-wrong-password")})
    with TestClient(create_app(wrong)) as client:
        response = client.get("/health")
    assert response.status_code == 503
    checks = response.json()["checks"]
    assert checks[component] == {**checks[component], "status": "error", "error": error}
    other = "database" if component == "redis" else "redis"
    assert checks[other]["status"] == "ok"
