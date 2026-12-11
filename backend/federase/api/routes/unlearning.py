"""``/jobs/{id}/theater`` and ``/jobs/{id}/report``: what the Unlearning Theater shows.

Both are limited to unlearn jobs the caller may see (the target hospital and
platform-wide roles; anyone else gets 404, as for a missing job). The Theater
snapshot is read from the database only; the report is rendered from the run's
results JSON on request.
"""

import json
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import HTMLResponse
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from federase.api.deps.auth import CurrentUser, Principal, not_found
from federase.api.deps.db import DbDep
from federase.api.deps.state import SettingsDep
from federase.api.routes.jobs import visible_jobs
from federase.api.schemas.platform import JobOut, ModelVersionOut
from federase.api.schemas.theater import (
    INFLUENCE_MEASURE,
    TheaterActor,
    TheaterAuditEntry,
    TheaterOut,
    TheaterParticipant,
    TheaterRound,
    TheaterTraining,
    TheaterWorkflow,
)
from federase.core.config import Settings
from federase.db.audit import payload_hash
from federase.db.models import (
    AuditLog,
    ContributionRow,
    DeletionRequest,
    Hospital,
    Job,
    JobEvent,
    ModelVersionRow,
    User,
)
from federase.jobs.deletions import can_retry
from federase.ml.unlearning.report import render_report

__all__ = ["router"]

router = APIRouter(prefix="/jobs", tags=["unlearning"])

AUDIT_LIMIT = 300
REPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'"


def _unlearn_job(db: Session, principal: Principal, job_id: uuid.UUID) -> Job:
    job = db.scalar(visible_jobs(principal).where(Job.id == job_id, Job.type == "unlearn"))
    if job is None:
        raise not_found("unlearn job")
    return job


def _request_of(db: Session, job: Job) -> DeletionRequest | None:
    request = db.scalar(select(DeletionRequest).where(DeletionRequest.unlearn_job_id == job.id))
    if request is None and isinstance(job.params.get("deletion_request_id"), str):
        try:
            request_id = uuid.UUID(job.params["deletion_request_id"])
        except ValueError:
            return None
        request = db.get(DeletionRequest, request_id)
    return request if request is not None and request.hospital_id == job.hospital_id else None


def _actor(db: Session, user_id: uuid.UUID | None) -> TheaterActor | None:
    user = None if user_id is None else db.get(User, user_id)
    return None if user is None else TheaterActor(email=user.email, role=user.role)


def _step_up_before(
    db: Session, user_id: uuid.UUID | None, at: datetime | None, minutes: int
) -> AuditLog | None:
    """The latest step-up granted to ``user_id`` that was still valid at ``at``."""
    if user_id is None or at is None:
        return None
    return db.scalar(
        select(AuditLog)
        .where(
            AuditLog.action == "auth.step_up_granted",
            AuditLog.actor_id == user_id,
            AuditLog.ts <= at,
            AuditLog.ts >= at - timedelta(minutes=minutes),
        )
        .order_by(AuditLog.id.desc())
        .limit(1)
    )


def _participants(
    db: Session, principal: Principal, training: Job, target_id: uuid.UUID | None
) -> list[TheaterParticipant]:
    slugs = [str(s) for s in (training.result or {}).get("participants", [])]
    hospitals = {h.slug: h for h in db.scalars(select(Hospital).where(Hospital.slug.in_(slugs)))}
    sums = {
        row.hospital_id: row
        for row in db.execute(
            select(
                ContributionRow.hospital_id,
                func.sum(ContributionRow.weighted_delta_l2_norm).label("norm"),
                func.count().label("updates"),
                func.min(ContributionRow.round_index).label("first"),
            )
            .where(ContributionRow.training_job_id == training.id)
            .group_by(ContributionRow.hospital_id)
        )
    }
    total = sum(float(row.norm) for row in sums.values())
    out, others = [], 0
    for slug in sorted(slugs):
        hospital = hospitals.get(slug)
        if hospital is None:
            continue
        row = sums.get(hospital.id)
        norm = 0.0 if row is None else float(row.norm)
        visible = principal.can_access(hospital.id)
        if not visible:
            others += 1
        out.append(
            TheaterParticipant(
                key=slug if visible else f"other-{others}",
                label=hospital.name if visible else f"Other hospital {others}",
                is_target=hospital.id == target_id,
                is_viewer=hospital.id == principal.tenant,
                pseudonymous=not visible,
                influence_share=norm / total if total > 0 else 0.0,
                weighted_norm_sum=norm,
                updates=0 if row is None else int(row.updates),
                first_round=None if row is None else int(row.first),
            )
        )
    return out


