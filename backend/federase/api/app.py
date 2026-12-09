"""FastAPI application factory."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from federase import __version__
from federase.api.middleware import RequestContextMiddleware
from federase.api.routes.health import router as health_router
from federase.core.config import Settings, get_settings
from federase.core.logging import configure_logging, get_logger
from federase.core.redis_client import create_redis_client
from federase.db.engine import create_db_engine

__all__ = ["create_app"]

_log = get_logger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the API. Database and Redis clients live for the app's lifespan.

    Args:
        settings: Explicit settings (tests); defaults to :func:`get_settings`.

    Returns:
        A configured FastAPI app. Interactive docs are disabled in production.
    """
    settings = settings if settings is not None else get_settings()
    configure_logging(settings.log_level, settings.log_format)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        engine = create_db_engine(settings)
        redis = create_redis_client(settings)
        app.state.engine = engine
        app.state.redis = redis
        _log.info("app.startup", env=settings.env, version=__version__)
        try:
            yield
        finally:
            await redis.aclose()
            engine.dispose()
            _log.info("app.shutdown")

    production = settings.env == "production"
    app = FastAPI(
        title="FedErase API",
        version=__version__,
        lifespan=lifespan,
        docs_url=None if production else "/docs",
        redoc_url=None,
        openapi_url=None if production else "/openapi.json",
    )
    app.state.settings = settings
    app.add_middleware(RequestContextMiddleware)
    app.include_router(health_router)
    return app
