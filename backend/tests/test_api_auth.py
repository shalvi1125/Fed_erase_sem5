"""Prompt 4: invitations, password + TOTP MFA, refresh rotation, CSRF, logout, limits."""

import time
from urllib.parse import parse_qs, urlparse

import pytest
from conftest import flush_test_redis
from fastapi.testclient import TestClient
from platform_helpers import Account, bearer, login, make_account
from sqlalchemy import func, select

from federase.api.app import create_app
from federase.api.routes.auth import CSRF_COOKIE, CSRF_HEADER, REFRESH_COOKIE
from federase.core.config import Settings
from federase.core.security import TOTP_STEP_SECONDS, totp_code
from federase.db.accounts import create_hospital
from federase.db.audit import verify_chain
from federase.db.models import AuditLog
from federase.db.session import SessionFactory, transaction

pytestmark = pytest.mark.integration


def _admin(factory: SessionFactory, settings: Settings) -> Account:
    return make_account(factory, settings, email="root@test.invalid", role="platform_admin")


def _audit_head(factory: SessionFactory) -> int:
    with factory() as session:
        return int(session.scalar(select(func.coalesce(func.max(AuditLog.id), 0))) or 0)


def _actions_since(factory: SessionFactory, since: int) -> list[str]:
    with factory() as session:
        query = select(AuditLog.action).where(AuditLog.id > since).order_by(AuditLog.id)
        return list(session.scalars(query))


def _cookies(refresh: str, csrf: str) -> dict[str, str]:
    """Explicit Cookie header (takes precedence over the client's cookie jar)."""
    return {"Cookie": f"{REFRESH_COOKIE}={refresh}; {CSRF_COOKIE}={csrf}"}


