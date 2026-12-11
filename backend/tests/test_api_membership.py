"""A lost invite link can be replaced; a hospital whose data was unlearned can rejoin."""

import pytest
from fastapi.testclient import TestClient
from platform_helpers import bearer, login, seed_platform, step_up
from sqlalchemy import select

from federase.core.config import Settings
from federase.core.security import utc_now
from federase.db.audit import verify_chain
from federase.db.models import AuditLog, DeletionRequest, Invitation
from federase.db.session import SessionFactory, transaction

pytestmark = pytest.mark.integration


def test_a_new_invitation_replaces_an_unused_one(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    token = login(api, platform.accounts["platform"])
    body = {"email": "lost-link@test.invalid", "role": "auditor"}
    first = api.post("/admin/invitations", json=body, headers=bearer(token))
    assert first.status_code == 201, first.text
    second = api.post("/admin/invitations", json=body, headers=bearer(token))
    assert second.status_code == 201, second.text
    with factory() as session:
        rows = session.scalars(
            select(Invitation).where(Invitation.email == "lost-link@test.invalid")
        ).all()
        open_now = [r for r in rows if r.used_at is None and r.expires_at > utc_now()]
        assert len(rows) == 2
        assert len(open_now) == 1  # the old link no longer works
        assert session.scalars(
            select(AuditLog).where(AuditLog.action == "invitation.replaced")
        ).one()


def test_a_withdrawn_hospital_rejoins_with_step_up(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    with transaction(factory) as session:
        request = session.get(DeletionRequest, platform.c_request)
        assert request is not None
        request.status, request.completed_at = "completed", utc_now()
    root = platform.accounts["platform"]
    token = login(api, root)
    c_id = platform.hospitals["hospital_c"]
    listed = {
        h["slug"]: h["withdrawn"] for h in api.get("/hospitals", headers=bearer(token)).json()
    }
    assert listed == {"hospital_a": False, "hospital_b": False, "hospital_c": True}

    url = f"/hospitals/{c_id}/rejoin"
    assert api.post(url, headers=bearer(token)).status_code == 403  # step-up required
    joined = api.post(url, headers=bearer(token, step_up(api, root, token)))
    assert joined.status_code == 200, joined.text
    assert joined.json()["withdrawn"] is False
    again = api.post(url, headers=bearer(token, step_up(api, root, token)))
    assert again.status_code == 409
    with factory() as session:
        assert session.scalars(select(AuditLog).where(AuditLog.action == "hospital.rejoined")).one()
        assert verify_chain(session).ok
