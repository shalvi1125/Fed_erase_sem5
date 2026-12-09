"""Who is calling: bearer access tokens, roles, tenant scope and step-up.

Tenant scope: ``Principal.tenant`` is the caller's hospital, or ``None`` for
platform-wide roles (platform admins, and auditors without a hospital). Every
route that touches tenant data filters by it; a row of another tenant is
reported as 404 so its existence is not revealed.
"""

import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Final

from fastapi import Depends, HTTPException, Request, status

from federase.api.deps.db import DbDep
from federase.api.deps.state import SettingsDep
from federase.core.security import InvalidTokenError, decode_token
from federase.db.auth import session_active
from federase.db.models import User

__all__ = [
    "STEP_UP_HEADER",
    "CurrentUser",
    "PlatformAdmin",
    "Principal",
    "StepUp",
    "get_principal",
    "not_found",
    "require_roles",
    "require_step_up",
]

STEP_UP_HEADER: Final = "X-Step-Up-Token"


@dataclass(frozen=True)
class Principal:
    """The authenticated caller."""

    user_id: uuid.UUID
    email: str
    role: str
    hospital_id: uuid.UUID | None
    session_id: uuid.UUID

    @property
    def tenant(self) -> uuid.UUID | None:
        """The only hospital this caller may see, or None for platform-wide access."""
        return self.hospital_id

    def can_access(self, hospital_id: uuid.UUID | None) -> bool:
        """Whether rows of ``hospital_id`` (None = platform-wide rows) are visible."""
        return self.tenant is None or hospital_id is None or hospital_id == self.tenant

    def owns(self, hospital_id: uuid.UUID | None) -> bool:
        """Whether rows of ``hospital_id`` are visible *and* tenant-specific to the caller."""
        return self.tenant is None or hospital_id == self.tenant


def _unauthorized(detail: str = "not authenticated") -> HTTPException:
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED, detail, headers={"WWW-Authenticate": "Bearer"}
    )


def not_found(what: str = "resource") -> HTTPException:
    """The single answer for both 'missing' and 'belongs to another tenant'."""
    return HTTPException(status.HTTP_404_NOT_FOUND, f"{what} not found")


def get_principal(request: Request, settings: SettingsDep, db: DbDep) -> Principal:
    """Validate the bearer access token and that its user and session are still live."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise _unauthorized()
    try:
        claims = decode_token(settings, token.strip(), kind="access")
        user_id = uuid.UUID(claims.subject)
        session_id = uuid.UUID(str(claims.extra.get("sid")))
    except (InvalidTokenError, ValueError) as exc:
        raise _unauthorized("invalid or expired token") from exc
    user = db.get(User, user_id)
    if user is None or not user.is_active or not session_active(db, session_id):
        raise _unauthorized("session ended")
    return Principal(user.id, user.email, user.role, user.hospital_id, session_id)


CurrentUser = Annotated[Principal, Depends(get_principal)]


def require_roles(*roles: str) -> Callable[[Principal], Principal]:
    """Dependency allowing only ``roles``."""

    def dependency(principal: CurrentUser) -> Principal:
        if principal.role not in roles:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "insufficient role")
        return principal

    return dependency


PlatformAdmin = Annotated[Principal, Depends(require_roles("platform_admin"))]


def require_step_up(request: Request, settings: SettingsDep, principal: CurrentUser) -> Principal:
    """Require a valid step-up token (password + fresh TOTP, minutes old) for this user."""
    token = request.headers.get(STEP_UP_HEADER, "")
    try:
        claims = decode_token(settings, token, kind="step_up") if token else None
    except InvalidTokenError:
        claims = None
    if claims is None or claims.subject != str(principal.user_id):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            "step-up authentication required",
            headers={"X-Step-Up-Required": "true"},
        )
    return principal


StepUp = Annotated[Principal, Depends(require_step_up)]