def test_invitation_password_mfa_enrolment_and_login(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    admin = _admin(factory, platform_settings)
    token = login(api, admin)
    with transaction(factory) as session:
        hospital_id = create_hospital(session, slug="hospital_a", name="Test A").id
    response = api.post(
        "/admin/invitations",
        json={
            "email": "New.Admin@Test.invalid",
            "role": "hospital_admin",
            "hospital_id": str(hospital_id),
        },
        headers=bearer(token),
    )
    assert response.status_code == 201, response.text
    url = response.json()["invite_url"]
    assert url.startswith(platform_settings.frontend_origin + "/invite#token=")
    invite = parse_qs(urlparse(url).fragment)["token"][0]
    assert invite not in api.get("/admin/invitations", headers=bearer(token)).text  # shown once

    for weak, reason in (("short", "characters"), ("aaaaaaaaaaaaaaaa", "repetitive")):
        refused = api.post("/auth/invitations/accept", json={"token": invite, "password": weak})
        assert refused.status_code == 400
        assert reason in refused.json()["detail"]
    password = "a long and varied test passphrase"
    accepted = api.post("/auth/invitations/accept", json={"token": invite, "password": password})
    assert accepted.status_code == 201, accepted.text
    assert accepted.json()["email"] == "new.admin@test.invalid"
    assert accepted.json()["mfa_enabled"] is False
    reused = api.post("/auth/invitations/accept", json={"token": invite, "password": password})
    assert reused.status_code == 400

    step = api.post("/auth/login", json={"email": "new.admin@test.invalid", "password": password})
    assert step.json()["status"] == "mfa_enrollment_required"
    enrol = step.json()["mfa_token"]
    wrong_kind = api.post("/auth/mfa/verify", json={"mfa_token": enrol, "code": "000000"})
    assert wrong_kind.status_code == 401  # an enrolment token is not a login MFA token
    setup = api.post("/auth/mfa/setup", json={"mfa_token": enrol})
    assert setup.status_code == 200
    secret = setup.json()["secret"]
    assert setup.json()["otpauth_uri"].startswith("otpauth://totp/")
    current = int(time.time()) // TOTP_STEP_SECONDS
    stale = totp_code(secret, current - 5)
    assert (
        api.post("/auth/mfa/confirm", json={"mfa_token": enrol, "code": stale}).status_code == 401
    )
    code = totp_code(secret, current)
    good = api.post("/auth/mfa/confirm", json={"mfa_token": enrol, "code": code})
    assert good.status_code == 200, good.text
    me = api.get("/auth/me", headers=bearer(good.json()["access_token"]))
    assert me.json()["mfa_enabled"] is True
    assert me.json()["hospital_id"] == str(hospital_id)
    assert api.post("/auth/mfa/setup", json={"mfa_token": enrol}).status_code == 401

    again = api.post("/auth/login", json={"email": "new.admin@test.invalid", "password": password})
    assert again.json()["status"] == "mfa_required"
    mfa = again.json()["mfa_token"]
    replay = api.post("/auth/mfa/verify", json={"mfa_token": mfa, "code": code})
    assert replay.status_code == 401  # the enrolment code cannot be used twice
    fresh = totp_code(secret, current + 1)
    assert api.post("/auth/mfa/verify", json={"mfa_token": mfa, "code": fresh}).status_code == 200


def test_wrong_password_and_unknown_account_look_the_same(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    admin = _admin(factory, platform_settings)
    since = _audit_head(factory)
    wrong = api.post("/auth/login", json={"email": admin.email, "password": "not the password!"})
    unknown = api.post(
        "/auth/login", json={"email": "nobody@test.invalid", "password": "whatever-12345"}
    )
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    assert _actions_since(factory, since) == ["auth.login_failed", "auth.login_failed"]


def test_refresh_rotation_reuse_detection_csrf_and_logout(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    admin = _admin(factory, platform_settings)
    access = login(api, admin)
    first, csrf = api.cookies.get(REFRESH_COOKIE), api.cookies.get(CSRF_COOKIE)
    assert first
    assert csrf
    origin = {"Origin": platform_settings.frontend_origin}

    assert api.post("/auth/refresh").status_code == 403  # no CSRF header
    evil = {CSRF_HEADER: csrf, "Origin": "https://evil.example"}
    assert api.post("/auth/refresh", headers=evil).status_code == 403
    assert api.post("/auth/refresh", headers={CSRF_HEADER: "0" * 64}).status_code == 403

    rotated = api.post("/auth/refresh", headers={CSRF_HEADER: csrf, **origin})
    assert rotated.status_code == 200, rotated.text
    second_access = rotated.json()["access_token"]
    second = api.cookies.get(REFRESH_COOKIE)
    assert second
    assert second != first
    assert rotated.json()["csrf_token"] == csrf
    assert api.get("/auth/me", headers=bearer(second_access)).status_code == 200

    # Presenting the rotated-out token again is treated as theft: the family dies.
    api.cookies.clear()
    stolen = api.post("/auth/refresh", headers={CSRF_HEADER: csrf, **_cookies(first, csrf)})
    assert stolen.status_code == 401
    for token in (access, second_access):
        assert api.get("/auth/me", headers=bearer(token)).status_code == 401
    legit = api.post("/auth/refresh", headers={CSRF_HEADER: csrf, **_cookies(second, csrf)})
    assert legit.status_code == 401

    third = login(api, admin)  # a new family
    out = api.post("/auth/logout", headers={CSRF_HEADER: api.cookies.get(CSRF_COOKIE) or ""})
    assert out.status_code == 204
    assert api.get("/auth/me", headers=bearer(third)).status_code == 401
    with factory() as session:
        assert verify_chain(session).ok


def test_session_cookie_and_security_headers(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    admin = _admin(factory, platform_settings)
    step = api.post("/auth/login", json={"email": admin.email, "password": admin.password})
    verified = api.post(
        "/auth/mfa/verify", json={"mfa_token": step.json()["mfa_token"], "code": admin.next_code()}
    )
    cookies = verified.headers.get_list("set-cookie")
    refresh = next(c for c in cookies if c.startswith(REFRESH_COOKIE + "="))
    for attribute in ("HttpOnly", "Secure", "SameSite=strict", "Path=/auth"):
        assert attribute in refresh
    csrf = next(c for c in cookies if c.startswith(CSRF_COOKIE + "="))
    assert "HttpOnly" not in csrf
    assert "Secure" in csrf
    assert "SameSite=strict" in csrf
    assert verified.headers["cache-control"] == "no-store"
    assert verified.headers["x-content-type-options"] == "nosniff"
    assert verified.headers["x-frame-options"] == "DENY"
    assert "default-src 'none'" in verified.headers["content-security-policy"]


def test_rate_limits_login_per_account_and_public_form(platform_settings: Settings) -> None:
    flush_test_redis(platform_settings)
    limited = platform_settings.model_copy(update={"auth_rate_limit": 3, "public_rate_limit": 2})
    with TestClient(create_app(limited), base_url="https://testserver") as client:
        body = {"email": "nobody@test.invalid", "password": "wrong password 1"}
        codes = [client.post("/auth/login", json=body).status_code for _ in range(4)]
        assert codes == [401, 401, 401, 429]
        assert int(client.post("/auth/login", json=body).headers["retry-after"]) >= 1
        form = {"name": "A", "email": "a@test.invalid", "organization": "B", "message": "hello"}
        public = [client.post("/public/access-requests", json=form).status_code for _ in range(3)]
        assert public == [202, 202, 429]
    flush_test_redis(platform_settings)


def test_session_refresh_has_its_own_browsing_limit(platform_settings: Settings) -> None:
    """Every page load refreshes once: more page loads than login attempts are fine."""
    flush_test_redis(platform_settings)
    limited = platform_settings.model_copy(update={"auth_rate_limit": 3, "session_rate_limit": 6})
    with TestClient(create_app(limited), base_url="https://testserver") as client:
        codes = [client.post("/auth/refresh").status_code for _ in range(7)]
        assert 429 not in codes[:6], codes  # twice the login limit, still not limited
        assert codes[6] == 429
        assert int(client.post("/auth/refresh").headers["retry-after"]) >= 1
    flush_test_redis(platform_settings)


def test_cors_allows_only_the_frontend_origin(api: TestClient, platform_settings: Settings) -> None:
    preflight = {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-csrf-token",
    }
    allowed = {"Origin": platform_settings.frontend_origin, **preflight}
    ok = api.options("/auth/refresh", headers=allowed)
    assert ok.headers["access-control-allow-origin"] == platform_settings.frontend_origin
    assert ok.headers["access-control-allow-credentials"] == "true"
    evil = api.options("/auth/refresh", headers={**allowed, "Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers
