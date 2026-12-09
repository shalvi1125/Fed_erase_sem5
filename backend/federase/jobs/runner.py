"""Background job runner: one worker thread, with PostgreSQL as the queue.

Jobs are rows in ``jobs``. The worker claims the oldest ``queued`` job with
``SELECT ... FOR UPDATE SKIP LOCKED``, so any process (the API, the CLI,
``bootstrap_demo``) can enqueue by inserting a row. Run exactly one runner per
deployment (``FEDERASE_JOB_RUNNER_ENABLED``): at start it marks jobs left
``running`` by a previous process as failed ("interrupted"), and their deletion
requests too. A deliberate choice over arq/Celery: no extra broker, and job state
lives next to the data it changes.
"""

import threading
import uuid
from collections.abc import Callable
from typing import Any, Final

from sqlalchemy import select

from federase.core.config import CoreSettings
from federase.core.logging import get_logger
from federase.core.security import utc_now
from federase.db.audit import append_audit
from federase.db.models import DeletionRequest, Job
from federase.db.session import SessionFactory, transaction
from federase.jobs.events import DbEventEmitter
from federase.jobs.training import run_training_job
from federase.jobs.unlearn import run_unlearn_job

__all__ = ["JobRunner", "claim_next", "recover_interrupted", "run_job"]

JobHandler = Callable[[CoreSettings, SessionFactory, uuid.UUID, DbEventEmitter], dict[str, Any]]
HANDLERS: Final[dict[str, JobHandler]] = {
    "fl_training": run_training_job,
    "unlearn": run_unlearn_job,
}
_log = get_logger("federase.jobs")


def recover_interrupted(factory: SessionFactory) -> int:
    """Fail jobs (and their deletion requests) that a previous process left running."""
    with transaction(factory) as session:
        jobs = session.scalars(select(Job).where(Job.status == "running").with_for_update()).all()
        for job in jobs:
            job.status = "failed"
            job.error = "interrupted: the job runner restarted while the job was running"
            job.finished_at = utc_now()
            append_audit(
                session,
                "job.interrupted",
                tenant_id=job.hospital_id,
                target_type="job",
                target_id=job.id,
            )
            request = session.scalar(
                select(DeletionRequest).where(DeletionRequest.unlearn_job_id == job.id)
            )
            if request is not None and request.status in ("approved", "running"):
                request.status = "failed"
                request.completed_at = utc_now()
                request.result = {"outcome": "interrupted"}
                append_audit(
                    session,
                    "deletion.failed",
                    tenant_id=request.hospital_id,
                    target_type="deletion_request",
                    target_id=request.id,
                    payload={"outcome": "interrupted"},
                )
    return len(jobs)


def claim_next(factory: SessionFactory) -> uuid.UUID | None:
    """Atomically move the oldest queued job to ``running``; None if the queue is empty."""
    with transaction(factory) as session:
        job = session.scalars(
            select(Job)
            .where(Job.status == "queued")
            .order_by(Job.created_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        ).first()
        if job is None:
            return None
        job.status = "running"
        job.started_at = utc_now()
        emitter = DbEventEmitter(factory, job.id, tenant_id=job.hospital_id)
        emitter.record("job.started", {"type": job.type}, session=session)
        return job.id


def _finish(
    factory: SessionFactory,
    emitter: DbEventEmitter,
    job_id: uuid.UUID,
    *,
    result: dict[str, Any] | None,
    error: str | None,
) -> None:
    with transaction(factory) as session:
        job = session.get(Job, job_id, with_for_update=True)
        if job is None:  # unreachable: claimed above
            return
        job.status = "failed" if error is not None else "succeeded"
        job.result = result
        job.error = error
        job.finished_at = utc_now()
        job.run_id = None if result is None else result.get("run_id")
        if error is not None:
            request = session.scalar(
                select(DeletionRequest).where(DeletionRequest.unlearn_job_id == job_id)
            )
            if request is not None and request.status in ("approved", "running"):
                request.status = "failed"
                request.completed_at = utc_now()
                request.result = {"outcome": "error", "error": error}
                append_audit(
                    session,
                    "deletion.failed",
                    tenant_id=request.hospital_id,
                    target_type="deletion_request",
                    target_id=request.id,
                    payload={"outcome": "error"},
                )
        emitter.record(
            f"job.{job.status}",
            {"error": error} if error is not None else {"result": _brief(result)},
            session=session,
        )


def _brief(result: dict[str, Any] | None) -> dict[str, Any]:
    keys = ("run_id", "outcome", "promoted_version", "test_accuracy", "model_version")
    return {k: result[k] for k in keys if result is not None and k in result}


def run_job(settings: CoreSettings, factory: SessionFactory, job_id: uuid.UUID) -> None:
    """Run one claimed job to completion, recording success or failure."""
    with factory() as session:
        job = session.get(Job, job_id)
        if job is None:
            return
        job_type, hospital_id = job.type, job.hospital_id
    emitter = DbEventEmitter(factory, job_id, hospital_id=hospital_id, tenant_id=hospital_id)
    _log.info("job.start", job_id=str(job_id), type=job_type)
    try:
        result = HANDLERS[job_type](settings, factory, job_id, emitter)
    except Exception as exc:
        error = f"{type(exc).__name__}: {str(exc)[:500]}"
        _log.exception("job.failed", job_id=str(job_id), type=job_type)
        _finish(factory, emitter, job_id, result=None, error=error)
        return
    _finish(factory, emitter, job_id, result=result, error=None)
    _log.info("job.succeeded", job_id=str(job_id), type=job_type)


class JobRunner:
    """A daemon thread that claims and runs queued jobs one at a time."""

    def __init__(
        self, settings: CoreSettings, factory: SessionFactory, *, poll_seconds: float = 1.0
    ) -> None:
        """Prepare (not start) the worker."""
        self._settings = settings
        self._factory = factory
        self._poll = poll_seconds
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        """Start the worker (it recovers interrupted jobs once the database answers)."""
        self._thread = threading.Thread(target=self._loop, name="federase-jobs", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5.0) -> None:
        """Ask the worker to stop after the current job (does not abort a running job)."""
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout)

    def _recover(self) -> bool:
        try:
            recovered = recover_interrupted(self._factory)
        except Exception as exc:
            _log.warning("jobs.recovery_deferred", error=type(exc).__name__)
            return False
        if recovered:
            _log.warning("jobs.recovered_interrupted", count=recovered)
        return True

    def _loop(self) -> None:
        while not self._stop.is_set() and not self._recover():
            self._stop.wait(max(self._poll, 5.0))
        while not self._stop.is_set():
            try:
                job_id = claim_next(self._factory)
            except Exception:
                _log.exception("jobs.claim_failed")
                job_id = None
            if job_id is None:
                self._stop.wait(self._poll)
                continue
            run_job(self._settings, self._factory, job_id)
