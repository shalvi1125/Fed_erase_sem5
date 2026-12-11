"""Fixed-window rate limiting in Redis, per client IP and optionally per account.

Keys are ``rl:<bucket>:ip:<ip>`` and ``rl:<bucket>:id:<sha256 of a body field>``
(e.g. the login email), so no personal data is stored in Redis. If Redis is
unreachable the limited endpoints fail closed with 503.

Behind a reverse proxy, run uvicorn with ``--proxy-headers --forwarded-allow-ips``
so the client IP is the caller's, not the proxy's.
"""

import hashlib
import json
from collections.abc import Awaitable, Callable
from typing import Literal

from fastapi import HTTPException, Request, status
from redis.exceptions import RedisError

from federase.api.deps.state import RedisDep, SettingsDep
from federase.core.logging import get_logger

__all__ = ["rate_limit"]

_log = get_logger(__name__)


async def _body_field(request: Request, field: str) -> str | None:
    try:
        value = json.loads(await request.body()).get(field)
    except (ValueError, AttributeError):
        return None
    return value.strip().lower() if isinstance(value, str) and value.strip() else None


LimitKind = Literal["auth", "public", "session"]


def rate_limit(
    bucket: str, *, kind: LimitKind = "auth", per_body_field: str | None = None
) -> Callable[..., Awaitable[None]]:
    """Dependency limiting ``bucket`` per window.

    ``auth`` (attempts: login, MFA, step-up, invitations) is strict; ``session`` is
    the silent refresh that every page load makes, so it allows normal browsing;
    ``public`` is the unauthenticated form.
    """

    async def dependency(request: Request, settings: SettingsDep, redis: RedisDep) -> None:
        limit = {
            "auth": settings.auth_rate_limit,
            "public": settings.public_rate_limit,
            "session": settings.session_rate_limit,
        }[kind]
        window = settings.auth_rate_window_seconds
        client = request.client.host if request.client else "unknown"
        keys = [f"rl:{bucket}:ip:{client}"]
        if per_body_field is not None:
            value = await _body_field(request, per_body_field)
            if value is not None:
                keys.append(f"rl:{bucket}:id:{hashlib.sha256(value.encode()).hexdigest()}")
        try:
            for key in keys:
                async with redis.pipeline(transaction=True) as pipe:
                    pipe.incr(key)
                    pipe.expire(key, window, nx=True)
                    pipe.ttl(key)
                    count, _, ttl = await pipe.execute()
                if count > limit:
                    _log.warning("rate_limit.exceeded", bucket=bucket, scope=key.split(":")[2])
                    raise HTTPException(
                        status.HTTP_429_TOO_MANY_REQUESTS,
                        "too many requests",
                        headers={"Retry-After": str(max(int(ttl), 1))},
                    )
        except RedisError as exc:
            _log.error("rate_limit.unavailable", bucket=bucket, error=type(exc).__name__)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "rate limiter unavailable"
            ) from exc

    return dependency
