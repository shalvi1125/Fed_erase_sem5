"""Dependencies exposing resources that the app creates at startup."""

from typing import Annotated, cast

from fastapi import Depends, Request
from redis.asyncio import Redis
from sqlalchemy import Engine

from federase.core.config import Settings

__all__ = ["EngineDep", "RedisDep", "SettingsDep", "get_app_settings", "get_engine", "get_redis"]


def get_app_settings(request: Request) -> Settings:
    """Return the settings the running app was created with."""
    return cast(Settings, request.app.state.settings)


def get_engine(request: Request) -> Engine:
    """Return the app's SQLAlchemy engine."""
    return cast(Engine, request.app.state.engine)


def get_redis(request: Request) -> Redis:
    """Return the app's async Redis client."""
    return cast(Redis, request.app.state.redis)


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
EngineDep = Annotated[Engine, Depends(get_engine)]
RedisDep = Annotated[Redis, Depends(get_redis)]
