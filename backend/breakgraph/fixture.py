"""Fictional BreakGraph demo data. All dates use campus-local calendar nights."""

from datetime import date

from .engine import Stay, Student


def dec(day: int) -> date:
    return date(2026, 12, day)


INITIAL_CLOSURE = dec(24)
PROPOSED_CLOSURE = dec(20)
COMPARISON_CLOSURE = dec(22)
EARLIEST_CLOSURE = dec(20)
LATEST_CLOSURE = dec(24)
DEMO_ALTERNATIVE = Stay(dec(22), dec(24))
DEMO_ALTERNATIVE_PLACE = "Cedar Guesthouse"


def students(alternative_confirmed: bool = False) -> tuple[Student, ...]:
    return (
        Student("A", "North Hall", Stay(dec(18), dec(21))),
        Student("B", "Birch Hall", Stay(dec(18), dec(22))),
        Student(
            "C",
            "North Hall",
            Stay(dec(18), dec(24)),
            alternatives=(DEMO_ALTERNATIVE,) if alternative_confirmed else (),
        ),
        Student(
            "D",
            "Birch Hall",
            Stay(dec(18), dec(23)),
            alternatives=(Stay(dec(20), dec(22)),),
            exceptions=(Stay(dec(21), dec(23)),),
        ),
        Student("E", "North Hall", Stay(dec(18), dec(20))),
        Student("F", "Birch Hall", None),
        Student("G", "North Hall", Stay(dec(18), dec(19))),
        Student("H", "Birch Hall", Stay(dec(18), dec(20))),
        Student("I", "North Hall", Stay(dec(19), dec(20))),
        Student("J", "Birch Hall", Stay(dec(18), dec(19))),
    )
