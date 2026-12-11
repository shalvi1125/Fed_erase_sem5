"""Typed configuration: runtime settings, YAML experiment configs, hashing and paths.

Two kinds of configuration live here:

* :class:`Settings` - process-wide runtime settings (database, Redis, logging,
  directories) read from environment variables and the project's ``.env`` file.
  Every variable is documented in ``.env.example``.
* :class:`ExperimentConfig` - one reproducible experiment, read from a YAML file
  (``experiments/configs/*.yaml``). :meth:`ExperimentConfig.config_hash` is a
  deterministic SHA-256 fingerprint of its *validated* content, so formatting,
  key order, comments and implicit-vs-explicit defaults do not change it.

Relative directories are resolved against the project root, never the current
working directory, so artefacts land in the same place wherever a command runs.
"""

import base64
import binascii
import hashlib
import json
import os
import re
import string
from collections.abc import Mapping
from functools import lru_cache
from pathlib import Path
from typing import Any, Final, Literal, Self, TypeVar, get_args

import yaml
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic_settings import BaseSettings, SettingsConfigDict

__all__ = [
    "MEDMNIST_2D_DATASETS",
    "PROJECT_ROOT_ENV",
    "ConfigError",
    "CoreSettings",
    "DatasetConfig",
    "ExperimentConfig",
    "FederationConfig",
    "LogFormat",
    "LogLevel",
    "ModelConfig",
    "RuntimeConfig",
    "Settings",
    "StrictModel",
    "TrainingConfig",
    "UnlearningConfig",
    "Urgency",
    "canonical_json",
    "config_hash",
    "discover_project_root",
    "get_settings",
    "hospital_ids",
    "load_core_settings",
    "load_experiment_config",
    "load_settings",
    "parse_experiment_config",
    "read_yaml_mapping",
    "resolve_path",
    "validate_config",
]

PROJECT_ROOT_ENV: Final = "FEDERASE_PROJECT_ROOT"
_ROOT_MARKER: Final = Path("backend", "pyproject.toml")
_M = TypeVar("_M", bound=BaseModel)
MAX_CONFIG_BYTES: Final = 1_000_000
PRODUCTION_MIN_SECRET_LENGTH: Final = 16
MIN_JWT_SECRET_LENGTH: Final = 32
_ORIGIN: Final = re.compile(r"^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$")

