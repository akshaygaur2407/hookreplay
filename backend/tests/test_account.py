import asyncio
from http.cookies import SimpleCookie

import pytest
from sqlalchemy import func, select

from app import config
from app.database import SessionLocal
from app.models import (
    AuthSession,
    ChaosAttempt,
    ChaosRun,
    Endpoint,
    Event,
    OtpCode,
    Replay,
    User,
)
from app.services import chaos, ratelimit
from app.services.ratelimit import MemoryRateLimiter

EMAIL = "acct@example.com"
PASSWORD = "current-password-123"
NEW = "a-brand-new-password-456"


def cookie_headers(response) -> dict[str, str]:
    cookie = SimpleCookie()
    cookie.load(response.headers["set-cookie"])
    return {"Cookie": f"{config.COOKIE_NAME}={cookie[config.COOKIE_NAME].value}"}


async def signup_session(client, outbox, email=EMAIL, password=PASSWORD) -> dict[str, str]:
    r = await client.post("/api/auth/signup", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    r = await client.post("/api/auth/verify-otp", json={"email": email, "otp": outbox[email]})
    assert r.status_code == 200, r.text
    return cookie_headers(r)


async def login_session(client, outbox, email=EMAIL, password=PASSWORD) -> dict[str, str]:
    r = await client.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    r = await client.post("/api/auth/verify-otp", json={"email": email, "otp": outbox[email]})
    assert r.status_code == 200, r.text
    return cookie_headers(r)


async def change(client, headers, current=PASSWORD, new=NEW):
    return await client.post(
        "/api/auth/change-password",
        json={"current_password": current, "new_password": new},
        headers=headers,
    )


async def delete_account(client, headers, password=PASSWORD):
    return await client.post("/api/auth/delete-account", json={"password": password}, headers=headers)


async def count(model) -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(model))).scalar_one()


async def test_account_summary_shows_what_would_be_deleted(client, outbox):
    me = await signup_session(client, outbox)
    first = (await client.post("/api/endpoints", headers=me)).json()["slug"]
    await client.post("/api/endpoints", headers=me)
    for _ in range(3):
        await client.post(f"/h/{first}", content=b"x")

    r = await client.get("/api/auth/account", headers=me)
    assert r.status_code == 200
    summary = r.json()
    assert summary["email"] == EMAIL
    assert (summary["endpoints"], summary["requests"], summary["sessions"]) == (2, 3, 1)
    assert summary["created_at"].endswith("Z")


async def test_account_routes_need_a_session(client):
    assert (await client.get("/api/auth/account")).status_code == 401
    assert (await change(client, {})).status_code == 401
    assert (await client.post("/api/auth/sign-out-everywhere")).status_code == 401
    assert (await client.post("/api/auth/delete-account", json={"password": "x"})).status_code == 401


async def test_changing_the_password_keeps_this_session_and_ends_the_others(client, outbox):
    first = await signup_session(client, outbox)
    second = await login_session(client, outbox)

    r = await change(client, first)
    assert r.status_code == 200
    assert r.json() == {"changed": True, "other_sessions_ended": 1}

    assert (await client.get("/api/auth/me", headers=first)).status_code == 200
    assert (await client.get("/api/auth/me", headers=second)).status_code == 401

    old = await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert old.status_code == 401
    new = await client.post("/api/auth/login", json={"email": EMAIL, "password": NEW})
    assert new.status_code == 200


async def test_a_wrong_current_password_changes_nothing(client, outbox):
    me = await signup_session(client, outbox)

    r = await change(client, me, current="not-the-password")
    assert r.status_code == 400  # not 401: the app must not read this as an expired session
    assert "incorrect" in r.json()["detail"]

    assert (await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})).status_code == 200


async def test_the_new_password_must_differ(client, outbox):
    me = await signup_session(client, outbox)
    r = await change(client, me, new=PASSWORD)
    assert r.status_code == 400


@pytest.mark.parametrize("new", ["short", "x" * 129])
async def test_new_password_rules(client, outbox, new):
    me = await signup_session(client, outbox)
    assert (await change(client, me, new=new)).status_code == 422


