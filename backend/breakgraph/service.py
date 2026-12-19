import json
from dataclasses import dataclass, replace
from datetime import date, timedelta
from hashlib import sha256
from threading import RLock
from typing import Protocol

from .engine import simulate
from .fixture import (
    COMPARISON_CLOSURE,
    DEMO_ALTERNATIVE,
    DEMO_ALTERNATIVE_PLACE,
    EARLIEST_CLOSURE,
    INITIAL_CLOSURE,
    LATEST_CLOSURE,
    PROPOSED_CLOSURE,
    students,
)


class RequestError(ValueError):
    status = 400


class StaleVersion(RequestError):
    status = 409


@dataclass(frozen=True)
class State:
    closure: str = INITIAL_CLOSURE.isoformat()
    policy_version: int = 1
    itinerary_version: int = 1
    alternative_confirmed: bool = False
    expected_notices: int = 0
    notice_itinerary_version: int | None = None


class Store(Protocol):
    def read(self) -> State: ...
    def write(self, before: State, after: State, event: dict | None = None) -> None: ...
    def notices(self, version: int, itinerary_version: int | None = None) -> list[dict]: ...
    def put_notice(self, notice: dict) -> None: ...


NOTICE_EVENT_KINDS = {"policy_published", "notice_plan_updated"}


def deliver(event: dict, store: Store) -> None:
    if event.get("kind") in NOTICE_EVENT_KINDS:
        for notice in event["notices"]:
            store.put_notice(notice)


class MemoryStore:
    def __init__(self):
        self._state = State()
        self._notices = {}
        self._lock = RLock()

    def read(self):
        with self._lock:
            return self._state

    def write(self, before, after, event=None):
        with self._lock:
            if self._state != before:
                raise StaleVersion("Policy or itinerary changed. Review the latest simulation.")
            self._state = after
            if event:
                deliver(event, self)

    def notices(self, version, itinerary_version=None):
        with self._lock:
            return [
                item
                for item in self._notices.values()
                if item["policy_version"] == version
                and item.get("itinerary_version") == itinerary_version
            ]

    def put_notice(self, notice):
        with self._lock:
            self._notices.setdefault(notice["id"], notice)


def closure_date(value: str) -> date:
    try:
        parsed = date.fromisoformat(value)
        if value == parsed.isoformat() and EARLIEST_CLOSURE <= parsed <= LATEST_CLOSURE:
            return parsed
    except (TypeError, ValueError):
        pass
    raise RequestError("Closure must be an ISO date inside the confirmed operating window.")


def versions(state: State) -> dict:
    return {"policy_version": state.policy_version, "itinerary_version": state.itinerary_version}


def inbox(store: Store, state: State, student_id: str | None = None) -> dict:
    notices = (
        store.notices(state.policy_version, state.notice_itinerary_version)
        if state.policy_version > 1
        else []
    )
    expected = state.expected_notices
    if state.policy_version > 1 and state.notice_itinerary_version is None:
        # Older publications used a policy-only receipt. Keep the receipt, but show
        # current content and suppress any recipients whose gaps have since resolved.
        current = notice_event(state, "policy_published")["notices"]
        targets = {notice["student_id"]: notice["message"] for notice in current}
        notices = [
            dict(notice, message=targets[notice["student_id"]])
            for notice in notices
            if notice["student_id"] in targets
        ]
        expected = len(targets)
    delivered = len(notices)
    status = "none"
    if expected:
        status = "delivered" if delivered == expected else "partial" if delivered else "pending"
    return {
        "notices": [
            notice for notice in notices if student_id is None or notice["student_id"] == student_id
        ],
        "expected_notices": expected,
        "delivery": {"status": status, "delivered": delivered, "expected": expected},
    }


def dashboard(store: Store, query: dict, *, include_notices: bool = True) -> dict:
    state = store.read()
    roster = students(state.alternative_confirmed)
    proposed = closure_date(query.get("proposed", PROPOSED_CLOSURE.isoformat()))
    comparison = closure_date(query.get("comparison", COMPARISON_CLOSURE.isoformat()))
    return {
        **versions(state),
        "baseline": simulate(roster, date.fromisoformat(state.closure)),
        "proposed": simulate(roster, proposed),
        "comparison": simulate(roster, comparison),
        "limits": {"earliest": EARLIEST_CLOSURE.isoformat(), "latest": LATEST_CLOSURE.isoformat()},
        "alternative": dict(
            DEMO_ALTERNATIVE.json(),
            student_id="C",
            place=DEMO_ALTERNATIVE_PLACE,
            confirmed=state.alternative_confirmed,
        ),
        **(inbox(store, state) if include_notices else {"notices": [], "expected_notices": 0}),
    }


def closure_window() -> list[date]:
    return [
        EARLIEST_CLOSURE + timedelta(days=offset)
        for offset in range((LATEST_CLOSURE - EARLIEST_CLOSURE).days + 1)
    ]


