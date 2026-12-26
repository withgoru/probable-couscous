"""005 퀴즈: 수업 준비물로서의 퀴즈와 선택지, 관리 페이지의 만들기·고치기·지우기(T005).

이 파일은 퀴즈 표를 지울 수 있는 두 곳 가운데 하나다(다른 하나는 보관 6개월 정리 `purge.py`).
여기서는 연 적 없는 퀴즈와 그 선택지만 지운다. 응답은 지우지 않는다(C6, `test_quiz_schema.py`의 소스 검사).

- 라우트는 `class_access.guard_class(quiz.manage)`로 건다. 학생에게도 AC27 문구(403)가 나간다(004 chat.py와 같다).
- 만들기는 예정·진행 중 회차만. 고치기·지우기는 준비됨(연 적 없음)만. 끝난 회차의 준비됨 퀴즈는 지울 수 있다(AC25).
- 보관된 강좌는 읽기만 된다. 스펙에 없는 거절 문구는 사용자가 정했다(2026-12-07, T005 노트).
- 008: 오늘의 퀴즈 지정·해제(`PUT …/{quiz_id}/daily`)도 `quiz.manage`(교수 전용)다. `is_daily`는 교수·조교가 받는 운영 모양(`_shape`)에만
  있다. 학생·프로젝터 모양(`shown_quiz`)은 키를 하나씩 적어 만들어 지정 표시가 나갈 길이 없다(AC5).
- 바뀔 때마다 `events`에 회차·퀴즈 번호만 남기고(문제 글 없음), 커밋한 **뒤에** 진행 중 회차면 교수 화면에만
  `quiz.list`를 보낸다(AC4, C13). 학생·프로젝터에 보이는 것이 아니므로 회차 `version`은 올리지 않는다.
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app import identity
from app.authz import Action, Granted, actor_ref
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot, transaction
from app.events import record_event
from app.quiz_core import (
    CORRECT_ERROR,
    EMPTY_ANSWER_ERROR,
    QuizTextError,
    clean_choice_labels,
    clean_prompt,
    clean_short_answer,
)
from app.quiz_results import ShortTally, answer_count, professor_result, protect, tally
from app.realtime import PROFESSOR_ONLY, SCREENS_ONLY, publish_class

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.QUIZ_MANAGE, load_classroom))]
ReadGuard = Annotated[Granted, Depends(guard_class(Action.QUIZ_READ, load_classroom))]  # 준비된 퀴즈 목록(007: 교수·조교)
RunGuard = Annotated[Granted, Depends(guard_class(Action.QUIZ_RUN, load_classroom))]
AnswerGuard = Annotated[Granted, Depends(guard_class(Action.QUIZ_ANSWER, load_classroom))]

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
# 수업 화면의 열기·마감(T008)
OTHER_OPEN = "열린 퀴즈를 먼저 마감해 주세요."  # 스펙 AC8
OPEN_NOT_LIVE = "진행 중인 수업에서만 퀴즈를 열 수 있습니다."
CLOSED_CANNOT_OPEN = "마감한 퀴즈는 다시 열 수 없습니다."
CLOSE_NOT_OPEN = "열린 퀴즈만 마감할 수 있습니다."
# 008 오늘의 퀴즈 지정(스펙 AC2, AC3, 오류 표)
DAILY_OPENED = "이미 연 퀴즈는 지정을 바꿀 수 없습니다."
DAILY_ONE_PER_SESSION = "오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요."
SHOW_NOT_CLOSED = "마감한 퀴즈만 결과를 보일 수 있습니다."
DISMISS_OPEN = "열린 퀴즈는 마감한 뒤에 내릴 수 있습니다."
# 학생 답(T009)
ANSWER_CLOSED = "퀴즈가 마감되어 답을 받지 않았습니다."  # 스펙 오류 표
ANSWER_NOT_OPEN = "아직 열리지 않은 퀴즈입니다."
NOT_MEMBER = "이 강좌에 입장한 학생만 답할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."  # authz와 같은 문구
CLIENT_KEY_MAX = 64  # 004 채팅과 같다
OPEN_ONLY_TRIGGER = "열린 퀴즈에만 답할 수 있습니다."  # 0007 quiz_answers_open_quiz_only의 글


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


def _shape(db: sqlite3.Connection, classroom_id: int, row: sqlite3.Row, open_numbers: bool = False) -> dict:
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
        "daily": bool(row["is_daily"]),  # 오늘의 퀴즈 지정(008). 교수·조교 모양에만 있다(AC4, AC5)
        # 관리 페이지는 마감한 퀴즈만(AC25). 교수 수업 화면은 열린 퀴즈의 지금 숫자도 받는다(AC9)
        "result": professor_result(db, classroom_id, row["id"]) if state == "closed" or (open_numbers and state == "open") else None,
    }


_QUIZ_COLUMNS = "id, kind, prompt, opened_at, closed_at, is_daily"


def session_quizzes(
    db: sqlite3.Connection, classroom_id: int, session_id: int, open_numbers: bool = False
) -> list[dict]:
    """회차의 퀴즈(만든 순서). 교수 화면의 `quiz.list`·`live`와 관리 페이지 목록이 같은 모양을 쓴다.

    `open_numbers`: 열린 퀴즈의 지금 숫자도 싣는다(교수 수업 화면, AC9). 관리 페이지는 싣지 않는다(AC25).
    """
    rows = db.execute(
        f"SELECT {_QUIZ_COLUMNS} FROM quizzes WHERE session_id = ? AND classroom_id = ? ORDER BY id",
        (session_id, classroom_id),
    ).fetchall()
    return [_shape(db, classroom_id, row, open_numbers) for row in rows]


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
    db: sqlite3.Connection, granted: Granted, type_: str, session_id: int, quiz_id: int, request: Request,
    **more: object,
) -> int:
    return record_event(
        db, granted.resource.id, type_, *actor_ref(granted.actor), None,
        {"session_id": session_id, "quiz_id": quiz_id, **more}, request.app.state.clock.now(),
    )


def _list_event(db: sqlite3.Connection, classroom_id: int, session_id: int, status: str, seq: int) -> dict | None:
    """진행 중 회차면 교수 수업 화면에 보낼 `quiz.list`. 쓰기 트랜잭션 안에서 만들어 커밋한 내용과 같게 한다.

    `seq`는 이 변경의 기록 번호다. 기록 번호는 커밋 순서대로 늘므로 화면은 마지막으로 받은 것보다 작은 알림을 버린다
    (관리 탭 둘, 또는 T008 열기와 거의 같이 일어날 때 낡은 목록이 늦게 도착할 수 있다, 리뷰).
    """
    if status != "live":
        return None
    # 교수 수업 화면이 받으므로 열린 퀴즈의 지금 숫자도 싣는다(`live`와 같은 모양, T008 리뷰)
    return {"session_id": session_id, "seq": seq, "quizzes": session_quizzes(db, classroom_id, session_id, open_numbers=True)}


def _tell_professor(request: Request, classroom_id: int, event: dict | None) -> None:
    """커밋한 뒤에 보낸다(C13). 학생·프로젝터는 받지 않는다(AC4)."""
    if event is not None:
        publish_class(request, classroom_id, "quiz.list", to=PROFESSOR_ONLY, **event)


_BASE = "/api/classrooms/{classroom_id}/sessions/{session_id}/quizzes"


# --- 라우트 ------------------------------------------------------------------------------------


@router.get(_BASE)
def list_quizzes(session_id: int, granted: ReadGuard, db: Db):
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
        # 지정된 퀴즈를 지우면 지정도 함께 사라진다(008 AC3). 그 사실을 기록에 남긴다
        more = {"daily": True} if row["is_daily"] else {}
        seq = _record(db, granted, "quiz_deleted", session_id, quiz_id, request, **more)
        event = _list_event(db, classroom_id, session_id, status, seq)
    _tell_professor(request, classroom_id, event)
    return Response(status_code=204)


# --- 오늘의 퀴즈 지정·해제(008 T004, AC1~AC3, AC31) ------------------------------------------------------------


class DailyBody(BaseModel):
    daily: object = None  # 정확히 불리언만 받는다(0/1·글자는 422)


def _clean_daily(body: DailyBody) -> bool:
    if type(body.daily) is not bool:
        raise _refuse(422, BAD_REQUEST, "daily")
    return body.daily


@router.put(_BASE + "/{quiz_id}/daily")
def set_quiz_daily(session_id: int, quiz_id: int, body: DailyBody, granted: ManageGuard, db: Db, request: Request):
    """회차의 오늘의 퀴즈로 지정하거나 해제한다. 쓰기 잠금 안의 순서:

    보관 거절 → 회차·퀴즈 찾기(404) → 열었으면 409 → 끝난 회차 409 → 같은 값이면 쓰지 않고 200(멱등, 기록·알림 없음)
    → 지정인데 같은 회차에 다른 지정이 있으면 409(동시 요청은 DB 고유 색인이 같은 409로 막는다) → 갱신(`opened_at IS NULL`) → 기록
    → 진행 중 회차면 커밋 뒤 교수·조교 화면에만 `quiz.list`(AC4). 권한은 `quiz.manage`라 조교·학생은 거절된다.
    """
    _writable(granted)
    want = _clean_daily(body)
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is not None:
            raise _refuse(409, DAILY_OPENED)
        if status == "ended":
            raise _refuse(409, ENDED)
        event = None
        if bool(row["is_daily"]) != want:
            if want and _other_daily(db, classroom_id, session_id, quiz_id):
                raise _refuse(409, DAILY_ONE_PER_SESSION)
            try:
                changed = db.execute(
                    "UPDATE quizzes SET is_daily = ? WHERE id = ? AND classroom_id = ? AND opened_at IS NULL",
                    (int(want), quiz_id, classroom_id),
                ).rowcount
            except sqlite3.IntegrityError as e:
                # 고유 색인(회차마다 하나)이 막으면 같은 문구다. 다른 제약 위반은 앞선 검사의 빈틈이라 그대로 드러낸다
                if "quizzes.session_id" in str(e):
                    raise _refuse(409, DAILY_ONE_PER_SESSION) from e
                raise
            if changed != 1:
                raise _refuse(409, DAILY_OPENED)
            seq = _record(db, granted, "quiz_daily_changed", session_id, quiz_id, request, **{"from": not want, "to": want})
            event = _list_event(db, classroom_id, session_id, status, seq)
        quiz = _shape(db, classroom_id, _load_quiz(db, classroom_id, session_id, quiz_id))
    _tell_professor(request, classroom_id, event)
    return {"quiz": quiz}


def _other_daily(db: sqlite3.Connection, classroom_id: int, session_id: int, quiz_id: int) -> bool:
    return db.execute(
        "SELECT 1 FROM quizzes WHERE classroom_id = ? AND session_id = ? AND is_daily = 1 AND id <> ?",
        (classroom_id, session_id, quiz_id),
    ).fetchone() is not None


# --- 수업 화면: 열기·마감(T008, AC8, AC10) -------------------------------------------------------
#
# 열기·마감 시각은 쓰기 잠금(`transaction`) 안에서 채운다. 그래야 위의 "연 퀴즈인가" 검사와 고치기·지우기 사이,
# 그리고 학생 답 쓰기(T009)와 마감 사이의 차례가 DB 잠금으로 정해진다(plan '응답').
# 학생·프로젝터로 나가는 퀴즈에는 정답·분포·단답 글이 없다. 결과는 결과 보이기(T011) 때만 붙는다(C4, AC20).


def shown_quiz(db: sqlite3.Connection, classroom_id: int, quiz_id: int, result_shown: bool) -> dict:
    """프로젝터·학생 화면에 보이는 퀴즈. 선택지는 글만 있고 정답 표시가 없다."""
    row = db.execute(
        f"SELECT {_QUIZ_COLUMNS} FROM quizzes WHERE id = ? AND classroom_id = ?", (quiz_id, classroom_id)
    ).fetchone()
    choices = db.execute(
        "SELECT id, label FROM quiz_choices WHERE quiz_id = ? AND classroom_id = ? ORDER BY position",
        (quiz_id, classroom_id),
    ).fetchall()
    shown = {
        "id": row["id"],
        "kind": row["kind"],
        "prompt": row["prompt"],
        "choices": [{"id": c["id"], "label": c["label"]} for c in choices],
        "state": _state(row),
        "result_shown": result_shown,
    }
    if result_shown:  # 결과는 결과 보이기 뒤에만 붙는다(C4, AC20). 학생과 프로젝터가 같은 값을 받는다(AC24)
        shown["result"] = public_result(db, classroom_id, quiz_id)
    return shown


def public_result(db: sqlite3.Connection, classroom_id: int, quiz_id: int) -> dict:
    """프로젝터·학생 화면의 결과(AC19, AC22). 객관식은 `protect`를 거친 비율과 정답 선택지 번호, 단답은 응답 인원만.

    선택지별 수와 응답 인원(객관식)은 싣지 않는다. 학생 화면에는 응답 수가 없다(AC20). 프로젝터의 응답 인원은 `count`.
    """
    counted = tally(db, classroom_id, quiz_id)
    if isinstance(counted, ShortTally):
        return {"total": counted.total}
    ids = [c.choice_id for c in counted.choices]  # 자리 순서
    safe = protect(counted.counts_by_position(), counted.correct_position)
    return {
        "correct_choice_id": ids[counted.correct_position],
        "distribution": None if safe.distribution is None else [
            {"choice_id": ids[cell.position], "percent": cell.percent} for cell in safe.distribution
        ],
        "other": None if safe.other is None else {
            "choice_ids": [ids[p] for p in safe.other.positions], "percent": safe.other.percent
        },
        "correct_percent": safe.correct_percent,
        "correct_band": safe.correct_band,
    }


def quiz_live(
    db: sqlite3.Connection, classroom_id: int, session_id: int, session: sqlite3.Row, viewer: str, connected: int,
    membership_id: int | None = None,
) -> dict:
    """`live`의 `quiz`. 교수와 조교(007 AC25)는 모든 퀴즈(정답, 열린·마감 퀴즈의 실제 숫자)와 보이는 퀴즈 번호, 접속 수.

    학생·프로젝터는 보이는 퀴즈 하나만(정답 없음). 학생에게는 그 퀴즈의 내 최종 답(`mine`)이 더해진다(T009).
    `session`은 `quiz_shown_id`, `quiz_result_shown`을 가진 회차 행.
    """
    shown_id = session["quiz_shown_id"]
    result_shown = bool(session["quiz_result_shown"])
    if viewer in ("professor", "assistant"):
        return {
            "quizzes": session_quizzes(db, classroom_id, session_id, open_numbers=True),
            "shown": None if shown_id is None else {"id": shown_id, "result_shown": result_shown},
            "connected": connected,
        }
    if shown_id is None:
        return {"shown": None}
    shown = shown_quiz(db, classroom_id, shown_id, result_shown)
    if viewer == "student":
        shown["mine"] = final_answer(db, classroom_id, shown_id, membership_id)
    elif viewer == "projector":  # 응답 인원은 프로젝터에만(학생 화면에는 없다, AC20). 이어서 `quiz.count`로 바뀐다(T010)
        shown["count"] = answer_count(db, classroom_id, shown_id)
    return {"shown": shown}


def _other_open_quiz(db: sqlite3.Connection, classroom_id: int, session_id: int) -> int | None:
    row = db.execute(
        "SELECT id FROM quizzes WHERE session_id = ? AND classroom_id = ? AND opened_at IS NOT NULL AND closed_at IS NULL",
        (session_id, classroom_id),
    ).fetchone()
    return None if row is None else row["id"]


def _now_showing(db: sqlite3.Connection, classroom_id: int, session_id: int) -> dict:
    """회차의 지금 보이는 퀴즈와 `version`. 응답과 `quiz.shown`이 같은 모양을 쓴다."""
    row = db.execute(
        "SELECT quiz_shown_id, quiz_result_shown, version FROM class_sessions WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    ).fetchone()
    shown_id = row["quiz_shown_id"]
    shown = None if shown_id is None else shown_quiz(db, classroom_id, shown_id, bool(row["quiz_result_shown"]))
    return {"shown": shown, "version": row["version"]}


def _tell_everyone(request: Request, classroom_id: int, session_id: int, seq: int, now_showing: dict) -> None:
    """커밋한 뒤에 모두에게 보낸다(C13). 내용은 학생·프로젝터용 모양이라 교수만 받을 것이 없다."""
    publish_class(request, classroom_id, "quiz.shown", session_id=session_id, seq=seq, **now_showing)


@router.post(_BASE + "/{quiz_id}/open")
def open_quiz(session_id: int, quiz_id: int, granted: RunGuard, db: Db, request: Request):
    """준비됨 퀴즈를 열고 프로젝터·학생 화면에 보인다. 앞에 보이던 카드는 내려간다(AC13). 이미 열린 퀴즈면 그대로."""
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is not None:
            if row["closed_at"] is not None:
                raise HTTPException(status_code=409, detail=CLOSED_CANNOT_OPEN)
            return _now_showing(db, classroom_id, session_id)  # 두 번 누름
        if status != "live":
            raise HTTPException(status_code=409, detail=OPEN_NOT_LIVE)
        if _other_open_quiz(db, classroom_id, session_id) is not None:
            raise HTTPException(status_code=409, detail=OTHER_OPEN)
        try:
            db.execute(
                "UPDATE quizzes SET opened_at = ? WHERE id = ? AND classroom_id = ? AND opened_at IS NULL",
                (request.app.state.clock.now().isoformat(), quiz_id, classroom_id),
            )
        except sqlite3.IntegrityError as e:  # 회차에 열린 퀴즈는 하나(부분 고유 색인). 위 검사의 이중 방어
            raise HTTPException(status_code=409, detail=OTHER_OPEN) from e
        db.execute(
            "UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 0, version = version + 1 "
            "WHERE id = ? AND classroom_id = ?",
            (quiz_id, session_id, classroom_id),
        )
        seq = _record(db, granted, "quiz_opened", session_id, quiz_id, request)
        now_showing = _now_showing(db, classroom_id, session_id)
        listed = _list_event(db, classroom_id, session_id, status, seq)
    _tell_everyone(request, classroom_id, session_id, seq, now_showing)
    _tell_professor(request, classroom_id, listed)
    return now_showing


@router.post(_BASE + "/{quiz_id}/close")
def close_quiz(session_id: int, quiz_id: int, granted: RunGuard, db: Db, request: Request):
    """열린 퀴즈를 마감한다(`closed_by='professor'`). 이미 마감이면 그대로. 보이는 카드는 바꾸지 않는다."""
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        status = _session_status(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is None:
            raise HTTPException(status_code=409, detail=CLOSE_NOT_OPEN)
        if row["closed_at"] is not None:
            return _now_showing(db, classroom_id, session_id)  # 두 번 누름
        db.execute(
            "UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ? AND classroom_id = ? "
            "AND closed_at IS NULL",
            (request.app.state.clock.now().isoformat(), quiz_id, classroom_id),
        )
        db.execute(
            "UPDATE class_sessions SET version = version + 1 WHERE id = ? AND classroom_id = ?", (session_id, classroom_id)
        )
        seq = _record(db, granted, "quiz_closed", session_id, quiz_id, request, by="professor")
        now_showing = _now_showing(db, classroom_id, session_id)
        listed = _list_event(db, classroom_id, session_id, status, seq)
    _tell_everyone(request, classroom_id, session_id, seq, now_showing)
    # 보이는 카드가 다른 퀴즈여도 교수 화면의 목록 상태가 바뀌게 목록도 보낸다(관리 쪽과 같은 `seq`, T008 리뷰)
    _tell_professor(request, classroom_id, listed)
    return now_showing


# --- 수업 종료(T012, AC11) ---------------------------------------------------------------------------


def end_session_quizzes(db: sqlite3.Connection, classroom_id: int, session_id: int, by_ref: tuple[str, int], now) -> None:
    """수업을 끝내는 트랜잭션 안에서 부른다(002 `end_session`, 003 출석 닫기와 같은 자리).

    열린 퀴즈를 `closed_by='session_end'`로 마감하고 기록하며, 보이는 카드를 비운다(결과는 보이지 않는다).
    회차 `version`은 종료가 이미 올린다. 알림은 종료의 `session.updated` 하나다.
    """
    open_id = _other_open_quiz(db, classroom_id, session_id)
    if open_id is not None:
        db.execute(
            "UPDATE quizzes SET closed_at = ?, closed_by = 'session_end' WHERE id = ? AND classroom_id = ? "
            "AND closed_at IS NULL",
            (now.isoformat(), open_id, classroom_id),
        )
        record_event(
            db, classroom_id, "quiz_closed", *by_ref, None,
            {"session_id": session_id, "quiz_id": open_id, "by": "session_end"}, now,
        )
    db.execute(
        "UPDATE class_sessions SET quiz_shown_id = NULL, quiz_result_shown = 0 WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    )


# --- 수업 화면: 결과 보이기·내리기(T011, AC13, AC19, AC22, AC24) ------------------------------------------
#
# 보이는 퀴즈는 회차의 열 하나다. 결과 보이기는 (그 퀴즈, 1), 내리기는 (NULL, 0)이라 앞의 카드는 저절로 내려간다.
# 결과 내용은 `shown_quiz`가 붙인다(모두가 받는 알림 하나, plan '결과 나누기').


def _set_shown(db: sqlite3.Connection, classroom_id: int, session_id: int, quiz_id: int | None, result: int) -> None:
    db.execute(
        "UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = ?, version = version + 1 "
        "WHERE id = ? AND classroom_id = ?",
        (quiz_id, result, session_id, classroom_id),
    )


def _showing(db: sqlite3.Connection, classroom_id: int, session_id: int) -> tuple[int | None, int]:
    row = db.execute(
        "SELECT quiz_shown_id, quiz_result_shown FROM class_sessions WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    ).fetchone()
    return row["quiz_shown_id"], row["quiz_result_shown"]


@router.post(_BASE + "/{quiz_id}/show")
def show_result(session_id: int, quiz_id: int, granted: RunGuard, db: Db, request: Request):
    """마감한 퀴즈의 결과를 프로젝터·학생 화면에 보인다. 이미 보이는 중이면 그대로.

    다른 퀴즈가 열려 있으면 막는다. 열린 퀴즈의 카드가 학생 화면에서 사라져 답할 수 없게 되기 때문이다(사용자 결정).
    끝난 회차에서도 막지 않는다(사용자 결정). 이어서 하기로 다시 열면 그 카드가 보인다.
    """
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        _session_status(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["closed_at"] is None:
            raise HTTPException(status_code=409, detail=SHOW_NOT_CLOSED)
        if _showing(db, classroom_id, session_id) == (quiz_id, 1):
            return _now_showing(db, classroom_id, session_id)  # 두 번 누름
        if _other_open_quiz(db, classroom_id, session_id) is not None:
            raise HTTPException(status_code=409, detail=OTHER_OPEN)
        _set_shown(db, classroom_id, session_id, quiz_id, 1)
        seq = _record(db, granted, "quiz_result_shown", session_id, quiz_id, request)
        now_showing = _now_showing(db, classroom_id, session_id)
        count = answer_count(db, classroom_id, quiz_id)
    _tell_everyone(request, classroom_id, session_id, seq, now_showing)
    # `quiz.shown`은 학생도 받아 응답 인원이 없다. 앞에 다른 퀴즈가 보였거나 내렸다 다시 보이면 프로젝터가 이 퀴즈의
    # 응답 인원을 모르므로 T010과 같은 알림으로 한 번 알린다(T011 리뷰)
    publish_class(request, classroom_id, "quiz.count", to=SCREENS_ONLY, session_id=session_id, quiz_id=quiz_id, n=count)
    return now_showing


@router.post(_BASE + "/{quiz_id}/dismiss")
def dismiss_quiz(session_id: int, quiz_id: int, granted: RunGuard, db: Db, request: Request):
    """보이는 퀴즈가 이 퀴즈면 카드를 내린다(결과를 보였든 아니든). 아니면 바뀌는 것 없이 그대로(사용자 결정).

    열린 퀴즈는 내리지 않는다. 학생이 답할 카드가 사라지기 때문이다(결과 보이기와 같은 까닭).
    """
    classroom_id = granted.resource.id
    with transaction(db):
        _still_active(db, classroom_id)
        _session_status(db, classroom_id, session_id)
        row = _load_quiz(db, classroom_id, session_id, quiz_id)
        if row["opened_at"] is not None and row["closed_at"] is None:
            raise HTTPException(status_code=409, detail=DISMISS_OPEN)
        if _showing(db, classroom_id, session_id)[0] != quiz_id:
            return _now_showing(db, classroom_id, session_id)  # 두 번 누름, 늦게 온 요청
        _set_shown(db, classroom_id, session_id, None, 0)
        seq = _record(db, granted, "quiz_dismissed", session_id, quiz_id, request)
        now_showing = _now_showing(db, classroom_id, session_id)
    _tell_everyone(request, classroom_id, session_id, seq, now_showing)
    return now_showing


# --- 학생 답(T009, AC16, AC17, AC28, AC29) --------------------------------------------------------
#
# 답은 추가만 한다(C6). 답 바꾸기는 새 행이고, 최종 답은 학생(멤버십)마다 가장 큰 번호의 행이다.
# 쓰기는 마감과 같은 쓰기 잠금(`BEGIN IMMEDIATE`) 안에서 퀴즈가 열려 있는지 본 뒤 넣는다. 그래서 마감 뒤에
# 커밋되려던 답은 마감을 보고 거절된다(plan 위험 6). 답 자체는 누구에게도 보내지 않는다(C7, 응답 수 알림은 T010).


class AnswerBody(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다. 객관식은 `choice_id`, 단답은 `text`만 쓴다(다른 값은 버린다)
    choice_id: object = None
    text: object = None
    client_key: object = None


def _mine(row: sqlite3.Row) -> dict:
    return {"choice_id": row["choice_id"], "text": row["text"]}


def final_answer(db: sqlite3.Connection, classroom_id: int, quiz_id: int, membership_id: int | None) -> dict | None:
    """그 학생의 최종 답(마지막 행). 없으면 None. 다른 학생의 답은 읽지 않는다."""
    if membership_id is None:
        return None
    row = db.execute(
        "SELECT choice_id, text FROM quiz_answers WHERE quiz_id = ? AND membership_id = ? AND classroom_id = ? "
        "ORDER BY id DESC LIMIT 1",
        (quiz_id, membership_id, classroom_id),
    ).fetchone()
    return None if row is None else _mine(row)


def _answer_key(value: object) -> str:
    """누름마다의 난수. NUL·홀로 선 서로게이트는 SQLite가 길이를 다르게 세거나 저장하지 못하므로 받지 않는다(리뷰)."""
    if not isinstance(value, str) or not 1 <= len(value) <= CLIENT_KEY_MAX:
        raise HTTPException(status_code=422, detail=BAD_REQUEST)
    if any(c == "\x00" or "\ud800" <= c <= "\udfff" for c in value):
        raise HTTPException(status_code=422, detail=BAD_REQUEST)
    return value


def _answer_refusal(quiz: sqlite3.Row, session_status: str) -> HTTPException | None:
    """열린 퀴즈, 진행 중 회차만 답을 받는다. 끝난 회차의 열린 퀴즈(수업 종료 자동 마감 전)도 마감과 같다."""
    if quiz["opened_at"] is None:
        return HTTPException(status_code=409, detail=ANSWER_NOT_OPEN)
    if quiz["closed_at"] is not None or session_status != "live":
        return HTTPException(status_code=409, detail=ANSWER_CLOSED)
    return None


def _clean_answer(db: sqlite3.Connection, classroom_id: int, quiz: sqlite3.Row, body: AnswerBody):
    """(선택지 번호, 단답 글). 객관식은 그 퀴즈의 선택지여야 한다(아니면 화면이 낡은 것이라 형식 오류)."""
    if quiz["kind"] == "short":
        try:
            return None, clean_short_answer(body.text)  # type: ignore[arg-type]
        except QuizTextError as e:
            raise HTTPException(status_code=422, detail=str(e)) from None
    picked = body.choice_id
    if picked is None:
        raise HTTPException(status_code=422, detail=EMPTY_ANSWER_ERROR)
    if type(picked) is not int or not -(2**63) <= picked < 2**63:  # True·1.0·"1"·SQLite에 못 넣는 큰 수는 받지 않는다
        raise HTTPException(status_code=422, detail=BAD_REQUEST)
    found = db.execute(
        "SELECT 1 FROM quiz_choices WHERE id = ? AND quiz_id = ? AND classroom_id = ?", (picked, quiz["id"], classroom_id)
    ).fetchone()
    if found is None:
        raise HTTPException(status_code=422, detail=BAD_REQUEST)
    return picked, None


@router.post("/api/class/{classroom_id}/sessions/{session_id}/quizzes/{quiz_id}/answers", status_code=201)
def answer_quiz(session_id: int, quiz_id: int, body: AnswerBody, granted: AnswerGuard, db: Db, request: Request):
    """학생의 답 내기·바꾸기. 순서:

    0. 쓰기 잠금 안에서 지금 명단에 있는지 다시 본다(AC28, 004 글쓰기와 같다).
    1. 같은 누름(같은 `client_key`)을 다시 보냈으면 그 누름의 처음 행을 돌려준다(마감 뒤여도. 기록은 하나).
    2. 열리지 않은 퀴즈 409, 마감했거나 회차가 끝났으면 409(오류 표). 답 형식은 422(AC17).
    3. 넣는다. 트리거(열린 퀴즈에만)가 막으면 마감과 같은 409다(이중 방어).
    """
    classroom_id = granted.resource.id
    membership_id = granted.actor.membership_id
    client_key = _answer_key(body.client_key)
    with transaction(db):
        status = _session_status(db, classroom_id, session_id)
        if identity.roster_entry_of(db, classroom_id, membership_id) is None:
            raise HTTPException(status_code=403, detail=NOT_MEMBER)
        quiz = db.execute(
            "SELECT id, kind, opened_at, closed_at FROM quizzes WHERE id = ? AND session_id = ? AND classroom_id = ?",
            (quiz_id, session_id, classroom_id),
        ).fetchone()
        if quiz is None:
            raise HTTPException(status_code=404, detail=QUIZ_NOT_FOUND)
        again = db.execute(
            "SELECT choice_id, text FROM quiz_answers WHERE quiz_id = ? AND membership_id = ? AND client_key = ?",
            (quiz_id, membership_id, client_key),
        ).fetchone()
        if again is not None:
            return {"mine": _mine(again)}
        refusal = _answer_refusal(quiz, status)
        if refusal is not None:
            raise refusal
        choice_id, text = _clean_answer(db, classroom_id, quiz, body)
        try:
            db.execute(
                "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, text, client_key, "
                "created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (classroom_id, session_id, quiz_id, membership_id, choice_id, text, client_key,
                 request.app.state.clock.now().isoformat()),
            )
        except sqlite3.IntegrityError as e:
            # "열린 퀴즈에만" 트리거만 마감으로 바꾼다. 다른 제약 위반은 앞선 검사의 빈틈이라 그대로 드러낸다(리뷰)
            if OPEN_ONLY_TRIGGER in str(e):
                raise HTTPException(status_code=409, detail=ANSWER_CLOSED) from e
            raise
    # 커밋한 뒤에 응답 수 알림을 맡긴다(200ms로 묶어 교수 화면·프로젝터에, T010)
    request.app.state.quiz_notifier.notice(classroom_id, session_id, quiz_id)
    return {"mine": {"choice_id": choice_id, "text": text}}
