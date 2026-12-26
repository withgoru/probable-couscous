"""퀴즈 결과 계산(005 plan '결과 계산').

`tally`는 실제 숫자다(교수 화면, 관리 페이지). 학생(멤버십)마다 가장 큰 번호의 행이 최종 답이다(AC29). 바꾼 기록은 모두
남고 세는 것은 마지막 답뿐이다. 결과에 멤버십·닉네임이 없다(AC14, C7).

`protect`는 보호 규칙(C4)을 거친 값을 만든다. 프로젝터와 학생 화면으로 나가는 객관식 결과는 모두 이 함수를 거친다.
DB를 모르는 순수 함수이고, 입력은 선택지 순서대로의 최종 답 수와 정답 선택지 순서뿐이다(응답 시각·순위가 들어갈
자리가 없다). 결과에는 응답 수 없이 비율만 있다(학생 화면에는 응답 인원이 없다).

확장 지점: 006 공개 초안의 퀴즈 통계도 이 함수의 결과만 받는다(plan '확장 지점', C2, C4).
"""

import sqlite3
from dataclasses import dataclass

from app.quiz_core import short_answer_key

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


# --- 실제 숫자 ------------------------------------------------------------------------


@dataclass(frozen=True)
class ChoiceCount:
    choice_id: int
    position: int
    count: int
    percent: int  # 응답 인원 대비 정수 %(반올림). 응답이 없으면 0


@dataclass(frozen=True)
class ChoiceTally:
    total: int  # 응답 인원(최종 답이 있는 학생 수)
    choices: tuple[ChoiceCount, ...]  # 선택지 순서
    correct_position: int  # 정답 선택지의 자리. 자리는 0부터 이어지므로 protect(counts_by_position(), 이 값)에 그대로 넘긴다
    correct_percent: int | None  # 응답이 없으면 None(AC12 "응답이 없습니다.")

    def counts_by_position(self) -> list[int]:
        """`protect`에 넘길 칸별 수."""
        return [c.count for c in self.choices]


@dataclass(frozen=True)
class ShortGroup:
    text: str  # 묶음에서 가장 먼저 들어온 최종 답의 글
    count: int


@dataclass(frozen=True)
class ShortTally:
    total: int
    groups: tuple[ShortGroup, ...]  # 많은 것부터, 같으면 먼저 들어온 것부터


# 학생마다 가장 큰 번호의 행(최종 답). quiz_answers_latest 색인을 쓴다
_FINAL_ANSWERS = """
    SELECT a.id, a.choice_id, a.text
    FROM quiz_answers a
    JOIN (SELECT MAX(id) AS id FROM quiz_answers WHERE quiz_id = ? AND classroom_id = ? GROUP BY membership_id) last
      ON a.id = last.id
    ORDER BY a.id
"""


def tally(db: sqlite3.Connection, classroom_id: int, quiz_id: int) -> ChoiceTally | ShortTally:
    """퀴즈 하나의 실제 숫자. 그 강좌의 퀴즈가 아니면 `LookupError`."""
    quiz = db.execute(
        "SELECT kind FROM quizzes WHERE id = ? AND classroom_id = ?", (quiz_id, classroom_id)
    ).fetchone()
    if quiz is None:
        raise LookupError(quiz_id)
    finals = db.execute(_FINAL_ANSWERS, (quiz_id, classroom_id)).fetchall()
    total = len(finals)

    if quiz[0] == "short":
        groups: dict[str, list] = {}  # 열쇠 → [글, 수]. dict는 처음 넣은 순서(먼저 들어온 순)를 지킨다
        for _id, _choice, text in finals:
            group = groups.setdefault(short_answer_key(text), [text, 0])
            group[1] += 1
        ordered = sorted(groups.values(), key=lambda g: -g[1])  # 안정 정렬: 같은 수는 먼저 들어온 순서 그대로
        return ShortTally(total, tuple(ShortGroup(text, n) for text, n in ordered))

    choices = db.execute(
        "SELECT id, position, is_correct FROM quiz_choices WHERE quiz_id = ? AND classroom_id = ? ORDER BY position",
        (quiz_id, classroom_id),
    ).fetchall()
    correct = [pos for _id, pos, is_correct in choices if is_correct]
    # 선택지 자리는 0부터 빈틈없이 이어진다(T005가 고치기 때 다시 매긴다). 그래야 자리가 protect의 칸 순서와 같다
    if [pos for _id, pos, _ok in choices] != list(range(len(choices))) or len(choices) < 2 or len(correct) != 1:
        raise ValueError(f"객관식 퀴즈 {quiz_id}의 선택지는 0부터 이어진 둘 이상이고 정답이 하나여야 합니다.")
    per_choice = {choice_id: 0 for choice_id, _pos, _ok in choices}
    for _id, choice_id, _text in finals:
        per_choice[choice_id] += 1

    def pct(n: int) -> int:
        return _percent(n, total) if total else 0

    counted = tuple(ChoiceCount(cid, pos, per_choice[cid], pct(per_choice[cid])) for cid, pos, _ok in choices)
    correct_count = counted[correct[0]].count  # 자리 = 목록 순서(위에서 확인)
    return ChoiceTally(total, counted, correct[0], pct(correct_count) if total else None)