Environment = Literal["development", "test", "production"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"]
LogFormat = Literal["json", "console"]


class ConfigError(ValueError):
    """A configuration file or value could not be located, read, parsed or validated."""


# --------------------------------------------------------------------------- paths


def discover_project_root(start: Path | None = None) -> Path:
    """Locate the repository root.

    Resolution order:

    1. The ``FEDERASE_PROJECT_ROOT`` environment variable (set in containers).
    2. The nearest ancestor of ``start`` (default: the current directory) that
       contains ``backend/pyproject.toml``.

    Args:
        start: Directory to search upwards from.

    Returns:
        Absolute path of the project root.

    Raises:
        ConfigError: If no root can be determined.
    """
    override = os.environ.get(PROJECT_ROOT_ENV)
    if override:
        root = Path(override).expanduser().resolve()
        if not root.is_dir():
            raise ConfigError(f"{PROJECT_ROOT_ENV}={override!r} is not a directory")
        return root
    origin = (start or Path.cwd()).resolve()
    for candidate in (origin, *origin.parents):
        if (candidate / _ROOT_MARKER).is_file():
            return candidate
    raise ConfigError(
        f"could not find the FedErase project root above {origin}; "
        f"run from inside the repository or set {PROJECT_ROOT_ENV}"
    )


def resolve_path(path: str | os.PathLike[str], root: Path) -> Path:
    """Return ``path`` as an absolute path, interpreting relative paths against ``root``.

    Args:
        path: Absolute or root-relative path.
        root: Directory that relative paths are relative to.

    Returns:
        Normalised absolute path (it need not exist).
    """
    candidate = Path(path).expanduser()
    if not candidate.is_absolute():
        candidate = root / candidate
    return candidate.resolve()


# ------------------------------------------------------------------------ settings


class CoreSettings(BaseSettings):
    """Environment, logging and directory settings, with no service credentials.

    Enough for offline tools such as the training scripts, which must not need
    database or Redis secrets. Sources, highest priority first: constructor
    arguments, environment variables, the ``.env`` file, field defaults.
    """

    model_config = SettingsConfigDict(
        env_prefix="FEDERASE_",
        env_file_encoding="utf-8",
        extra="ignore",
        frozen=True,
        validate_by_name=True,
        validate_by_alias=True,
    )

    env: Environment = Field(default="development", description="Deployment environment.")
    log_level: LogLevel = Field(default="INFO", description="Minimum log level.")
    log_format: LogFormat = Field(default="json", description="json (default) or console.")
    project_root: Path = Field(
        default_factory=discover_project_root,
        description="Root that relative directories are resolved against.",
    )
    data_dir: Path = Field(default=Path("data"), description="Downloaded datasets.")
    experiments_dir: Path = Field(
        default=Path("experiments"), description="Experiment configs/ and results/."
    )
    checkpoints_dir: Path = Field(default=Path("checkpoints"), description="Model checkpoints.")

    @field_validator("project_root", mode="after")
    @classmethod
    def _absolute_root(cls, value: Path) -> Path:
        return value.expanduser().resolve()

    @field_validator("data_dir", "experiments_dir", "checkpoints_dir", mode="after")
    @classmethod
    def _resolve_against_root(cls, value: Path, info: ValidationInfo) -> Path:
        root = info.data.get("project_root")
        return resolve_path(value, root) if isinstance(root, Path) else value

    def resolve(self, path: str | os.PathLike[str]) -> Path:
        """Resolve ``path`` against this configuration's project root."""
        return resolve_path(path, self.project_root)


class Settings(CoreSettings):
    """Full runtime settings for the API: core settings plus PostgreSQL and Redis.

    FedErase-specific variables use the ``FEDERASE_`` prefix; PostgreSQL and Redis
    use the ``POSTGRES_*`` and ``REDIS_*`` names that the official container
    images also read, so a single ``.env`` drives both the containers and the backend.
    """

    health_timeout_seconds: float = Field(
        default=2.0, gt=0, le=30, description="Per-dependency timeout for GET /health."
    )

    # 127.0.0.1, not "localhost": compose publishes on IPv4 only, and on Windows a
    # refused ::1 attempt costs ~2 s before the IPv4 fallback (measured in Phase 0).
    postgres_host: str = Field(default="127.0.0.1", min_length=1, validation_alias="POSTGRES_HOST")
    postgres_port: int = Field(default=5432, ge=1, le=65535, validation_alias="POSTGRES_PORT")
    postgres_user: str = Field(min_length=1, validation_alias="POSTGRES_USER")
    postgres_password: SecretStr = Field(validation_alias="POSTGRES_PASSWORD")
    postgres_db: str = Field(min_length=1, validation_alias="POSTGRES_DB")

    redis_host: str = Field(default="127.0.0.1", min_length=1, validation_alias="REDIS_HOST")
    redis_port: int = Field(default=6379, ge=1, le=65535, validation_alias="REDIS_PORT")
    redis_password: SecretStr = Field(validation_alias="REDIS_PASSWORD")
    redis_db: int = Field(default=0, ge=0, le=15, validation_alias="REDIS_DB")

    # Authentication and sessions
    jwt_secret: SecretStr = Field(description="HMAC key for access/MFA/step-up JWTs.")
    mfa_encryption_key: SecretStr = Field(description="Fernet key encrypting TOTP secrets.")
    frontend_origin: str = Field(
        default="http://localhost:3000", description="Only origin allowed by CORS and CSRF."
    )
    access_token_minutes: int = Field(default=10, ge=1, le=60)
    refresh_token_days: int = Field(default=7, ge=1, le=90)
    step_up_minutes: int = Field(default=5, ge=1, le=15)
    invite_hours: int = Field(default=72, ge=1, le=24 * 14)
    auth_rate_limit: int = Field(default=10, ge=1, description="Attempts per window.")
    auth_rate_window_seconds: int = Field(default=300, ge=1)
    public_rate_limit: int = Field(default=5, ge=1, description="Requests per hour per IP.")
    session_rate_limit: int = Field(
        default=120,
        ge=1,
        description="Session refreshes per auth window per IP (every page load refreshes once).",
    )
    job_runner_enabled: bool = Field(
        default=True, description="Run queued jobs in a background thread of the API process."
    )

    @field_validator("postgres_password", "redis_password", "jwt_secret", mode="after")
    @classmethod
    def _secret_not_blank(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().strip():
            raise ValueError("must not be empty")
        return value

    @field_validator("jwt_secret", mode="after")
    @classmethod
    def _jwt_secret_is_long(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value()) < MIN_JWT_SECRET_LENGTH:
            raise ValueError(f"must be at least {MIN_JWT_SECRET_LENGTH} characters")
        return value

    @field_validator("mfa_encryption_key", mode="after")
    @classmethod
    def _fernet_key(cls, value: SecretStr) -> SecretStr:
        try:
            raw = base64.urlsafe_b64decode(value.get_secret_value().encode("ascii"))
        except (binascii.Error, UnicodeEncodeError, ValueError):
            raw = b""
        if len(raw) != 32:
            raise ValueError("must be a Fernet key (url-safe base64 of 32 bytes)")
        return value

    @field_validator("frontend_origin", mode="after")
    @classmethod
    def _origin(cls, value: str) -> str:
        if not _ORIGIN.fullmatch(value):
            raise ValueError("must be an origin such as https://app.example.org (no path)")
        return value

    @model_validator(mode="after")
    def _production_secrets_are_strong(self) -> Self:
        if self.env == "production":
            for name in ("postgres_password", "redis_password"):
                secret: SecretStr = getattr(self, name)
                if len(secret.get_secret_value()) < PRODUCTION_MIN_SECRET_LENGTH:
                    raise ValueError(
                        f"{name} must be at least {PRODUCTION_MIN_SECRET_LENGTH} "
                        "characters in production"
                    )
            if not self.frontend_origin.startswith("https://"):
                raise ValueError("frontend_origin must use https in production")
        return self


def load_core_settings(**overrides: Any) -> CoreSettings:
    """Build :class:`CoreSettings` from the environment and ``<project root>/.env``."""
    return CoreSettings(_env_file=discover_project_root() / ".env", **overrides)


def load_settings(**overrides: Any) -> Settings:
    """Build :class:`Settings` from the environment and ``<project root>/.env``.

    Args:
        **overrides: Field values that take precedence over every other source.

    Returns:
        Validated, immutable settings.

    Raises:
        ConfigError: If the project root cannot be located.
        pydantic.ValidationError: If a value is missing or invalid.
    """
    env_file = discover_project_root() / ".env"
    return Settings(_env_file=env_file, **overrides)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return the process-wide settings, loaded once on first use."""
    return load_settings()


# --------------------------------------------------------------- experiment config

MedMNIST2D = Literal[
    "pathmnist",
    "chestmnist",
    "dermamnist",
    "octmnist",
    "pneumoniamnist",
    "retinamnist",
    "breastmnist",
    "bloodmnist",
    "tissuemnist",
    "organamnist",
    "organcmnist",
    "organsmnist",
]
MEDMNIST_2D_DATASETS: Final[tuple[str, ...]] = get_args(MedMNIST2D)


class _StrictModel(BaseModel):
    """Base for config sections: unknown keys, type coercion and NaN/inf are rejected."""

    model_config = ConfigDict(
        extra="forbid", frozen=True, strict=True, allow_inf_nan=False, str_strip_whitespace=True
    )


class StrictModel(_StrictModel):
    """Public base for every other strictly validated YAML schema (policy, resources)."""


Urgency = Literal["low", "normal", "high"]


class DatasetConfig(_StrictModel):
    """Which public MedMNIST dataset is used, with the official train/val/test splits."""

    name: MedMNIST2D
    image_size: Literal[28, 64, 128, 224] = 28
    max_train_samples: int | None = Field(
        default=None, ge=100, description="Seeded random subset of the train split (quick runs)."
    )
    augment: bool = Field(default=True, description="Random flips on training batches only.")


class ModelConfig(_StrictModel):
    """Classifier architecture (see ``federase.ml.models.cnn``)."""

    name: Literal["small_cnn"] = "small_cnn"
    width: int = Field(default=16, ge=4, le=256)
    dropout: float = Field(default=0.2, ge=0, lt=1)


def hospital_ids(num_clients: int) -> tuple[str, ...]:
    """Client ids of a federation: ``hospital_a``, ``hospital_b``, ... (at most 26)."""
    if not 1 <= num_clients <= len(string.ascii_lowercase):
        raise ValueError(f"num_clients must be in [1, 26], got {num_clients}")
    return tuple(f"hospital_{letter}" for letter in string.ascii_lowercase[:num_clients])


class FederationConfig(_StrictModel):
    """How data is split across simulated hospitals, when each joins, and how long FedAvg runs.

    ``partition``: ``iid`` (seeded equal shards), ``dirichlet`` (per-class client
    shares drawn from Dirichlet(``dirichlet_alpha``); smaller alpha = more label skew)
    or ``preset`` (a fixed, documented class mix, see
    ``federase.ml.datasets.partitioning.PRESETS``). ``join_rounds`` maps a client id
    to the first round it trains in; unlisted clients join at round 1.
    """

    num_clients: int = Field(ge=2, le=26)
    rounds: int = Field(ge=1, le=1000)
    partition: Literal["iid", "dirichlet", "preset"] = "iid"
    dirichlet_alpha: float | None = Field(default=None, gt=0, le=1000)
    preset: Literal["distinct_c"] | None = None
    join_rounds: dict[str, int] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (self.partition == "dirichlet") != (self.dirichlet_alpha is not None):
            raise ValueError("dirichlet_alpha is required with, and only valid with, 'dirichlet'")
        if (self.partition == "preset") != (self.preset is not None):
            raise ValueError("preset is required with, and only valid with, partition 'preset'")
        if self.preset == "distinct_c" and self.num_clients != 3:
            raise ValueError("preset 'distinct_c' needs exactly 3 clients")
        ids = hospital_ids(self.num_clients)
        unknown = sorted(set(self.join_rounds) - set(ids))
        if unknown:
            raise ValueError(f"join_rounds names unknown clients {unknown}; clients are {ids}")
        if any(not 1 <= value <= self.rounds for value in self.join_rounds.values()):
            raise ValueError(f"join_rounds values must be in [1, {self.rounds}]")
        if all(self.join_round(client) > 1 for client in ids):
            raise ValueError("at least one client must join at round 1")
        return self

    def join_round(self, client_id: str) -> int:
        """First round ``client_id`` trains in."""
        return self.join_rounds.get(client_id, 1)


class TrainingConfig(_StrictModel):
    """Optimisation hyper-parameters.

    ``epochs`` is the number of passes over the training data per training call:
    the total for a centralized run, and the local epochs per round for FedAvg.
    """

    epochs: int = Field(ge=1, le=500)
    batch_size: int = Field(ge=1, le=4096)
    learning_rate: float = Field(gt=0, le=10)
    optimizer: Literal["adam", "sgd"] = "adam"
    momentum: float = Field(default=0.9, ge=0, lt=1, description="SGD only.")
    weight_decay: float = Field(default=0.0, ge=0, le=1)


class RuntimeConfig(_StrictModel):
    """Where and how computation runs; does not change the experiment's meaning."""

    device: Literal["auto", "cpu", "cuda"] = "auto"
    eval_batch_size: int = Field(default=1024, ge=1, le=65536)


class UnlearningConfig(_StrictModel):
    """Which hospital's contribution is to be removed, and the optional canary technique.

    Canaries are an *evaluation technique*: a ``canary_fraction`` of the target's
    TRAIN samples are stamped with a fixed trigger and relabelled to
    ``canary_label`` (rule: ``federase.ml.datasets.canary``), so that forgetting
    can be measured. They are synthetic and never part of any real hospital's data.
    """

    target_client: str = Field(pattern=r"^hospital_[a-z]$")
    canary_fraction: float | None = Field(default=None, gt=0, le=0.5)
    canary_label: int = Field(default=0, ge=0, le=255)
    # FedErase inputs (Prompt 3); paths are relative to the project root.
    urgency: Urgency = "normal"
    policy_file: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_./-]+\.ya?ml$")
    resources_file: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_./-]+\.ya?ml$")


