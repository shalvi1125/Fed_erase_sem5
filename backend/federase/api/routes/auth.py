"""``/auth``: invitations, password + TOTP login, refresh rotation, logout, step-up.

Cookies: the refresh token lives in ``federase_refresh`` (httpOnly, Secure,
SameSite=Strict, Path=/auth). Cookie-authenticated mutations (refresh, logout)
need ``X-CSRF-Token`` equal to the ``federase_csrf`` cookie *and* to the HMAC of
the session family (signed double-submit), and a matching Origin if one is sent.
"""

import hmac
from typing import Final

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy.orm import Session

from federase.api.deps.auth import CurrentUser
from federase.api.deps.db import DbDep
from federase.api.deps.rate_limit import rate_limit
from federase.api.deps.state import SettingsDep
from federase.api.schemas.auth import (
    InvitationAccept,
    LoginRequest,
    LoginResponse,
    MfaCodeRequest,
    MfaSetupRequest,
    MfaSetupResponse,
    SessionResponse,
    StepUpRequest,
    StepUpResponse,
    UserOut,
)
from federase.core.config import Settings
from federase.core.logging import get_logger
from federase.core.security import utc_now
from federase.db.accounts import AccountError, accept_invitation
from federase.db.auth import (
    AuthError,
    IssuedSession,
    begin_enrollment,
    check_totp,
    confirm_enrollment,
    csrf_token_for,
    family_of,
    logout,
    mfa_token,
    password_login,
    rotate_refresh,
    start_session,
    step_up,
    user_from_token,
)
from federase.db.models import User

__all__ = ["CSRF_COOKIE", "CSRF_HEADER", "REFRESH_COOKIE", "router", "user_out"]

REFRESH_COOKIE: Final = "federase_refresh"
CSRF_COOKIE: Final = "federase_csrf"
CSRF_HEADER: Final = "X-CSRF-Token"
_FAILED: Final = "authentication failed"

router = APIRouter(prefix="/auth", tags=["auth"])
_log = get_logger(__name__)


def user_out(user: User) -> UserOut:
    """Public view of an account."""
    return UserOut(
        id=user.id,
        email=user.email,
        role=user.role,
        hospital_id=user.hospital_id,
        mfa_enabled=user.mfa_enabled,
    )


def _deny(db: Session, exc: AuthError, detail: str = _FAILED, code: int = 401) -> HTTPException:
    """Commit the failure's audit entry (and revocations), then refuse without details."""
    db.commit()
    _log.info("auth.denied", reason=exc.reason)
    return HTTPException(code, detail)


def _session(response: Response, issued: IssuedSession) -> SessionResponse:
    max_age = max(int((issued.refresh_expires_at - utc_now()).total_seconds()), 0)
    response.set_cookie(
        REFRESH_COOKIE,
        issued.refresh_token,
        max_age=max_age,
        path="/auth",
        secure=True,
        httponly=True,
        samesite="strict",
    )
    response.set_cookie(
        CSRF_COOKIE,
        issued.csrf_token,
        max_age=max_age,
        path="/",
        secure=True,
        httponly=False,
        samesite="strict",
    )
    return SessionResponse(
        access_token=issued.access_token,
        expires_in=issued.access_expires_in,
        csrf_token=issued.csrf_token,
        user=user_out(issued.user),
    )


def _check_csrf(request: Request, settings: Settings, db: Session, token: str) -> None:
    origin = request.headers.get("origin")
    if origin is not None and origin != settings.frontend_origin:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "cross-origin request refused")
    family = family_of(db, token)
    if family is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, _FAILED)
    header = request.headers.get(CSRF_HEADER, "")
    cookie = request.cookies.get(CSRF_COOKIE, "")
    expected = csrf_token_for(settings, family)
    if not (
        header and hmac.compare_digest(header, cookie) and hmac.compare_digest(header, expected)
    ):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "CSRF check failed")


@router.post(
    "/invitations/accept",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit("invitation"))],
)
def accept_invitation_link(body: InvitationAccept, db: DbDep) -> UserOut:
    """Redeem a one-time invitation by choosing a password. MFA enrolment follows at login."""
    try:
        user = accept_invitation(db, token=body.token, password=body.password)
    except AccountError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    db.commit()
    return user_out(user)


