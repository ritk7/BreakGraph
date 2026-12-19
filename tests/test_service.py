from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import date
from threading import Barrier

import pytest
from breakgraph.engine import simulate
from breakgraph.fixture import students
from breakgraph.service import MemoryStore, StaleVersion, State, deliver, dispatch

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
    assert store.notices(2, 1) == []
    for _ in range(3):
        deliver({"kind": "policy_published", "notices": review["notices"]}, store)
    assert store.notices(2, 1) == review["notices"]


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


def read_updates(store, **query):
    return dispatch(store, "GET", "/api/updates", query, {})[1]


def publish(store, closure="2026-12-22"):
    request = {**DRAFT, "closure": closure}
    status, review = post(store, "review", request)
    assert status == 200
    status, response = post(
        store, "publish", {**request, "token": review["token"], "approved": True}
    )
    assert status == 200
    return response


@pytest.mark.parametrize(("closure", "uncovered"), [("2026-12-20", 2), ("2026-12-22", 0)])
def test_confirming_after_publish_replaces_stale_notice_content(closure, uncovered):
    store = MemoryStore()
    current = publish(store, closure)
    old = read_updates(store, student_id="C")["notices"][0]
    assert f"{uncovered + 2} uncovered nights" in old["message"]

    assert post(store, "confirm-alternative", current) == (
        200,
        {"policy_version": 2, "itinerary_version": 2},
    )
    updated = read_updates(store, student_id="C")
    assert (updated["policy_version"], updated["itinerary_version"]) == (2, 2)
    if uncovered:
        assert len(updated["notices"]) == 1
        notice = updated["notices"][0]
        assert f"{uncovered} uncovered nights" in notice["message"]
        assert notice["id"] != old["id"]
    else:
        assert updated["notices"] == []
        assert [item["student_id"] for item in view(store)["notices"]] == ["F"]
    assert updated["delivery"] == {
        "status": "delivered",
        "delivered": 4 if uncovered else 1,
        "expected": 4 if uncovered else 1,
    }


def test_async_status_excludes_old_receipts_even_when_events_arrive_out_of_order():
    class QueuedStore(MemoryStore):
        def __init__(self):
            super().__init__()
            self.events = []

        def write(self, before, after, event=None):
            super().write(before, after)
            if event:
                self.events.append(event)

    store = QueuedStore()
    assert read_updates(store)["delivery"] == {"status": "none", "delivered": 0, "expected": 0}
    current = publish(store)
    assert read_updates(store)["delivery"] == {"status": "pending", "delivered": 0, "expected": 2}

    store.put_notice(store.events[0]["notices"][0])
    assert read_updates(store)["delivery"] == {"status": "partial", "delivered": 1, "expected": 2}

    assert post(store, "confirm-alternative", current)[0] == 200
    deliver(store.events[0], store)
    deliver(store.events[0], store)
    assert read_updates(store)["notices"] == []
    assert read_updates(store)["delivery"] == {"status": "pending", "delivered": 0, "expected": 1}

    for event in (store.events[1], store.events[0], store.events[1]):
        deliver(event, store)
    inbox = read_updates(store)
    assert inbox["delivery"] == {"status": "delivered", "delivered": 1, "expected": 1}
    assert [notice["student_id"] for notice in inbox["notices"]] == ["F"]
    assert read_updates(store, student_id="C")["notices"] == []
    assert read_updates(store, student_id="F")["delivery"] == inbox["delivery"]


def test_legacy_receipt_is_served_with_current_content():
    store = MemoryStore()
    before = store.read()
    store.write(
        before,
        replace(
            before,
            closure="2026-12-20",
            policy_version=2,
            itinerary_version=2,
            alternative_confirmed=True,
            expected_notices=4,
        ),
    )
    store.put_notice(
        {
            "id": "policy-2-student-C",
            "policy_version": 2,
            "student_id": "C",
            "message": "You have 4 uncovered nights.",
        }
    )
    result = read_updates(store, student_id="C")
    assert "2 uncovered nights" in result["notices"][0]["message"]
    assert result["delivery"] == {"status": "partial", "delivered": 1, "expected": 4}


def test_explorer_is_hypothetical_repeatable_and_never_touches_live_state():
    class UntouchedStore:
        def __getattr__(self, name):
            raise AssertionError(f"The explorer must not access the store via {name}")

    def summary(variant):
        return [(row["affected"], row["nights"], row["unknown"]) for row in variant["scenarios"]]

    for _ in range(2):
        status, explore = dispatch(
            UntouchedStore(), "GET", "/api/simulation", {"view": "explore"}, {}, public=True
        )
        assert status == 200
        assert explore["kind"] == "hypothetical"
        assert explore["existing_closure"] == "2026-12-24"
        assert explore["proposed_closure"] == "2026-12-20"
        assert explore["alternative"] == {
            "start": "2026-12-22",
            "end": "2026-12-24",
            "student_id": "C",
            "place": "Cedar Guesthouse",
        }
        assert "notices" not in explore and "policy_version" not in explore
        pending = explore["variants"]["pending"]
        assumed = explore["variants"]["assumed_confirmed"]
        assert [row["closure"] for row in pending["scenarios"]] == [
            f"2026-12-{day}" for day in range(20, 25)
        ]
        assert summary(pending) == [(3, 7, 1), (2, 4, 1), (1, 2, 1), (1, 1, 1), (0, 0, 1)]
        assert summary(assumed) == [(3, 5, 1), (2, 2, 1), (0, 0, 1), (0, 0, 1), (0, 0, 1)]
        assert pending["earliest_without_known_gaps"] == "2026-12-24"
        assert assumed["earliest_without_known_gaps"] == "2026-12-22"
        assert not pending["alternative_assumed_confirmed"]
        assert assumed["alternative_assumed_confirmed"]
        student_c = [
            next(row["nights"] for row in variant["scenarios"][index]["rows"] if row["id"] == "C")
            for variant, index in ((pending, 0), (pending, 2), (assumed, 2))
        ]
        assert student_c == [4, 2, 0]
        for variant in (pending, assumed):
            for scenario in variant["scenarios"]:
                row = next(row for row in scenario["rows"] if row["id"] == "F")
                assert row["status"] == "unknown" and row["nights"] is None


def test_explorer_matches_the_engine_whatever_the_live_state():
    store = MemoryStore()
    state = store.read()
    store.write(
        state,
        State(
            closure="2026-12-22",
            policy_version=2,
            itinerary_version=2,
            alternative_confirmed=True,
        ),
    )
    _, live = dispatch(store, "GET", "/api/simulation", {}, {}, public=True)
    _, explore = dispatch(store, "GET", "/api/simulation", {"view": "explore"}, {}, public=True)
    assert live["baseline"]["closure"] == "2026-12-22" and live["proposed"]["nights"] == 5
    assert explore["existing_closure"] == "2026-12-24"
    assert explore["variants"]["pending"]["scenarios"][0]["nights"] == 7
    assert explore["variants"]["pending"]["scenarios"][0] == simulate(
        students(False), date(2026, 12, 20)
    )
    assert store.read().policy_version == 2
