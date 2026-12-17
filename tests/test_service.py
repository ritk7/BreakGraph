from dataclasses import replace
from threading import Barrier
from concurrent.futures import ThreadPoolExecutor

import pytest

from breakgraph.service import MemoryStore, StaleVersion, deliver, dispatch


DRAFT = {"closure": "2026-12-22", "policy_version": 1, "itinerary_version": 1}


def post(store, route, request=DRAFT):
    return dispatch(store, "POST", f"/api/{route}", {}, request)


def view(store, **query):
    return dispatch(store, "GET", "/api/simulation", query, {})[1]


def test_draft_and_review_do_not_notify():
    store = MemoryStore()
    assert view(store)["proposed"]["nights"] == 7
    status, review = post(store, "review")
    assert status == 200
    assert {notice["student_id"] for notice in review["notices"]} == {"C", "F"}
    assert post(store, "publish", {**DRAFT, "token": review["token"], "approved": False})[0] == 400
    assert post(store, "publish", {**DRAFT, "token": "incorrect", "approved": True})[0] == 400
    assert view(store)["notices"] == []
    assert view(store)["policy_version"] == 1


def test_confirmation_and_reviewed_publication():
    store = MemoryStore()
    assert post(store, "confirm-alternative") == (
        200,
        {"policy_version": 1, "itinerary_version": 2},
    )
    assert view(store)["comparison"]["nights"] == 0
    assert view(store)["comparison"]["unknown"] == 1
    current = {**DRAFT, "itinerary_version": 2}
    _, review = post(store, "review", current)
    assert [notice["student_id"] for notice in review["notices"]] == ["F"]
    assert view(store)["notices"] == []
    publish = {**current, "token": review["token"], "approved": True}
    assert post(store, "publish", publish) == (200, {"policy_version": 2, "itinerary_version": 2})
    result = view(store)
    assert result["baseline"]["closure"] == current["closure"]
    assert result["notices"] == review["notices"]
    assert result["expected_notices"] == 1
    assert post(store, "publish", publish)[0] == 409


@pytest.mark.parametrize("changed_field", ["policy_version", "itinerary_version"])
def test_stale_review_is_rejected(changed_field):
    store = MemoryStore()
    _, review = post(store, "review")
    state = store.read()
    store.write(state, replace(state, **{changed_field: 2}))
    assert post(store, "publish", {**DRAFT, "token": review["token"], "approved": True})[0] == 409
    assert post(store, "confirm-alternative")[0] == 409
    assert view(store)["notices"] == []


def test_operating_window_limits_drafts_and_reviews():
    store = MemoryStore()
    for closure in ("2026-12-19", "2026-12-25", "20261220", None):
        assert dispatch(store, "GET", "/api/simulation", {"proposed": closure}, {})[0] == 400
        assert post(store, "review", {**DRAFT, "closure": closure})[0] == 400


def test_delivery_ignores_drafts_and_repeated_events():
    store = MemoryStore()
    _, review = post(store, "review")
    deliver({"kind": "draft", "notices": review["notices"]}, store)
    assert store.notices(2) == []
    for _ in range(3):
        deliver({"kind": "policy_published", "notices": review["notices"]}, store)
    assert store.notices(2) == review["notices"]


def test_concurrent_writes_from_one_snapshot_have_one_winner():
    store = MemoryStore()
    state = store.read()
    checkpoint = Barrier(2)

    def attempt(update):
        checkpoint.wait(timeout=5)
        try:
            store.write(state, update)
            return True
        except StaleVersion:
            return False

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(
            pool.map(
                attempt,
                [
                    replace(state, policy_version=2),
                    replace(state, itinerary_version=2),
                ],
            )
        )
    assert sorted(results) == [False, True]