@router.post("/login", dependencies=[Depends(rate_limit("login", per_body_field="email"))])
def login(
    body: LoginRequest, response: Response, db: DbDep, settings: SettingsDep
) -> LoginResponse:
    """Password step. Admin roles continue with TOTP (or enrol first)."""
    try:
        outcome = password_login(db, body.email, body.password)
    except AuthError as exc:
        raise _deny(db, exc, "invalid email or password") from exc
    if outcome.next_step == "session":
        issued = start_session(db, settings, outcome.user, method="password")
        db.commit()
        return LoginResponse(status="authenticated", session=_session(response, issued))
    db.commit()  # a password rehash, if any
    if outcome.next_step == "mfa":
        return LoginResponse(
            status="mfa_required", mfa_token=mfa_token(settings, outcome.user, "mfa")
        )
    return LoginResponse(
        status="mfa_enrollment_required", mfa_token=mfa_token(settings, outcome.user, "mfa_enroll")
    )


@router.post("/mfa/setup", dependencies=[Depends(rate_limit("mfa", per_body_field="mfa_token"))])
def mfa_setup(body: MfaSetupRequest, db: DbDep, settings: SettingsDep) -> MfaSetupResponse:
    """Create a TOTP secret for a user who must enrol. It is shown only here."""
    try:
        user = user_from_token(db, settings, body.mfa_token, "mfa_enroll")
        secret, uri = begin_enrollment(db, settings, user)
    except AuthError as exc:
        raise _deny(db, exc) from exc
    db.commit()
    return MfaSetupResponse(secret=secret, otpauth_uri=uri)


@router.post("/mfa/confirm", dependencies=[Depends(rate_limit("mfa", per_body_field="mfa_token"))])
def mfa_confirm(
    body: MfaCodeRequest, response: Response, db: DbDep, settings: SettingsDep
) -> SessionResponse:
    """Confirm enrolment with a first code; signs the user in."""
    try:
        user = user_from_token(db, settings, body.mfa_token, "mfa_enroll")
        confirm_enrollment(db, settings, user, body.code)
    except AuthError as exc:
        raise _deny(db, exc) from exc
    issued = start_session(db, settings, user, method="password+totp_enrollment")
    db.commit()
    return _session(response, issued)


@router.post("/mfa/verify", dependencies=[Depends(rate_limit("mfa", per_body_field="mfa_token"))])
def mfa_verify(
    body: MfaCodeRequest, response: Response, db: DbDep, settings: SettingsDep
) -> SessionResponse:
    """Second factor: a TOTP code not used before. Signs the user in."""
    try:
        user = user_from_token(db, settings, body.mfa_token, "mfa")
        check_totp(db, settings, user, body.code, purpose="login")
    except AuthError as exc:
        raise _deny(db, exc) from exc
    issued = start_session(db, settings, user, method="password+totp")
    db.commit()
    return _session(response, issued)


@router.post("/refresh", dependencies=[Depends(rate_limit("refresh", kind="session"))])
def refresh_session(
    request: Request, response: Response, db: DbDep, settings: SettingsDep
) -> SessionResponse:
    """Rotate the refresh cookie and return a new access token (CSRF-checked)."""
    token = request.cookies.get(REFRESH_COOKIE)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, _FAILED)
    _check_csrf(request, settings, db, token)
    try:
        issued = rotate_refresh(db, settings, token)
    except AuthError as exc:
        raise _deny(db, exc) from exc
    db.commit()
    return _session(response, issued)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout_session(request: Request, db: DbDep, settings: SettingsDep) -> Response:
    """End the session family of the refresh cookie (its access tokens stop working)."""
    token = request.cookies.get(REFRESH_COOKIE)
    if token:
        _check_csrf(request, settings, db, token)
        logout(db, token)
        db.commit()
    response = Response(status_code=status.HTTP_204_NO_CONTENT)
    response.delete_cookie(
        REFRESH_COOKIE, path="/auth", secure=True, httponly=True, samesite="strict"
    )
    response.delete_cookie(CSRF_COOKIE, path="/", secure=True, samesite="strict")
    return response


@router.post("/step-up", dependencies=[Depends(rate_limit("step_up"))])
def step_up_session(
    body: StepUpRequest, principal: CurrentUser, db: DbDep, settings: SettingsDep
) -> StepUpResponse:
    """Password + fresh TOTP code -> a short-lived token for sensitive actions."""
    user = db.get(User, principal.user_id)
    if user is None:  # unreachable: get_principal loaded it
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, _FAILED)
    try:
        token = step_up(db, settings, user, body.password, body.code)
    except AuthError as exc:
        raise _deny(db, exc, "step-up failed", status.HTTP_403_FORBIDDEN) from exc
    db.commit()
    return StepUpResponse(step_up_token=token, expires_in=settings.step_up_minutes * 60)


@router.get("/me")
def current_user(principal: CurrentUser, db: DbDep) -> UserOut:
    """The signed-in account."""
    user = db.get(User, principal.user_id)
    if user is None:  # unreachable: get_principal loaded it
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, _FAILED)
    return user_out(user)
