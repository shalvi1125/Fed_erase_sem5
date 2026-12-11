"""Deletion-request workflow.

States: draft -> submitted -> approved|rejected -> running -> completed|failed.

* Only an admin of the hospital can create and submit its request (submit needs
  step-up, enforced by the route); one active request per hospital.
* Approval and rejection need a platform admin who is not the requester (four eyes).
* A request applies to the active model's lineage. At most one deletion is
  applied per lineage (the unlearning methods start from the original model);
  later requests wait for a new training run, which leaves out every hospital
  with a completed deletion.
* Approval enqueues the ``unlearn`` job; the job sets running/completed/failed.
* A run that stopped for a technical reason (an error, or the runner restarting)
  can be run again by a platform admin (step-up, enforced by the route): the same
  approved request on the same model gets a new ``unlearn`` job. A run where no
  strategy passed verification, or a rejection, is an outcome and is final.
"""

import uuid
from typing import Final, Literal

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from federase.core.security import utc_now
from federase.db.audit import append_audit
from federase.db.models import (
    ACTIVE_DELETION_STATUSES,
    DeletionRequest,
    Hospital,
    Job,
    ModelVersionRow,
    User,
)
from federase.jobs.queue import busy, enqueue, lock_scheduling

__all__ = [
    "RETRYABLE_OUTCOMES",
    "WorkflowError",
    "approve",
    "can_retry",
    "create_request",
    "decide",
    "reject",
    "retry",
    "submit",
]

#: Failed-run outcomes that are technical, not a verdict, so the run may be retried.
RETRYABLE_OUTCOMES: Final = ("error", "interrupted")


class WorkflowError(Exception):
    """A refused transition; ``status_code`` is the HTTP status to answer with."""

    def __init__(self, status_code: int, message: str) -> None:
        """Store the HTTP status and a message that is safe to show."""
        super().__init__(message)
        self.status_code = status_code
        self.message = message


def _audit(
    session: Session, action: str, actor: User, request: DeletionRequest, **extra: object
) -> None:
    append_audit(
        session,
        action,
        actor_id=actor.id,
        actor_role=actor.role,
        tenant_id=request.hospital_id,
        target_type="deletion_request",
        target_id=request.id,
        payload={"status": request.status, **extra},
    )


def create_request(session: Session, actor: User, reason: str) -> DeletionRequest:
    """Open a draft for the actor's own hospital."""
    if actor.role != "hospital_admin" or actor.hospital_id is None:
        raise WorkflowError(403, "only a hospital admin can request deletion of its data")
    active = session.scalar(
        select(DeletionRequest.id).where(
            DeletionRequest.hospital_id == actor.hospital_id,
            DeletionRequest.status.in_(ACTIVE_DELETION_STATUSES),
        )
    )
    if active is not None:
        raise WorkflowError(409, "this hospital already has an active deletion request")
    request = DeletionRequest(
        hospital_id=actor.hospital_id, requested_by=actor.id, status="draft", reason=reason
    )
    session.add(request)
    try:
        session.flush()
    except IntegrityError as exc:  # concurrent create: the partial unique index wins
        raise WorkflowError(409, "this hospital already has an active deletion request") from exc
    _audit(session, "deletion.created", actor, request)
    return request


def _locked(session: Session, request_id: uuid.UUID) -> DeletionRequest:
    request = session.get(DeletionRequest, request_id, with_for_update=True)
    if request is None:
        raise WorkflowError(404, "deletion request not found")
    return request


def eligible_training_job(session: Session, hospital_id: uuid.UUID) -> Job:
    """The active model's training job, if a deletion for ``hospital_id`` can apply to it."""
    active = session.scalar(select(ModelVersionRow).where(ModelVersionRow.status == "active"))
    if active is None:
        raise WorkflowError(409, "there is no active model to unlearn from")
    applied = session.scalar(
        select(DeletionRequest.id).where(
            DeletionRequest.training_job_id == active.training_job_id,
            DeletionRequest.status == "completed",
        )
    )
    if applied is not None:
        raise WorkflowError(
            409, "a deletion was already applied to the active model; train a new model first"
        )
    training = session.get(Job, active.training_job_id)
    hospital = session.get(Hospital, hospital_id)
    participants = (
        []
        if training is None or training.result is None
        else training.result.get("participants", [])
    )
    if hospital is None or hospital.slug not in participants:
        raise WorkflowError(409, "this hospital did not take part in training the active model")
    if training is None:  # unreachable: participants would be empty
        raise WorkflowError(409, "training job not found")
    return training


