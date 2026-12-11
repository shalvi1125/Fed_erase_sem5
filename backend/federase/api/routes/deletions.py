"""``/deletion-requests``: the four-eyes deletion workflow (see ``jobs/deletions.py``)."""

import uuid

from fastapi import APIRouter, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from federase.api.deps.auth import CurrentUser, PlatformAdmin, Principal, StepUp, not_found
from federase.api.deps.db import DbDep
from federase.api.schemas.platform import DeletionCreate, DeletionDecision, DeletionOut
from federase.db.models import DeletionRequest, User
from federase.jobs.deletions import WorkflowError, approve, create_request, reject, retry, submit

__all__ = ["router"]

router = APIRouter(prefix="/deletion-requests", tags=["deletions"])


def _actor(db: Session, principal: Principal) -> User:
    user = db.get(User, principal.user_id)
    if user is None:  # unreachable: get_principal loaded it
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not authenticated")
    return user


def _fail(db: Session, exc: WorkflowError) -> HTTPException:
    db.rollback()
    return HTTPException(exc.status_code, exc.message)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_deletion_request(body: DeletionCreate, principal: CurrentUser, db: DbDep) -> DeletionOut:
    """Open a draft request for the caller's own hospital (hospital admins only)."""
    try:
        request = create_request(db, _actor(db, principal), body.reason)
    except WorkflowError as exc:
        raise _fail(db, exc) from exc
    db.commit()
    return DeletionOut.model_validate(request)


@router.get("")
def list_deletion_requests(principal: CurrentUser, db: DbDep) -> list[DeletionOut]:
    """Requests visible to the caller (own hospital, or all for platform roles)."""
    query = select(DeletionRequest).order_by(DeletionRequest.created_at.desc())
    if principal.tenant is not None:
        query = query.where(DeletionRequest.hospital_id == principal.tenant)
    return [DeletionOut.model_validate(row) for row in db.scalars(query)]


@router.get("/{request_id}")
def get_deletion_request(request_id: uuid.UUID, principal: CurrentUser, db: DbDep) -> DeletionOut:
    """One request (404 for another hospital's)."""
    row = db.get(DeletionRequest, request_id)
    if row is None or not principal.owns(row.hospital_id):
        raise not_found("deletion request")
    return DeletionOut.model_validate(row)


@router.post("/{request_id}/submit")
def submit_deletion_request(request_id: uuid.UUID, principal: StepUp, db: DbDep) -> DeletionOut:
    """Submit a draft for approval. Requires a step-up token (password + fresh TOTP)."""
    try:
        request = submit(db, _actor(db, principal), request_id)
    except WorkflowError as exc:
        raise _fail(db, exc) from exc
    db.commit()
    return DeletionOut.model_validate(request)


@router.post("/{request_id}/approve")
def approve_deletion_request(
    request_id: uuid.UUID, body: DeletionDecision, admin: PlatformAdmin, step: StepUp, db: DbDep
) -> DeletionOut:
    """Approve and start unlearning. A platform admin other than the requester, with step-up."""
    try:
        request = approve(db, _actor(db, admin), request_id, body.note)
    except WorkflowError as exc:
        raise _fail(db, exc) from exc
    db.commit()
    return DeletionOut.model_validate(request)


@router.post("/{request_id}/retry")
def retry_deletion_request(
    request_id: uuid.UUID, admin: PlatformAdmin, step: StepUp, db: DbDep
) -> DeletionOut:
    """Run unlearning again after a run stopped with an error or was interrupted.

    Same approved request, same model, a new job. A platform admin, with step-up.
    """
    try:
        request = retry(db, _actor(db, admin), request_id)
    except WorkflowError as exc:
        raise _fail(db, exc) from exc
    db.commit()
    return DeletionOut.model_validate(request)


@router.post("/{request_id}/reject")
def reject_deletion_request(
    request_id: uuid.UUID, body: DeletionDecision, admin: PlatformAdmin, db: DbDep
) -> DeletionOut:
    """Reject a submitted request (a platform admin other than the requester)."""
    try:
        request = reject(db, _actor(db, admin), request_id, body.note)
    except WorkflowError as exc:
        raise _fail(db, exc) from exc
    db.commit()
    return DeletionOut.model_validate(request)
