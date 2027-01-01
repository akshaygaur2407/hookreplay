"""Test setup.

The environment is configured BEFORE the app is imported, so the tests always run
against a throwaway SQLite file and never touch the development database.
"""

import os
import tempfile
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path

_TMP = tempfile.mkdtemp(prefix="hookreplay-tests-")
os.environ["DATABASE_URL"] = f"sqlite+aiosqlite:///{Path(_TMP, 'test.db').as_posix()}"
os.environ["AUTH_SECRET"] = "test-secret"
os.environ["COOKIE_SECURE"] = "false"
os.environ["RATE_LIMIT_ENABLED"] = "false"  # tests that need it switch it on themselves
os.environ["CLEANUP_ENABLED"] = "false"
os.environ["TRUSTED_PROXY_HOPS"] = "0"
os.environ["PUBLIC_BASE_URL"] = "http://test"
os.environ.pop("ALLOW_PRIVATE_TARGETS", None)
os.environ["ALERTS_ENABLED"] = "false"

import pytest
import pytest_asyncio
from argon2 import PasswordHasher
from httpx import ASGITransport, AsyncClient

from app import config, models  # noqa: F401
from app.database import Base, SessionLocal, engine
from app.main import app as fastapi_app
from app.models import AuthSession, User
from app.models.endpoint import utcnow
from app.services import security

# real argon2 settings are deliberately slow; tests only need the behaviour
security._ph = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)


@pytest_asyncio.fixture(scope="session", loop_scope="session", autouse=True)
async def _dispose_engine():
    yield
    await engine.dispose()


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def _schema():
    """Build the tables once; rebuilding them for every test is slow."""
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)


@pytest_asyncio.fixture(autouse=True)
async def fresh_db(_schema):
    async with engine.begin() as conn:
        for table in reversed(Base.metadata.sorted_tables):
            await conn.execute(table.delete())
    yield


@pytest_asyncio.fixture
async def client(fresh_db):
    async with AsyncClient(transport=ASGITransport(app=fastapi_app), base_url="http://test") as c:
        yield c


@pytest.fixture
def outbox(monkeypatch):
    """Captures the verification codes the app would have emailed, keyed by address."""
    sent: dict[str, str] = {}

    async def fake_send(to: str, code: str, purpose: str = "login") -> None:
        sent[to] = code

    monkeypatch.setattr("app.routers.auth.send_otp_email", fake_send)
    return sent


@dataclass
class Actor:
    id: int
    email: str
    headers: dict[str, str]  # a logged-in session, sent as a Cookie header


async def _create_actor(email: str) -> Actor:
    token = security.new_session_token()
    async with SessionLocal() as db:
        user = User(
            email=email,
            password_hash="not-a-real-hash",
            is_verified=True,
            account_type="personal",
        )
        db.add(user)
        await db.flush()
        db.add(
            AuthSession(
                user_id=user.id,
                token_hash=security.hash_token(token),
                expires_at=utcnow() + timedelta(days=7),
            )
        )
        await db.commit()
        return Actor(user.id, email, {"Cookie": f"{config.COOKIE_NAME}={token}"})


@pytest_asyncio.fixture
async def alice(fresh_db):
    return await _create_actor("alice@example.com")


@pytest_asyncio.fixture
async def bob(fresh_db):
    return await _create_actor("bob@example.com")


@pytest_asyncio.fixture
async def make_endpoint(client):
    async def _make(actor: Actor) -> str:
        r = await client.post("/api/endpoints", headers=actor.headers)
        assert r.status_code == 201, r.text
        return r.json()["slug"]

    return _make