def _audit(
    db: Session, principal: Principal, targets: list[str], step_ups: list[AuditLog]
) -> list[TheaterAuditEntry]:
    query = select(AuditLog).where(AuditLog.target_id.in_(targets))
    if principal.tenant is not None:
        query = query.where(AuditLog.tenant_id == principal.tenant)
    rows = {row.id: row for row in db.scalars(query.order_by(AuditLog.id).limit(AUDIT_LIMIT))}
    for row in step_ups:
        if principal.tenant is None or row.tenant_id == principal.tenant:
            rows[row.id] = row
    entries = []
    for row in sorted(rows.values(), key=lambda r: r.id):
        seq = row.payload.get("seq") if row.action.startswith("job.event.") else None
        matches = None
        if isinstance(seq, int) and row.target_id is not None:
            event = db.scalar(
                select(JobEvent).where(
                    JobEvent.job_id == uuid.UUID(row.target_id), JobEvent.seq == seq
                )
            )
            matches = event is not None and payload_hash(event.payload) == row.payload.get(
                "event_payload_sha256"
            )
        entries.append(
            TheaterAuditEntry(
                id=row.id,
                ts=row.ts,
                action=row.action,
                target_type=row.target_type,
                target_id=row.target_id,
                event_seq=seq if isinstance(seq, int) else None,
                event_payload_matches=matches,
            )
        )
    return entries


def _results_path(settings: Settings, job: Job) -> Path | None:
    relative = (job.result or {}).get("results")
    if not isinstance(relative, str):
        return None
    path = settings.resolve(relative)
    root = settings.experiments_dir.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        return None
    return path


@router.get("/{job_id}/theater")
def theater_snapshot(
    job_id: uuid.UUID, principal: CurrentUser, db: DbDep, settings: SettingsDep
) -> TheaterOut:
    """DB records behind the Unlearning Theater of one unlearn job (no tensors)."""
    job = _unlearn_job(db, principal, job_id)
    training = None if job.training_job_id is None else db.get(Job, job.training_job_id)
    request = _request_of(db, job)
    workflow = None
    step_ups: list[AuditLog] = []
    if request is not None:
        submit_up = _step_up_before(
            db, request.requested_by, request.submitted_at, settings.step_up_minutes
        )
        decide_up = _step_up_before(
            db, request.decided_by, request.decided_at, settings.step_up_minutes
        )
        step_ups = [row for row in (submit_up, decide_up) if row is not None]
        workflow = TheaterWorkflow(
            request_id=request.id,
            status=request.status,
            reason=request.reason,
            created_at=request.created_at,
            submitted_at=request.submitted_at,
            decided_at=request.decided_at,
            completed_at=request.completed_at,
            decision_note=request.decision_note,
            requested_by=_actor(db, request.requested_by),
            decided_by=_actor(db, request.decided_by),
            submit_step_up_at=None if submit_up is None else submit_up.ts,
            decide_step_up_at=None if decide_up is None else decide_up.ts,
            latest_job_id=request.unlearn_job_id,
            can_retry=can_retry(request) and request.unlearn_job_id == job.id,
        )
    versions = list(
        db.scalars(
            select(ModelVersionRow)
            .where(ModelVersionRow.created_by_job_id == job.id)
            .order_by(ModelVersionRow.version)
        )
    )
    targets = [str(job.id), *(str(v.id) for v in versions)]
    if request is not None:
        targets.append(str(request.id))
    rounds = []
    if training is not None and job.hospital_id is not None:
        rounds = [
            TheaterRound(
                round=row.round_index,
                weighted_delta_l2_norm=row.weighted_delta_l2_norm,
                num_samples=row.num_samples,
                delta_size_bytes=row.delta_size_bytes,
                erased_at=row.deleted_at,
            )
            for row in db.scalars(
                select(ContributionRow)
                .where(
                    ContributionRow.training_job_id == training.id,
                    ContributionRow.hospital_id == job.hospital_id,
                )
                .order_by(ContributionRow.round_index)
            )
        ]
    return TheaterOut(
        job=JobOut.model_validate(job),
        training=None
        if training is None
        else TheaterTraining(
            job_id=training.id,
            run_id=training.run_id,
            rounds=(training.result or {}).get("rounds"),
            test_accuracy=(training.result or {}).get("test_accuracy"),
            finished_at=training.finished_at,
        ),
        workflow=workflow,
        influence_measure=INFLUENCE_MEASURE,
        participants=[]
        if training is None
        else _participants(db, principal, training, job.hospital_id),
        target_rounds=rounds,
        versions=[ModelVersionOut.model_validate(v) for v in versions],
        audit=_audit(db, principal, targets, step_ups),
        report_available=_results_path(settings, job) is not None,
    )


@router.get(
    "/{job_id}/report",
    response_class=HTMLResponse,
    responses={200: {"content": {"text/html": {}}, "description": "The HTML report."}},
)
def unlearning_report(
    job_id: uuid.UUID, principal: CurrentUser, db: DbDep, settings: SettingsDep
) -> HTMLResponse:
    """The run's HTML report, rendered from its results JSON (static, no scripts)."""
    job = _unlearn_job(db, principal, job_id)
    path = _results_path(settings, job)
    if path is None:
        raise not_found("report")
    results = json.loads(path.read_text(encoding="utf-8"))
    if "events" not in results:  # platform runs keep their events in the database
        query = select(JobEvent).where(JobEvent.job_id == job.id).order_by(JobEvent.seq)
        if principal.tenant is not None:
            query = query.where(
                or_(JobEvent.hospital_id.is_(None), JobEvent.hospital_id == principal.tenant)
            )
        results["events"] = [
            {"seq": e.seq, "type": e.type, "ts": e.ts.isoformat(), "payload": e.payload}
            for e in db.scalars(query)
        ]
    html = render_report(results)
    return HTMLResponse(
        html,
        headers={
            "Content-Security-Policy": REPORT_CSP,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )
