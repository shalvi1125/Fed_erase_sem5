"""FastAPI application factory."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any, Final

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.routing import APIRoute

from federase import __version__
from federase.api.middleware import RequestContextMiddleware, SecurityHeadersMiddleware
from federase.api.routes.admin import admin_router, public_router
from federase.api.routes.audit import router as audit_router
from federase.api.routes.auth import router as auth_router
from federase.api.routes.datasets import router as datasets_router
from federase.api.routes.deletions import router as deletions_router
from federase.api.routes.health import router as health_router
from federase.api.routes.jobs import router as jobs_router
from federase.api.routes.registry import hospitals_router, models_router
from federase.api.routes.unlearning import router as unlearning_router
from federase.core.config import Settings, get_settings
from federase.core.logging import configure_logging, get_logger
from federase.core.redis_client import create_redis_client
from federase.db.engine import create_db_engine
from federase.db.session import make_session_factory
from federase.jobs.runner import JobRunner

__all__ = ["OPENAPI_TAGS", "create_app"]

_log = get_logger(__name__)

OPENAPI_TAGS: Final[list[dict[str, Any]]] = [
    {"name": "health", "description": "Liveness with real PostgreSQL and Redis checks."},
    {"name": "public", "description": "Unauthenticated, rate-limited endpoints."},
    {"name": "auth", "description": "Invitations, password + TOTP login, sessions, step-up."},
    {"name": "admin", "description": "Platform administration (platform admins)."},
    {"name": "hospitals", "description": "Tenants and their recorded contributions."},
    {"name": "models", "description": "Versions of the global model."},
    {"name": "datasets", "description": "Public dataset metadata and test-split examples."},
    {"name": "jobs", "description": "Training/unlearning jobs and their event streams."},
    {"name": "unlearning", "description": "Unlearning Theater snapshot and the HTML report."},
    {"name": "deletions", "description": "Four-eyes deletion requests."},
    {"name": "audit", "description": "Hash-chained, append-only audit log."},
]
_DESCRIPTION: Final = (
    "Federated training and approximate unlearning over simulated hospitals (partitions "
    "of the public, de-identified MedMNIST dataset). Unlearning is measured, not proven."
)


def _operation_id(route: APIRoute) -> str:
    """Stable operation ids: the route function's name."""
    return route.name


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the API. Database, Redis and the job runner live for the app's lifespan.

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
        app.state.sessions = make_session_factory(engine)
        runner = JobRunner(settings, app.state.sessions) if settings.job_runner_enabled else None
        if runner is not None:
            runner.start()
        _log.info("app.startup", env=settings.env, version=__version__, jobs=runner is not None)
        try:
            yield
        finally:
            if runner is not None:
                runner.stop()
            await redis.aclose()
            engine.dispose()
            _log.info("app.shutdown")

    production = settings.env == "production"
    app = FastAPI(
        title="FedErase API",
        version=__version__,
        description=_DESCRIPTION,
        lifespan=lifespan,
        openapi_tags=OPENAPI_TAGS,
        generate_unique_id_function=_operation_id,
        docs_url=None if production else "/docs",
        redoc_url=None,
        openapi_url=None if production else "/openapi.json",
    )
    app.state.settings = settings
    # Order: the last added runs first. CORS answers preflights before anything else.
    app.add_middleware(SecurityHeadersMiddleware)
    app.add_middleware(RequestContextMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=[settings.frontend_origin],
        allow_credentials=True,
        allow_methods=["GET", "POST"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "Last-Event-ID",
            "X-CSRF-Token",
            "X-Request-ID",
            "X-Step-Up-Token",
        ],
        expose_headers=["Retry-After", "X-Request-ID", "X-Step-Up-Required"],
        max_age=600,
    )
    for router in (
        health_router,
        public_router,
        auth_router,
        admin_router,
        hospitals_router,
        models_router,
        jobs_router,
        datasets_router,
        unlearning_router,
        deletions_router,
        audit_router,
    ):
        app.include_router(router)
    return app
