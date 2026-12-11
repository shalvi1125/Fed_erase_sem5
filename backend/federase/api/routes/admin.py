"""``/public`` (landing form) and ``/admin`` (platform admins: invitations, requests)."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select

from federase.api.deps.auth import PlatformAdmin
from federase.api.deps.db import DbDep
from federase.api.deps.rate_limit import rate_limit
from federase.api.deps.state import SettingsDep
from federase.api.schemas.platform import (
    AccessRequestIn,
    AccessRequestOut,
    InvitationCreate,
    InvitationCreated,
    InvitationOut,
)
from federase.db.accounts import AccountError, create_invitation, normalize_email
from federase.db.audit import append_audit
from federase.db.models import AccessRequest, Invitation, User

__all__ = ["admin_router", "public_router"]

public_router = APIRouter(prefix="/public", tags=["public"])
admin_router = APIRouter(prefix="/admin", tags=["admin"])


@public_router.post(
    "/access-requests",
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(rate_limit("access_request", kind="public"))],
)
def request_access(body: AccessRequestIn, db: DbDep) -> dict[str, str]:
    """Store a request for access; a platform admin may follow up with an invitation."""
    try:
        email = normalize_email(body.email)
    except AccountError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, str(exc)) from exc
    row = AccessRequest(
        name=body.name, email=email, organization=body.organization, message=body.message
    )
    db.add(row)
    db.flush()
    append_audit(db, "access_request.received", target_type="access_request", target_id=row.id)
    db.commit()
    return {"status": "received"}


@admin_router.get("/access-requests")
def list_access_requests(admin: PlatformAdmin, db: DbDep) -> list[AccessRequestOut]:
    """Access requests, newest first."""
    rows = db.scalars(select(AccessRequest).order_by(AccessRequest.created_at.desc())).all()
    return [AccessRequestOut.model_validate(row) for row in rows]


@admin_router.post("/invitations", status_code=status.HTTP_201_CREATED)
def invite_user(
    body: InvitationCreate, admin: PlatformAdmin, db: DbDep, settings: SettingsDep
) -> InvitationCreated:
    """Create a one-time, expiring invitation. The link is in this response only."""
    creator = db.get(User, admin.user_id)
    if creator is None:  # unreachable: the principal was just loaded
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not authenticated")
    try:
        invitation, url = create_invitation(
            db,
            settings,
            email=body.email,
            role=body.role,
            hospital_id=body.hospital_id,
            created_by=creator,
        )
    except AccountError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    db.commit()
    return InvitationCreated(
        **InvitationOut.model_validate(invitation).model_dump(), invite_url=url
    )


@admin_router.get("/invitations")
def list_invitations(admin: PlatformAdmin, db: DbDep) -> list[InvitationOut]:
    """Invitations (without tokens), newest first."""
    rows = db.scalars(select(Invitation).order_by(Invitation.created_at.desc())).all()
    return [InvitationOut.model_validate(row) for row in rows]
