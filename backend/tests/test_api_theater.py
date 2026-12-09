"""Prompt 6: the Unlearning Theater snapshot, the audit target filter and the HTML report."""

import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from platform_helpers import Platform, bearer, login, seed_platform, step_up
from sqlalchemy import update

from federase.api.app import create_app
from federase.core.config import Settings
from federase.core.security import utc_now
from federase.db.models import DeletionRequest, Job, JobEvent
from federase.db.session import SessionFactory, transaction
from federase.jobs.events import DbEventEmitter

pytestmark = pytest.mark.integration


def _link_request(factory: SessionFactory, platform: Platform, decided_by: uuid.UUID) -> None:
    """Make C's request the one behind C's unlearn job, approved by ``decided_by`` just now."""
    with transaction(factory) as session:
        request = session.get(DeletionRequest, platform.c_request)
        assert request is not None
        request.status, request.submitted_at = "running", utc_now()
        request.unlearn_job_id = platform.c_unlearn_job
        request.decided_by, request.decided_at = decided_by, utc_now()


def _theater(api: TestClient, token: str, platform: Platform) -> dict[str, Any]:
    response = api.get(f"/jobs/{platform.c_unlearn_job}/theater", headers=bearer(token))
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_target_hospital_sees_its_theater_with_pseudonymous_peers(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    c_admin, root = platform.accounts["c_admin"], platform.accounts["platform"]
    c_token = login(api, c_admin)
    step_up(api, c_admin, c_token)  # audited step-up, then the submission
    root_token = login(api, root)
    step_up(api, root, root_token)
    _link_request(factory, platform, root.user_id)

    body = _theater(api, c_token, platform)

    shares = {p["key"]: p for p in body["participants"]}
    assert set(shares) == {"hospital_c", "other-1", "other-2"}
    own = shares["hospital_c"]
    assert (own["is_target"], own["is_viewer"], own["pseudonymous"]) == (True, True, False)
    assert own["label"] == "Test hospital_c"
    # Seeded contributions: A and C each 0.5 (weighted norm), B none.
    assert own["influence_share"] == pytest.approx(0.5)
    assert sorted(p["influence_share"] for p in body["participants"]) == pytest.approx(
        [0, 0.5, 0.5]
    )
    assert "hospital_a" not in json.dumps(body["participants"])
    assert [r["round"] for r in body["target_rounds"]] == [1]
    workflow = body["workflow"]
    assert workflow["request_id"] == str(platform.c_request)
    assert workflow["decided_by"] == {"email": root.email, "role": "platform_admin"}
    assert workflow["submit_step_up_at"] is not None
    assert workflow["decide_step_up_at"] is not None
    # The platform admin's step-up is not C's audit data; only its time is shown.
    assert all(entry["target_id"] != str(root.user_id) for entry in body["audit"])
    assert body["report_available"] is False


def test_platform_admin_sees_names_and_audited_event_integrity(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    hospital_c = platform.hospitals["hospital_c"]
    emitter = DbEventEmitter(
        factory, platform.c_unlearn_job, hospital_id=hospital_c, tenant_id=hospital_c
    )
    emitter.emit("verify.metrics", {"passed": True, "failed": [], "distance_ratio": 0.25})
    token = login(api, platform.accounts["platform"])

    body = _theater(api, token, platform)

    assert {p["key"] for p in body["participants"]} == {"hospital_a", "hospital_b", "hospital_c"}
    assert not any(p["pseudonymous"] for p in body["participants"])
    audited = [e for e in body["audit"] if e["action"] == "job.event.verify.metrics"]
    assert len(audited) == 1
    assert audited[0]["event_payload_matches"] is True
    seq = audited[0]["event_seq"]

    # Editing the stored event afterwards is detected against the audit chain.
    with transaction(factory) as session:
        session.execute(
            update(JobEvent)
            .where(JobEvent.job_id == platform.c_unlearn_job, JobEvent.seq == seq)
            .values(payload={"passed": True, "failed": [], "distance_ratio": 0.01})
        )
    tampered = _theater(api, token, platform)
    assert [e["event_payload_matches"] for e in tampered["audit"] if e["event_seq"] == seq] == [
        False
    ]
    # The audit list can be narrowed to the same targets.
    entries = api.get(
        "/audit", params={"target_id": [str(platform.c_unlearn_job)]}, headers=bearer(token)
    ).json()
    assert {e["target_id"] for e in entries} == {str(platform.c_unlearn_job)}


def _minimal_platform_results() -> dict[str, Any]:
    """The keys the report reads, shaped like a platform run's results.json."""
    metrics = {
        "test_accuracy": 0.7,
        "test_loss": 0.8,
        "target_accuracy": 0.6,
        "canary_success": None,
    }
    return {
        "run_id": "run-test",
        "status": "succeeded",
        "started_at": "2026-12-09T00:00:00+00:00",
        "finished_at": "2026-12-09T00:05:00+00:00",
        "seed": 7,
        "config_hash": "0" * 64,
        "git": {"commit": "abc", "dirty": False},
        "labeling_note": "Simulated hospitals; approximate unlearning.",
        "platform": {"target": "hospital_c"},
        "unlearning_inputs": {
            "policy_file": {"path": "policy.yaml", "sha256": "1" * 64},
            "resources_file": {"path": "resources.yaml", "sha256": "2" * 64},
            "urgency": "normal",
        },
        "ladder": {
            "outcome": "not_promoted",
            "original_distance_to_reference": 1.5,
            "total_cost": {"wall_seconds": 1.0},
            "attempts": [],
            "original": metrics,
            "reference": metrics,
            "versions": [],
        },
    }


def test_report_renders_platform_results_with_database_events(
    factory: SessionFactory, platform_settings: Settings, tmp_path: Path
) -> None:
    platform = seed_platform(factory, platform_settings)
    settings = platform_settings.model_copy(update={"experiments_dir": tmp_path})
    results = tmp_path / "results" / "run-test" / "results.json"
    results.parent.mkdir(parents=True)
    results.write_text(json.dumps(_minimal_platform_results()), encoding="utf-8")
    with transaction(factory) as session:
        session.execute(
            update(Job)
            .where(Job.id == platform.c_unlearn_job)
            .values(result={"results": str(results)})
        )
    with TestClient(create_app(settings), base_url="https://testserver") as api:
        token = login(api, platform.accounts["c_admin"])
        assert _theater(api, token, platform)["report_available"] is True
        response = api.get(f"/jobs/{platform.c_unlearn_job}/report", headers=bearer(token))
        other = login(api, platform.accounts["a_admin"])
        denied = api.get(f"/jobs/{platform.c_unlearn_job}/report", headers=bearer(other))

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "default-src 'none'" in response.headers["content-security-policy"]
    assert "hospital_c" in response.text
    assert "policy.decided" in response.text  # the job's events, read from the database
    assert "<script" not in response.text
    assert denied.status_code == 404
