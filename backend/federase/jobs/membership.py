"""Which hospitals take part in new training runs.

A hospital with a completed deletion is left out of every later training run, until
it rejoins: a platform admin (with step-up) records ``rejoined_at``, audited. From
then on its data trains again; the deletion that was carried out stays in the record.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from federase.core.security import utc_now
from federase.db.audit import append_audit
from federase.db.models import DeletionRequest, Hospital, User

__all__ = ["MembershipError", "rejoin", "withdrawn_hospitals"]


class MembershipError(Exception):
    """A refused change; ``status_code`` is the HTTP status to answer with."""

    def __init__(self, status_code: int, message: str) -> None:
        """Store the HTTP status and a message that is safe to show."""
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def withdrawn_hospitals(session: Session) -> set[uuid.UUID]:
    """Hospitals with a completed deletion after their last rejoin (left out of training)."""
    rows = session.execute(
        select(Hospital.id, Hospital.rejoined_at, DeletionRequest.completed_at)
        .join(DeletionRequest, DeletionRequest.hospital_id == Hospital.id)
        .where(DeletionRequest.status == "completed")
    )
    return {
        hospital_id
        for hospital_id, rejoined_at, completed_at in rows
        if rejoined_at is None or completed_at is None or completed_at > rejoined_at
    }


def rejoin(session: Session, actor: User | None, hospital_id: uuid.UUID) -> Hospital:
    """Let a withdrawn hospital take part in the next training run again.

    ``actor`` is the platform admin, or None for the operator CLI (audited as such).
    """
    if actor is not None and actor.role != "platform_admin":
        raise MembershipError(403, "only a platform admin can let a hospital rejoin")
    hospital = session.get(Hospital, hospital_id, with_for_update=True)
    if hospital is None:
        raise MembershipError(404, "hospital not found")
    if hospital.id not in withdrawn_hospitals(session):
        raise MembershipError(409, "this hospital already takes part in training")
    now = utc_now()
    hospital.rejoined_at = now
    append_audit(
        session,
        "hospital.rejoined",
        actor_id=None if actor is None else actor.id,
        actor_role=None if actor is None else actor.role,
        tenant_id=hospital.id,
        target_type="hospital",
        target_id=hospital.id,
        payload={"rejoined_at": now.isoformat(), "via": "api" if actor else "cli"},
    )
    return hospital
