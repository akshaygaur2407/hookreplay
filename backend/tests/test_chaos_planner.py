import pytest
from pydantic import ValidationError

from app.models import Event
from app.services.chaos import ChaosParams, PlanError, build_plan, check_duration

URL = "http://example.com/hook"


def ev(i: int) -> Event:
    return Event(id=i, endpoint_id=1, method="POST", path="/", query_string="", headers=[], body=b"{}")


def test_delay_waits_before_sending():
    p = ChaosParams(scenario="delay", target_url=URL, delay_s=5)
    plan = build_plan(p, [ev(1)])
    assert len(plan) == 1
    assert plan[0].offset_ms == 5000


def test_duplicates_are_spaced_out():
    p = ChaosParams(scenario="duplicate", target_url=URL, copies=3, spacing_ms=100)
    plan = build_plan(p, [ev(1)])
    assert [i.offset_ms for i in plan] == [0, 100, 200]
    assert [i.label for i in plan] == ["Copy 1 of 3", "Copy 2 of 3", "Copy 3 of 3"]
    assert {i.event.id for i in plan} == {1}


def test_zero_spacing_sends_all_copies_at_once():
    p = ChaosParams(scenario="duplicate", target_url=URL, copies=4, spacing_ms=0)
    assert {i.offset_ms for i in build_plan(p, [ev(1)])} == {0}


def test_out_of_order_sends_each_event_once_in_a_different_order():
    p = ChaosParams(scenario="out_of_order", target_url=URL, spacing_ms=100)
    events = [ev(1), ev(2), ev(3)]
    plan = build_plan(p, events)
    ids = [i.event.id for i in plan]
    assert sorted(ids) == [1, 2, 3]
    assert ids != [1, 2, 3]
    assert [i.offset_ms for i in plan] == [0, 100, 200]


def test_retry_plans_only_the_first_attempt():
    p = ChaosParams(scenario="retry", target_url=URL)
    plan = build_plan(p, [ev(1)])
    assert [i.label for i in plan] == ["Attempt 1"]


def test_a_normal_run_fits_the_time_limit():
    p = ChaosParams(scenario="retry", target_url=URL, max_attempts=5, backoff_base_s=1, timeout_s=10)
    check_duration(p, build_plan(p, [ev(1)]))  # no exception


def test_a_run_that_could_take_too_long_is_rejected():
    p = ChaosParams(scenario="duplicate", target_url=URL, delay_s=290, timeout_s=30)
    with pytest.raises(PlanError, match="limit"):
        check_duration(p, build_plan(p, [ev(1)]))


def test_long_retry_backoff_is_rejected():
    p = ChaosParams(scenario="retry", target_url=URL, max_attempts=8, backoff_base_s=30)
    with pytest.raises(PlanError):
        check_duration(p, build_plan(p, [ev(1)]))


@pytest.mark.parametrize("copies", [1, 11])
def test_copies_must_be_between_2_and_10(copies):
    with pytest.raises(ValidationError):
        ChaosParams(scenario="duplicate", target_url=URL, copies=copies)


def test_unknown_scenario_is_rejected():
    with pytest.raises(ValidationError):
        ChaosParams(scenario="explode", target_url=URL)