"""Authentication state: password login, TOTP MFA, rotating refresh tokens, step-up.

Failures raise :class:`AuthError` *after* writing their audit entry (and, for a
reused refresh token, revoking the whole token family) to the session. Callers
must commit before turning the error into a response, so those writes persist.

Sessions: a login creates a refresh-token *family*. Each refresh rotates the
token (the old one is revoked and points at its successor); presenting an
already-rotated token is treated as theft and revokes the family. The family
keeps the expiry of its first token, so a session lasts at most
``refresh_token_days`` before a full login (with MFA). Access tokens carry the
family id and are rejected as soon as the family is revoked (logout, reuse).
"""

import hashlib
import hmac
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from sqlalchemy import exists, select, update
from sqlalchemy.orm import Session

from federase.core.config import Settings
from federase.core.security import (
    InvalidTokenError,
    TokenType,
    decode_token,
    decrypt_secret,
    encrypt_secret,
    hash_password,
    issue_token,
    new_opaque_token,
    new_totp_secret,
    password_needs_rehash,
    token_digest,
    totp_uri,
    utc_now,
    verify_password,
    verify_totp,
)
from federase.db.accounts import MFA_REQUIRED_ROLES, AccountError, normalize_email
from federase.db.audit import append_audit
from federase.db.models import MfaSecret, RefreshToken, User

__all__ = [
    "MFA_TOKEN_MINUTES",
    "AuthError",
    "IssuedSession",
    "LoginOutcome",
    "begin_enrollment",
    "check_totp",
    "confirm_enrollment",
    "csrf_token_for",
    "family_of",
    "logout",
    "mfa_token",
    "password_login",
    "rotate_refresh",
    "session_active",
    "start_session",
    "step_up",
    "user_from_token",
]

MFA_TOKEN_MINUTES = 5


class AuthError(Exception):
    """Authentication failed. ``reason`` goes to the audit log, never to the client."""

    def __init__(self, reason: str) -> None:
        """Record the internal reason."""
        super().__init__(reason)
        self.reason = reason


def _audit(session: Session, action: str, user: User | None, **payload: object) -> None:
    append_audit(
        session,
        action,
        actor_id=None if user is None else user.id,
        actor_role=None if user is None else user.role,
        tenant_id=None if user is None else user.hospital_id,
        target_type="user" if user is not None else None,
        target_id=None if user is None else user.id,
        payload=dict(payload),
    )


# --------------------------------------------------------------------- login


@dataclass(frozen=True)
class LoginOutcome:
    """A verified password and what the user must do next."""

    user: User
    next_step: Literal["mfa", "mfa_enroll", "session"]


def password_login(session: Session, email: str, password: str) -> LoginOutcome:
    """Verify email + password (constant work whether or not the account exists)."""
    try:
        address: str | None = normalize_email(email)
    except AccountError:
        address = None
    user = None if address is None else session.scalar(select(User).where(User.email == address))
    valid = verify_password(None if user is None else user.password_hash, password)
    if user is None or not valid or not user.is_active:
        reason = "unknown_account" if user is None else "bad_password_or_inactive"
        _audit(session, "auth.login_failed", user, reason=reason)
        raise AuthError(reason)
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(password)
    if user.mfa_enabled:
        return LoginOutcome(user, "mfa")
    if user.role in MFA_REQUIRED_ROLES:
        return LoginOutcome(user, "mfa_enroll")
    return LoginOutcome(user, "session")


def mfa_token(settings: Settings, user: User, kind: Literal["mfa", "mfa_enroll"]) -> str:
    """Short-lived token proving the password step for ``user``."""
    return issue_token(
        settings, subject=str(user.id), kind=kind, lifetime=timedelta(minutes=MFA_TOKEN_MINUTES)
    )


def user_from_token(session: Session, settings: Settings, token: str, kind: TokenType) -> User:
    """The active user a valid token of ``kind`` was issued to."""
    try:
        claims = decode_token(settings, token, kind=kind)
        user_id = uuid.UUID(claims.subject)
    except (InvalidTokenError, ValueError) as exc:
        raise AuthError(f"invalid_{kind}_token") from exc
    user = session.get(User, user_id)
    if user is None or not user.is_active:
        raise AuthError("inactive_account")
    return user


# ----------------------------------------------------------------------- MFA


def begin_enrollment(session: Session, settings: Settings, user: User) -> tuple[str, str]:
    """Create (or replace an unconfirmed) TOTP secret; returns it and its otpauth URI."""
    row = session.get(MfaSecret, user.id, with_for_update=True)
    if row is not None and row.confirmed_at is not None:
        raise AuthError("mfa_already_enrolled")
    secret = new_totp_secret()
    if row is None:
        session.add(MfaSecret(user_id=user.id, secret_encrypted=encrypt_secret(settings, secret)))
    else:
        row.secret_encrypted = encrypt_secret(settings, secret)
        row.last_used_step = None
    _audit(session, "auth.mfa_enrollment_started", user)
    return secret, totp_uri(secret, user.email)


def confirm_enrollment(session: Session, settings: Settings, user: User, code: str) -> None:
    """Confirm the pending secret with a valid code; MFA is then required at login."""
    row = session.get(MfaSecret, user.id, with_for_update=True)
    if row is None or row.confirmed_at is not None:
        raise AuthError("no_pending_enrollment")
    step = verify_totp(
        decrypt_secret(settings, row.secret_encrypted), code, last_used_step=row.last_used_step
    )
    if step is None:
        _audit(session, "auth.mfa_failed", user, purpose="enrollment")
        raise AuthError("bad_totp")
    row.confirmed_at = utc_now()
    row.last_used_step = step
    user.mfa_enabled = True
    _audit(session, "auth.mfa_enrolled", user)


