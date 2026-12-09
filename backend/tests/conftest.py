"""Shared fixtures. Test data lives only here and in tmp_path (CLAUDE.md rule 1)."""

import logging
import os
import socket
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, NoReturn

import pytest
import structlog
from pydantic import ValidationError

from federase.core.config import ConfigError, Settings, load_settings

REPO_ROOT = Path(__file__).resolve().parents[2]
_SETTINGS_ENV_PREFIXES = ("FEDERASE_", "POSTGRES_", "REDIS_")

SettingsFactory = Callable[..., Settings]


def closed_local_port() -> int:
    """Return a localhost TCP port with nothing listening on it."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        port: int = sock.getsockname()[1]
    return port


def _reachable(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=1.0):
            return True
    except OSError:
        return False


@pytest.fixture(autouse=True)
def _restore_logging() -> Iterator[None]:
    """Undo configure_logging() side effects so tests stay independent."""
    root = logging.getLogger()
    handlers, level = list(root.handlers), root.level
    yield
    for handler in list(root.handlers):
        if handler not in handlers:
            root.removeHandler(handler)
    root.setLevel(level)
    structlog.reset_defaults()
    structlog.contextvars.clear_contextvars()


@pytest.fixture
def clean_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Remove FEDERASE_*/POSTGRES_*/REDIS_* variables so only the test's values apply."""
    for name in list(os.environ):
        if name.upper().startswith(_SETTINGS_ENV_PREFIXES):
            monkeypatch.delenv(name)


@pytest.fixture
def project_root(tmp_path: Path) -> Path:
    """A throwaway repository root (identified by backend/pyproject.toml)."""
    (tmp_path / "backend").mkdir()
    (tmp_path / "backend" / "pyproject.toml").write_text("[project]\nname = 'x'\n")
    return tmp_path


@pytest.fixture
def settings_factory(clean_env: None, project_root: Path) -> SettingsFactory:
    """Build Settings from explicit values only (no .env, no ambient env vars)."""

    def factory(**overrides: Any) -> Settings:
        values: dict[str, Any] = {
            "project_root": project_root,
            "postgres_user": "federase",
            "postgres_password": "test-only-postgres-password",
            "postgres_db": "federase",
            "redis_password": "test-only-redis-password",
        }
        values.update(overrides)
        return Settings(_env_file=None, **values)

    return factory


@pytest.fixture(scope="session")
def service_settings() -> Settings:
    """Settings for the real PostgreSQL/Redis from infra/docker-compose.yml.

    Skips when they are not configured or not reachable, unless
    FEDERASE_REQUIRE_SERVICES=1 (set in CI), in which case the test fails.
    """
    required = os.environ.get("FEDERASE_REQUIRE_SERVICES") == "1"

    def unavailable(reason: str) -> NoReturn:
        hint = f"{reason} (create .env, then `docker compose up -d` in infra/)"
        if required:
            pytest.fail(hint)
        pytest.skip(hint)

    try:
        settings = load_settings()
    except (ConfigError, ValidationError) as exc:
        unavailable(f"service settings not configured: {type(exc).__name__}")
    for name, host, port in (
        ("PostgreSQL", settings.postgres_host, settings.postgres_port),
        ("Redis", settings.redis_host, settings.redis_port),
    ):
        if not _reachable(host, port):
            unavailable(f"{name} not reachable at {host}:{port}")
    return settings
