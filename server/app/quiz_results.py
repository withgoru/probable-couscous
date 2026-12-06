"""퀴즈 결과 계산(005 plan '결과 계산').

`protect`는 보호 규칙(C4)을 거친 값을 만든다. 프로젝터와 학생 화면으로 나가는 객관식 결과는 모두 이 함수를 거친다.
DB를 모르는 순수 함수이고, 입력은 선택지 순서대로의 최종 답 수와 정답 선택지 순서뿐이다(응답 시각·순위가 들어갈
자리가 없다). 결과에는 응답 수 없이 비율만 있다(학생 화면에는 응답 인원이 없다).

확장 지점: 006 공개 초안의 퀴즈 통계도 이 함수의 결과만 받는다(plan '확장 지점', C2, C4).
"""

from dataclasses import dataclass

MIN_RESPONDENTS = 10  # 이보다 적으면 분포 없이 정답률 구간만(AC22)
MIN_CELL = 5  # 이보다 적은 칸은 "기타"로 합친다
BAND_WIDTH = 25  # 정답률 구간: "25% 미만", "25~50%", "50~75%", "75% 이상"


@dataclass(frozen=True)
class Cell:
    position: int  # 선택지 순서(0부터)
    percent: int  # 응답 인원 대비 정수 %(반올림)


@dataclass(frozen=True)
class Other:
    positions: tuple[int, ...]  # "기타"에 합친 선택지 순서(두 칸 이상)
    percent: int


@dataclass(frozen=True)
class Protected:
    distribution: tuple[Cell, ...] | None  # 보이는 칸. 응답 10명 미만이면 None(분포 없음)
    other: Other | None  # "기타". 없으면 None
    correct_percent: int | None  # 정답 칸이 보이면 정수 %
    correct_band: int | None  # 그 밖이면 구간의 아래 끝(0, 25, 50, 75). 응답이 없으면 둘 다 None


def _percent(part: int, total: int) -> int:
    """정수 %, .5는 올린다(파이썬 round는 짝수 쪽으로 보낸다)."""
    return (200 * part + total) // (2 * total)


def _band(part: int, total: int) -> int:
    """반올림 전의 정확한 비율로 구간을 고른다. 100%는 "75% 이상"에 든다."""
    return min(100 // BAND_WIDTH - 1, 100 * part // (BAND_WIDTH * total)) * BAND_WIDTH


def _other_positions(counts: list[int]) -> set[int]:
    """5명 미만 칸을 모은다. "기타"가 한 칸뿐이거나 5명 미만이면 남은 칸 중 가장 작은 칸(같으면 뒤 순서)을 더한다.

    "기타"가 5명 이상이고 두 칸 이상의 합이면, 응답 인원에서 보이는 칸을 빼도 한 칸의 값이 드러나지 않는다(C4).
    한계: 합치기 규칙과 정답률 구간을 거꾸로 따라가 작은 칸의 수를 맞히는 경우는 막지 않는다(사용자 결정, T003 노트).
    """
    other = {p for p, n in enumerate(counts) if n < MIN_CELL}
    while other and (len(other) < 2 or sum(counts[p] for p in other) < MIN_CELL):
        rest = [p for p in range(len(counts)) if p not in other]
        if not rest:
            break
        other.add(min(rest, key=lambda p: (counts[p], -p)))
    return other


def protect(counts: list[int], correct: int) -> Protected:
    # 객관식은 선택지 2~5개, 정답 하나다(T001 스키마·T005 처리기). 음수 순서가 뒤에서부터 세지 않게 막는다
    if len(counts) < 2 or not 0 <= correct < len(counts) or min(counts) < 0:
        raise ValueError("선택지가 둘 이상이고 정답 순서가 그 안에 있어야 합니다.")
    total = sum(counts)
    if total == 0:
        return Protected(None, None, None, None)
    correct_count = counts[correct]
    if total < MIN_RESPONDENTS:
        return Protected(None, None, None, _band(correct_count, total))

    other = _other_positions(counts)
    distribution = tuple(Cell(p, _percent(n, total)) for p, n in enumerate(counts) if p not in other)
    other_cell = (
        Other(tuple(sorted(other)), _percent(sum(counts[p] for p in other), total)) if other else None
    )
    if correct in other:
        return Protected(distribution, other_cell, None, _band(correct_count, total))
    return Protected(distribution, other_cell, _percent(correct_count, total), None)