def submit(session: Session, actor: User, request_id: uuid.UUID) -> DeletionRequest:
    """Draft -> submitted, by an admin of the request's hospital (after step-up)."""
    request = _locked(session, request_id)
    if actor.role != "hospital_admin" or actor.hospital_id != request.hospital_id:
        raise WorkflowError(404, "deletion request not found")
    if request.status != "draft":
        raise WorkflowError(409, f"cannot submit a {request.status} request")
    training = eligible_training_job(session, request.hospital_id)
    request.status = "submitted"
    request.submitted_at = utc_now()
    request.training_job_id = training.id
    _audit(session, "deletion.submitted", actor, request, training_job_id=str(training.id))
    return request


def decide(
    session: Session,
    actor: User,
    request_id: uuid.UUID,
    decision: Literal["approved", "rejected"],
    note: str,
) -> DeletionRequest:
    """Submitted -> approved (enqueues the unlearn job) or rejected; four-eyes enforced."""
    if actor.role != "platform_admin":
        raise WorkflowError(403, "only a platform admin can decide on deletion requests")
    request = _locked(session, request_id)
    if actor.id == request.requested_by:
        raise WorkflowError(403, "four-eyes rule: the requester cannot decide their own request")
    if request.status != "submitted":
        raise WorkflowError(409, f"cannot decide on a {request.status} request")
    request.decided_by = actor.id
    request.decided_at = utc_now()
    request.decision_note = note or None
    if decision == "rejected":
        request.status = "rejected"
        _audit(session, "deletion.rejected", actor, request)
        return request
    lock_scheduling(session)
    if busy(session, "fl_training") or busy(session, "unlearn"):
        raise WorkflowError(409, "another training or unlearning job is in progress; retry later")
    training = eligible_training_job(session, request.hospital_id)
    request.training_job_id = training.id
    job = enqueue(
        session,
        job_type="unlearn",
        params={"deletion_request_id": str(request.id)},
        actor=actor,
        hospital_id=request.hospital_id,
        training_job_id=training.id,
    )
    request.status = "approved"
    request.unlearn_job_id = job.id
    _audit(session, "deletion.approved", actor, request, unlearn_job_id=str(job.id))
    return request


def can_retry(request: DeletionRequest) -> bool:
    """Whether the request's last run stopped for a technical reason (see ``retry``)."""
    outcome = (request.result or {}).get("outcome")
    return request.status == "failed" and outcome in RETRYABLE_OUTCOMES


def retry(session: Session, actor: User, request_id: uuid.UUID) -> DeletionRequest:
    """Failed (error or interruption) -> approved again, with a new ``unlearn`` job.

    The approval already given stays the decision (four eyes); only the run is
    repeated, on the same model, and the retry is audited with the previous job.
    """
    if actor.role != "platform_admin":
        raise WorkflowError(403, "only a platform admin can run unlearning again")
    request = _locked(session, request_id)
    if not can_retry(request):
        raise WorkflowError(
            409, "only a run that stopped with an error or was interrupted can be run again"
        )
    lock_scheduling(session)
    if busy(session, "fl_training") or busy(session, "unlearn"):
        raise WorkflowError(409, "another training or unlearning job is in progress; retry later")
    training = eligible_training_job(session, request.hospital_id)
    if training.id != request.training_job_id:
        raise WorkflowError(
            409, "the active model changed since this request was approved; request again"
        )
    previous = request.unlearn_job_id
    job = enqueue(
        session,
        job_type="unlearn",
        params={"deletion_request_id": str(request.id)},
        actor=actor,
        hospital_id=request.hospital_id,
        training_job_id=training.id,
    )
    request.status = "approved"
    request.unlearn_job_id = job.id
    request.result = None
    request.completed_at = None
    try:
        session.flush()
    except IntegrityError as exc:  # the hospital opened another request meanwhile
        raise WorkflowError(409, "this hospital already has an active deletion request") from exc
    _audit(
        session,
        "deletion.retried",
        actor,
        request,
        unlearn_job_id=str(job.id),
        previous_job_id=None if previous is None else str(previous),
    )
    return request


def approve(session: Session, actor: User, request_id: uuid.UUID, note: str) -> DeletionRequest:
    """Approve (see :func:`decide`)."""
    return decide(session, actor, request_id, "approved", note)


def reject(session: Session, actor: User, request_id: uuid.UUID, note: str) -> DeletionRequest:
    """Reject (see :func:`decide`)."""
    return decide(session, actor, request_id, "rejected", note)
