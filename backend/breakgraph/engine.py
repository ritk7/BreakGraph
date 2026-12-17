from dataclasses import dataclass
from datetime import date


@dataclass(frozen=True, order=True)
class Stay:
    start: date
    end: date

    def __post_init__(self):
        if self.start >= self.end:
            raise ValueError("A stay must end after it starts.")

    def json(self):
        return {"start": self.start.isoformat(), "end": self.end.isoformat()}


@dataclass(frozen=True)
class Student:
    id: str
    hostel: str
    required: Stay | None
    alternatives: tuple[Stay, ...] = ()
    exceptions: tuple[Stay, ...] = ()


def subtract(required: Stay, coverage: list[Stay]) -> list[Stay]:
    gaps = []
    cursor = required.start
    for stay in sorted(coverage):
        if stay.end <= cursor:
            continue
        if stay.start >= required.end:
            break
        if cursor < stay.start:
            gaps.append(Stay(cursor, stay.start))
        cursor = max(cursor, stay.end)
        if cursor >= required.end:
            break
    if cursor < required.end:
        gaps.append(Stay(cursor, required.end))
    return gaps


def impact(student: Student, closure: date) -> dict:
    row = {"id": student.id, "hostel": student.hostel, "coverage": [], "gaps": []}
    required = student.required
    if required is None:
        return dict(
            row,
            status="unknown",
            required=None,
            nights=None,
            reason="Required stay dates are missing.",
        )

    sources = [("alternative", stay) for stay in student.alternatives]
    sources.extend(("exception", stay) for stay in student.exceptions)
    if required.start < closure:
        sources.insert(0, ("hostel", Stay(required.start, min(closure, required.end))))
    gaps = subtract(required, [stay for _, stay in sources])
    return dict(
        row,
        required=required.json(),
        status="affected" if gaps else "covered",
        nights=sum((gap.end - gap.start).days for gap in gaps),
        gaps=[gap.json() for gap in gaps],
        coverage=[dict(stay.json(), kind=kind) for kind, stay in sources],
        reason=(
            "The hostel closes before the required stay ends. These nights have no confirmed coverage."
            if gaps
            else "Confirmed accommodation covers every required night."
        ),
    )


def simulate(students: tuple[Student, ...], closure: date) -> dict:
    rows = [impact(student, closure) for student in students]
    return {
        "closure": closure.isoformat(),
        "affected": sum(row["status"] == "affected" for row in rows),
        "nights": sum(row["nights"] or 0 for row in rows),
        "unknown": sum(row["status"] == "unknown" for row in rows),
        "rows": rows,
    }
