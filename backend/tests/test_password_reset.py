from datetime import timedelta
from http.cookies import SimpleCookie

import pytest
from sqlalchemy import select, update

from app import config
from app.database import SessionLocal
from app.models import OtpCode
from app.models.endpoint import utcnow
from app.services import ratelimit
from app.services.ratelimit import MemoryRateLimiter

EMAIL = "reset@example.com"
OLD = "old-password-123"
NEW = "brand-new-password-456"


@pytest.fixture
def sent(monkeypatch):
    """Every email the app would have sent: (address, code, purpose)."""
    log: list[tuple[str, str, str]] = []

    async def fake_send(to: str, code: str, purpose: str = "login") -> None:
        log.append((to, code, purpose))

    monkeypatch.setattr("app.routers.auth.send_otp_email", fake_send)
    return log


def last_code(sent, purpose: str) -> str:
    return next(code for _, code, p in reversed(sent) if p == purpose)


def cookie_headers(response) -> dict[str, str]:
    cookie = SimpleCookie()
    cookie.load(response.headers["set-cookie"])
    return {"Cookie": f"{config.COOKIE_NAME}={cookie[config.COOKIE_NAME].value}"}


async def register(client, sent) -> dict[str, str]:
    r = await client.post("/api/auth/signup", json={"email": EMAIL, "password": OLD})
    assert r.status_code == 200, r.text
    r = await client.post(
        "/api/auth/verify-otp", json={"email": EMAIL, "otp": last_code(sent, "login")}
    )
    assert r.status_code == 200, r.text
    return cookie_headers(r)


async def forgot(client, email=EMAIL, headers=None):
    return await client.post("/api/auth/forgot-password", json={"email": email}, headers=headers)


async def reset(client, otp: str, password: str = NEW, email: str = EMAIL):
    return await client.post(
        "/api/auth/reset-password", json={"email": email, "otp": otp, "new_password": password}
    )


async def test_full_reset_flow(client, sent):
    await register(client, sent)

    r = await forgot(client)
    assert r.json() == {"sent": True}
    assert sent[-1][2] == "reset"

    async with SessionLocal() as db:
        purposes = list((await db.execute(select(OtpCode.purpose))).scalars())
    assert purposes == ["reset"]  # the login code was used up at registration

    r = await reset(client, last_code(sent, "reset"))
    assert r.status_code == 200
    assert r.json() == {"reset": True}


async def test_old_password_stops_working_and_new_one_works(client, sent):
    await register(client, sent)
    await forgot(client)
    await reset(client, last_code(sent, "reset"))

    old = await client.post("/api/auth/login", json={"email": EMAIL, "password": OLD})
    assert old.status_code == 401

    new = await client.post("/api/auth/login", json={"email": EMAIL, "password": NEW})
    assert new.status_code == 200
    assert new.json() == {"otp_required": True}
    ok = await client.post(
        "/api/auth/verify-otp", json={"email": EMAIL, "otp": last_code(sent, "login")}
    )
    assert ok.status_code == 200


async def test_reset_signs_out_every_session(client, sent):
    session = await register(client, sent)
    assert (await client.get("/api/auth/me", headers=session)).status_code == 200

    await forgot(client)
    await reset(client, last_code(sent, "reset"))

    assert (await client.get("/api/auth/me", headers=session)).status_code == 401


async def test_reset_does_not_log_you_in(client, sent):
    await register(client, sent)
    await forgot(client)
    r = await reset(client, last_code(sent, "reset"))
    assert "set-cookie" not in r.headers


async def test_unknown_email_gets_the_same_answer_and_no_email(client, sent):
    r = await forgot(client, "nobody@example.com")
    assert r.status_code == 200
    assert r.json() == {"sent": True}
    assert sent == []


async def test_unverified_accounts_get_no_reset_email(client, sent):
    await client.post("/api/auth/signup", json={"email": EMAIL, "password": OLD})
    assert [p for _, _, p in sent] == ["login"]  # only the signup code

    r = await forgot(client)
    assert r.json() == {"sent": True}
    assert [p for _, _, p in sent] == ["login"]  # still nothing new


async def test_a_second_request_inside_the_cooldown_is_silent(client, sent):
    await register(client, sent)
    first = await forgot(client)
    second = await forgot(client)

    assert first.status_code == second.status_code == 200
    assert first.json() == second.json() == {"sent": True}
    assert sum(1 for _, _, p in sent if p == "reset") == 1


async def test_five_wrong_codes_lock_the_code(client, sent):
    await register(client, sent)
    await forgot(client)
    code = last_code(sent, "reset")
    wrong = "111111" if code != "111111" else "222222"

    for _ in range(5):
        assert (await reset(client, wrong)).status_code == 400
    assert (await reset(client, code)).status_code == 429  # the right code is refused too


async def test_expired_code_is_rejected(client, sent):
    await register(client, sent)
    await forgot(client)
    async with SessionLocal() as db:
        await db.execute(update(OtpCode).values(expires_at=utcnow() - timedelta(minutes=1)))
        await db.commit()

    assert (await reset(client, last_code(sent, "reset"))).status_code == 400


async def test_a_login_code_cannot_reset_a_password(client, sent):
    await register(client, sent)
    await client.post("/api/auth/login", json={"email": EMAIL, "password": OLD})  # sends a login code

    r = await reset(client, last_code(sent, "login"))
    assert r.status_code == 400


async def test_a_reset_code_cannot_log_you_in(client, sent):
    await register(client, sent)
    await forgot(client)

    r = await client.post(
        "/api/auth/verify-otp", json={"email": EMAIL, "otp": last_code(sent, "reset")}
    )
    assert r.status_code == 400


async def test_a_reset_request_keeps_a_pending_login_code(client, sent):
    await register(client, sent)
    await client.post("/api/auth/login", json={"email": EMAIL, "password": OLD})
    login_code = last_code(sent, "login")

    await forgot(client)  # must not wipe the login code

    r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": login_code})
    assert r.status_code == 200


async def test_a_code_is_single_use(client, sent):
    await register(client, sent)
    await forgot(client)
    code = last_code(sent, "reset")

    assert (await reset(client, code)).status_code == 200
    assert (await reset(client, code, password="another-password-789")).status_code == 400


async def test_unknown_email_cannot_reset(client):
    assert (await reset(client, "123456", email="ghost@example.com")).status_code == 400


@pytest.mark.parametrize("password", ["short", "x" * 129])
async def test_new_password_rules(client, sent, password):
    await register(client, sent)
    await forgot(client)
    assert (await reset(client, last_code(sent, "reset"), password=password)).status_code == 422


async def test_reset_requests_are_limited_per_address(client, sent, monkeypatch):
    await register(client, sent)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(config, "TRUSTED_PROXY_HOPS", 1)  # read the caller address from X-Forwarded-For
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    # a different caller address per batch, so only the per-email limit is being tested
    known = [
        (await forgot(client, headers={"X-Forwarded-For": "203.0.113.1"})).status_code
        for _ in range(6)
    ]
    assert known == [200, 200, 200, 200, 200, 429]

    ghost = [
        (await forgot(client, "ghost@example.com", headers={"X-Forwarded-For": "203.0.113.2"})).status_code
        for _ in range(6)
    ]
    assert ghost == [200, 200, 200, 200, 200, 429]  # same behaviour for an address with no account