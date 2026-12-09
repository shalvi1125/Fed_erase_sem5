"""Request/response bodies of the auth and invitation endpoints."""

import uuid
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints

from federase.api.schemas.common import StrictBody

__all__ = [
    "Code",
    "InvitationAccept",
    "LoginRequest",
    "LoginResponse",
    "MfaCodeRequest",
    "MfaSetupRequest",
    "MfaSetupResponse",
    "SessionResponse",
    "StepUpRequest",
    "StepUpResponse",
    "UserOut",
]

Code = Annotated[str, StringConstraints(pattern=r"^\d{6}$")]
Password = Annotated[str, StringConstraints(min_length=1, max_length=256)]
Token = Annotated[str, StringConstraints(min_length=16, max_length=2048)]


class LoginRequest(StrictBody):
    """Email and password."""

    email: Annotated[str, StringConstraints(min_length=3, max_length=320)]
    password: Password


class MfaSetupRequest(StrictBody):
    """The enrolment token from login."""

    mfa_token: Token


class MfaCodeRequest(StrictBody):
    """An MFA token from login plus a 6-digit TOTP code."""

    mfa_token: Token
    code: Code


class StepUpRequest(StrictBody):
    """Password and a fresh TOTP code."""

    password: Password
    code: Code


class InvitationAccept(StrictBody):
    """The one-time invitation token and the new account's password."""

    token: Token
    password: Password


class UserOut(BaseModel):
    """The caller's account."""

    id: uuid.UUID
    email: str
    role: str
    hospital_id: uuid.UUID | None
    mfa_enabled: bool


class SessionResponse(BaseModel):
    """A bearer access token; the refresh token is in an httpOnly cookie."""

    access_token: str
    token_type: Literal["bearer"] = "bearer"  # noqa: S105 - the OAuth2 scheme name
    expires_in: int = Field(description="Access token lifetime in seconds.")
    csrf_token: str = Field(description="Send as X-CSRF-Token on /auth/refresh and /auth/logout.")
    user: UserOut


class LoginResponse(BaseModel):
    """Next step after the password: TOTP, MFA enrolment, or a session (no MFA role)."""

    status: Literal["mfa_required", "mfa_enrollment_required", "authenticated"]
    mfa_token: str | None = None
    session: SessionResponse | None = None


class MfaSetupResponse(BaseModel):
    """The new TOTP secret, shown once, for an authenticator app."""

    secret: str
    otpauth_uri: str


class StepUpResponse(BaseModel):
    """Elevated token for sensitive actions; send it as X-Step-Up-Token."""

    step_up_token: str
    expires_in: int
