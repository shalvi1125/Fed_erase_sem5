"""Response schema for ``GET /health``."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

__all__ = ["ComponentHealth", "HealthChecks", "HealthResponse"]


class ComponentHealth(BaseModel):
    """Result of probing one dependency."""

    model_config = ConfigDict(frozen=True)

    status: Literal["ok", "error"]
    latency_ms: float = Field(ge=0, description="Wall-clock time of the probe.")
    error: str | None = Field(
        default=None,
        description="Error class name or 'timeout'. Details are logged server-side only.",
    )


class HealthChecks(BaseModel):
    """Per-dependency results."""

    model_config = ConfigDict(frozen=True)

    database: ComponentHealth
    redis: ComponentHealth


class HealthResponse(BaseModel):
    """Overall health. ``ok`` only when every dependency answered."""

    model_config = ConfigDict(frozen=True)

    status: Literal["ok", "unavailable"]
    version: str
    checks: HealthChecks
