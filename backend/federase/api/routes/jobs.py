"""``/jobs``: start training, list jobs, and stream or page through their events.

Visibility: training jobs are platform-wide (every signed-in user); an unlearn
job belongs to its target hospital. Events tagged with a hospital (per-client
training metrics) are shown only to that hospital and platform-wide roles.

``GET /jobs/{id}/events`` is a Server-Sent Events stream. Each event's ``id`` is
the job's gap-free sequence number; reconnect with ``Last-Event-ID`` to resume
with nothing lost. The stream ends after the job's final event.
"""

import asyncio
import json
import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Final

from fastapi import APIRouter, Header, HTTPException, Query, Request, status
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from sqlalchemy import Select, or_, select

from federase.api.deps.auth import CurrentUser, PlatformAdmin, Principal, get_principal, not_found
from federase.api.deps.db import DbDep, get_session_factory
from federase.api.deps.state import SettingsDep
from federase.api.schemas.platform import (
    JobEventOut,
    JobOut,
    TrainingConfigOut,
    TrainingJobCreate,
)
from federase.db.models import Job, JobEvent, User
from federase.db.session import SessionFactory
from federase.jobs.queue import SchedulingError, enqueue_training
from federase.jobs.training import list_training_configs

__all__ = ["router", "visible_jobs"]

router = APIRouter(prefix="/jobs", tags=["jobs"])

POLL_SECONDS: Final = 0.5
HEARTBEAT_SECONDS: Final = 15.0
PAGE: Final = 500


def visible_jobs(principal: Principal) -> Select[Job]:
    """Jobs the caller may see: platform-wide jobs, and unlearn jobs of its own hospital."""
    query = select(Job)
    if principal.tenant is not None:
        query = query.where(or_(Job.hospital_id.is_(None), Job.hospital_id == principal.tenant))
    return query


def _visible_events(principal: Principal, job_id: uuid.UUID, after: int) -> Select[JobEvent]:
    query = select(JobEvent).where(JobEvent.job_id == job_id, JobEvent.seq > after)
    if principal.tenant is not None:
        query = query.where(
            or_(JobEvent.hospital_id.is_(None), JobEvent.hospital_id == principal.tenant)
        )
    return query.order_by(JobEvent.seq).limit(PAGE)


def _envelope(row: JobEvent) -> JobEventOut:
    return JobEventOut(id=row.seq, job_id=row.job_id, type=row.type, ts=row.ts, payload=row.payload)


@router.get("/training/configs")
def training_configs(admin: PlatformAdmin, settings: SettingsDep) -> list[TrainingConfigOut]:
    """The configs under experiments/configs that ``POST /jobs/training`` accepts."""
    out: list[TrainingConfigOut] = []
    for name, config in list_training_configs(settings):
        if config.federation is None:  # load_training_config already requires one
            continue
        out.append(
            TrainingConfigOut(
                config=name,
                name=config.name,
                description=config.description,
                dataset=config.dataset.name,
                hospitals=config.federation.num_clients,
                rounds=config.federation.rounds,
                seed=config.seed,
            )
        )
    return out


@router.post("/training", status_code=status.HTTP_201_CREATED)
def start_training(
    body: TrainingJobCreate, admin: PlatformAdmin, db: DbDep, settings: SettingsDep
) -> JobOut:
    """Queue a tracked FedAvg training run on a config under experiments/configs."""
    actor = db.get(User, admin.user_id)
    try:
        job = enqueue_training(db, settings, config_name=body.config, actor=actor)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc
    except SchedulingError as exc:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, str(exc)) from exc
    db.commit()
    return JobOut.model_validate(job)


@router.get("")
def list_jobs(
    principal: CurrentUser, db: DbDep, limit: Annotated[int, Query(ge=1, le=200)] = 50
) -> list[JobOut]:
    """Visible jobs, newest first."""
    rows = db.scalars(visible_jobs(principal).order_by(Job.created_at.desc()).limit(limit))
    return [JobOut.model_validate(row) for row in rows]


@router.get("/{job_id}")
def get_job(job_id: uuid.UUID, principal: CurrentUser, db: DbDep) -> JobOut:
    """One job (404 if it belongs to another hospital)."""
    row = db.scalar(visible_jobs(principal).where(Job.id == job_id))
    if row is None:
        raise not_found("job")
    return JobOut.model_validate(row)


@router.get("/{job_id}/events/history")
def event_history(
    job_id: uuid.UUID,
    principal: CurrentUser,
    db: DbDep,
    after: Annotated[int, Query(ge=0)] = 0,
) -> list[JobEventOut]:
    """Up to 500 visible events with ``id > after``, in order (page with the last id)."""
    if db.scalar(visible_jobs(principal).where(Job.id == job_id)) is None:
        raise not_found("job")
    return [_envelope(row) for row in db.scalars(_visible_events(principal, job_id, after))]


def _authorize_stream(
    request: Request, settings: SettingsDep, factory: SessionFactory, job_id: uuid.UUID
) -> Principal:
    with factory() as db:
        principal = get_principal(request, settings, db)
        if db.scalar(visible_jobs(principal).where(Job.id == job_id)) is None:
            raise not_found("job")
    return principal


def _fetch(
    factory: SessionFactory, principal: Principal, job_id: uuid.UUID, after: int
) -> tuple[list[JobEventOut], bool]:
    """Events after ``after`` and whether the job is over (status read first: no race)."""
    with factory() as db:
        state = db.scalar(select(Job.status).where(Job.id == job_id))
        rows = [_envelope(row) for row in db.scalars(_visible_events(principal, job_id, after))]
    return rows, state in ("succeeded", "failed") and len(rows) < PAGE


def _frame(event: JobEventOut) -> str:
    data = json.dumps(event.model_dump(mode="json"), separators=(",", ":"))
    return f"id: {event.id}\nevent: {event.type}\ndata: {data}\n\n"


async def _stream(
    request: Request, factory: SessionFactory, principal: Principal, job_id: uuid.UUID, after: int
) -> AsyncIterator[str]:
    yield "retry: 3000\n\n"
    last, idle = after, 0.0
    while not await request.is_disconnected():
        events, finished = await run_in_threadpool(_fetch, factory, principal, job_id, last)
        for event in events:
            last = event.id
            yield _frame(event)
        if events:
            idle = 0.0
            continue
        if finished:
            return
        await asyncio.sleep(POLL_SECONDS)
        idle += POLL_SECONDS
        if idle >= HEARTBEAT_SECONDS:
            idle = 0.0
            yield ": keep-alive\n\n"


@router.get(
    "/{job_id}/events",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {}}, "description": "SSE stream."}},
)
async def stream_events(
    job_id: uuid.UUID,
    request: Request,
    settings: SettingsDep,
    last_event_id: Annotated[str | None, Header(alias="Last-Event-ID")] = None,
) -> StreamingResponse:
    """Server-Sent Events of a job (bearer auth). Resumes after ``Last-Event-ID``."""
    try:
        after = int(last_event_id) if last_event_id else 0
    except ValueError as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Last-Event-ID must be an integer"
        ) from exc
    if after < 0:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Last-Event-ID must be >= 0")
    factory = get_session_factory(request)
    principal = await run_in_threadpool(_authorize_stream, request, settings, factory, job_id)
    return StreamingResponse(
        _stream(request, factory, principal, job_id, after),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
