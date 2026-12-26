"""008 T002: 참여 점수 산술(순수 함수, DB·시계 없음).

점수와 응답률은 소수 둘째 자리에서 사사오입(0.05는 올림)해 소수 첫째 자리까지 보이고, 소수가 0이면 정수로 보인다(AC9).
이진 부동소수점 `round()`는 31.25를 31.2로 만들기 때문에 정수 연산만 쓴다(plan 위험 1).
"""

import re
from fractions import Fraction
from pathlib import Path

import pytest

from app import participation_core as core
from app.participation_core import format_tenths, percent_tenths, score_of

SOURCE = Path(core.__file__).read_text()


def text(started, attended, limit):
    row = score_of(started, attended, limit)
    return None if row.score_tenths is None else format_tenths(row.score_tenths)


def test_spec_examples():
    # AC7: S=10, 결석 3, E=2 → 유효 결석 1, 유효 출석 9 → 90점. S=7, 결석 2, E=2 → 100점
    row = score_of(10, 7, 2)
    assert (row.absent, row.exempted, row.effective_absent, row.effective_attended) == (3, 2, 1, 9)
    assert text(10, 7, 2) == "90"
    assert text(7, 5, 2) == "100"


def test_no_started_session_means_no_score_and_no_absence():
    row = score_of(0, 0, 2)
    assert (row.absent, row.exempted, row.score_tenths) == (0, 0, None)
    assert text(0, 0, 0) is None


def test_every_absence_is_exempt_when_started_sessions_do_not_exceed_the_limit():
    for limit in (2, 3, 100):
        for started in range(1, limit + 1):
            for attended in range(started + 1):
                assert text(started, attended, limit) == "100"
    assert score_of(2, 0, 2).exempted == 2


def test_zero_limit_and_perfect_and_zero_attendance():
    assert text(10, 10, 0) == "100"
    assert text(10, 10, 5) == "100"
    assert text(10, 0, 0) == "0"
    assert score_of(10, 0, 0).exempted == 0
    assert text(10, 0, 2) == "20"  # 결석 10 중 2 면제 → 유효 출석 2


@pytest.mark.parametrize(
    ("n", "d", "tenths", "shown"),
    [
        (6, 7, 857, "85.7"),  # AC9: 7회 중 6회
        (9, 10, 900, "90"),  # 소수가 0이면 정수
        (5, 16, 313, "31.3"),  # 31.25 → 사사오입. 부동소수점 round()는 31.2
        (1, 16, 63, "6.3"),  # 6.25 → 6.3 (round()는 6.2)
        (3, 16, 188, "18.8"),  # 18.75
        (3, 4, 750, "75"),  # 응답률 3 / 4
        (1, 3, 333, "33.3"),
        (2, 3, 667, "66.7"),
        (1, 1, 1000, "100"),
        (0, 5, 0, "0"),
        (1, 8, 125, "12.5"),
    ],
)
def test_rounding_is_half_up_on_the_second_decimal(n, d, tenths, shown):
    assert percent_tenths(n, d) == tenths
    assert format_tenths(tenths) == shown


def test_rate_with_no_denominator_has_no_value():
    assert percent_tenths(0, 0) is None
    assert percent_tenths(3, 0) is None


def test_integer_formula_equals_exact_half_up_for_every_small_case():
    # S ≤ 60, 모든 출석 수, 면제 횟수 몇 가지에서 Fraction 기준 사사오입과 같고 0~100을 벗어나지 않는다
    for started in range(61):
        for attended in range(started + 1):
            for limit in (0, 1, 2, 5, 100):
                row = score_of(started, attended, limit)
                if started == 0:
                    assert row.score_tenths is None
                    continue
                effective = started - max(0, (started - attended) - limit)
                exact = Fraction(effective * 1000, started)
                expected = int(exact + Fraction(1, 2)) if exact >= 0 else None  # 양수라 int()는 내림
                assert row.score_tenths == expected
                assert 0 <= row.score_tenths <= 1000
                assert row.exempted == min(started - attended, limit)


def test_attended_is_clamped_into_the_started_range():
    assert score_of(5, 9, 2).absent == 0
    assert score_of(5, -3, 0).absent == 5


def test_format_handles_boundaries():
    assert format_tenths(0) == "0"
    assert format_tenths(5) == "0.5"
    assert format_tenths(1000) == "100"
    assert format_tenths(999) == "99.9"


@pytest.mark.constitution
def test_no_float_arithmetic_in_the_module():
    # round(), 나눗셈 연산자 `/`, float, Decimal 없이 정수 연산만 쓴다
    code = re.sub(r'""".*?"""', "", SOURCE, flags=re.DOTALL)
    code = re.sub(r"#.*", "", code)
    assert not re.search(r"\bround\s*\(", code)
    assert not re.search(r"\bfloat\b|\bDecimal\b|import math", code)
    assert not re.search(r"(?<!/)/(?!/)", code)  # `//`만 허용


def test_module_is_pure_no_database_or_clock():
    imports = re.findall(r"^(?:from|import)\s+(\S+)", SOURCE, flags=re.MULTILINE)
    assert not [i for i in imports if i.split(".")[0] in {"sqlite3", "datetime", "time", "app", "fastapi"}]
