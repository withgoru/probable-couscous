"""수업 시작·종료·이어서 하기·시작 취소(002 AC9~AC11, AC37, AC38, AC40, AC55~AC57).

- 시작: 예정 회차 → 진행 중, 위치 1번 슬라이드·0단계. 묶음이 없어도 시작한다("슬라이드 없이" 확인은 화면 몫).
- 종료: 진행 중 → 종료. 위치는 그대로 남아 학생이 다시 볼 때 이어 보는 곳이 된다.
- 이어서 하기: 종료 → 진행 중. 마지막 위치가 그대로다.
- 시작 취소: 진행 중 → 예정. 학생·교수가 남긴 기록이 하나도 없을 때만 되고, 판단과 쓰기가 한 SQL 문장이다(아래).
- 이미 그 상태면(두 번 누름, 다시 보낸 요청) 아무것도 바꾸지 않고 지금 상태를 돌려준다.
- 강좌에서 진행 중인 회차는 하나다. DB 색인이 막고, 막히면 그 회차를 알려 준다(AC10).
- 바뀔 때마다 `version`을 1 올리고, 기록(C6)과 함께 커밋한 **뒤에** 수업 방에 `session.updated`를 발행한다(C13).

출석(003): 시작은 같은 트랜잭션에서 강좌의 출석 받는 시간만큼 출석을 연다(AC2). 이어서 하기는 열지 않는다(AC7).
종료는 열린 출석을 닫는다. 발행은 `session.updated` 하나다. 화면은 이것을 받으면 `live`를 통째로 다시 받고,
거기에 출석 창이 들어 있다(notes/T005.md).

퀴즈(005): 종료는 같은 트랜잭션에서 열린 퀴즈를 `closed_by='session_end'`로 마감하고 보이는 카드를 비운다(AC11).
발행은 그대로 `session.updated` 하나다(화면이 다시 받는 `live`에 퀴즈가 들어 있다, 005 notes/T012.md).

시작 취소(2026-12-15): 출석 표시·출석 요청·보낸 항목(거둔 것 포함)·열린 적 있는 퀴즈·채팅 행(숨김 포함)이 하나라도
있거나 이미 끝난 적이 있는 회차는 취소되지 않는다. 취소는 지우지 않는다: `session_started`는 남고 `session_start_cancelled`가
쌓이며, 시작이 연 출석 창은 닫기만 한다(C6). `first_started_at`이 비므로 삭제 가능·진행 회차 수가 코드 변경 없이 맞는다.

시작·이어서 하기·시작 취소는 `session.present`(보관된 강좌 거절, AC11)다. 종료는 `session.manage`다. 수업 중에 강좌를
보관해도 그 수업을 끝낼 수 있어야 진행 중으로 묶여 남지 않는다(notes/T007.md).
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app import attendance_state, quizzes
from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.db import get_db, transaction
from app.events import record_event
from app.realtime import publish_class
from app.sessions import _listed, load_session

router = APIRouter()

NOT_STARTED = "아직 시작하지 않은 회차입니다."
ARCHIVED = "보관된 강좌는 수업을 시작할 수 없습니다."
ENDED_USE_RESUME = "끝난 회차입니다. '이어서 수업하기'로 다시 시작해 주세요."
CANCEL_NOT_LIVE = "수업 중인 회차가 아닙니다."
CANCEL_BLOCKED = "출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요."
CANCEL_RESUMED = "이어서 시작한 수업은 취소할 수 없습니다. 수업을 끝내 주세요."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
PresentGuard = Annotated[Granted, Depends(guard(Action.SESSION_PRESENT, load_classroom))]
ManageGuard = Annotated[Granted, Depends(guard(Action.SESSION_MANAGE, load_classroom))]

_BASE = "/api/classrooms/{classroom_id}/sessions/{session_id}"
# 권한 판단 뒤 쓰기 전에 강좌가 보관됐을 수 있다. 쓰는 순간에도 진행 중인 강좌일 때만 진행 중으로 바꾼다(AC46)
_STILL_ACTIVE = " AND EXISTS (SELECT 1 FROM classrooms WHERE id = ? AND status = 'active')"


def _went_live(db: sqlite3.Connection) -> bool:
    (changed,) = db.execute("SELECT changes()").fetchone()
    if not changed:
        raise HTTPException(status_code=409, detail=ARCHIVED)
    return True


def live_session(db: sqlite3.Connection, classroom_id: int) -> sqlite3.Row | None:
    return db.execute(
        "SELECT id, title FROM class_sessions WHERE classroom_id = ? AND status = 'live'", (classroom_id,)
    ).fetchone()


def _conflict(db: sqlite3.Connection, classroom_id: int) -> JSONResponse | None:
    """진행 중인 다른 회차 안내(AC10). 그런 회차가 없으면 None."""
    other = live_session(db, classroom_id)
    if other is None:
        return None
    return JSONResponse(
        status_code=409,
        content={"detail": f"{other['title']} 수업이 진행 중입니다. 먼저 끝내 주세요.", "live_session_id": other["id"]},
    )


def _change(
    request: Request, db: sqlite3.Connection, granted: Granted, session_id: int, event: str, apply
) -> JSONResponse | dict:
    """`apply(row, now)`가 참을 돌려주면 바뀐 것이다. 기록하고 커밋한 뒤 발행한다. `now`는 `datetime`이다."""
    classroom_id = granted.resource.id
    clock = request.app.state.clock
    try:
        with transaction(db):
            row = load_session(db, classroom_id, session_id)
            changed = apply(row, clock.now())
            if changed:
                record_event(
                    db, classroom_id, event, "professor", granted.actor.github_id, None,
                    {"session_id": session_id}, clock.now(),
                )
    except sqlite3.IntegrityError:
        # 강좌당 진행 중 하나는 DB 색인(`class_sessions_one_live`)이 지킨다. 두 화면이 동시에 눌러도 같다
        conflict = _conflict(db, classroom_id)
        if conflict is None:
            raise
        return conflict
    state = db.execute(
        "SELECT status, version FROM class_sessions WHERE id = ? AND classroom_id = ?", (session_id, classroom_id)
    ).fetchone()
    if changed:
        publish_class(
            request, classroom_id, "session.updated", session_id=session_id, status=state["status"],
            version=state["version"],
        )
    return {**_listed(db, request.app.state.deck_store, classroom_id, session_id), "version": state["version"]}


@router.post(_BASE + "/start")
def start_session(session_id: int, granted: PresentGuard, db: Db, request: Request):
    def apply(row, now):
        if row["status"] == "live":
            return False
        if row["status"] == "ended":
            raise HTTPException(status_code=409, detail=ENDED_USE_RESUME)
        db.execute(
            # 예정 회차는 위치가 기본값(1번·0단계)이고 시작·종료 시각이 비어 있다(넘기기는 진행 중에만 된다)
            "UPDATE class_sessions SET status = 'live', first_started_at = ?, started_at = ?, version = version + 1 "
            "WHERE id = ? AND classroom_id = ?" + _STILL_ACTIVE,
            (now.isoformat(), now.isoformat(), session_id, granted.resource.id, granted.resource.id),
        )
        _went_live(db)
        # 채팅은 강좌의 시작 모드로 시작한다(004 AC11). 이어서 하기는 그 회차의 모드를 그대로 둔다
        db.execute(
            "UPDATE class_sessions SET chat_read_only = "
            "(SELECT chat_start_read_only FROM classrooms WHERE id = ?) WHERE id = ? AND classroom_id = ?",
            (granted.resource.id, session_id, granted.resource.id),
        )
        # 출석은 수업 시작과 함께 열린다(003 AC2). 같은 트랜잭션이라 기록이 실패하면 수업도 시작하지 않는다
        attendance_state.open_window(db, granted.resource.id, session_id, "start", granted.actor.github_id, now)
        return True

    return _change(request, db, granted, session_id, "session_started", apply)


@router.post(_BASE + "/resume")
def resume_session(session_id: int, granted: PresentGuard, db: Db, request: Request):
    def apply(row, now):
        if row["status"] == "live":
            return False
        if row["status"] == "scheduled":
            raise HTTPException(status_code=409, detail=NOT_STARTED)
        db.execute(
            "UPDATE class_sessions SET status = 'live', started_at = ?, ended_at = NULL, version = version + 1 "
            "WHERE id = ? AND classroom_id = ?" + _STILL_ACTIVE,
            (now.isoformat(), session_id, granted.resource.id, granted.resource.id),
        )
        return _went_live(db)

    return _change(request, db, granted, session_id, "session_resumed", apply)


@router.post(_BASE + "/end")
def end_session(session_id: int, granted: ManageGuard, db: Db, request: Request):
    def apply(row, now):
        if row["status"] == "ended":
            return False
        if row["status"] == "scheduled":
            raise HTTPException(status_code=409, detail=NOT_STARTED)
        db.execute(
            "UPDATE class_sessions SET status = 'ended', ended_at = ?, version = version + 1 "
            "WHERE id = ? AND classroom_id = ?",
            (now.isoformat(), session_id, granted.resource.id),
        )
        # 수업이 끝나면 출석도 닫는다(003). 이어서 하기로 다시 열어도 저절로 열리지 않는다(AC7)
        attendance_state.close_window(db, granted.resource.id, session_id, "session_end", granted.actor.github_id, now)
        # 열린 퀴즈도 그때 마감하고 카드를 내린다(005 AC11). 이어서 하기로 다시 열어도 마감한 퀴즈는 그대로다
        quizzes.end_session_quizzes(db, granted.resource.id, session_id, granted.actor.github_id, now)
        return True

    return _change(request, db, granted, session_id, "session_ended", apply)


# --- 시작 취소(AC55~AC57) ----------------------------------------------------------------------
# 막는 기록이 없다는 조건. 취소(UPDATE)의 WHERE와 조회(SELECT)가 같은 조각을 쓴다. 인자는 (강좌, 회차)를 기록별로 반복한다
_NO_RECORDS = """
    NOT EXISTS (SELECT 1 FROM attendance_marks WHERE classroom_id = :c AND session_id = :s)
    AND NOT EXISTS (SELECT 1 FROM attendance_requests WHERE classroom_id = :c AND session_id = :s)
    AND NOT EXISTS (SELECT 1 FROM session_items WHERE classroom_id = :c AND session_id = :s)
    AND NOT EXISTS (SELECT 1 FROM quizzes WHERE classroom_id = :c AND session_id = :s AND opened_at IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM chat_messages WHERE classroom_id = :c AND session_id = :s)
