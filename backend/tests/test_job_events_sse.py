"""Prompt 4: the job runner, persistent events, and SSE resume without lost events.

A real uvicorn server runs the app with its job runner. The ``fl_training``
handler is replaced (test only) by one that emits round events and pauses until
the client has disconnected, so events are written while nobody is listening.
The client then reconnects with ``Last-Event-ID`` and must receive exactly the
remaining events: no gaps, no duplicates.
"""

import socket
import threading
import time
import uuid
from collections.abc import Iterator
from typing import Any

import httpx2
import pytest
import uvicorn
from platform_helpers import bearer, login, make_account

from federase.api.app import create_app
from federase.core.config import CoreSettings, Settings
from federase.db.models import Job, JobEvent
from federase.db.session import SessionFactory, transaction
from federase.jobs import runner
from federase.jobs.events import DbEventEmitter
from federase.jobs.queue import enqueue

pytestmark = pytest.mark.integration

ROUNDS = 20
PAUSE_AFTER = 10


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture
def server(platform_settings: Settings, factory: SessionFactory) -> Iterator[str]:
    """The app (job runner on) served by uvicorn on a free localhost port."""
    settings = platform_settings.model_copy(update={"job_runner_enabled": True})
    port = _free_port()
    instance = uvicorn.Server(
        uvicorn.Config(
            create_app(settings), host="127.0.0.1", port=port, log_config=None, ws="none"
        )
    )
    thread = threading.Thread(target=instance.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 15
    while not instance.started:
        assert time.monotonic() < deadline, "uvicorn did not start"
        time.sleep(0.05)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        instance.should_exit = True
        thread.join(15)


def _read(
    client: httpx2.Client, url: str, token: str, *, after: int | None, stop_at: int | None
) -> list[int]:
    headers = bearer(token)
    if after is not None:
        headers["Last-Event-ID"] = str(after)
    ids: list[int] = []
    with client.stream("GET", url, headers=headers, timeout=30) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        for line in response.iter_lines():
            if line.startswith("id: "):
                ids.append(int(line[4:]))
                if stop_at is not None and ids[-1] >= stop_at:
                    break  # drop the connection mid-stream
    return ids


def test_sse_resumes_after_disconnect_without_losing_events(
    server: str,
    factory: SessionFactory,
    platform_settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    disconnected = threading.Event()

    def handler(
        settings: CoreSettings, sessions: SessionFactory, job_id: uuid.UUID, emitter: DbEventEmitter
    ) -> dict[str, Any]:
        for round_index in range(1, ROUNDS + 1):
            emitter.record("fl.round_started", {"round": round_index, "participants": []})
            if round_index == PAUSE_AFTER:
                assert disconnected.wait(30), "client never disconnected"
            time.sleep(0.01)
        return {"run_id": "test-run"}

    monkeypatch.setitem(runner.HANDLERS, "fl_training", handler)
    admin = make_account(
        factory, platform_settings, email="root@test.invalid", role="platform_admin"
    )
    with transaction(factory) as session:
        job_id = enqueue(
            session, job_type="fl_training", params={"config": "t.yaml"}, actor=None
        ).id

    with httpx2.Client(base_url=server) as client:
        token = login(client, admin)
        url = f"/jobs/{job_id}/events"
        # seq 1 job.queued, 2 job.started, then one event per round.
        first = _read(client, url, token, after=None, stop_at=2 + PAUSE_AFTER)
        disconnected.set()
        deadline = time.monotonic() + 30
        while True:  # let the job write the rest (and finish) while nobody listens
            with factory() as session:
                job = session.get(Job, job_id)
                assert job is not None
                if job.status in ("succeeded", "failed"):
                    break
            assert time.monotonic() < deadline, "job did not finish"
            time.sleep(0.1)
        rest = _read(client, url, token, after=first[-1], stop_at=None)

    total = 2 + ROUNDS + 1  # queued, started, rounds, succeeded
    assert first == list(range(1, 2 + PAUSE_AFTER + 1))
    assert rest == list(range(first[-1] + 1, total + 1))
    with factory() as session:
        job = session.get(Job, job_id)
        assert job is not None
        assert job.status == "succeeded"
        assert job.run_id == "test-run"
        types = (
            session.query(JobEvent.type).filter(JobEvent.job_id == job_id).order_by(JobEvent.seq)
        )
        assert [t for (t,) in types][-1] == "job.succeeded"


def test_failed_jobs_record_the_error(
    factory: SessionFactory, monkeypatch: pytest.MonkeyPatch, platform_settings: Settings
) -> None:
    def broken(*_: object) -> dict[str, Any]:
        raise RuntimeError("boom")

    monkeypatch.setitem(runner.HANDLERS, "fl_training", broken)
    with transaction(factory) as session:
        job_id = enqueue(
            session, job_type="fl_training", params={"config": "t.yaml"}, actor=None
        ).id
    claimed = runner.claim_next(factory)
    assert claimed == job_id
    assert runner.claim_next(factory) is None  # nothing else queued
    runner.run_job(platform_settings, factory, job_id)
    with factory() as session:
        job = session.get(Job, job_id)
        assert job is not None
        assert (job.status, job.error) == ("failed", "RuntimeError: boom")
        last = (
            session.query(JobEvent)
            .filter(JobEvent.job_id == job_id)
            .order_by(JobEvent.seq.desc())
            .first()
        )
        assert last is not None
        assert last.type == "job.failed"
        assert last.seq == 3
