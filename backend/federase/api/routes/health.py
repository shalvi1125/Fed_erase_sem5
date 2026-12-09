"""``GET /health``: live connectivity checks against PostgreSQL and Redis."""

import asyncio
import time
from collections.abc import Awaitable

from fastapi import APIRouter, Response, status
from redis.asyncio import Redis
from sqlalchemy import Engine, text

from federase import __version__
from federase.api.deps.state import EngineDep, RedisDep, SettingsDep
from federase.api.schemas.health import ComponentHealth, HealthChecks, HealthResponse
from federase.core.logging import get_logger

__all__ = ["check_database", "check_redis", "router"]

router = APIRouter(tags=["health"])
_log = get_logger(__name__)


@router.get(
    "/health",
    response_model=HealthResponse,
    responses={503: {"model": HealthResponse, "description": "A dependency is unreachable."}},
)
async def health(
    response: Response, settings: SettingsDep, engine: EngineDep, redis: RedisDep
) -> HealthResponse:
    """Probe PostgreSQL and Redis concurrently; 200 if both answer, else 503."""
    timeout = settings.health_timeout_seconds
    database, redis_health = await asyncio.gather(
        check_database(engine, timeout), check_redis(redis, timeout)
    )
    healthy = database.status == "ok" and redis_health.status == "ok"
    if not healthy:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
    return HealthResponse(
        status="ok" if healthy else "unavailable",
        version=__version__,
        checks=HealthChecks(database=database, redis=redis_health),
    )


def _select_one(engine: Engine) -> None:
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))


async def check_database(engine: Engine, timeout: float) -> ComponentHealth:
    """Run ``SELECT 1`` on a pooled connection in a worker thread, bounded by ``timeout``."""
    return await _probe(
        "database", asyncio.wait_for(asyncio.to_thread(_select_one, engine), timeout)
    )


async def check_redis(client: Redis, timeout: float) -> ComponentHealth:
    """Send ``PING`` (authenticated), bounded by ``timeout``."""
    return await _probe("redis", asyncio.wait_for(client.ping(), timeout))


async def _probe(component: str, probe: Awaitable[object]) -> ComponentHealth:
    started = time.perf_counter()
    try:
        await probe
    except Exception as exc:  # any failure means unhealthy; details stay server-side
        latency = _elapsed_ms(started)
        error = "timeout" if isinstance(exc, TimeoutError) else type(exc).__name__
        _log.warning(
            "health.check_failed",
            component=component,
            error_type=error,
            error=str(exc),
            latency_ms=latency,
        )
        return ComponentHealth(status="error", latency_ms=latency, error=error)
    return ComponentHealth(status="ok", latency_ms=_elapsed_ms(started))


def _elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 2)