async def test_password_attempts_are_limited(client, outbox, monkeypatch):
    me = await signup_session(client, outbox)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await change(client, me, current="wrong-password-1")).status_code for _ in range(11)]
    assert codes == [400] * 10 + [429]


async def test_sign_out_everywhere_ends_every_session(client, outbox):
    first = await signup_session(client, outbox)
    second = await login_session(client, outbox)

    r = await client.post("/api/auth/sign-out-everywhere", headers=first)
    assert r.status_code == 200

    assert (await client.get("/api/auth/me", headers=first)).status_code == 401
    assert (await client.get("/api/auth/me", headers=second)).status_code == 401
    assert await count(AuthSession) == 0


async def test_a_wrong_password_deletes_nothing(client, outbox):
    me = await signup_session(client, outbox)
    await client.post("/api/endpoints", headers=me)

    r = await delete_account(client, me, password="not-the-password")
    assert r.status_code == 400
    assert (await client.get("/api/auth/me", headers=me)).status_code == 200
    assert await count(Endpoint) == 1


async def test_deleting_the_account_removes_everything_and_leaves_others_alone(
    client, outbox, bob, make_endpoint
):
    me = await signup_session(client, outbox)
    my_id = (await client.get("/api/auth/me", headers=me)).json()["id"]

    slug = (await client.post("/api/endpoints", headers=me)).json()["slug"]
    endpoint_id = (await client.get(f"/api/endpoints/{slug}", headers=me)).json()["id"]
    event_ids = [(await client.post(f"/h/{slug}", content=b"x")).json()["event_id"] for _ in range(2)]

    async with SessionLocal() as db:
        db.add(Replay(event_id=event_ids[0], target_url="https://x.example/hook", status_code=200, duration_ms=5))
        run = ChaosRun(
            user_id=my_id,
            endpoint_id=endpoint_id,
            event_id=event_ids[0],
            scenario="delay",
            target_url="https://x.example/hook",
            params={},
            status="completed",
        )
        db.add(run)
        await db.flush()
        db.add(
            ChaosAttempt(
                run_id=run.id, seq=1, event_id=event_ids[0], label="Delayed", planned_offset_ms=0, status="done"
            )
        )
        await db.commit()

    bob_slug = await make_endpoint(bob)
    await client.post(f"/h/{bob_slug}", content=b"bob's request")

    r = await delete_account(client, me)
    assert r.status_code == 200
    assert r.json() == {"deleted": True}

    # only the other user's data is left
    assert await count(User) == 1
    assert await count(Endpoint) == 1
    assert await count(Event) == 1
    assert await count(Replay) == 0
    assert await count(ChaosRun) == 0
    assert await count(ChaosAttempt) == 0
    assert await count(OtpCode) == 0
    assert await count(AuthSession) == 1  # bob's

    assert (await client.get("/api/auth/me", headers=me)).status_code == 401
    assert (await client.post(f"/h/{slug}", content=b"x")).status_code == 404
    assert (await client.post(f"/h/{bob_slug}", content=b"still here")).status_code == 200


async def test_a_deleted_email_can_sign_up_again(client, outbox):
    me = await signup_session(client, outbox)
    assert (await delete_account(client, me)).status_code == 200

    again = await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    assert again.status_code == 200


async def test_deletion_attempts_are_limited(client, outbox, monkeypatch):
    me = await signup_session(client, outbox)
    monkeypatch.setattr(config, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(ratelimit, "limiter", MemoryRateLimiter())

    codes = [(await delete_account(client, me, password="wrong-password-1")).status_code for _ in range(6)]
    assert codes == [400] * 5 + [429]


async def test_cancel_user_runs_stops_only_that_users_tasks():
    mine = asyncio.create_task(asyncio.sleep(60))
    theirs = asyncio.create_task(asyncio.sleep(60))
    chaos._active[9001] = chaos.Active(5, 1, mine)
    chaos._active[9002] = chaos.Active(6, 1, theirs)
    try:
        await chaos.cancel_user_runs(5)
        assert mine.cancelled()
        assert not theirs.done()
    finally:
        theirs.cancel()
        await asyncio.gather(theirs, return_exceptions=True)
        chaos._active.pop(9001, None)
        chaos._active.pop(9002, None)