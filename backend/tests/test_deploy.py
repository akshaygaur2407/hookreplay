from email.message import EmailMessage

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from app.services import mailer
from app.static_site import mount_frontend

aio = pytest.mark.asyncio(loop_scope="function")


@aio
async def test_health(client):
    assert (await client.get("/api/health")).json() == {"ok": True}


@aio
async def test_frontend_is_served_without_leaking_files(tmp_path):
    (tmp_path / "dist").mkdir()
    (tmp_path / "dist" / "index.html").write_text("APP")
    (tmp_path / "secret.txt").write_text("SECRET")
    app = FastAPI()
    mount_frontend(app, str(tmp_path / "dist"))
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
        assert (await c.get("/account")).text == "APP"
        assert (await c.get("/%2e%2e/secret.txt")).text == "APP"
        assert (await c.get("/api/nope")).status_code == 404


def test_brevo_payload():
    msg = EmailMessage()
    msg["From"] = "HookReplay <me@example.com>"
    msg["To"] = "you@example.com"
    msg["Subject"] = "Code"
    msg.set_content("plain")
    msg.add_alternative("<b>html</b>", subtype="html")
    body = mailer.brevo_payload(msg)
    assert body["sender"]["email"] == "me@example.com"
    assert body["htmlContent"].strip() == "<b>html</b>"
