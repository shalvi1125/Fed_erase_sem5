"""Async Redis client construction from :class:`~federase.core.config.Settings`."""

from typing import Final

from redis.asyncio import Redis
from redis.asyncio.retry import Retry
from redis.backoff import ExponentialWithJitterBackoff

from federase.core.config import Settings

__all__ = ["MAX_RETRIES", "create_redis_client"]

MAX_RETRIES: Final = 1
"""One quick retry for transient blips.

redis-py's default policy retries with ~1 s exponential backoff, and since
``AuthenticationError`` subclasses ``ConnectionError`` a wrong password took
~3.3 s to surface (measured in Phase 0), which a 2 s health check reports as a
bare timeout. This bound keeps real errors visible and fast.
"""


def create_redis_client(settings: Settings) -> Redis:
    """Create an authenticated async client. It connects lazily, on first command."""
    timeout = settings.health_timeout_seconds
    return Redis(
        host=settings.redis_host,
        port=settings.redis_port,
        db=settings.redis_db,
        password=settings.redis_password.get_secret_value(),
        socket_connect_timeout=timeout,
        socket_timeout=timeout,
        retry=Retry(ExponentialWithJitterBackoff(base=0.05, cap=0.25), retries=MAX_RETRIES),
    )
