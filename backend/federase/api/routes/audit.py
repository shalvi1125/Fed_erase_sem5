"""``/audit``: read the hash-chained log (tenant-scoped) and verify the whole chain."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select

from federase.api.deps.auth import CurrentUser, Principal, require_roles
from federase.api.deps.db import DbDep
from federase.api.schemas.platform import AuditEntryOut, AuditVerifyOut
from federase.db.audit import verify_chain
from federase.db.models import AuditLog

__all__ = ["router"]

router = APIRouter(prefix="/audit", tags=["audit"])


@router.get("")
def list_audit_entries(
    principal: CurrentUser,
    db: DbDep,
    before_id: Annotated[int | None, Query(ge=1)] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
    target_id: Annotated[
        list[str] | None,
        Query(max_length=20, description="Only entries about these targets (ids, any type)."),
    ] = None,
) -> list[AuditEntryOut]:
    """Entries newest first; hospital users see only entries of their own tenant."""
    query = select(AuditLog).order_by(AuditLog.id.desc()).limit(limit)
    if target_id:
        query = query.where(AuditLog.target_id.in_([t[:100] for t in target_id]))
    if principal.tenant is not None:
        query = query.where(AuditLog.tenant_id == principal.tenant)
    if before_id is not None:
        query = query.where(AuditLog.id < before_id)
    return [AuditEntryOut.model_validate(row) for row in db.scalars(query)]


@router.get("/verify")
def verify_audit_chain(
    principal: Annotated[Principal, Depends(require_roles("platform_admin", "auditor"))],
    db: DbDep,
) -> AuditVerifyOut:
    """Recompute every hash; report the first broken link. Platform-wide roles only."""
    if principal.tenant is not None:
        # A hospital-scoped auditor would learn about other tenants' entries.
        raise HTTPException(status.HTTP_403_FORBIDDEN, "platform-wide auditors only")
    return AuditVerifyOut(**verify_chain(db).to_dict())
