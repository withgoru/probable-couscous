"""공개 후보가 되는 퀴즈 결과(006 AC11, C2, C4).

- 후보는 그 강좌·회차에서 **마감한** 퀴즈뿐이다. 열려 있거나 열지 않은 퀴즈는 후보가 아니고, 선택에 넣어도 거절한다
  (`NotACandidate`). 다른 회차·다른 강좌의 퀴즈도 같다(C5).
- 결과 값은 005 `quizzes.public_result`(`quiz_results.protect`를 거친 값)가 건네는 것만 쓴다. 이 모듈은 응답 표를 읽지 않고
  열 단위로 거르지도 않는다. 객관식은 보호된 분포·기타·정답률 구간, 단답은 문제와 응답 인원뿐이다.
- 결과는 `publish_build`의 입력 형식(`ChoiceQuiz`, `ShortQuiz`)으로만 나간다. 그 형식에 응답 시각, 소요 시간, 학생별 응답,
  단답 글이 들어갈 자리가 없다.
"""

import sqlite3
from collections.abc import Iterable

from app.publish_build import ChoiceQuiz, QuizChoice, ShortQuiz
from app.quizzes import public_result


class NotACandidate(LookupError):
    """공개할 수 없는 퀴즈 번호(열려 있거나 열지 않았거나 이 회차의 퀴즈가 아니다)."""


def closed_quizzes(db: sqlite3.Connection, classroom_id: int, session_id: int) -> list[sqlite3.Row]:
    """공개 후보(마감한 퀴즈). 만든 순서."""
    return db.execute(
        "SELECT id, kind, prompt FROM quizzes WHERE classroom_id = ? AND session_id = ? AND closed_at IS NOT NULL ORDER BY id",
        (classroom_id, session_id),
    ).fetchall()


def quiz_inputs(
    db: sqlite3.Connection, classroom_id: int, session_id: int, quiz_ids: Iterable[int]
) -> tuple[ChoiceQuiz | ShortQuiz, ...]:
    """고른 퀴즈를 `PublishInputs`의 퀴즈로 만든다(만든 순서, 같은 번호는 한 번). 후보가 아니면 `NotACandidate`."""
    wanted = set(quiz_ids)
    candidates = {row["id"]: row for row in closed_quizzes(db, classroom_id, session_id)}
    if not wanted <= candidates.keys():
        raise NotACandidate("마감한 퀴즈만 공개할 수 있습니다.")
    return tuple(_one(db, classroom_id, candidates[quiz_id]) for quiz_id in sorted(wanted))


def _one(db: sqlite3.Connection, classroom_id: int, quiz: sqlite3.Row) -> ChoiceQuiz | ShortQuiz:
    result = public_result(db, classroom_id, quiz["id"])
    if quiz["kind"] == "short":
        return ShortQuiz(prompt=quiz["prompt"], total=result["total"])
    rows = db.execute(
        "SELECT id, label, is_correct FROM quiz_choices WHERE quiz_id = ? AND classroom_id = ? ORDER BY position",
        (quiz["id"], classroom_id),
    ).fetchall()
    position = {row["id"]: i for i, row in enumerate(rows)}
    distribution, other = result["distribution"], result["other"]
    return ChoiceQuiz(
        prompt=quiz["prompt"],
        choices=tuple(QuizChoice(row["label"], bool(row["is_correct"])) for row in rows),
        distribution=None if distribution is None else tuple((position[d["choice_id"]], d["percent"]) for d in distribution),
        other=None if other is None else (tuple(position[i] for i in other["choice_ids"]), other["percent"]),
        correct_percent=result["correct_percent"],
        correct_band=result["correct_band"],
    )
