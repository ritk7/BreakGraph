import json
from dataclasses import dataclass, replace
from datetime import date
from hashlib import sha256
from threading import RLock
from typing import Protocol

from .engine import simulate
from .fixture import (
    COMPARISON_CLOSURE,
    DEMO_ALTERNATIVE,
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


class Store(Protocol):
    def read(self) -> State: ...
    def write(self, before: State, after: State, event: dict | None = None) -> None: ...
    def notices(self, version: int) -> list[dict]: ...
    def put_notice(self, notice: dict) -> None: ...


def deliver(event: dict, store: Store) -> None:
    if event.get("kind") == "policy_published":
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

    def notices(self, version):
        with self._lock:
            return [item for item in self._notices.values() if item["policy_version"] == version]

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
            DEMO_ALTERNATIVE.json(), student_id="C", confirmed=state.alternative_confirmed
        ),
        "notices": store.notices(state.policy_version) if include_notices else [],
        "expected_notices": state.expected_notices if include_notices else 0,
    }


def check_versions(state: State, request: dict) -> None:
    for key, expected in versions(state).items():
        supplied = request.get(key)
        if type(supplied) is not int:
            raise RequestError(f"{key} must be an integer.")
        if supplied != expected:
            raise StaleVersion("Policy or itinerary changed. Review the latest simulation.")


def publication_event(state: State, closure: date) -> dict:
    version = state.policy_version + 1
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
                "id": f"policy-{version}-student-{row['id']}",
                "policy_version": version,
                "student_id": row["id"],
                "message": f"{row['hostel']} closes {date_label}. {update}",
            }
        )
    return {
        "kind": "policy_published",
        "version": version,
        "closure": scenario["closure"],
        "notices": notices,
    }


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
            return 200, dashboard(store, query, include_notices=not public)
        if method == "GET" and path == "/api/updates" and not public:
            state = store.read()
            student_id = query.get("student_id")
            return 200, {
                **versions(state),
                "notices": [
                    notice
                    for notice in store.notices(state.policy_version)
                    if student_id is None or notice["student_id"] == student_id
                ],
            }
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
            store.write(state, updated)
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
        )
        store.write(state, updated, event)
        return 200, versions(updated)
    except RequestError as error:
        return error.status, {"error": str(error)}