def check_totp(
    session: Session, settings: Settings, user: User, code: str, *, purpose: str
) -> None:
    """Accept a fresh code (never one at or before the last accepted time step)."""
    row = session.get(MfaSecret, user.id, with_for_update=True)
    if row is None or row.confirmed_at is None or not user.mfa_enabled:
        _audit(session, "auth.mfa_failed", user, purpose=purpose, reason="not_enrolled")
        raise AuthError("mfa_not_enrolled")
    step = verify_totp(
        decrypt_secret(settings, row.secret_encrypted), code, last_used_step=row.last_used_step
    )
    if step is None:
        _audit(session, "auth.mfa_failed", user, purpose=purpose, reason="bad_or_reused_code")
        raise AuthError("bad_totp")
    row.last_used_step = step


def step_up(session: Session, settings: Settings, user: User, password: str, code: str) -> str:
    """Re-verify password and a fresh TOTP code; returns a short-lived elevated token."""
    if not verify_password(user.password_hash, password):
        _audit(session, "auth.step_up_failed", user, reason="bad_password")
        raise AuthError("bad_password")
    check_totp(session, settings, user, code, purpose="step_up")
    _audit(session, "auth.step_up_granted", user, minutes=settings.step_up_minutes)
    return issue_token(
        settings,
        subject=str(user.id),
        kind="step_up",
        lifetime=timedelta(minutes=settings.step_up_minutes),
    )


# ------------------------------------------------------------------ sessions


@dataclass(frozen=True)
class IssuedSession:
    """Tokens of a new or refreshed session (the refresh token goes in a cookie)."""

    user: User
    access_token: str
    access_expires_in: int
    refresh_token: str
    refresh_expires_at: datetime
    csrf_token: str


def csrf_token_for(settings: Settings, family_id: uuid.UUID) -> str:
    """CSRF token bound to a session family (signed double-submit)."""
    key = settings.jwt_secret.get_secret_value().encode("utf-8")
    return hmac.new(key, f"csrf:{family_id}".encode("ascii"), hashlib.sha256).hexdigest()


def _issue(
    session: Session, settings: Settings, user: User, family_id: uuid.UUID, expires_at: datetime
) -> tuple[RefreshToken, IssuedSession]:
    token = new_opaque_token()
    row = RefreshToken(
        user_id=user.id, family_id=family_id, token_hash=token_digest(token), expires_at=expires_at
    )
    session.add(row)
    session.flush()
    access = issue_token(
        settings,
        subject=str(user.id),
        kind="access",
        lifetime=timedelta(minutes=settings.access_token_minutes),
        extra={"sid": str(family_id), "role": user.role},
    )
    return row, IssuedSession(
        user=user,
        access_token=access,
        access_expires_in=settings.access_token_minutes * 60,
        refresh_token=token,
        refresh_expires_at=expires_at,
        csrf_token=csrf_token_for(settings, family_id),
    )


def start_session(
    session: Session, settings: Settings, user: User, *, method: str
) -> IssuedSession:
    """Open a new session family after a complete login."""
    now = utc_now()
    _, issued = _issue(
        session, settings, user, uuid.uuid4(), now + timedelta(days=settings.refresh_token_days)
    )
    user.last_login_at = now
    _audit(session, "auth.login_succeeded", user, method=method)
    return issued


def _revoke_family(session: Session, family_id: uuid.UUID) -> None:
    session.execute(
        update(RefreshToken)
        .where(RefreshToken.family_id == family_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=utc_now())
    )


def rotate_refresh(session: Session, settings: Settings, token: str) -> IssuedSession:
    """Exchange a refresh token for a new one (same family) and a new access token."""
    row = session.scalar(
        select(RefreshToken).where(RefreshToken.token_hash == token_digest(token)).with_for_update()
    )
    if row is None:
        raise AuthError("unknown_refresh_token")
    user = session.get(User, row.user_id)
    if user is None:  # unreachable: foreign key
        raise AuthError("unknown_refresh_token")
    if row.revoked_at is not None:
        _revoke_family(session, row.family_id)
        _audit(session, "auth.refresh_reuse_detected", user, family_id=str(row.family_id))
        raise AuthError("refresh_token_reused")
    if row.expires_at <= utc_now() or not user.is_active:
        raise AuthError("refresh_token_expired")
    new_row, issued = _issue(session, settings, user, row.family_id, row.expires_at)
    row.revoked_at = utc_now()
    row.replaced_by = new_row.id
    _audit(session, "auth.refresh_rotated", user, family_id=str(row.family_id))
    return issued


def logout(session: Session, token: str) -> uuid.UUID | None:
    """Revoke the session family of ``token``; returns the family id (None if unknown)."""
    row = session.scalar(select(RefreshToken).where(RefreshToken.token_hash == token_digest(token)))
    if row is None:
        return None
    _revoke_family(session, row.family_id)
    _audit(session, "auth.logout", session.get(User, row.user_id), family_id=str(row.family_id))
    return row.family_id


def session_active(session: Session, family_id: uuid.UUID) -> bool:
    """Whether the family still has an unrevoked, unexpired refresh token."""
    alive = exists().where(
        RefreshToken.family_id == family_id,
        RefreshToken.revoked_at.is_(None),
        RefreshToken.expires_at > utc_now(),
    )
    return bool(session.scalar(select(alive)))


def family_of(session: Session, token: str) -> uuid.UUID | None:
    """Session family of a refresh token (for CSRF checks before rotation)."""
    return session.scalar(
        select(RefreshToken.family_id).where(RefreshToken.token_hash == token_digest(token))
    )
