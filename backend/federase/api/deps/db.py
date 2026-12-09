"""Per-request database session (sync; FastAPI runs ``def`` routes in a worker thread)."""

from collections.abc import Iterator
from typing import Annotated, cast

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from federase.db.session import SessionFactory

__all__ = ["DbDep", "get_db", "get_session_factory"]


def get_session_factory(request: Request) -> SessionFactory:
    """The app's session factory (created at startup)."""
    return cast(SessionFactory, request.app.state.sessions)


def get_db(request: Request) -> Iterator[Session]:
    """A session for one request. Routes commit explicitly; anything else rolls back."""
    with get_session_factory(request)() as session:
        yield session


DbDep = Annotated[Session, Depends(get_db)]
