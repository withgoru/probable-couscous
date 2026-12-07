"""005 퀴즈: 수업 준비물로서의 퀴즈와 선택지, 관리 페이지의 만들기·고치기·지우기(T005).

이 파일은 퀴즈 표를 지울 수 있는 두 곳 가운데 하나다(다른 하나는 보관 6개월 정리 `purge.py`).
여기서는 연 적 없는 퀴즈와 그 선택지만 지운다. 응답은 지우지 않는다(C6, `test_quiz_schema.py`의 소스 검사).

- 라우트는 `class_access.guard_class(quiz.manage)`로 건다. 학생에게도 AC27 문구(403)가 나간다(004 chat.py와 같다).
- 만들기는 예정·진행 중 회차만. 고치기·지우기는 준비됨(연 적 없음)만. 끝난 회차의 준비됨 퀴즈는 지울 수 있다(AC25).
- 보관된 강좌는 읽기만 된다. 스펙에 없는 거절 문구는 사용자가 정했다(2026-12-07, T005 노트).
- 바뀔 때마다 `events`에 회차·퀴즈 번호만 남기고(문제 글 없음), 커밋한 **뒤에** 진행 중 회차면 교수 화면에만
  `quiz.list`를 보낸다(AC4, C13). 학생·프로젝터에 보이는 것이 아니므로 회차 `version`은 올리지 않는다.
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app.authz import Action, Granted
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot, transaction
from app.events import record_event
from app.quiz_core import CORRECT_ERROR, QuizTextError, clean_choice_labels, clean_prompt
from app.quiz_results import ChoiceTally, tally
from app.realtime import PROFESSOR_ONLY, publish_class

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.QUIZ_MANAGE, load_classroom))]

MIN_CHOICES = 2
MAX_CHOICES = 5

# 스펙에 없는 문구(plan 위험 8). 사용자 결정 2026-12-07
ENDED = "이 회차는 수업이 끝났습니다. 퀴즈는 예정·진행 중 회차에서만 만들거나 고칠 수 있습니다."
OPENED = "이미 연 퀴즈는 고치거나 지울 수 없습니다."
ARCHIVED = "보관된 강좌의 퀴즈는 볼 수만 있습니다."
COUNT_ERROR = "선택지는 2~5개로 만들어 주세요."
# 화면이 보내지 않는 값(유형). 004 채팅의 형식 오류 문구를 그대로 쓴다
BAD_REQUEST = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."
QUIZ_NOT_FOUND = "찾을 수 없는 퀴즈입니다."  # 002·004의 "찾을 수 없는 ○○입니다."와 같은 꼴
# sessions.NOT_FOUND와 같은 문구. sessions가 이 파일의 지우기 함수를 가져가므로 sessions를 가져오지 않는다(순환 import)
SESSION_NOT_FOUND = "찾을 수 없는 회차입니다."


def delete_unopened_session_quizzes(db: sqlite3.Connection, classroom_id: int, session_id: int) -> None:
    """한 번도 시작하지 않은 회차를 지울 때 그 회차의 퀴즈를 함께 지운다(사용자 결정 2026-12-06).

    시작하지 않은 회차에는 연 퀴즈와 응답이 없다. 혹시 연 퀴즈가 있으면 남겨 두어,
    회차 지우기가 외래 키에 막혀 되돌려지게 한다(응답이 있는 기록을 지우지 않는다).
    부른 쪽의 쓰기 트랜잭션 안에서 부른다.
    """
    unopened = "SELECT id FROM quizzes WHERE session_id = ? AND classroom_id = ? AND opened_at IS NULL"
    db.execute(
        f"DELETE FROM quiz_choices WHERE classroom_id = ? AND quiz_id IN ({unopened})",
        (classroom_id, session_id, classroom_id),
    )
    db.execute(
        "DELETE FROM quizzes WHERE session_id = ? AND classroom_id = ? AND opened_at IS NULL",
        (session_id, classroom_id),
    )


# --- 요청 검사 ---------------------------------------------------------------------------------


class QuizBody(BaseModel):
    # 형식 검사는 직접 해서 어느 칸이 왜 잘못인지 한국어로 알린다(AC3)
    kind: object = None
    prompt: object = None
    choices: object = None
    correct: object = None


def _refuse(status: int, message: str, field: str | None = None, index: int | None = None) -> HTTPException:
    return HTTPException(status_code=status, detail={"field": field, "index": index, "message": message})


def _clean(body: QuizBody) -> tuple[str, str, list[str], int | None]:
    """(유형, 문제, 선택지 글, 정답 순서). 단답은 선택지와 정답을 받지 않는다(보내도 버린다)."""
    if body.kind not in ("choice", "short"):
        raise _refuse(422, BAD_REQUEST, "kind")
    try:
        prompt = clean_prompt(body.prompt)  # type: ignore[arg-type]
        if body.kind == "short":
            return "short", prompt, [], None
        if not isinstance(body.choices, list) or not MIN_CHOICES <= len(body.choices) <= MAX_CHOICES:
            raise _refuse(422, COUNT_ERROR, "choices")
        labels = clean_choice_labels(body.choices)
    except QuizTextError as e:
        raise _refuse(422, str(e), e.field, e.index) from e
    correct = body.correct
    if type(correct) is not int or not 0 <= correct < len(labels):  # True·1.0·"1"은 받지 않는다
        raise _refuse(422, CORRECT_ERROR, "correct")
    return "choice", prompt, labels, correct


def _writable(granted: Granted) -> None:
    if granted.resource.status != "active":
        raise _refuse(409, ARCHIVED)


def _session_status(db: sqlite3.Connection, classroom_id: int, session_id: int) -> str:
    """경로의 강좌에 속한 회차의 상태. 없거나 다른 강좌의 회차면 404(sessions.load_session과 같다)."""
    row = db.execute(
        "SELECT status FROM class_sessions WHERE id = ? AND classroom_id = ?", (session_id, classroom_id)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=SESSION_NOT_FOUND)
    return row["status"]


def _still_active(db: sqlite3.Connection, classroom_id: int) -> None:
    """쓰기 잠금 안에서 보관 여부를 다시 본다. 다른 탭에서 막 보관했으면 거절한다(리뷰)."""
    if db.execute("SELECT status FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()["status"] != "active":
        raise _refuse(409, ARCHIVED)


# --- 목록 모양 ---------------------------------------------------------------------------------


def _state(row: sqlite3.Row) -> str:
    if row["opened_at"] is None:
        return "ready"
    return "open" if row["closed_at"] is None else "closed"


def _result(db: sqlite3.Connection, classroom_id: int, quiz_id: int) -> dict:
    """마감한 퀴즈의 실제 숫자(AC12, AC15, AC25). 교수 화면과 관리 페이지만 받는다. 멤버십·닉네임은 없다(AC14)."""
    counted = tally(db, classroom_id, quiz_id)
    if isinstance(counted, ChoiceTally):
        return {
            "total": counted.total,
            "choices": [{"choice_id": c.choice_id, "count": c.count, "percent": c.percent} for c in counted.choices],
            "correct_percent": counted.correct_percent,
        }
    return {"total": counted.total, "groups": [{"text": g.text, "count": g.count} for g in counted.groups]}


def _shape(db: sqlite3.Connection, classroom_id: int, row: sqlite3.Row) -> dict:
    choices = db.execute(
        "SELECT id, label, is_correct FROM quiz_choices WHERE quiz_id = ? AND classroom_id = ? ORDER BY position",
        (row["id"], classroom_id),
    ).fetchall()
    state = _state(row)
    return {
        "id": row["id"],
        "kind": row["kind"],
        "prompt": row["prompt"],
        "state": state,
        "choices": [{"id": c["id"], "label": c["label"], "correct": bool(c["is_correct"])} for c in choices],
        "result": _result(db, classroom_id, row["id"]) if state == "closed" else None,
    }


_QUIZ_COLUMNS = "id, kind, prompt, opened_at, closed_at"


def session_quizzes(db: sqlite3.Connection, classroom_id: int, session_id: int) -> list[dict]:
    """회차의 퀴즈(만든 순서). 교수 화면의 `quiz.list`와 관리 페이지 목록이 같은 모양을 쓴다."""
    rows = db.execute(
        f"SELECT {_QUIZ_COLUMNS} FROM quizzes WHERE session_id = ? AND classroom_id = ? ORDER BY id",
        (session_id, classroom_id),
    ).fetchall()
    return [_shape(db, classroom_id, row) for row in rows]


def _load_quiz(db: sqlite3.Connection, classroom_id: int, session_id: int, quiz_id: int) -> sqlite3.Row:
    row = db.execute(
        f"SELECT {_QUIZ_COLUMNS} FROM quizzes WHERE id = ? AND session_id = ? AND classroom_id = ?",
        (quiz_id, session_id, classroom_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=QUIZ_NOT_FOUND)
    return row


# --- 쓰기 공통 ---------------------------------------------------------------------------------


def _insert_choices(db: sqlite3.Connection, classroom_id: int, quiz_id: int, labels: list[str], correct: int | None):
    # 자리는 늘 0부터 이어서 매긴다. 그래야 자리가 protect의 칸 순서와 같다(T004 노트)
    db.executemany(
        "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
        [(classroom_id, quiz_id, i, label, int(i == correct)) for i, label in enumerate(labels)],
    )


def _delete_unopened(db: sqlite3.Connection, classroom_id: int, quiz_id: int, keep_quiz: bool) -> None:
    """연 적 없는 퀴즈의 선택지(와 퀴즈)를 지운다. 위에서 확인했지만 SQL에도 '연 적 없음'을 걸어 둔다(리뷰).

    지운 퀴즈가 없으면 그 사이 열린 것이라 409다. 쓰기 잠금(`BEGIN IMMEDIATE`) 안이라 보통은 생기지 않는다.
    """
    unopened = "SELECT id FROM quizzes WHERE id = ? AND classroom_id = ? AND opened_at IS NULL"
    db.execute(
        f"DELETE FROM quiz_choices WHERE classroom_id = ? AND quiz_id IN ({unopened})",
        (classroom_id, quiz_id, classroom_id),
    )
    if not keep_quiz:
        gone = db.execute(
            "DELETE FROM quizzes WHERE id = ? AND classroom_id = ? AND opened_at IS NULL", (quiz_id, classroom_id)
        ).rowcount
        if gone != 1:
            raise _refuse(409, OPENED)


def _record(
    db: sqlite3.Connection, granted: Granted, type_: str, session_id: int, quiz_id: int, request: Request
) -> int:
    return record_event(
        db, granted.resource.id, type_, "professor", granted.actor.github_id, None,
        {"session_id": session_id, "quiz_id": quiz_id}, request.app.state.clock.now(),
    )


def _list_event(db: sqlite3.Connection, classroom_id: int, session_id: int, status: str, seq: int) -> dict | None:
    """진행 중 회차면 교수 수업 화면에 보낼 `quiz.list`. 쓰기 트랜잭션 안에서 만들어 커밋한 내용과 같게 한다.

    `seq`는 이 변경의 기록 번호다. 기록 번호는 커밋 순서대로 늘므로 화면은 마지막으로 받은 것보다 작은 알림을 버린다
    (관리 탭 둘, 또는 T008 열기와 거의 같이 일어날 때 낡은 목록이 늦게 도착할 수 있다, 리뷰).
    """
    if status != "live":
        return None
    return {"session_id": session_id, "seq": seq, "quizzes": session_quizzes(db, classroom_id, session_id)}


def _tell_professor(request: Request, classroom_id: int, event: dict | None) -> None:
    """커밋한 뒤에 보낸다(C13). 학생·프로젝터는 받지 않는다(AC4)."""
    if event is not None:
        publish_class(request, classroom_id, "quiz.list", to=PROFESSOR_ONLY, **event)


_BASE = "/api/classrooms/{classroom_id}/sessions/{session_id}/quizzes"


# --- 라우트 ------------------------------------------------------------------------------------


@router.get(_BASE)
def list_quizzes(session_id: int, granted: ManageGuard, db: Db):
    """끝난 회차와 보관된 강좌에서도 된다(AC25)."""
    classroom_id = granted.resource.id
    with read_snapshot(db):
        _session_status(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
        return {"quizzes": session_quizzes(db, classroom_id, session_id)}


@router.post(_BASE, status_code=201)
def create_quiz(session_id: int, body: QuizBody, granted: ManageGuard, db: Db, request: Request):
    _writable(granted)
    kind, prompt, labels, correct = _clean(body)
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)
        if status == "ended":
            raise _refuse(409, ENDED)
        quiz_id = db.execute(
            "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, ?, ?, ?)",
            (classroom_id, session_id, kind, prompt, request.app.state.clock.now().isoformat()),
        ).lastrowid
        _insert_choices(db, classroom_id, quiz_id, labels, correct)
        seq = _record(db, granted, "quiz_created", session_id, quiz_id, request)
        quiz = _shape(db, classroom_id, _load_quiz(db, classroom_id, session_id, quiz_id))
        event = _list_event(db, classroom_id, session_id, status, seq)
    _tell_professor(request, classroom_id, event)
    return {"quiz": quiz}


@router.put(_BASE + "/{quiz_id}")
def edit_quiz(session_id: int, quiz_id: int, body: QuizBody, granted: ManageGuard, db: Db, request: Request):
    _writable(granted)
    kind, prompt, labels, correct = _clean(body)
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is not None:
            raise _refuse(409, OPENED)
        if status == "ended":
            raise _refuse(409, ENDED)
        # 선택지를 먼저 지운다. 선택지가 남은 채 단답으로 바꾸면 트리거가 막는다(T001 노트 7)
        _delete_unopened(db, classroom_id, quiz_id, keep_quiz=True)
        db.execute(
            "UPDATE quizzes SET kind = ?, prompt = ? WHERE id = ? AND classroom_id = ? AND opened_at IS NULL",
            (kind, prompt, quiz_id, classroom_id),
        )
        _insert_choices(db, classroom_id, quiz_id, labels, correct)
        seq = _record(db, granted, "quiz_edited", session_id, quiz_id, request)
        quiz = _shape(db, classroom_id, _load_quiz(db, classroom_id, session_id, quiz_id))
        event = _list_event(db, classroom_id, session_id, status, seq)
    _tell_professor(request, classroom_id, event)
    return {"quiz": quiz}


@router.delete(_BASE + "/{quiz_id}", status_code=204)
def delete_quiz(session_id: int, quiz_id: int, granted: ManageGuard, db: Db, request: Request):
    """준비됨 퀴즈만 지운다. 끝난 회차에서도 된다(AC25)."""
    _writable(granted)
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is not None:
            raise _refuse(409, OPENED)
        _delete_unopened(db, classroom_id, quiz_id, keep_quiz=False)
        seq = _record(db, granted, "quiz_deleted", session_id, quiz_id, request)
        event = _list_event(db, classroom_id, session_id, status, seq)
    _tell_professor(request, classroom_id, event)
    return Response(status_code=204)
