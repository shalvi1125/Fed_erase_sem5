"""Shared fixtures. Test data lives only here and in tmp_path (CLAUDE.md rule 1)."""

import logging
import os
import socket
import uuid
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, NoReturn

import pytest
import structlog
from fastapi.testclient import TestClient
from pydantic import ValidationError
from redis import Redis
from sqlalchemy import Engine, create_engine, text

from federase.api.app import create_app
from federase.core.config import ConfigError, Settings, load_settings
from federase.db.engine import create_db_engine, database_url
from federase.db.migrate import upgrade_to_head
from federase.db.models import Base
from federase.db.session import SessionFactory, make_session_factory

REPO_ROOT = Path(__file__).resolve().parents[2]
_SETTINGS_ENV_PREFIXES = ("FEDERASE_", "POSTGRES_", "REDIS_")

SettingsFactory = Callable[..., Settings]
TEST_FERNET_KEY = "dGVzdC1vbmx5LWZlcm5ldC1rZXktMzItYnl0ZXMhISE="  # 32 bytes, tests only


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
            "jwt_secret": "test-only-jwt-secret-0123456789abcdef",
            "mfa_encryption_key": TEST_FERNET_KEY,
            "job_runner_enabled": False,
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


# ------------------------------------------------------------- platform (DB/API)

TEST_REDIS_DB = 15


def _admin_engine(settings: Settings) -> Engine:
    return create_engine(
        database_url(settings).set(database="postgres"), isolation_level="AUTOCOMMIT"
    )


def create_scratch_database(settings: Settings, prefix: str) -> Settings:
    """Create and migrate a throwaway database; returns settings pointing at it."""
    name = f"{prefix}_{uuid.uuid4().hex[:10]}"
    admin = _admin_engine(settings)
    try:
        with admin.connect() as connection:
            connection.execute(text(f'CREATE DATABASE "{name}"'))
    finally:
        admin.dispose()
    scratch = settings.model_copy(
        update={
            "postgres_db": name,
            "redis_db": TEST_REDIS_DB,
            "job_runner_enabled": False,
            "auth_rate_limit": 1000,
            "public_rate_limit": 1000,
            "session_rate_limit": 1000,
        }
    )
    engine = create_db_engine(scratch)
    try:
        upgrade_to_head(engine)
    finally:
        engine.dispose()
    return scratch


def drop_scratch_database(settings: Settings) -> None:
    """Drop a database made by :func:`create_scratch_database`."""
    admin = _admin_engine(settings)
    try:
        with admin.connect() as connection:
            connection.execute(
                text(f'DROP DATABASE IF EXISTS "{settings.postgres_db}" WITH (FORCE)')
            )
    finally:
        admin.dispose()


@pytest.fixture(scope="session")
def platform_settings(service_settings: Settings) -> Iterator[Settings]:
    """A migrated scratch database for this test session (dropped afterwards)."""
    settings = create_scratch_database(service_settings, "federase_test")
    try:
        yield settings
    finally:
        drop_scratch_database(settings)


@pytest.fixture
def factory(platform_settings: Settings) -> Iterator[SessionFactory]:
    """Sessions on the scratch database, with every table except audit_log emptied.

    The audit log is append-only (its trigger blocks TRUNCATE), so it keeps growing
    across tests; tests that tamper with it use their own database.
    """
    engine = create_db_engine(platform_settings)
    tables = [t.name for t in Base.metadata.sorted_tables if t.name != "audit_log"]
    with engine.begin() as connection:
        connection.execute(text(f"TRUNCATE {', '.join(tables)} CASCADE"))
    try:
        yield make_session_factory(engine)
    finally:
        engine.dispose()


def flush_test_redis(settings: Settings) -> None:
    """Empty the Redis database used by tests (rate-limit counters)."""
    client = Redis(
        host=settings.redis_host,
        port=settings.redis_port,
        db=TEST_REDIS_DB,
        password=settings.redis_password.get_secret_value(),
    )
    try:
        client.flushdb()
    finally:
        client.close()


@pytest.fixture
def api(platform_settings: Settings, factory: SessionFactory) -> Iterator[TestClient]:
    """The real app on the scratch database (job runner off), over HTTPS for Secure cookies."""
    flush_test_redis(platform_settings)
    with TestClient(create_app(platform_settings), base_url="https://testserver") as client:
        yield client
