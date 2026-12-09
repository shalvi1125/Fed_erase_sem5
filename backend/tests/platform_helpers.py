"""Test-only helpers for the platform API: accounts with TOTP, login, seeded tenants.

All data here is test fixture data (CLAUDE.md rule 1): it lives only in tests/.
"""

import time
import uuid
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any

import httpx2
from fastapi.testclient import TestClient

from federase.core.config import Settings
from federase.core.security import (
    TOTP_STEP_SECONDS,
    encrypt_secret,
    issue_token,
    new_totp_secret,
    totp_code,
    utc_now,
)
from federase.db.accounts import create_hospital, create_user
from federase.db.models import (
    ContributionRow,
    DeletionRequest,
    Job,
    JobEvent,
    MfaSecret,
    ModelVersionRow,
)
from federase.db.session import SessionFactory, transaction

Client = TestClient | httpx2.Client
PASSWORD = "test-only passphrase 4 platform"
PRIVATE_MARKER = "hospital-c-private-marker"


@dataclass
class Account:
    """A test user and the client-side TOTP state needed to sign in."""

    user_id: uuid.UUID
    email: str
    role: str
    hospital_id: uuid.UUID | None
    totp_secret: str | None
    password: str = PASSWORD
    last_step: int = 0

    def next_code(self) -> str:
        """A TOTP code for a time step not used before (at most 3 per 30 s window)."""
        if self.totp_secret is None:
            raise ValueError("account has no MFA")
        current = int(time.time()) // TOTP_STEP_SECONDS
        step = max(self.last_step + 1, current - 1)
        if step > current + 1:
            raise RuntimeError("all TOTP steps of this window are used; redesign the test")
        self.last_step = step
        return totp_code(self.totp_secret, step)


def make_account(
    factory: SessionFactory,
    settings: Settings,
    *,
    email: str,
    role: str,
    hospital_id: uuid.UUID | None = None,
    mfa: bool = True,
) -> Account:
    """Create a user through the real account code, with a confirmed TOTP secret."""
    with transaction(factory) as session:
        user = create_user(
            session, email=email, password=PASSWORD, role=role, hospital_id=hospital_id, via="test"
        )
        secret = None
        if mfa:
            secret = new_totp_secret()
            session.add(
                MfaSecret(
                    user_id=user.id,
                    secret_encrypted=encrypt_secret(settings, secret),
                    confirmed_at=utc_now(),
                )
            )
            user.mfa_enabled = True
        return Account(user.id, user.email, role, hospital_id, secret)


