"""008 참여 점수 산술(순수 함수, DB·시계 없음).

점수와 응답률은 소수 둘째 자리에서 사사오입(0.05는 올림)해 소수 첫째 자리까지 보인다(AC9). 정수 "십분의 일 값"
(`tenths`: 85.7점이면 857)으로만 계산하고 문자열로 바꾼다. 이진 부동소수점 `round()`는 31.25를 31.2로 만들기 때문에
쓰지 않는다(plan 위험 1). 서버가 만든 문자열이 화면과 CSV의 유일한 값이고 클라이언트는 다시 계산하지 않는다.

공식(스펙 용어): 결석 수 = S − A, 면제된 결석 = min(결석 수, E), 유효 결석 = 결석 수 − 면제된 결석 = max(0, 결석 수 − E),
유효 출석 = S − 유효 결석, 점수 = 유효 출석 ÷ S × 100. S가 0이면 점수가 없다.
"""

from dataclasses import dataclass


def percent_tenths(n: int, d: int) -> int | None:
    """n ÷ d × 100을 소수 첫째 자리 단위의 정수로, 사사오입(= floor(1000·n/d + 1/2)). d가 0이면 None."""
    if d == 0:
        return None
    return (2000 * n + d) // (2 * d)


def format_tenths(tenths: int) -> str:
    """소수가 0이면 정수로(`900 → "90"`), 아니면 소수 첫째 자리까지(`857 → "85.7"`)."""
    whole, frac = divmod(tenths, 10)
    return str(whole) if frac == 0 else f"{whole}.{frac}"


@dataclass(frozen=True)
class ScoreRow:
    """한 학생의 출석 쪽 계산. `score_tenths`가 None이면 미산정(시작한 회차가 없다)."""

    absent: int
    exempted: int
    effective_absent: int
    effective_attended: int
    score_tenths: int | None


def score_of(started: int, attended: int, limit: int) -> ScoreRow:
    """시작한 회차 수 S, 출석 수 A, 면제 횟수 E로 결석·면제된 결석·점수를 계산한다. A는 0..S로 가둔다."""
    attended = max(0, min(attended, started))
    absent = started - attended
    exempted = min(absent, limit)
    effective_absent = absent - exempted
    effective_attended = started - effective_absent
    return ScoreRow(absent, exempted, effective_absent, effective_attended, percent_tenths(effective_attended, started))