def professor_result(db: sqlite3.Connection, classroom_id: int, quiz_id: int) -> dict:
    """마감한 퀴즈의 실제 숫자(AC12, AC15, AC25). 교수 화면과 관리 페이지만 받는다. 멤버십·닉네임은 없다(AC14)."""
    counted = tally(db, classroom_id, quiz_id)
    if isinstance(counted, ChoiceTally):
        return {
            "total": counted.total,
            "choices": [{"choice_id": c.choice_id, "count": c.count, "percent": c.percent} for c in counted.choices],
            "correct_percent": counted.correct_percent,
        }
    return {"total": counted.total, "groups": [{"text": g.text, "count": g.count} for g in counted.groups]}


def answer_count(db: sqlite3.Connection, classroom_id: int, quiz_id: int) -> int:
    """응답 인원(답을 낸 학생 수). 프로젝터의 "응답 N명"(AC21). 답을 바꿔도 한 명이다."""
    return db.execute(
        "SELECT COUNT(DISTINCT membership_id) FROM quiz_answers WHERE quiz_id = ? AND classroom_id = ?",
        (quiz_id, classroom_id),
    ).fetchone()[0]


def daily_opened_count(db: sqlite3.Connection, classroom_id: int) -> int:
    """시작한 회차 가운데 오늘의 퀴즈로 지정되어 한 번이라도 열린(열림·마감) 퀴즈 수(Q, 008 AC6)."""
    return db.execute(
        "SELECT COUNT(*) FROM quizzes q "
        "JOIN class_sessions s ON s.id = q.session_id AND s.classroom_id = q.classroom_id "
        "WHERE q.classroom_id = ? AND s.first_started_at IS NOT NULL "
        "AND q.is_daily = 1 AND q.opened_at IS NOT NULL",
        (classroom_id,),
    ).fetchone()[0]


def daily_answer_counts(db: sqlite3.Connection, classroom_id: int) -> dict[int, int]:
    """시작한 회차의 열린 오늘의 퀴즈마다 답이 있는 학생별 횟수(R, 008 AC6). 답을 바꿔도 1."""
    rows = db.execute(
        "SELECT a.membership_id, COUNT(DISTINCT a.quiz_id) AS answered "
        "FROM quiz_answers a "
        "JOIN quizzes q ON q.id = a.quiz_id AND q.classroom_id = a.classroom_id "
        "JOIN class_sessions s ON s.id = q.session_id AND s.classroom_id = q.classroom_id "
        "WHERE a.classroom_id = ? AND s.first_started_at IS NOT NULL "
        "AND q.is_daily = 1 AND q.opened_at IS NOT NULL "
        "GROUP BY a.membership_id",
        (classroom_id,),
    ).fetchall()
    return {r["membership_id"]: r["answered"] for r in rows}
