"""Runtime Settings: env/.env loading, validation, secrecy and path resolution."""

from pathlib import Path
from typing import Any

import pytest
from conftest import REPO_ROOT, TEST_FERNET_KEY, SettingsFactory
from pydantic import ValidationError

from federase.core.config import (
    PROJECT_ROOT_ENV,
    ConfigError,
    Settings,
    discover_project_root,
    load_settings,
    resolve_path,
)

DOTENV = (
    "POSTGRES_USER=from_file\n"
    "POSTGRES_PASSWORD=pw-from-file\n"
    "POSTGRES_DB=federase\n"
    "REDIS_PASSWORD=redis-from-file\n"
    f"FEDERASE_JWT_SECRET={'j' * 32}\n"
    f"FEDERASE_MFA_ENCRYPTION_KEY={TEST_FERNET_KEY}\n"
    "FEDERASE_LOG_FORMAT=console\n"
)


def test_reads_environment_variables(
    clean_env: None, project_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in {
        PROJECT_ROOT_ENV: str(project_root),
        "POSTGRES_USER": "alice",
        "POSTGRES_PASSWORD": "env-password",
        "POSTGRES_DB": "fe",
        "POSTGRES_PORT": "6543",
        "REDIS_PASSWORD": "env-redis-password",
        "REDIS_DB": "3",
        "FEDERASE_JWT_SECRET": "j" * 32,
        "FEDERASE_MFA_ENCRYPTION_KEY": TEST_FERNET_KEY,
        "FEDERASE_LOG_LEVEL": "DEBUG",
        "FEDERASE_HEALTH_TIMEOUT_SECONDS": "0.5",
    }.items():
        monkeypatch.setenv(name, value)

    settings = Settings(_env_file=None)

    assert settings.postgres_user == "alice"
    assert settings.postgres_port == 6543
    assert settings.redis_db == 3
    assert settings.log_level == "DEBUG"
    assert settings.health_timeout_seconds == 0.5
    assert settings.project_root == project_root.resolve()


def test_env_vars_override_dotenv_file(
    clean_env: None, project_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    env_file = project_root / ".env"
    env_file.write_text(DOTENV)
    monkeypatch.setenv("POSTGRES_USER", "from_env")

    settings = Settings(_env_file=env_file, project_root=project_root)

    assert settings.postgres_user == "from_env"
    assert settings.postgres_password.get_secret_value() == "pw-from-file"
    assert settings.log_format == "console"


def test_load_settings_reads_dotenv_at_project_root_from_any_subdirectory(
    clean_env: None, project_root: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (project_root / ".env").write_text(DOTENV)
    nested = project_root / "backend" / "federase" / "api"
    nested.mkdir(parents=True)
    monkeypatch.chdir(nested)

    settings = load_settings()

    assert settings.project_root == project_root.resolve()
    assert settings.postgres_user == "from_file"


def test_defaults(settings_factory: SettingsFactory) -> None:
    settings = settings_factory()
    assert settings.env == "development"
    assert settings.log_level == "INFO"
    assert settings.log_format == "json"
    assert (settings.postgres_host, settings.postgres_port) == ("127.0.0.1", 5432)
    assert (settings.redis_host, settings.redis_port, settings.redis_db) == ("127.0.0.1", 6379, 0)


def test_missing_required_values_are_all_reported(clean_env: None, project_root: Path) -> None:
    with pytest.raises(ValidationError) as excinfo:
        Settings(_env_file=None, project_root=project_root)
    missing = {error["loc"][0] for error in excinfo.value.errors()}
    assert missing == {
        "POSTGRES_USER",
        "POSTGRES_PASSWORD",
        "POSTGRES_DB",
        "REDIS_PASSWORD",
        "jwt_secret",
        "mfa_encryption_key",
    }


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("postgres_password", "   "),
        ("redis_password", ""),
        ("postgres_port", 0),
        ("postgres_port", 70000),
        ("redis_db", 16),
        ("log_level", "VERBOSE"),
        ("log_format", "xml"),
        ("env", "staging"),
        ("health_timeout_seconds", 0),
        ("health_timeout_seconds", 31),
    ],
)
def test_invalid_values_are_rejected(
    settings_factory: SettingsFactory, field: str, value: Any
) -> None:
    with pytest.raises(ValidationError):
        settings_factory(**{field: value})


def test_production_requires_strong_secrets(settings_factory: SettingsFactory) -> None:
    with pytest.raises(ValidationError, match="at least 16 characters"):
        settings_factory(env="production", postgres_password="short")
    with pytest.raises(ValidationError, match="https in production"):
        settings_factory(env="production", postgres_password="p" * 16, redis_password="r" * 16)
    settings = settings_factory(
        env="production",
        postgres_password="p" * 16,
        redis_password="r" * 16,
        frontend_origin="https://app.example.org",
    )
    assert settings.env == "production"


def test_secrets_never_appear_in_repr_str_or_dump(settings_factory: SettingsFactory) -> None:
    settings = settings_factory(
        postgres_password="pg-super-secret", redis_password="redis-super-secret"
    )
    for text in (repr(settings), str(settings), settings.model_dump_json()):
        assert "super-secret" not in text


def test_settings_are_immutable(settings_factory: SettingsFactory) -> None:
    settings = settings_factory()
    with pytest.raises(ValidationError):
        settings.log_level = "DEBUG"  # type: ignore[misc]


def test_relative_dirs_resolve_against_project_root_not_cwd(
    settings_factory: SettingsFactory,
    project_root: Path,
    tmp_path_factory: pytest.TempPathFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.chdir(tmp_path_factory.mktemp("elsewhere"))

    settings = settings_factory(data_dir="data/raw")

    root = project_root.resolve()
    assert settings.data_dir == root / "data" / "raw"
    assert settings.experiments_dir == root / "experiments"
    assert settings.checkpoints_dir == root / "checkpoints"
    assert settings.resolve("experiments/configs/a.yaml") == root / "experiments/configs/a.yaml"


def test_absolute_dirs_are_kept(
    settings_factory: SettingsFactory, tmp_path_factory: pytest.TempPathFactory
) -> None:
    elsewhere = tmp_path_factory.mktemp("checkpoints")
    assert settings_factory(checkpoints_dir=elsewhere).checkpoints_dir == elsewhere.resolve()


def test_resolve_path_normalises(tmp_path: Path) -> None:
    assert resolve_path("a/../b/./c", tmp_path) == (tmp_path / "b" / "c").resolve()
    assert resolve_path(tmp_path / "x", Path("/unused")) == (tmp_path / "x").resolve()


def test_discover_project_root_walks_up(clean_env: None, project_root: Path) -> None:
    nested = project_root / "backend" / "a" / "b"
    nested.mkdir(parents=True)
    assert discover_project_root(nested) == project_root.resolve()


def test_discover_project_root_finds_this_repository(clean_env: None) -> None:
    assert discover_project_root(Path(__file__).parent) == REPO_ROOT


def test_discover_project_root_env_override(
    clean_env: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(PROJECT_ROOT_ENV, str(tmp_path))
    assert discover_project_root(REPO_ROOT) == tmp_path.resolve()


def test_discover_project_root_env_override_must_exist(
    clean_env: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(PROJECT_ROOT_ENV, str(tmp_path / "missing"))
    with pytest.raises(ConfigError, match="not a directory"):
        discover_project_root()


def test_discover_project_root_fails_outside_a_repository(clean_env: None, tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match=PROJECT_ROOT_ENV):
        discover_project_root(tmp_path)
