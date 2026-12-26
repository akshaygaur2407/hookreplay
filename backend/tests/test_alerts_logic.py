from datetime import datetime, timedelta

import pytest

from app import config
from app.models import Forward
from app.services.alert_email import build_alert_email, one_line
from app.services.alerts import (
    analyze_failures,
    endpoint_label,
    failure_bucket,
    is_final_failure,
    is_quiet,
)
from app.services.forwarder import MAX_ATTEMPTS

T0 = datetime(2026, 12, 21, 10, 0, 0)


def row(fid, event, attempt, status, error=None) -> Forward:
    return Forward(
        id=fid, endpoint_id=1, event_id=event, attempt=attempt, target_url="https://x.example.com/h",
        status_code=status, error=error, created_at=T0,
    )


@pytest.mark.parametrize(
    ("attempt", "status", "error", "expected"),
    [
        (1, 200, None, False),
        (1, 204, None, False),
        (1, 503, None, False),  # a retry is still on its way
        (1, 408, None, False),
        (1, 429, None, False),
        (1, None, "ConnectError: refused", False),
        (MAX_ATTEMPTS, 503, None, True),  # out of attempts
        (MAX_ATTEMPTS, 429, None, True),
        (MAX_ATTEMPTS, None, "ConnectError: refused", True),
        (1, 404, None, True),  # a client error is not retried
        (1, 401, None, True),
        (1, 301, None, True),  # redirects are not followed
        (1, None, "Blocked: Target resolves to a non-public address", True),
        (1, None, "Skipped: too many requests were forwarded in the last minute", False),
        (1, None, "Skipped: the saved target was deleted", False),
    ],
)
def test_when_a_delivery_has_finally_failed(attempt, status, error, expected):
    assert is_final_failure(row(1, 1, attempt, status, error)) is expected


def test_only_the_last_attempt_of_a_request_counts():
    rows = [
        row(1, 1, 1, 503), row(2, 1, 2, 503), row(3, 1, 3, 200),  # recovered
        row(4, 2, 1, 503), row(5, 2, 2, 503), row(6, 2, 3, 503),  # gave up
        row(7, 3, 1, 503),  # still retrying
    ]
    report = analyze_failures(rows)
    assert report.count == 1
    assert report.problem == "your server answered 503"


def test_the_order_rows_arrive_in_does_not_matter():
    rows = [row(3, 1, 3, 503), row(1, 1, 1, 503), row(2, 1, 2, 503)]
    assert analyze_failures(rows).count == 1
    assert analyze_failures(list(reversed(rows))).count == 1


def test_a_mix_of_outcomes():
    rows = [
        row(1, 1, 1, 404),
        row(2, 2, 1, None, "Blocked: non-public address"),
        row(3, 3, 1, None, "Skipped: too many requests"),
        row(4, 4, 1, 200),
        row(5, 5, 1, 503),
    ]
    report = analyze_failures(rows)
    assert report.count == 2
    assert report.problem == "Blocked: non-public address"  # the most recent failure


def test_nothing_failed():
    assert analyze_failures([]).count == 0
    assert analyze_failures([row(1, 1, 1, 200)]).problem is None


def test_a_network_problem_is_described_by_its_error():
    report = analyze_failures([row(1, 1, MAX_ATTEMPTS, None, "ConnectError:\n connection   refused")])
    assert report.problem == "ConnectError: connection refused"


def test_quiet_means_at_least_that_long():
    now = T0 + timedelta(hours=6)
    assert is_quiet(T0, 6, now) is True
    assert is_quiet(T0, 6, now - timedelta(seconds=1)) is False
    assert is_quiet(T0, 1, now) is True


def test_failure_alerts_are_limited_to_one_per_hour():
    assert failure_bucket(datetime(2026, 12, 21, 10, 0, 0)) == failure_bucket(datetime(2026, 12, 21, 10, 59, 59))
    assert failure_bucket(datetime(2026, 12, 21, 11, 0, 0)) == failure_bucket(datetime(2026, 12, 21, 10, 0, 0)) + 1


@pytest.mark.parametrize(
    ("name", "slug", "label"),
    [
        ("Stripe prod", "abcdef123456XYZ", "Stripe prod"),
        ("  Stripe \n prod ", "abcdef123456XYZ", "Stripe prod"),
        (None, "abcdef123456XYZ", "abcdef…"),
        ("   ", "abcdef123456XYZ", "abcdef…"),
        ("x" * 80, "abcdef123456XYZ", "x" * 60),
    ],
)
def test_endpoint_labels_never_show_the_whole_slug(name, slug, label):
    assert endpoint_label(name, slug) == label


def test_one_line():
    assert one_line("a\n b\r\n\tc  d") == "a b c d"
    assert one_line("x" * 500, 10) == "x" * 10


def test_the_failure_email():
    subject, text, html = build_alert_email(
        "failures",
        "Stripe prod",
        {"count": 3, "threshold": 2, "window_min": 10, "problem": "your server answered 503"},
    )
    assert subject == "[HookReplay] 3 forwarded requests failed on Stripe prod"
    assert "3 forwarded requests failed on Stripe prod in the last 10 minutes" in text
    assert "alert threshold is 2" in text
    assert "your server answered 503" in text
    assert f"{config.PUBLIC_APP_URL}/app" in text
    assert "Stripe prod" in html


def test_one_failure_reads_correctly():
    subject, text, _ = build_alert_email(
        "failures", "X", {"count": 1, "threshold": 1, "window_min": 5, "problem": "p"}
    )
    assert "1 forwarded request failed" in subject
    assert "forwarded requests" not in text.split("\n")[0]


def test_the_quiet_email():
    subject, text, _ = build_alert_email(
        "quiet", "Razorpay", {"hours": 6, "last_received": datetime(2026, 12, 21, 4, 5)}
    )
    assert subject == "[HookReplay] Razorpay has gone quiet"
    assert "for 6 hours" in text
    assert "2026-12-21 04:05 UTC" in text
    assert "arms again when the next request arrives" in text
    assert "for 1 hour." in build_alert_email("quiet", "X", {"hours": 1, "last_received": T0})[1]


def test_the_test_email():
    subject, text, _ = build_alert_email("test", "Stripe", {})
    assert subject == "[HookReplay] Test alert"
    assert "test alert for Stripe" in text


def test_names_cannot_inject_headers_or_markup():
    subject, _text, html = build_alert_email(
        "quiet", "Evil\nBcc: a@b.c <script>alert(1)</script>", {"hours": 2, "last_received": T0}
    )
    assert "\n" not in subject
    assert "\r" not in subject
    assert "<script>" not in html
    assert "&lt;script&gt;" in html


def test_an_unknown_kind_is_refused():
    with pytest.raises(ValueError):
        build_alert_email("nope", "X", {})