class ExperimentConfig(_StrictModel):
    """One reproducible experiment: a centralized baseline or a FedAvg simulation."""

    schema_version: Literal[4] = 4
    kind: Literal["centralized", "fedavg"]
    name: str = Field(pattern=r"^[a-z0-9][a-z0-9_-]{0,63}$")
    description: str = Field(default="", max_length=2000)
    seed: int = Field(ge=0, le=2**32 - 1)
    dataset: DatasetConfig
    model: ModelConfig = Field(default_factory=ModelConfig)
    training: TrainingConfig
    federation: FederationConfig | None = None
    unlearning: UnlearningConfig | None = None
    runtime: RuntimeConfig = Field(default_factory=RuntimeConfig)

    @model_validator(mode="after")
    def _sections_match_kind(self) -> Self:
        if self.kind == "fedavg" and self.federation is None:
            raise ValueError("kind 'fedavg' requires a federation section")
        if self.kind == "centralized" and self.federation is not None:
            raise ValueError("kind 'centralized' must not have a federation section")
        if self.unlearning is not None:
            if self.federation is None:
                raise ValueError("an unlearning section needs kind 'fedavg'")
            ids = hospital_ids(self.federation.num_clients)
            if self.unlearning.target_client not in ids:
                raise ValueError(f"unlearning.target_client must be one of {ids}")
        return self

    def config_hash(self) -> str:
        """Return the SHA-256 hex digest of this config's canonical JSON."""
        return config_hash(self)


def canonical_json(model: BaseModel) -> str:
    """Serialise a model deterministically: sorted keys, no whitespace, ASCII only.

    Floats use Python's shortest round-trip ``repr``, which is identical on every
    IEEE-754 platform, so the output does not depend on OS, process or hash seed.
    """
    return json.dumps(
        model.model_dump(mode="json"),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    )


def config_hash(model: BaseModel) -> str:
    """Return the SHA-256 hex digest of :func:`canonical_json` for ``model``."""
    return hashlib.sha256(canonical_json(model).encode("ascii")).hexdigest()


# ---------------------------------------------------------------------- YAML input


class _ConfigLoader(yaml.SafeLoader):
    """``SafeLoader`` that rejects duplicate keys and reads ``1e-3`` as a float.

    PyYAML follows YAML 1.1, where ``1e-3`` (no dot) is a *string*; for
    hyper-parameters that is a trap, so exponent-only floats are resolved too.
    Duplicate keys silently keep the last value in plain PyYAML, which would make
    the effective config differ from what a reader sees.
    """


def _construct_unique_mapping(loader: yaml.SafeLoader, node: yaml.MappingNode) -> dict[Any, Any]:
    loader.flatten_mapping(node)
    seen: set[Any] = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=True)
        try:
            duplicate = key in seen
        except TypeError:  # unhashable key; construct_mapping reports it properly
            break
        if duplicate:
            raise yaml.constructor.ConstructorError(
                None, None, f"duplicate key {key!r}", key_node.start_mark
            )
        seen.add(key)
    return loader.construct_mapping(node, deep=True)


_ConfigLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_unique_mapping,
)
_ConfigLoader.add_implicit_resolver(
    "tag:yaml.org,2002:float",
    re.compile(r"^[-+]?[0-9][0-9_]*(?:\.[0-9_]*)?[eE][-+]?[0-9]+$"),
    list("-+0123456789"),
)


def read_yaml_mapping(path: str | os.PathLike[str], *, what: str) -> Mapping[str, Any]:
    """Read a YAML file whose top level is a mapping (duplicate keys rejected).

    Args:
        path: File to read.
        what: Description used in error messages, e.g. ``"experiment config"``.

    Raises:
        ConfigError: If the file is unreadable, too large, not valid YAML or not a mapping.
    """
    source = Path(path)
    try:
        raw = source.read_bytes()
    except OSError as exc:
        raise ConfigError(f"cannot read {what} {source}: {exc.strerror}") from exc
    if len(raw) > MAX_CONFIG_BYTES:
        raise ConfigError(f"{source}: larger than {MAX_CONFIG_BYTES} bytes")
    try:
        data = yaml.load(raw.decode("utf-8"), Loader=_ConfigLoader)  # noqa: S506 - SafeLoader subclass
    except UnicodeDecodeError as exc:
        raise ConfigError(f"{source}: not valid UTF-8") from exc
    except yaml.YAMLError as exc:
        raise ConfigError(f"{source}: invalid YAML: {exc}") from exc
    if not isinstance(data, Mapping):
        raise ConfigError(f"{source}: top level must be a mapping, got {type(data).__name__}")
    return data


def validate_config(model: type[_M], data: Mapping[str, Any], *, source: str) -> _M:
    """Validate ``data`` against ``model``.

    Raises:
        ConfigError: With one line per problem, as ``dotted.location: message``.
    """
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        lines = [
            f"  {'.'.join(str(part) for part in err['loc']) or '<root>'}: {err['msg']}"
            for err in exc.errors()
        ]
        raise ConfigError(
            f"{source}: {exc.error_count()} validation error(s)\n" + "\n".join(lines)
        ) from exc


def load_experiment_config(path: str | os.PathLike[str]) -> ExperimentConfig:
    """Read, parse and validate an experiment YAML file.

    Args:
        path: Location of the YAML file (absolute, or relative to the current
            directory; use :meth:`Settings.resolve` for project-relative paths).

    Returns:
        The validated, immutable experiment config.

    Raises:
        ConfigError: If the file is unreadable, too large, not valid YAML, not a
            mapping, has duplicate keys, or fails schema validation.
    """
    data = read_yaml_mapping(path, what="experiment config")
    return parse_experiment_config(data, source=str(Path(path)))


def parse_experiment_config(data: Mapping[str, Any], *, source: str = "<data>") -> ExperimentConfig:
    """Validate already-parsed config data.

    Args:
        data: Mapping as produced by a YAML/JSON parser.
        source: Label used in error messages.

    Returns:
        The validated experiment config.

    Raises:
        ConfigError: With one line per problem, as ``dotted.location: message``.
    """
    return validate_config(ExperimentConfig, data, source=source)
