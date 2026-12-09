"""SQLAlchemy engine construction from :class:`~federase.core.config.Settings`."""

import math

from sqlalchemy import URL, Engine, create_engine

from federase.core.config import Settings

__all__ = ["create_db_engine", "database_url"]


def database_url(settings: Settings) -> URL:
    """Build the psycopg 3 connection URL; the password is escaped and hidden in ``repr``."""
    return URL.create(
        "postgresql+psycopg",
        username=settings.postgres_user,
        password=settings.postgres_password.get_secret_value(),
        host=settings.postgres_host,
        port=settings.postgres_port,
        database=settings.postgres_db,
    )


def create_db_engine(settings: Settings) -> Engine:
    """Create a pooled engine. Connections are opened lazily, on first use.

    ``hide_parameters`` keeps bound SQL parameters (which may contain user data)
    out of log messages and exception text.
    """
    timeout = settings.health_timeout_seconds
    return create_engine(
        database_url(settings),
        pool_pre_ping=True,
        pool_size=5,
        max_overflow=5,
        pool_timeout=timeout,
        hide_parameters=True,
        # libpq accepts whole seconds; values below 2 are treated as 2.
        connect_args={"connect_timeout": max(2, math.ceil(timeout))},
    )
