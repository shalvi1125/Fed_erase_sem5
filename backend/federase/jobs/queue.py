"""Enqueueing jobs, with the scheduling rules that keep deletions sound.

Training and unlearning never overlap: a training job is refused while an
unlearn job is queued or running, and a deletion cannot be approved while a
training job is. Otherwise a training run that started before a deletion could
finish afterwards and promote a model that still contains the deleted
hospital's influence. Both checks run under one advisory lock.
"""

import uuid
from typing import Any, Final

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from federase.core.config import CoreSettings
from federase.core.security import utc_now
from federase.db.audit import append_audit
from federase.db.models import Job, JobEvent, User
from federase.jobs.training import load_training_config

__all__ = ["SchedulingError", "busy", "enqueue", "enqueue_training", "lock_scheduling"]

_SCHEDULING_LOCK: Final = 0x4645_4A4F_4253  # "FEJOBS"


class SchedulingError(Exception):
    """The job cannot be scheduled now (message is safe to show)."""


def lock_scheduling(session: Session) -> None:
    """Serialise scheduling decisions until the transaction ends."""
    session.execute(select(func.pg_advisory_xact_lock(_SCHEDULING_LOCK)))


def busy(session: Session, job_type: str) -> bool:
    """Whether a job of ``job_type`` is queued or running."""
    pending = select(Job.id).where(Job.type == job_type, Job.status.in_(("queued", "running")))
    return session.scalar(pending.limit(1)) is not None


def enqueue(
    session: Session,
    *,
    job_type: str,
    params: dict[str, Any],
    actor: User | None,
    hospital_id: uuid.UUID | None = None,
    training_job_id: uuid.UUID | None = None,
) -> Job:
    """Insert a queued job with its ``job.queued`` event and audit entry."""
    job = Job(
        type=job_type,
        status="queued",
        params=params,
        hospital_id=hospital_id,
        training_job_id=training_job_id,
        created_by=None if actor is None else actor.id,
    )
    session.add(job)
    session.flush()
    session.add(
        JobEvent(job_id=job.id, seq=1, type="job.queued", ts=utc_now(), payload={"type": job_type})
    )
    append_audit(
        session,
        "job.created",
        actor_id=None if actor is None else actor.id,
        actor_role=None if actor is None else actor.role,
        tenant_id=hospital_id,
        target_type="job",
        target_id=job.id,
        payload={"type": job_type, "params": params},
    )
    session.flush()
    return job


def enqueue_training(
    session: Session, settings: CoreSettings, *, config_name: str, actor: User | None
) -> Job:
    """Validate the config and queue an ``fl_training`` job.

    Raises:
        ValueError: Unknown or unsuitable config.
        SchedulingError: An unlearn job, or another training job, is queued or running.
    """
    _, config = load_training_config(settings, config_name)
    lock_scheduling(session)
    if busy(session, "unlearn"):
        raise SchedulingError("a deletion is being carried out; train after it finishes")
    if busy(session, "fl_training"):
        raise SchedulingError("a training job is already queued or running")
    # Rounds travel with the job so progress (round r of n) can be shown to every role.
    rounds = config.federation.rounds if config.federation is not None else None
    params: dict[str, Any] = {"config": config_name, "rounds": rounds}
    return enqueue(session, job_type="fl_training", params=params, actor=actor)
