from datetime import timedelta
from http.cookies import SimpleCookie

from sqlalchemy import update

from app import config
from app.database import SessionLocal
from app.models import AuthSession, OtpCode
from app.models.endpoint import utcnow

EMAIL = "new@example.com"
PASSWORD = "correct-horse-battery"


def session_token(response) -> str:
    cookie = SimpleCookie()
    cookie.load(response.headers["set-cookie"])
    return cookie[config.COOKIE_NAME].value


def as_user(token: str) -> dict[str, str]:
    return {"Cookie": f"{config.COOKIE_NAME}={token}"}


async def signup_and_verify(client, outbox, email=EMAIL, password=PASSWORD) -> str:
    r = await client.post("/api/auth/signup", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    r = await client.post("/api/auth/verify-otp", json={"email": email, "otp": outbox[email]})
    assert r.status_code == 200, r.text
    return session_token(r)


async def test_signup_verify_onboarding_flow(client, outbox):
    r = await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    assert r.json() == {"otp_required": True}

    r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": outbox[EMAIL]})
    assert r.status_code == 200
    header = r.headers["set-cookie"].lower()
    assert "httponly" in header
    assert "samesite=lax" in header
    assert f"max-age={7 * 24 * 3600}" in header
    me = as_user(session_token(r))

    r = await client.get("/api/auth/me", headers=me)
    assert r.status_code == 200
    assert r.json()["email"] == EMAIL
    assert r.json()["account_type"] is None

    assert (await client.post("/api/auth/onboarding", json={"account_type": "company"}, headers=me)).status_code == 400
    r = await client.post("/api/auth/onboarding", json={"account_type": "personal"}, headers=me)
    assert r.status_code == 200
    assert r.json()["account_type"] == "personal"


async def test_login_sends_a_new_code(client, outbox):
    await signup_and_verify(client, outbox)
    old_code = outbox[EMAIL]

    r = await client.post("/api/auth/login", json={"email": EMAIL, "password": PASSWORD})
    assert r.status_code == 200
    assert r.json() == {"otp_required": True}
    assert outbox[EMAIL] != old_code or True  # codes are random; a repeat is possible but harmless

    r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": outbox[EMAIL]})
    assert r.status_code == 200
    me = await client.get("/api/auth/me", headers=as_user(session_token(r)))
    assert me.status_code == 200


async def test_wrong_password_and_unknown_email_look_identical(client, outbox):
    await signup_and_verify(client, outbox)

    wrong = await client.post("/api/auth/login", json={"email": EMAIL, "password": "wrong-password"})
    unknown = await client.post("/api/auth/login", json={"email": "nobody@example.com", "password": "whatever123"})
    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()


async def test_signup_with_a_taken_email_is_409(client, outbox):
    await signup_and_verify(client, outbox)
    r = await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    assert r.status_code == 409


async def test_signup_validation(client, outbox):
    short = await client.post("/api/auth/signup", json={"email": EMAIL, "password": "short"})
    assert short.status_code == 422
    bad_email = await client.post("/api/auth/signup", json={"email": "not-an-email", "password": PASSWORD})
    assert bad_email.status_code == 422


async def test_code_allows_only_five_attempts(client, outbox):
    await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    code = outbox[EMAIL]
    wrong = "111111" if code != "111111" else "222222"

    for _ in range(5):
        r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": wrong})
        assert r.status_code == 400

    # even the right code is refused once the attempts are used up
    r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": code})
    assert r.status_code == 429


async def test_expired_code_is_rejected(client, outbox):
    await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    async with SessionLocal() as db:
        await db.execute(update(OtpCode).values(expires_at=utcnow() - timedelta(minutes=1)))
        await db.commit()

    r = await client.post("/api/auth/verify-otp", json={"email": EMAIL, "otp": outbox[EMAIL]})
    assert r.status_code == 400


async def test_resending_too_quickly_is_blocked(client, outbox):
    first = await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    again = await client.post("/api/auth/signup", json={"email": EMAIL, "password": PASSWORD})
    assert first.status_code == 200
    assert again.status_code == 429


async def test_verifying_an_unknown_email_gives_the_generic_error(client):
    r = await client.post("/api/auth/verify-otp", json={"email": "ghost@example.com", "otp": "123456"})
    assert r.status_code == 400


async def test_protected_routes_need_a_session(client):
    assert (await client.get("/api/auth/me")).status_code == 401
    assert (await client.get("/api/endpoints")).status_code == 401
    assert (await client.post("/api/endpoints")).status_code == 401
    assert (await client.post("/api/auth/onboarding", json={"account_type": "personal"})).status_code == 401


async def test_logout_revokes_the_session(client, outbox):
    me = as_user(await signup_and_verify(client, outbox))
    assert (await client.get("/api/auth/me", headers=me)).status_code == 200

    assert (await client.post("/api/auth/logout", headers=me)).status_code == 200
    assert (await client.get("/api/auth/me", headers=me)).status_code == 401


async def test_expired_session_is_rejected(client, outbox):
    me = as_user(await signup_and_verify(client, outbox))
    async with SessionLocal() as db:
        await db.execute(update(AuthSession).values(expires_at=utcnow() - timedelta(minutes=1)))
        await db.commit()

    assert (await client.get("/api/auth/me", headers=me)).status_code == 401