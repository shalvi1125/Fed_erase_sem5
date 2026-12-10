"""Persistent job events (``job_events``), the source of the SSE stream.

One job has one writer (its runner thread) and every event is committed before
the next is written, so the per-job ``seq`` is gap-free and in commit order. A
client that reconnects with ``Last-Event-ID: n`` therefore misses nothing by
asking for ``seq > n``. Events tagged with a hospital are visible only to that
hospital and platform-wide roles.

Milestone events are also appended to the audit chain with the SHA-256 of their
payload, which makes later edits of those rows detectable.
"""

import json
import threading
import uuid
from collections.abc import Mapping
from typing import Any, Final

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from federase.core.security import utc_now
from federase.db.audit import append_audit, payload_hash
from federase.db.models import JobEvent
from federase.db.session import SessionFactory, transaction
from federase.ml.events import EVENT_TYPES as ML_EVENT_TYPES

__all__ = ["AUDITED_EVENT_TYPES", "JOB_EVENT_TYPES", "DbEventEmitter"]

JOB_EVENT_TYPES: Final[frozenset[str]] = frozenset(
    {
        "job.queued",
        "job.started",
        "job.succeeded",
        "job.failed",
        "fl.dataset",
        "fl.client_ready",
        "fl.round_started",
        "fl.client_update",
        "fl.round_aggregated",
        "fl.reconstruction_checked",
        *ML_EVENT_TYPES,
    }
)
AUDITED_EVENT_TYPES: Final[frozenset[str]] = frozenset(
    {
        "job.started",
        "job.succeeded",
        "job.failed",
        "fl.round_aggregated",
        "policy.decided",
        "verify.metrics",
        "escalation.triggered",
        "model.version_created",
    }
)


class DbEventEmitter:
    """Writes the events of one job; also usable as the ML ``EventEmitter``."""

    def __init__(
        self,
        factory: SessionFactory,
        job_id: uuid.UUID,
        *,
        hospital_id: uuid.UUID | None = None,
        tenant_id: uuid.UUID | None = None,
    ) -> None:
        """Continue the job's sequence. ``hospital_id`` tags events from :meth:`emit`.

        ``tenant_id`` is the tenant recorded on audit entries of this job's milestones.
        """
        self._factory = factory
        self.job_id = job_id
        self._hospital_id = hospital_id
        self._tenant_id = tenant_id
        self._lock = threading.Lock()
        with factory() as session:
            last = session.scalar(select(func.max(JobEvent.seq)).where(JobEvent.job_id == job_id))
        self._seq = int(last or 0)

    def emit(self, type: str, payload: Mapping[str, Any]) -> None:
        """ML ``EventEmitter`` protocol: record with this emitter's hospital tag."""
        self.record(type, payload, hospital_id=self._hospital_id)

    def record(
        self,
        type: str,
        payload: Mapping[str, Any],
        *,
        hospital_id: uuid.UUID | None = None,
        session: Session | None = None,
    ) -> int:
        """Store one event (in ``session``'s transaction if given) and return its seq.

        Raises:
            ValueError: Unknown type, or a payload that is not strict JSON.
        """
        if type not in JOB_EVENT_TYPES:
            raise ValueError(f"unknown job event type {type!r}")
        body = dict(payload)
        json.dumps(body, allow_nan=False)  # ValueError/TypeError on non-strict JSON
        with self._lock:
            seq = self._seq + 1
            if session is not None:
                self._write(session, seq, type, body, hospital_id)
            else:
                with transaction(self._factory) as own:
                    self._write(own, seq, type, body, hospital_id)
            self._seq = seq
        return seq

    def _write(
        self,
        session: Session,
        seq: int,
        type: str,
        body: dict[str, Any],
        hospital_id: uuid.UUID | None,
    ) -> None:
        session.add(
            JobEvent(
                job_id=self.job_id,
                seq=seq,
                type=type,
                ts=utc_now(),
                hospital_id=hospital_id,
                payload=body,
            )
        )
        if type in AUDITED_EVENT_TYPES:
            append_audit(
                session,
                f"job.event.{type}",
                tenant_id=self._tenant_id if hospital_id is None else hospital_id,
                target_type="job",
                target_id=self.job_id,
                payload={"seq": seq, "event_payload_sha256": payload_hash(body)},
            )
        session.flush()
