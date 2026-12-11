"""Hospitals, users and invitations (shared by the API, the CLI and bootstrap_demo).

There is no public sign-up: platform admins come from the CLI, everyone else
from a one-time, expiring invitation whose token is shown once and stored only
as a SHA-256 digest. Every change is audited in the same transaction.
"""

import re
import uuid
from datetime import timedelta
from typing import Final

from sqlalchemy import select
from sqlalchemy.orm import Session

from federase.core.config import Settings
from federase.core.security import (
    hash_password,
    new_opaque_token,
    token_digest,
    utc_now,
    validate_new_password,
)
from federase.db.audit import append_audit
from federase.db.models import ROLES, Hospital, Invitation, User

__all__ = [
    "MFA_REQUIRED_ROLES",
    "AccountError",
    "accept_invitation",
    "create_hospital",
    "create_invitation",
    "create_user",
    "normalize_email",
]

MFA_REQUIRED_ROLES: Final = frozenset({"platform_admin", "hospital_admin"})
_EMAIL: Final = re.compile(r"^[^@\s]{1,64}@[^@\s]+\.[^@\s]{2,}$")
_SLUG: Final = re.compile(r"^[a-z0-9_]{2,64}$")


class AccountError(ValueError):
    """A request that conflicts with the rules (message is safe to show)."""


def normalize_email(email: str) -> str:
    """Trimmed, lower-cased email; raises :class:`AccountError` if it is not plausible."""
    value = email.strip().lower()
    if len(value) > 320 or not _EMAIL.fullmatch(value):
        raise AccountError("invalid email address")
    return value


def create_hospital(
    session: Session, *, slug: str, name: str, actor: User | None = None
) -> Hospital:
    """Create a tenant. ``slug`` must equal the federation client id (e.g. ``hospital_a``)."""
    if not _SLUG.fullmatch(slug):
        raise AccountError("slug must be 2-64 characters of a-z, 0-9 and _")
    if not 1 <= len(name.strip()) <= 200:
        raise AccountError("name must be 1-200 characters")
    if session.scalar(select(Hospital.id).where(Hospital.slug == slug)) is not None:
        raise AccountError(f"hospital {slug!r} already exists")
    hospital = Hospital(slug=slug, name=name.strip())
    session.add(hospital)
    session.flush()
    append_audit(
        session,
        "hospital.created",
        actor_id=None if actor is None else actor.id,
        actor_role=None if actor is None else actor.role,
        tenant_id=hospital.id,
        target_type="hospital",
        target_id=hospital.id,
        payload={"slug": slug},
    )
    return hospital


def _check_role(role: str, hospital_id: uuid.UUID | None) -> None:
    if role not in ROLES:
        raise AccountError(f"role must be one of {', '.join(ROLES)}")
    if role == "hospital_admin" and hospital_id is None:
        raise AccountError("a hospital_admin needs a hospital")
    if role == "platform_admin" and hospital_id is not None:
        raise AccountError("a platform_admin cannot belong to a hospital")


def create_user(
    session: Session,
    *,
    email: str,
    password: str,
    role: str,
    hospital_id: uuid.UUID | None,
    actor: User | None = None,
    via: str,
) -> User:
    """Create an account (CLI or invitation acceptance; never self-service)."""
    address = normalize_email(email)
    _check_role(role, hospital_id)
    try:
        validate_new_password(password, address)
    except ValueError as exc:
        raise AccountError(str(exc)) from exc
    if session.scalar(select(User.id).where(User.email == address)) is not None:
        raise AccountError("an account with this email already exists")
    if hospital_id is not None and session.get(Hospital, hospital_id) is None:
        raise AccountError("unknown hospital")
    user = User(
        email=address,
        password_hash=hash_password(password),
        role=role,
        hospital_id=hospital_id,
        is_active=True,
        mfa_enabled=False,
    )
    session.add(user)
    session.flush()
    append_audit(
        session,
        "user.created",
        actor_id=user.id if actor is None else actor.id,
        actor_role=role if actor is None else actor.role,
        tenant_id=hospital_id,
        target_type="user",
        target_id=user.id,
        payload={"role": role, "via": via},
    )
    return user


def create_invitation(
    session: Session,
    settings: Settings,
    *,
    email: str,
    role: str,
    hospital_id: uuid.UUID | None,
    created_by: User,
) -> tuple[Invitation, str]:
    """Create an invitation; returns it and the one-time link (shown once, never stored)."""
    if created_by.role != "platform_admin":
        raise AccountError("only platform admins can invite")
    address = normalize_email(email)
    _check_role(role, hospital_id)
    if hospital_id is not None and session.get(Hospital, hospital_id) is None:
        raise AccountError("unknown hospital")
    if session.scalar(select(User.id).where(User.email == address)) is not None:
        raise AccountError("an account with this email already exists")
    now = utc_now()
    # A lost or forgotten link: the new invitation replaces it, and the old link stops working.
    for old in session.scalars(
        select(Invitation).where(
            Invitation.email == address, Invitation.used_at.is_(None), Invitation.expires_at > now
        )
    ):
        old.expires_at = now
        append_audit(
            session,
            "invitation.replaced",
            actor_id=created_by.id,
            actor_role=created_by.role,
            tenant_id=old.hospital_id,
            target_type="invitation",
            target_id=old.id,
            payload={"role": old.role},
        )
    session.flush()
    token = new_opaque_token()
    invitation = Invitation(
        token_hash=token_digest(token),
        email=address,
        role=role,
        hospital_id=hospital_id,
        created_by=created_by.id,
        expires_at=now + timedelta(hours=settings.invite_hours),
    )
    session.add(invitation)
    session.flush()
    append_audit(
        session,
        "invitation.created",
        actor_id=created_by.id,
        actor_role=created_by.role,
        tenant_id=hospital_id,
        target_type="invitation",
        target_id=invitation.id,
        payload={"role": role, "expires_at": invitation.expires_at.isoformat()},
    )
    # The token travels in the URL fragment, which browsers never send to servers.
    return invitation, f"{settings.frontend_origin}/invite#token={token}"


def accept_invitation(session: Session, *, token: str, password: str) -> User:
    """Redeem a one-time invitation by setting a password; MFA enrolment follows at login."""
    invitation = session.scalar(
        select(Invitation).where(Invitation.token_hash == token_digest(token)).with_for_update()
    )
    if invitation is None or invitation.used_at is not None or invitation.expires_at <= utc_now():
        raise AccountError("invitation is invalid, expired or already used")
    user = create_user(
        session,
        email=invitation.email,
        password=password,
        role=invitation.role,
        hospital_id=invitation.hospital_id,
        via="invitation",
    )
    invitation.used_at = utc_now()
    invitation.used_by = user.id
    append_audit(
        session,
        "invitation.accepted",
        actor_id=user.id,
        actor_role=user.role,
        tenant_id=user.hospital_id,
        target_type="invitation",
        target_id=invitation.id,
    )
    return user
