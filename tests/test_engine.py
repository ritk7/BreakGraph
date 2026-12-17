from datetime import date

import pytest
from breakgraph.engine import Stay, Student, impact, simulate, subtract
from breakgraph.fixture import dec, students


@pytest.mark.parametrize(
    ("departure", "closure", "nights"), [(24, 24, 0), (19, 20, 0), (24, 20, 4)]
)
def test_closure_and_departure(departure, closure, nights):
    result = impact(Student("C", "North Hall", Stay(dec(18), dec(departure))), dec(closure))
    assert result["nights"] == nights


def test_partial_alternative_leaves_gaps_on_both_sides():
    student = Student("C", "North Hall", Stay(dec(18), dec(24)), (Stay(dec(22), dec(23)),))
    assert impact(student, dec(20))["gaps"] == [
        Stay(dec(20), dec(22)).json(),
        Stay(dec(23), dec(24)).json(),
    ]


def test_overlapping_and_adjacent_coverage_is_counted_once():
    assert (
        subtract(
            Stay(dec(18), dec(24)),
            [
                Stay(dec(21), dec(26)),
                Stay(dec(19), dec(21)),
                Stay(dec(17), dec(20)),
            ],
        )
        == []
    )


def test_half_open_ranges_cross_month_and_year_boundaries():
    end = date(2027, 1, 2)
    assert subtract(Stay(dec(30), end), [Stay(dec(30), date(2027, 1, 1))]) == [
        Stay(date(2027, 1, 1), end),
    ]


def test_missing_required_dates_stay_unknown():
    result = impact(Student("F", "Birch Hall", None), dec(20))
    assert result["status"] == "unknown"
    assert result["nights"] is None


@pytest.mark.parametrize(
    ("closure", "confirmed", "affected", "nights"),
    [
        (24, False, 0, 0),
        (20, False, 3, 7),
        (22, False, 1, 2),
        (22, True, 0, 0),
    ],
)
def test_demo_comparisons(closure, confirmed, affected, nights):
    result = simulate(students(confirmed), dec(closure))
    assert (result["affected"], result["nights"], result["unknown"]) == (affected, nights, 1)
