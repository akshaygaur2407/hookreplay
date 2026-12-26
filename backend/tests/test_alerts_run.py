from datetime import timedelta

import pytest
from sqlalchemy import func, select, update

from app.database import SessionLocal
from app.models import AlertLog, Endpoint, Event, Forward
from app.models.endpoint import utcnow
from app.services import alerts as alerts_service
from app.services.alerts import evaluate_once

HOOK = "https://app.example.com/webhook"
NOTHING = {"failures": 0, "quiet": 0}


@pytest.fixture
def mailbox(monkeypatch):
    sent: list[dict] = []

    async def fake_send(to, subject, text, html):
        sent.append({"to": to, "subject": subject, "text": text, "html": html})
        return True

    monkeypatch.setattr(alerts_service, "send_alert_email", fake_send)
    return sent


async def endpoint_id(client, actor, slug) -> int:
    return (await client.get(f"/api/endpoints/{slug}", headers=actor.headers)).json()["id"]


async def configure(client, actor, slug, **changes):
    body = {
        "failures_enabled": False,
        "failures_threshold": 2,
        "failures_window_min": 10,
        "quiet_enabled": False,
        "quiet_hours": 6,
        **changes,
    }
    r = await client.put(f"/api/endpoints/{slug}/alerts", json=body, headers=actor.headers)
    assert r.status_code == 200, r.text


async def forwarding_on(slug):
    async with SessionLocal() as db:
        await db.execute(update(Endpoint).where(Endpoint.slug == slug).values(forward_url=HOOK))
        await db.commit()


async def capture(client, slug) -> int:
    r = await client.post(f"/h/{slug}", content=b"x")
    assert r.status_code == 200, r.text
    return r.json()["event_id"]


async def add_forward(eid, event_id, attempt, status, error=None, at=None):
    async with SessionLocal() as db:
        db.add(Forward(endpoint_id=eid, event_id=event_id, attempt=attempt, target_url=HOOK,
                       status_code=status, error=error, duration_ms=5,
                       created_at=at or utcnow() - timedelta(minutes=1)))
        await db.commit()


async def received_ago(event_id, ago: timedelta):
    async with SessionLocal() as db:
        await db.execute(update(Event).where(Event.id == event_id).values(received_at=utcnow() - ago))
        await db.commit()


async def count_logs() -> int:
    async with SessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(AlertLog))).scalar_one()


# ---------- failed deliveries ----------