def login(client: Client, account: Account) -> str:
    """Password + TOTP login through the API; returns the access token."""
    response = client.post(
        "/auth/login", json={"email": account.email, "password": account.password}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    if body["status"] == "authenticated":
        return str(body["session"]["access_token"])
    assert body["status"] == "mfa_required", body
    response = client.post(
        "/auth/mfa/verify", json={"mfa_token": body["mfa_token"], "code": account.next_code()}
    )
    assert response.status_code == 200, response.text
    return str(response.json()["access_token"])


def step_up(client: Client, account: Account, token: str) -> str:
    """Obtain a step-up token (password + fresh TOTP)."""
    response = client.post(
        "/auth/step-up",
        json={"password": account.password, "code": account.next_code()},
        headers=bearer(token),
    )
    assert response.status_code == 200, response.text
    return str(response.json()["step_up_token"])


def bearer(token: str, step_up_token: str | None = None) -> dict[str, str]:
    """Authorization (and optional step-up) headers."""
    headers = {"Authorization": f"Bearer {token}"}
    if step_up_token is not None:
        headers["X-Step-Up-Token"] = step_up_token
    return headers


@dataclass
class Platform:
    """Seeded tenants: hospitals A/B/C, a trained model, and hospital C's private rows."""

    hospitals: dict[str, uuid.UUID]
    training_job: uuid.UUID
    c_unlearn_job: uuid.UUID
    c_request: uuid.UUID
    accounts: dict[str, Account] = field(default_factory=dict)

    def private_ids(self) -> list[str]:
        """Strings that must never appear in hospital A's responses."""
        return [
            str(self.hospitals["hospital_c"]),
            str(self.c_unlearn_job),
            str(self.c_request),
            PRIVATE_MARKER,
        ]


def _event(
    job: uuid.UUID, seq: int, kind: str, hospital: uuid.UUID | None, **payload: Any
) -> JobEvent:
    return JobEvent(
        job_id=job, seq=seq, type=kind, ts=utc_now(), hospital_id=hospital, payload=payload
    )


def seed_platform(factory: SessionFactory, settings: Settings) -> Platform:
    """Hospitals, users, a finished training job + active model, and C's private data."""
    with transaction(factory) as session:
        hospitals = {
            slug: create_hospital(session, slug=slug, name=f"Test {slug}").id
            for slug in ("hospital_a", "hospital_b", "hospital_c")
        }
        a, c = hospitals["hospital_a"], hospitals["hospital_c"]
        now = utc_now()
        training = Job(
            type="fl_training",
            status="succeeded",
            params={"config": "test.yaml"},
            result={"participants": sorted(hospitals), "excluded": []},
            started_at=now,
            finished_at=now,
        )
        session.add(training)
        session.flush()
        session.add(
            ModelVersionRow(
                training_job_id=training.id,
                version=0,
                strategy="fedavg",
                status="active",
                state_sha256="0" * 64,
                checkpoint="checkpoints/test/round_001.json",
                test_accuracy=0.5,
                created_by_job_id=training.id,
            )
        )
        session.add_all(
            [
                _event(training.id, 1, "job.started", None),
                _event(training.id, 2, "fl.round_started", None, round=1),
                _event(training.id, 3, "fl.client_update", a, round=1, client_id="hospital_a"),
                _event(training.id, 4, "fl.client_update", c, round=1, note=PRIVATE_MARKER),
                _event(training.id, 5, "job.succeeded", None),
            ]
        )
        for slug, hospital in (("hospital_a", a), ("hospital_c", c)):
            session.add(
                ContributionRow(
                    training_job_id=training.id,
                    hospital_id=hospital,
                    run_id="test-run",
                    client_id=slug,
                    round_index=1,
                    num_samples=10,
                    weight=0.5,
                    update_l2_norm=1.0,
                    weighted_delta_l2_norm=0.5,
                    layer_l2_norms={},
                    recorded_at=now,
                )
            )
        unlearn = Job(
            type="unlearn",
            status="succeeded",
            hospital_id=c,
            training_job_id=training.id,
            params={"note": PRIVATE_MARKER},
            started_at=now,
            finished_at=now,
        )
        session.add(unlearn)
        session.flush()
        session.add(_event(unlearn.id, 1, "policy.decided", c, note=PRIVATE_MARKER))
    platform = Platform(hospitals, training.id, unlearn.id, uuid.uuid4())
    platform.accounts = {
        "platform": make_account(
            factory, settings, email="root@test.invalid", role="platform_admin"
        ),
        "platform2": make_account(
            factory, settings, email="root2@test.invalid", role="platform_admin"
        ),
        "a_admin": make_account(
            factory, settings, email="admin-a@test.invalid", role="hospital_admin", hospital_id=a
        ),
        "c_admin": make_account(
            factory, settings, email="admin-c@test.invalid", role="hospital_admin", hospital_id=c
        ),
    }
    with transaction(factory) as session:
        request = DeletionRequest(
            hospital_id=c,
            requested_by=platform.accounts["c_admin"].user_id,
            status="submitted",
            reason=f"test request {PRIVATE_MARKER}",
            training_job_id=training.id,
            submitted_at=now,
        )
        session.add(request)
        session.flush()
        platform.c_request = request.id
    return platform


def expired_step_up(settings: Settings, account: Account) -> str:
    """A step-up token issued 6 minutes ago (lifetime 5 minutes): expired."""
    return issue_token(
        settings,
        subject=str(account.user_id),
        kind="step_up",
        lifetime=timedelta(minutes=settings.step_up_minutes),
        now=utc_now() - timedelta(minutes=settings.step_up_minutes + 1),
    )
