import pytest

from app.services.redact import REDACTED, redact_headers, redact_query

HEADERS = [
    ["Authorization", "Bearer abc"],
    ["Cookie", "sid=1"],
    ["X-Api-Key", "k"],
    ["X-GitHub-Token", "t"],
    ["X-Amz-Security-Token", "t"],
    ["Stripe-Signature", "t=1,v1=abc"],
    ["Content-Type", "application/json"],
    ["X-Forwarded-For", "203.0.113.9"],
]


def named(rows):
    return {name: value for name, value in rows}


def test_secrets_and_ips_are_hidden_when_asked():
    assert named(redact_headers(HEADERS, secrets=True, hide_ips=True)) == {
        "Authorization": REDACTED,
        "Cookie": REDACTED,
        "X-Api-Key": REDACTED,
        "X-GitHub-Token": REDACTED,
        "X-Amz-Security-Token": REDACTED,
        "Stripe-Signature": "t=1,v1=abc",
        "Content-Type": "application/json",
        "X-Forwarded-For": REDACTED,
    }


def test_nothing_is_hidden_when_not_asked():
    assert redact_headers(HEADERS, secrets=False, hide_ips=False) == HEADERS


def test_the_two_options_are_independent():
    only_secrets = named(redact_headers(HEADERS, secrets=True, hide_ips=False))
    assert only_secrets["Authorization"] == REDACTED
    assert only_secrets["X-Forwarded-For"] == "203.0.113.9"

    only_ips = named(redact_headers(HEADERS, secrets=False, hide_ips=True))
    assert only_ips["Authorization"] == "Bearer abc"
    assert only_ips["X-Forwarded-For"] == REDACTED


def test_duplicate_headers_keep_their_order_and_names():
    rows = [["X-Test", "one"], ["Cookie", "a=1"], ["X-Test", "two"], ["cookie", "b=2"]]
    assert redact_headers(rows, secrets=True, hide_ips=True) == [
        ["X-Test", "one"],
        ["Cookie", REDACTED],
        ["X-Test", "two"],
        ["cookie", REDACTED],
    ]


def test_header_values_that_are_tuples_work_too():
    assert redact_headers([("Authorization", "x")], secrets=True, hide_ips=False) == [
        ["Authorization", REDACTED]
    ]


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("token=abc&x=1", f"token={REDACTED}&x=1"),
        ("x=1&api_key=k&API-KEY=k2", f"x=1&api_key={REDACTED}&API-KEY={REDACTED}"),
        ("api%5Fkey=1", f"api%5Fkey={REDACTED}"),  # the name is decoded before it is checked
        ("password=p&passwd=q&secret=s", f"password={REDACTED}&passwd={REDACTED}&secret={REDACTED}"),
        ("key=k&x-sig=1&signature=2&session_id=3", f"key={REDACTED}&x-sig={REDACTED}&signature={REDACTED}&session_id={REDACTED}"),
        ("auth=1&authorization=2", f"auth={REDACTED}&authorization={REDACTED}"),
        ("design=blue&author=bob&monkey=1&keyboard=2&sign=3&q=a=b", "design=blue&author=bob&monkey=1&keyboard=2&sign=3&q=a=b"),
        ("flag&token", "flag&token"),  # no value, nothing to hide
        ("token=", f"token={REDACTED}"),
        ("", ""),
    ],
)
def test_query_values_are_hidden_by_name(query, expected):
    assert redact_query(query, secrets=True) == expected


def test_the_query_is_left_alone_when_not_asked():
    assert redact_query("token=abc", secrets=False) == "token=abc"