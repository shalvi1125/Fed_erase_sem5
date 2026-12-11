"""Prompt 4: every route, tried by hospital A's admin against hospital C's data.

The attacker holds a valid session *and* a fresh step-up token, so a refusal
comes from tenant scoping or roles, not from missing authentication. For each
route the response must have an allowed status, must not contain any of C's
identifiers or private payloads, and must leave C's deletion request untouched.
``test_every_route_is_probed`` fails when a route is added without a probe.
"""

from dataclasses import dataclass
from typing import Any

import pytest
from fastapi.testclient import TestClient
from platform_helpers import Platform, bearer, login, seed_platform, step_up

from federase.api.app import create_app
from federase.core.config import Settings
from federase.db.models import DeletionRequest
from federase.db.session import SessionFactory

pytestmark = pytest.mark.integration


@dataclass(frozen=True)
class Probe:
    """One request by hospital A's admin; path parameters are filled with C's ids."""

    method: str
    path: str
    allowed: frozenset[int]
    body: dict[str, Any] | None = None
    note: str = ""


def _p(method: str, path: str, *allowed: int, body: dict[str, Any] | None = None) -> Probe:
    return Probe(method, path, frozenset(allowed), body)


DENIED = (403, 404)
PROBES = [
    # Not tenant data: health, the public form, and endpoints acting on the caller only.
    _p("GET", "/health", 200, 503),
    _p(
        "POST",
        "/public/access-requests",
        202,
        body={"name": "x", "email": "x@test.invalid", "organization": "y", "message": "z"},
    ),
    _p("POST", "/auth/invitations/accept", 400, body={"token": "x" * 43, "password": "y" * 16}),
    _p(
        "POST", "/auth/login", 401, body={"email": "admin-c@test.invalid", "password": "guess-1234"}
    ),
    _p("POST", "/auth/mfa/setup", 401, body={"mfa_token": "x" * 40}),
    _p("POST", "/auth/mfa/confirm", 401, body={"mfa_token": "x" * 40, "code": "123456"}),
    _p("POST", "/auth/mfa/verify", 401, body={"mfa_token": "x" * 40, "code": "123456"}),
    _p("POST", "/auth/refresh", 403),  # A's own cookie without the CSRF header
    _p("POST", "/auth/logout", 403),
    _p("POST", "/auth/step-up", 403, body={"password": "wrong password!", "code": "123456"}),
    _p("GET", "/auth/me", 200),
    # Platform administration: role-gated.
    _p("GET", "/admin/access-requests", 403),
    _p("POST", "/admin/invitations", 403, body={"email": "x@test.invalid", "role": "auditor"}),
    _p("GET", "/admin/invitations", 403),
    # Tenant data.
    _p("GET", "/hospitals", 200),
    _p("GET", "/hospitals/{hospital_id}", 404),
    _p("GET", "/hospitals/{hospital_id}/contributions", 404),
    _p("POST", "/hospitals/{hospital_id}/rejoin", 403),
    _p("GET", "/models/versions", 200),
    _p("GET", "/models/active", 200),
    _p("GET", "/jobs/training/configs", 403),
    # Public MedMNIST facts and test-split examples (404 until the dataset is downloaded).
    _p("GET", "/datasets/{dataset}/preview", 200, 404),
    _p("POST", "/jobs/training", 403, body={"config": "pathmnist_unlearning_demo.yaml"}),
    _p("GET", "/jobs", 200),
    _p("GET", "/jobs/{job_id}", 404),
    _p("GET", "/jobs/{job_id}/events/history", 404),
    _p("GET", "/jobs/{job_id}/events", 404),
    _p("GET", "/jobs/{job_id}/theater", 404),
    _p("GET", "/jobs/{job_id}/report", 404),
    _p("POST", "/deletion-requests", 201, body={"reason": "own hospital only"}),
    _p("GET", "/deletion-requests", 200),
    _p("GET", "/deletion-requests/{request_id}", 404),
    _p("POST", "/deletion-requests/{request_id}/submit", *DENIED),
    _p("POST", "/deletion-requests/{request_id}/approve", 403, body={"note": "x"}),
    _p("POST", "/deletion-requests/{request_id}/reject", 403, body={"note": "x"}),
    _p("POST", "/deletion-requests/{request_id}/retry", 403),
    _p("GET", "/audit", 200),
    _p("GET", "/audit/verify", 403),
]


def test_every_route_is_probed(platform_settings: Settings) -> None:
    """Routes come from the OpenAPI document (FastAPI mounts routers lazily)."""
    paths = create_app(platform_settings).openapi()["paths"]
    routes = {(method.upper(), path) for path, operations in paths.items() for method in operations}
    assert len(routes) == len(PROBES)
    probed = {(probe.method, probe.path) for probe in PROBES}
    assert routes - probed == set(), "add a cross-tenant probe for every new route"
    assert probed - routes == set(), "a probe names a route that no longer exists"


def _url(path: str, platform: Platform) -> str:
    return path.format(
        hospital_id=platform.hospitals["hospital_c"],
        job_id=platform.c_unlearn_job,
        request_id=platform.c_request,
        dataset="pathmnist",
    )


@pytest.mark.parametrize("probe", PROBES, ids=lambda p: f"{p.method} {p.path}")
def test_hospital_a_cannot_reach_hospital_c(
    probe: Probe, api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    attacker = platform.accounts["a_admin"]
    token = login(api, attacker)
    headers = bearer(token, step_up(api, attacker, token))
    response = api.request(
        probe.method, _url(probe.path, platform), json=probe.body, headers=headers
    )

    assert response.status_code in probe.allowed, response.text
    for private in platform.private_ids():
        assert private not in response.text, f"leaked {private!r}"
    with factory() as session:
        request = session.get(DeletionRequest, platform.c_request)
        assert request is not None
        assert request.status == "submitted"
        assert request.decided_by is None


def test_hospital_a_sees_its_own_rows_and_shared_ones(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    """The scoping is not just 'deny everything': A's and platform-wide data stay visible."""
    platform = seed_platform(factory, platform_settings)
    token = login(api, platform.accounts["a_admin"])
    a = str(platform.hospitals["hospital_a"])
    assert [h["id"] for h in api.get("/hospitals", headers=bearer(token)).json()] == [a]
    contributions = api.get(f"/hospitals/{a}/contributions", headers=bearer(token)).json()
    assert [c["client_id"] for c in contributions] == ["hospital_a"]
    jobs = api.get("/jobs", headers=bearer(token)).json()
    assert [j["id"] for j in jobs] == [str(platform.training_job)]
    history = api.get(f"/jobs/{platform.training_job}/events/history", headers=bearer(token))
    assert [e["id"] for e in history.json()] == [1, 2, 3, 5]  # C's client update (4) hidden
    stream = api.get(f"/jobs/{platform.training_job}/events", headers=bearer(token))
    assert [line for line in stream.text.splitlines() if line.startswith("id: ")] == [
        "id: 1",
        "id: 2",
        "id: 3",
        "id: 5",
    ]
    platform_token = login(api, platform.accounts["platform"])
    everything = api.get(
        f"/jobs/{platform.training_job}/events/history", headers=bearer(platform_token)
    )
    assert [e["id"] for e in everything.json()] == [1, 2, 3, 4, 5]
