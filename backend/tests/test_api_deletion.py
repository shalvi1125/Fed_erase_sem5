"""Prompt 4: the deletion workflow, step-up expiry and the four-eyes rule."""

import uuid

import pytest
from fastapi.testclient import TestClient
from platform_helpers import Platform, bearer, expired_step_up, login, seed_platform, step_up
from sqlalchemy import select

from federase.core.config import Settings
from federase.db.audit import verify_chain
from federase.db.models import AuditLog, DeletionRequest, Job, JobEvent
from federase.db.session import SessionFactory, transaction

pytestmark = pytest.mark.integration


def _clear_c_request(factory: SessionFactory, platform_request: object) -> None:
    """Close the seeded request so hospital C may open a new one."""
    with transaction(factory) as session:
        request = session.get(DeletionRequest, platform_request)
        assert request is not None
        request.status = "rejected"


def test_submit_needs_a_fresh_step_up_and_approval_needs_another_admin(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    _clear_c_request(factory, platform.c_request)
    c_admin, root = platform.accounts["c_admin"], platform.accounts["platform"]
    c_token = login(api, c_admin)

    created = api.post(
        "/deletion-requests", json={"reason": "withdraw consent"}, headers=bearer(c_token)
    )
    assert created.status_code == 201, created.text
    request_id = created.json()["id"]
    assert created.json()["status"] == "draft"
    second = api.post("/deletion-requests", json={"reason": "again"}, headers=bearer(c_token))
    assert second.status_code == 409  # one active request per hospital

    submit = f"/deletion-requests/{request_id}/submit"
    assert api.post(submit, headers=bearer(c_token)).status_code == 403
    expired = expired_step_up(platform_settings, c_admin)
    refused = api.post(submit, headers=bearer(c_token, expired))
    assert refused.status_code == 403
    assert refused.headers["x-step-up-required"] == "true"
    root_token = login(api, root)
    root_step = step_up(api, root, root_token)
    assert api.post(submit, headers=bearer(c_token, root_step)).status_code == 403  # not C's
    submitted = api.post(submit, headers=bearer(c_token, step_up(api, c_admin, c_token)))
    assert submitted.status_code == 200, submitted.text
    assert submitted.json()["status"] == "submitted"
    assert submitted.json()["training_job_id"] == str(platform.training_job)

    approve = f"/deletion-requests/{request_id}/approve"
    c_step = expired  # the requester cannot approve, step-up or not
    assert api.post(approve, json={}, headers=bearer(c_token, c_step)).status_code == 403
    assert api.post(approve, json={}, headers=bearer(root_token)).status_code == 403  # no step-up
    approved = api.post(approve, json={"note": "checked"}, headers=bearer(root_token, root_step))
    assert approved.status_code == 200, approved.text
    body = approved.json()
    assert body["status"] == "approved"
    assert body["decided_by"] == str(root.user_id)

    with factory() as session:
        job = session.get(Job, body["unlearn_job_id"])
        assert job is not None
        assert (job.type, job.status, job.hospital_id) == (
            "unlearn",
            "queued",
            platform.hospitals["hospital_c"],
        )
        events = session.scalars(select(JobEvent.type).where(JobEvent.job_id == job.id)).all()
        assert events == ["job.queued"]
        actions = set(
            session.scalars(select(AuditLog.action).where(AuditLog.target_id == request_id))
        )
        assert {"deletion.created", "deletion.submitted", "deletion.approved"} <= actions
        assert verify_chain(session).ok


def test_four_eyes_the_requester_can_never_decide(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    """Even a platform admin cannot approve or reject a request they made themselves."""
    platform = seed_platform(factory, platform_settings)
    root, other = platform.accounts["platform"], platform.accounts["platform2"]
    with transaction(factory) as session:
        request = session.get(DeletionRequest, platform.c_request)
        assert request is not None
        request.requested_by = root.user_id  # as if the platform admin had requested it
    token = login(api, root)
    elevated = bearer(token, step_up(api, root, token))
    url = f"/deletion-requests/{platform.c_request}"
    for action in ("approve", "reject"):
        refused = api.post(f"{url}/{action}", json={"note": "self"}, headers=elevated)
        assert refused.status_code == 403
        assert "four-eyes" in refused.json()["detail"]
    other_token = login(api, other)
    rejected = api.post(
        f"{url}/reject", json={"note": "second pair of eyes"}, headers=bearer(other_token)
    )
    assert rejected.status_code == 200
    assert rejected.json()["status"] == "rejected"
    assert rejected.json()["decided_by"] == str(other.user_id)
    again = api.post(
        f"{url}/approve", json={}, headers=bearer(other_token, step_up(api, other, other_token))
    )
    assert again.status_code == 409  # decisions are final


def test_approval_waits_for_a_running_training_job(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    with transaction(factory) as session:
        session.add(Job(type="fl_training", status="running", params={"config": "test.yaml"}))
    root = platform.accounts["platform"]
    token = login(api, root)
    blocked = api.post(
        f"/deletion-requests/{platform.c_request}/approve",
        json={},
        headers=bearer(token, step_up(api, root, token)),
    )
    assert blocked.status_code == 409
    assert "in progress" in blocked.json()["detail"]


def _end_run(
    factory: SessionFactory,
    platform: Platform,
    outcome: str | None,
    *,
    status: str = "failed",
    training_job: uuid.UUID | None = None,
) -> uuid.UUID:
    """Put the seeded request where a finished unlearning run leaves it."""
    with transaction(factory) as session:
        request = session.get(DeletionRequest, platform.c_request)
        assert request is not None
        job = Job(
            type="unlearn",
            status="failed" if outcome in ("error", "interrupted") else "succeeded",
            params={"deletion_request_id": str(request.id)},
            hospital_id=request.hospital_id,
            training_job_id=platform.training_job,
            error="ValueError: boom" if outcome == "error" else None,
        )
        session.add(job)
        session.flush()
        request.status = status
        request.training_job_id = training_job or platform.training_job
        request.unlearn_job_id = job.id
        request.result = None if outcome is None else {"outcome": outcome}
        return job.id


def test_a_run_that_crashed_can_be_run_again_by_a_platform_admin_with_step_up(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    crashed = _end_run(factory, platform, "error")
    root, c_admin = platform.accounts["platform"], platform.accounts["c_admin"]
    url = f"/deletion-requests/{platform.c_request}/retry"
    root_token = login(api, root)
    assert api.post(url, headers=bearer(root_token)).status_code == 403  # step-up required
    c_token = login(api, c_admin)
    hospital = api.post(url, headers=bearer(c_token, step_up(api, c_admin, c_token)))
    assert hospital.status_code == 403  # hospital admins cannot start jobs

    retried = api.post(url, headers=bearer(root_token, step_up(api, root, root_token)))
    assert retried.status_code == 200, retried.text
    body = retried.json()
    assert body["status"] == "approved"
    assert body["result"] is None
    assert body["unlearn_job_id"] not in (None, str(crashed))
    with factory() as session:
        job = session.get(Job, body["unlearn_job_id"])
        assert job is not None
        assert (job.type, job.status, job.training_job_id) == (
            "unlearn",
            "queued",
            platform.training_job,
        )
        entry = session.scalars(select(AuditLog).where(AuditLog.action == "deletion.retried")).one()
        assert entry.payload["previous_job_id"] == str(crashed)
        assert entry.payload["unlearn_job_id"] == body["unlearn_job_id"]
        assert entry.actor_id == root.user_id
        assert verify_chain(session).ok
    again = api.post(url, headers=bearer(root_token, step_up(api, root, root_token)))
    assert again.status_code == 409  # it is running again, not failed


@pytest.mark.parametrize(
    ("status", "outcome"),
    [("failed", "not_promoted"), ("rejected", None), ("completed", "promoted")],
)
def test_a_verdict_is_final_and_cannot_be_run_again(
    api: TestClient, factory: SessionFactory, platform_settings: Settings, status: str, outcome: str
) -> None:
    """No strategy passing verification, a rejection or a completed deletion is an outcome."""
    platform = seed_platform(factory, platform_settings)
    _end_run(factory, platform, outcome, status=status)
    root = platform.accounts["platform"]
    token = login(api, root)
    refused = api.post(
        f"/deletion-requests/{platform.c_request}/retry",
        headers=bearer(token, step_up(api, root, token)),
    )
    assert refused.status_code == 409
    assert "error or was interrupted" in refused.json()["detail"]


def test_an_interrupted_run_on_an_older_model_needs_a_new_request(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    with transaction(factory) as session:
        older = Job(type="fl_training", status="succeeded", params={"config": "test.yaml"})
        session.add(older)
        session.flush()
        older_id = older.id
    _end_run(factory, platform, "interrupted", training_job=older_id)
    root = platform.accounts["platform"]
    token = login(api, root)
    refused = api.post(
        f"/deletion-requests/{platform.c_request}/retry",
        headers=bearer(token, step_up(api, root, token)),
    )
    assert refused.status_code == 409
    assert "active model changed" in refused.json()["detail"]