"""
_NEVER_ENDED = (
    " AND NOT EXISTS (SELECT 1 FROM events WHERE classroom_id = :c AND type = 'session_ended' "
    "AND json_extract(payload, '$.session_id') = :s)"
)


def _cancel_reason(db: sqlite3.Connection, classroom_id: int, session_id: int, status: str) -> str | None:
    """취소할 수 없는 이유 글. 할 수 있으면 None. 쓰기 전 조회와 쓰기 뒤 거절 문구가 같은 판단을 쓴다."""
    if status != "live":
        return CANCEL_NOT_LIVE
    args = {"c": classroom_id, "s": session_id}
    if db.execute("SELECT " + _NO_RECORDS, args).fetchone()[0] == 0:
        return CANCEL_BLOCKED
    if db.execute("SELECT 1 WHERE" + _NEVER_ENDED.removeprefix(" AND"), args).fetchone() is None:
        return CANCEL_RESUMED
    return None


@router.get(_BASE + "/cancel-start")
def check_cancel_start(session_id: int, granted: PresentGuard, db: Db):
    """메뉴를 열 때 부른다. 취소할 수 있는지와 막는 이유만 돌려주고 아무것도 바꾸지 않는다."""
    row = load_session(db, granted.resource.id, session_id)
    reason = _cancel_reason(db, granted.resource.id, session_id, row["status"])
    return {"cancellable": reason is None, "reason": reason}


@router.post(_BASE + "/cancel-start")
def cancel_start(session_id: int, granted: PresentGuard, db: Db, request: Request):
    def apply(row, now):
        if row["status"] == "scheduled":
            return False  # 두 번 눌렀거나 이미 되돌려졌다
        if row["status"] == "ended":
            raise HTTPException(status_code=409, detail=CANCEL_NOT_LIVE)
        # 확인과 쓰기를 한 문장으로 한다. 확인 창을 연 사이 기록이 생겨도 둘 중 하나만 이긴다(AC57)
        db.execute(
            "UPDATE class_sessions SET status = 'scheduled', first_started_at = NULL, started_at = NULL, "
            "ended_at = NULL, current_slide = 1, current_click = 0, version = version + 1 "
            "WHERE id = :s AND classroom_id = :c AND status = 'live' AND " + _NO_RECORDS + _NEVER_ENDED,
            {"s": session_id, "c": granted.resource.id},
        )
        (changed,) = db.execute("SELECT changes()").fetchone()
        if not changed:
            raise HTTPException(
                status_code=409, detail=_cancel_reason(db, granted.resource.id, session_id, "live") or CANCEL_BLOCKED
            )
        # 시작이 연 출석을 닫는다. 행은 지우지 않는다(C6). 다시 시작하면 새 창이 열린다
        attendance_state.close_window(db, granted.resource.id, session_id, "start_cancel", granted.actor.github_id, now)
        return True

    return _change(request, db, granted, session_id, "session_start_cancelled", apply)
