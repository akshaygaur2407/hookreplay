from datetime import timedelta

import pytest

from app.models.endpoint import utcnow
from app.services import alerts

pytestmark = pytest.mark.asyncio(loop_scope="function")


async def test_digest_is_sent_once_a_day(client, alice, make_endpoint, monkeypatch):
    sent = []

    async def fake(to, subject, text, html):
        sent.append(text)
        return True

    monkeypatch.setattr(alerts, "send_alert_email", fake)
    slug = await make_endpoint(alice)
    r = await client.put(
        f"/api/endpoints/{slug}/alerts/digest", headers=alice.headers, json={"enabled": True}
    )
    assert r.json()["digest"] is True, r.text

    noon = utcnow().replace(hour=12, minute=0)
    if noon < utcnow():
        noon += timedelta(days=1)
    await alerts.evaluate_once(noon)
    assert sent == []  # nothing arrived, nothing to report

    await client.post(f"/h/{slug}", content=b"x")
    await alerts.evaluate_once(noon.replace(hour=1))
    assert sent == []  # too early in the day
    await alerts.evaluate_once(noon)
    await alerts.evaluate_once(noon + timedelta(minutes=1))
    assert len(sent) == 1 and "1 request reached" in sent[0]
