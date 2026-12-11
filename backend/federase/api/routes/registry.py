"""``/hospitals`` (tenant-scoped) and ``/models`` (the global model's versions)."""

import uuid

from fastapi import APIRouter, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from federase.api.deps.auth import CurrentUser, PlatformAdmin, Principal, StepUp, not_found
from federase.api.deps.db import DbDep
from federase.api.schemas.platform import ContributionOut, HospitalOut, ModelVersionOut
from federase.db.models import ContributionRow, Hospital, Job, ModelVersionRow, User
from federase.jobs.membership import MembershipError, rejoin, withdrawn_hospitals

__all__ = ["hospitals_router", "models_router"]

hospitals_router = APIRouter(prefix="/hospitals", tags=["hospitals"])
models_router = APIRouter(prefix="/models", tags=["models"])


@hospitals_router.get("")
def list_hospitals(principal: CurrentUser, db: DbDep) -> list[HospitalOut]:
    """Hospitals visible to the caller: all for platform roles, else only their own."""
    query = select(Hospital).order_by(Hospital.slug)
    if principal.tenant is not None:
        query = query.where(Hospital.id == principal.tenant)
    withdrawn = withdrawn_hospitals(db)
    return [_hospital_out(row, withdrawn) for row in db.scalars(query)]


def _hospital_out(row: Hospital, withdrawn: set[uuid.UUID]) -> HospitalOut:
    return HospitalOut.model_validate(row).model_copy(update={"withdrawn": row.id in withdrawn})


@hospitals_router.get("/{hospital_id}")
def get_hospital(hospital_id: uuid.UUID, principal: CurrentUser, db: DbDep) -> HospitalOut:
    """One hospital (404 for another tenant's)."""
    row = db.get(Hospital, hospital_id)
    if row is None or not principal.owns(row.id):
        raise not_found("hospital")
    return _hospital_out(row, withdrawn_hospitals(db))


@hospitals_router.post("/{hospital_id}/rejoin")
def rejoin_hospital(
    hospital_id: uuid.UUID, admin: PlatformAdmin, step: StepUp, db: DbDep
) -> HospitalOut:
    """Let a hospital whose data was unlearned take part in the next training run again.

    A platform admin, with step-up. The completed deletion stays in the record; the
    current model is unchanged until a new training run.
    """
    actor = db.get(User, admin.user_id)
    if actor is None:  # unreachable: get_principal loaded it
        raise not_found("user")
    try:
        row = rejoin(db, actor, hospital_id)
    except MembershipError as exc:
        db.rollback()
        raise HTTPException(exc.status_code, exc.message) from exc
    db.commit()
    return _hospital_out(row, withdrawn_hospitals(db))


@hospitals_router.get("/{hospital_id}/contributions")
def list_contributions(
    hospital_id: uuid.UUID, principal: CurrentUser, db: DbDep
) -> list[ContributionOut]:
    """Recorded update metadata of one hospital (no tensors); erased deltas are marked."""
    if not principal.owns(hospital_id) or db.get(Hospital, hospital_id) is None:
        raise not_found("hospital")
    rows = db.scalars(
        select(ContributionRow)
        .where(ContributionRow.hospital_id == hospital_id)
        .order_by(ContributionRow.recorded_at, ContributionRow.round_index)
    )
    return [ContributionOut.model_validate(row) for row in rows]


def _version_out(db: Session, principal: Principal, row: ModelVersionRow) -> ModelVersionOut:
    """Hide the creating job's id when it is another hospital's unlearn job."""
    out = ModelVersionOut.model_validate(row)
    job = db.get(Job, row.created_by_job_id)
    if job is None or not principal.can_access(job.hospital_id):
        out.created_by_job_id = None
    return out


@models_router.get("/versions")
def list_versions(principal: CurrentUser, db: DbDep) -> list[ModelVersionOut]:
    """Every version of the global model, newest first (shared by all participants)."""
    rows = db.scalars(select(ModelVersionRow).order_by(ModelVersionRow.created_at.desc()))
    return [_version_out(db, principal, row) for row in rows]


@models_router.get("/active")
def active_version(principal: CurrentUser, db: DbDep) -> ModelVersionOut:
    """The model version currently in use."""
    row = db.scalar(select(ModelVersionRow).where(ModelVersionRow.status == "active"))
    if row is None:
        raise not_found("active model")
    return _version_out(db, principal, row)