def demo_explore() -> dict:
    """Hypothetical what-if results for the fictional roster.

    Pure and side-effect free: it never reads or writes the store, so the published
    policy and recorded itinerary cannot change what the explorer shows.
    """
    variants = {}
    for name, assumed in (("pending", False), ("assumed_confirmed", True)):
        scenarios = [simulate(students(assumed), closure) for closure in closure_window()]
        variants[name] = {
            "alternative_assumed_confirmed": assumed,
            "earliest_without_known_gaps": next(
                (scenario["closure"] for scenario in scenarios if scenario["affected"] == 0),
                None,
            ),
            "scenarios": scenarios,
        }
    return {
        "kind": "hypothetical",
        "existing_closure": INITIAL_CLOSURE.isoformat(),
        "proposed_closure": PROPOSED_CLOSURE.isoformat(),
        "limits": {"earliest": EARLIEST_CLOSURE.isoformat(), "latest": LATEST_CLOSURE.isoformat()},
        "alternative": dict(DEMO_ALTERNATIVE.json(), student_id="C", place=DEMO_ALTERNATIVE_PLACE),
        "variants": variants,
    }


def check_versions(state: State, request: dict) -> None:
    for key, expected in versions(state).items():
        supplied = request.get(key)
        if type(supplied) is not int:
            raise RequestError(f"{key} must be an integer.")
        if supplied != expected:
            raise StaleVersion("Policy or itinerary changed. Review the latest simulation.")


def notice_event(state: State, kind: str) -> dict:
    closure = date.fromisoformat(state.closure)
    scenario = simulate(students(state.alternative_confirmed), closure)
    date_label = closure.strftime("%B %d, %Y")
    notices = []
    for row in scenario["rows"]:
        if row["status"] == "covered":
            continue
        if row["status"] == "unknown":
            update = "Your required stay dates are incomplete. Please confirm them with housing."
        else:
            count = row["nights"]
            unit = "night" if count == 1 else "nights"
            update = f"You have {count} uncovered {unit}. Please contact housing for assistance."
        notices.append(
            {
                "id": f"policy-{state.policy_version}-itinerary-{state.itinerary_version}-student-{row['id']}",
                **versions(state),
                "student_id": row["id"],
                "message": f"{row['hostel']} closes {date_label}. {update}",
            }
        )
    return {
        "kind": kind,
        "version": state.policy_version,
        "itinerary_version": state.itinerary_version,
        "closure": scenario["closure"],
        "notices": notices,
    }


def publication_event(state: State, closure: date) -> dict:
    published = replace(state, closure=closure.isoformat(), policy_version=state.policy_version + 1)
    return notice_event(published, "policy_published")


def review(state: State, request: dict) -> dict:
    closure = closure_date(request.get("closure"))
    if state.closure == closure.isoformat():
        raise RequestError("Choose a closure different from the current policy.")
    event = publication_event(state, closure)
    reviewed = json.dumps({**versions(state), **event}, sort_keys=True)
    return {"token": sha256(reviewed.encode()).hexdigest(), "notices": event["notices"]}


def dispatch(
    store: Store, method: str, path: str, query: dict, request: dict, *, public: bool = False
) -> tuple[int, dict]:
    try:
        if method == "GET" and path == "/api/simulation":
            if query.get("view") == "explore":
                return 200, demo_explore()
            return 200, dashboard(store, query, include_notices=not public)
        if method == "GET" and path == "/api/updates" and not public:
            state = store.read()
            return 200, {**versions(state), **inbox(store, state, query.get("student_id"))}
        if (
            public
            or method != "POST"
            or path
            not in {
                "/api/review",
                "/api/publish",
                "/api/confirm-alternative",
            }
        ):
            return 404, {"error": "Route not found."}
        state = store.read()
        check_versions(state, request)
        if path == "/api/confirm-alternative":
            if state.alternative_confirmed:
                return 200, versions(state)
            updated = replace(
                state, alternative_confirmed=True, itinerary_version=state.itinerary_version + 1
            )
            event = None
            if state.policy_version > 1:
                event = notice_event(updated, "notice_plan_updated")
                updated = replace(
                    updated,
                    notice_itinerary_version=updated.itinerary_version,
                    expected_notices=len(event["notices"]),
                )
            store.write(state, updated, event)
            return 200, versions(updated)

        reviewed = review(state, request)
        if path == "/api/review":
            return 200, reviewed
        if request.get("approved") is not True or request.get("token") != reviewed["token"]:
            raise RequestError("Review and confirm the policy before publishing.")
        closure = closure_date(request["closure"])
        event = publication_event(state, closure)
        updated = replace(
            state,
            closure=event["closure"],
            policy_version=event["version"],
            expected_notices=len(event["notices"]),
            notice_itinerary_version=state.itinerary_version,
        )
        store.write(state, updated, event)
        return 200, versions(updated)
    except RequestError as error:
        return error.status, {"error": str(error)}
