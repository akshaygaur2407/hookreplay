from datetime import timedelta

from sqlalchemy import func, select

from app.database import SessionLocal
from app.models import AuthSession, Endpoint, Event, OtpCode, User
from app.models.endpoint import utcnow
from app.services.cleanup import cleanup_once


async def count(model) -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(model))).scalar_one()


def make_event(endpoint_id: int) -> Event:
    return Event(endpoint_id=endpoint_id, method="POST", path="/", query_string="", headers=[], body=b"x")


async def seed(alice) -> None:
    now = utcnow()
    async with SessionLocal() as db:
        old = Endpoint(slug="old", user_id=alice.id, expires_at=now - timedelta(days=10))
        recent = Endpoint(slug="recent", user_id=alice.id, expires_at=now - timedelta(days=3))
        live = Endpoint(slug="live", user_id=alice.id, expires_at=now + timedelta(days=1))
        db.add_all([old, recent, live])
        await db.flush()
        db.add_all([make_event(old.id), make_event(old.id), make_event(recent.id), make_event(live.id)])

        # one stale and one fresh unverified signup
        db.add(User(email="stale@example.com", password_hash="x", is_verified=False, created_at=now - timedelta(days=2)))
        db.add(User(email="fresh@example.com", password_hash="x", is_verified=False))

        # sessions: alice's real one (from the fixture) must survive, this expired one must not
        db.add(AuthSession(user_id=alice.id, token_hash="expired", expires_at=now - timedelta(days=1)))

        # codes: expired two days ago goes, expired an hour ago stays for now
        db.add(OtpCode(user_id=alice.id, code_hash="a", expires_at=now - timedelta(days=2)))
        db.add(OtpCode(user_id=alice.id, code_hash="b", expires_at=now - timedelta(hours=1)))
        await db.commit()


async def test_dry_run_reports_but_deletes_nothing(alice):
    await seed(alice)
    before = (await count(Endpoint), await count(Event), await count(User), await count(AuthSession))

    summary = await cleanup_once(dry_run=True)

    assert summary == {"endpoints": 1, "events": 2, "sessions": 1, "otps": 1, "unverified_users": 1, "shares": 0}
    after = (await count(Endpoint), await count(Event), await count(User), await count(AuthSession))
    assert after == before


async def test_removes_only_what_is_past_its_grace_period(alice):
    await seed(alice)

    summary = await cleanup_once()
    assert summary == {"endpoints": 1, "events": 2, "sessions": 1, "otps": 1, "unverified_users": 1, "shares": 0}

    async with SessionLocal() as db:
        slugs = set((await db.execute(select(Endpoint.slug))).scalars())
        emails = set((await db.execute(select(User.email))).scalars())
    assert slugs == {"recent", "live"}  # 3 days expired is still inside the 7-day grace
    assert emails == {"alice@example.com", "fresh@example.com"}
    assert await count(Event) == 2
    assert await count(AuthSession) == 1  # alice's valid session survived
    assert await count(OtpCode) == 1


async def test_cleanup_is_idempotent(alice):
    await seed(alice)
    await cleanup_once()

    assert await cleanup_once() == {
        "endpoints": 0, "events": 0, "sessions": 0, "otps": 0, "unverified_users": 0, "shares": 0,
    }