async def test_a_burst_of_failed_deliveries_sends_one_email(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    await configure(client, alice, slug, failures_enabled=True)
    await forwarding_on(slug)
    for _ in range(2):
        await add_forward(eid, await capture(client, slug), 1, 404)

    now = utcnow()
    assert await evaluate_once(now) == {"failures": 1, "quiet": 0}

    assert len(mailbox) == 1
    mail = mailbox[0]
    assert mail["to"] == alice.email
    assert "2 forwarded requests failed" in mail["subject"]
    assert "your server answered 404" in mail["text"]
    assert slug not in mail["text"] + mail["html"] + mail["subject"]

    assert await evaluate_once(now) == NOTHING  # not again within the same hour
    assert len(mailbox) == 1
    assert await count_logs() == 1


async def test_a_second_alert_comes_in_a_later_hour(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    await configure(client, alice, slug, failures_enabled=True)
    await forwarding_on(slug)
    for _ in range(2):
        await add_forward(eid, await capture(client, slug), 1, 404)
    now = utcnow()
    assert (await evaluate_once(now))["failures"] == 1

    later = now + timedelta(minutes=61)
    for _ in range(2):
        await add_forward(eid, await capture(client, slug), 1, 404, at=later - timedelta(minutes=1))

    assert (await evaluate_once(later))["failures"] == 1
    assert len(mailbox) == 2


async def test_failures_that_do_not_count(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    await configure(client, alice, slug, failures_enabled=True)
    await forwarding_on(slug)

    still_retrying = await capture(client, slug)
    await add_forward(eid, still_retrying, 1, 503)

    recovered = await capture(client, slug)
    await add_forward(eid, recovered, 1, 503)
    await add_forward(eid, recovered, 2, 200)

    skipped = await capture(client, slug)
    await add_forward(eid, skipped, 1, None, "Skipped: too many requests were forwarded in the last minute")

    one_real_failure = await capture(client, slug)
    await add_forward(eid, one_real_failure, 1, 404)

    assert await evaluate_once() == NOTHING  # one failure is below the threshold of two
    assert mailbox == []

    await add_forward(eid, await capture(client, slug), 1, None, "Blocked: Target resolves to a non-public address")
    assert (await evaluate_once())["failures"] == 1


async def test_failures_outside_the_window_are_ignored(
    client, alice, make_endpoint, mailbox
):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)

    await configure(
        client,
        alice,
        slug,
        failures_enabled=True,
        failures_window_min=10
    )

    for _ in range(3):
        event_id = await capture(client, slug)

        await add_forward(
            eid,
            event_id,
            1,
            404,
            at=utcnow() - timedelta(minutes=30)
        )

    await forwarding_on(slug)

    assert await evaluate_once() == NOTHING

    await configure(
        client,
        alice,
        slug,
        failures_enabled=True,
        failures_window_min=60
    )

    assert (await evaluate_once())["failures"] == 1


async def test_no_failure_alert_when_forwarding_is_off_or_the_rule_is_off(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    for _ in range(3):
        await add_forward(eid, await capture(client, slug), 1, 404)

    await configure(client, alice, slug, failures_enabled=True)  # forwarding is not on
    assert await evaluate_once() == NOTHING

    await forwarding_on(slug)
    await configure(client, alice, slug, failures_enabled=False)  # the rule is off
    assert await evaluate_once() == NOTHING
    assert mailbox == []


# ---------- going quiet ----------


async def test_a_quiet_endpoint_sends_one_email_per_quiet_period(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug, quiet_enabled=True, quiet_hours=6)
    first = await capture(client, slug)
    await received_ago(first, timedelta(hours=7))

    now = utcnow()
    assert await evaluate_once(now) == {"failures": 0, "quiet": 1}
    assert "has gone quiet" in mailbox[0]["subject"]
    assert "for 6 hours" in mailbox[0]["text"]
    assert "UTC" in mailbox[0]["text"]
    assert mailbox[0]["to"] == alice.email

    assert await evaluate_once(now) == NOTHING  # the same silence is not repeated

    second = await capture(client, slug)  # traffic resumes
    assert await evaluate_once(now) == NOTHING
    await received_ago(second, timedelta(hours=7))  # and stops again

    assert await evaluate_once(now) == {"failures": 0, "quiet": 1}
    assert len(mailbox) == 2


async def test_quiet_needs_a_first_request_and_a_long_enough_silence(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug, quiet_enabled=True, quiet_hours=6)

    assert await evaluate_once() == NOTHING  # a new endpoint that has seen nothing is not quiet

    event = await capture(client, slug)
    await received_ago(event, timedelta(hours=5))
    assert await evaluate_once() == NOTHING  # quiet, but not for long enough yet

    await configure(client, alice, slug, quiet_enabled=False)
    await received_ago(event, timedelta(hours=9))
    assert await evaluate_once() == NOTHING  # the rule is off
    assert mailbox == []


async def test_expired_endpoints_do_not_alert(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    await configure(client, alice, slug, quiet_enabled=True, quiet_hours=1)
    event = await capture(client, slug)
    await received_ago(event, timedelta(hours=3))
    async with SessionLocal() as db:
        await db.execute(update(Endpoint).where(Endpoint.slug == slug).values(expires_at=utcnow() - timedelta(minutes=1)))
        await db.commit()

    assert await evaluate_once() == NOTHING


# ---------- safeguards ----------


async def test_an_account_gets_a_limited_number_of_alert_emails_a_day(
    client, alice, make_endpoint, mailbox, monkeypatch
):
    monkeypatch.setattr(alerts_service, "MAX_ALERTS_PER_USER_PER_DAY", 1)
    for _ in range(2):
        slug = await make_endpoint(alice)
        await configure(client, alice, slug, quiet_enabled=True, quiet_hours=1)
        await received_ago(await capture(client, slug), timedelta(hours=3))

    assert (await evaluate_once())["quiet"] == 1
    assert len(mailbox) == 1


async def test_an_email_that_cannot_be_sent_is_tried_again(client, alice, make_endpoint, monkeypatch):
    attempts = []

    async def flaky(to, subject, text, html):
        attempts.append(subject)
        if len(attempts) == 1:
            raise RuntimeError("smtp is down")
        return True

    monkeypatch.setattr(alerts_service, "send_alert_email", flaky)
    slug = await make_endpoint(alice)
    await configure(client, alice, slug, quiet_enabled=True, quiet_hours=1)
    await received_ago(await capture(client, slug), timedelta(hours=3))

    assert await evaluate_once() == NOTHING
    assert await count_logs() == 0  # the claim was given back

    assert (await evaluate_once())["quiet"] == 1
    assert len(attempts) == 2
    assert await count_logs() == 1


async def test_an_alert_that_is_already_claimed_is_not_sent_again(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    await configure(client, alice, slug, quiet_enabled=True, quiet_hours=1)
    event = await capture(client, slug)
    await received_ago(event, timedelta(hours=3))
    async with SessionLocal() as db:  # what another worker would have written first
        db.add(AlertLog(user_id=alice.id, endpoint_id=eid, kind="quiet", bucket=event, summary="x", created_at=utcnow()))
        await db.commit()

    assert await evaluate_once() == NOTHING
    assert mailbox == []


async def test_one_broken_alert_does_not_stop_the_others(client, alice, make_endpoint, monkeypatch):
    sent = []

    async def picky(to, subject, text, html):
        if "Broken" in subject:
            raise RuntimeError("no")
        sent.append(subject)
        return True

    monkeypatch.setattr(alerts_service, "send_alert_email", picky)
    for name in ("Broken", "Fine"):
        slug = await make_endpoint(alice)
        await client.patch(f"/api/endpoints/{slug}", json={"name": name}, headers=alice.headers)
        await configure(client, alice, slug, quiet_enabled=True, quiet_hours=1)
        await received_ago(await capture(client, slug), timedelta(hours=3))

    assert (await evaluate_once())["quiet"] == 1
    assert sent == ["[HookReplay] Fine has gone quiet"]


async def test_old_alert_history_is_removed(client, alice, make_endpoint):
    slug = await make_endpoint(alice)
    eid = await endpoint_id(client, alice, slug)
    async with SessionLocal() as db:
        db.add(AlertLog(user_id=alice.id, endpoint_id=eid, kind="quiet", bucket=1, summary="old",
                        created_at=utcnow() - timedelta(days=31)))
        db.add(AlertLog(user_id=alice.id, endpoint_id=eid, kind="quiet", bucket=2, summary="recent",
                        created_at=utcnow() - timedelta(days=1)))
        await db.commit()

    await evaluate_once()

    async with SessionLocal() as db:
        left = (await db.execute(select(AlertLog.summary))).scalars().all()
    assert left == ["recent"]


async def test_nothing_happens_when_no_alerts_are_set_up(client, alice, make_endpoint, mailbox):
    slug = await make_endpoint(alice)
    await received_ago(await capture(client, slug), timedelta(hours=30))
    assert await evaluate_once() == NOTHING
    assert mailbox == []