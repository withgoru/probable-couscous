"""회차 목록과 회차 현재 상태(002 AC16, AC23, AC29, AC39, AC49).

교수와 그 강좌에 입장한 학생이 쓴다(`class.view`, `guard_class`). 학생에게는 진행 중·종료 회차와 공개 묶음이 있는
예정 회차(미리 보기, AC49)만 있고, 나머지 예정 회차와 다른 강좌의 회차는 없는 것과 같다(404, C5).

`…/live`는 화면이 연결하거나 다시 연결할 때, `resync`를 받았을 때 받는 상태 전체다(plan '놓친 것 채우기').
위치·항목은 DB가 진실이다(C13). `version`은 회차가 바뀔 때마다 1 오르고, 화면은 이보다 큰 발행만 적용한다.

학생이 넘겨 볼 수 있는지는 묶음의 공개 여부(`deck.public`)로 정한다. 공개 묶음은 처음부터 끝까지, 비공개 묶음은
수업 중 따라가기만이다(AC26, AC27). 가장 멀리 간 위치는 없다(2026-11-26 스펙 변경).
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app import attendance_state
from app.authz import Action, Granted
from app.chat_messages import own_kept_outside_window, recent_messages, session_messages
from app.class_access import guard_class_until_assistant_screens
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot
from app.deck_store import DeckStore
from app.quizzes import quiz_live

router = APIRouter()

NOT_FOUND = "찾을 수 없는 회차입니다."
NO_STORE = {"Cache-Control": "no-store"}

Db = Annotated[sqlite3.Connection, Depends(get_db)]
# 수업 상태·회차 목록은 class.live(교수·학생·조교). 조교 응답은 T020이 만든다(그 전에는 조교를 거절한다)
ViewGuard = Annotated[Granted, Depends(guard_class_until_assistant_screens(Action.CLASS_LIVE, load_classroom))]

_SESSION_SQL = """
SELECT s.id, s.title, s.status, s.sort_order, s.version, s.current_slide, s.current_click,
       s.started_at, s.ended_at, s.chat_mode, s.chat_on_projector, s.quiz_shown_id, s.quiz_result_shown,
       d.id AS deck_id, d.slide_count, d.uploaded_at, d.public
  FROM class_sessions s
  LEFT JOIN decks d ON d.session_id = s.id AND d.classroom_id = s.classroom_id AND d.removed_at IS NULL
 WHERE s.classroom_id = ?
"""


def _is_student(granted: Granted) -> bool:
    return granted.actor.kind == "student"


def _deck(row: sqlite3.Row, store: DeckStore, classroom_id: int) -> dict | None:
    if row["deck_id"] is None:
        return None
    return {
        "id": row["deck_id"],
        "slide_count": row["slide_count"],
        "available": store.exists(classroom_id, row["deck_id"]),
        "public": bool(row["public"]),
    }


def _student_sees(row: sqlite3.Row) -> bool:
    """학생에게 보이는 회차: 진행 중, 종료, 공개 묶음이 있는 예정 회차(AC23, AC39, AC49)."""
    return row["status"] in ("live", "ended") or bool(row["deck_id"] is not None and row["public"])


@router.get("/api/class/{classroom_id}/sessions")
def list_class_sessions(granted: ViewGuard, db: Db, request: Request):
    classroom_id = granted.resource.id
    store: DeckStore = request.app.state.deck_store
    if _is_student(granted):
        # 진행 중 → 미리 볼 수 있는 예정 회차(회차 순서) → 종료 회차(최근에 끝난 것부터)(AC23, AC39, AC49)
        rows = db.execute(
            _SESSION_SQL + " AND (s.status IN ('live', 'ended') OR (d.id IS NOT NULL AND d.public = 1)) "
            "ORDER BY CASE s.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, "
            "CASE WHEN s.status = 'scheduled' THEN s.sort_order END, s.ended_at DESC, s.id DESC",
            (classroom_id,),
        ).fetchall()
    else:
        rows = db.execute(_SESSION_SQL + " ORDER BY s.sort_order, s.id", (classroom_id,)).fetchall()
    items = [
        {
            "id": r["id"],
            "title": r["title"],
            "status": r["status"],
            "started_at": r["started_at"],
            "ended_at": r["ended_at"],
            "deck": _deck(r, store, classroom_id),
        }
        for r in rows
    ]
    live_id = next((r["id"] for r in rows if r["status"] == "live"), None)
    return JSONResponse({"items": items, "live_session_id": live_id}, headers=NO_STORE)


def _items(db: sqlite3.Connection, classroom_id: int, session_id: int, student: bool) -> list[dict]:
    rows = db.execute(
        "SELECT id, body, url, created_at, retracted_at FROM session_items "
        "WHERE session_id = ? AND classroom_id = ? ORDER BY id",
        (session_id, classroom_id),
    ).fetchall()
    if student:  # 거둔 항목은 학생에게 보내지 않는다(AC35)
        return [{"id": r["id"], "body": r["body"], "url": r["url"], "created_at": r["created_at"]}
                for r in rows if r["retracted_at"] is None]
    return [dict(r) for r in rows]


def viewable_session(db: sqlite3.Connection, classroom_id: int, session_id: int, student: bool) -> sqlite3.Row:
    """이 사람이 볼 수 있는 회차. 다른 강좌의 회차나 학생에게 보이지 않는 예정 회차는 404(C5)."""
    row = db.execute(_SESSION_SQL + " AND s.id = ?", (classroom_id, session_id)).fetchone()
    if row is None or (student and not _student_sees(row)):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return row


@router.get("/api/class/{classroom_id}/sessions/{session_id}/live")
def session_live_state(session_id: int, granted: ViewGuard, db: Db, request: Request):
    classroom_id = granted.resource.id
    student = _is_student(granted)
    now = request.app.state.clock.now()
    if student:
        chat_viewer = "student"
    else:  # 프로젝터 화면은 교수 로그인으로 열리므로 WebSocket처럼 `?role=projector`로 공개 보기를 고른다(T007)
        chat_viewer = "projector" if request.query_params.get("role") == "projector" else "professor"
    with read_snapshot(db):  # 회차·출석·채팅을 한 시점에서 읽는다
        body = _live_body(db, request, granted, classroom_id, session_id, student, chat_viewer, now)
    return JSONResponse(body, headers=NO_STORE)


def _live_body(db, request, granted, classroom_id, session_id, student, chat_viewer, now) -> dict:
    row = viewable_session(db, classroom_id, session_id, student)
    return {
        "session": {
            "id": row["id"],
            "title": row["title"],
            "status": row["status"],
            "version": row["version"],
            "started_at": row["started_at"],  # 마지막으로 시작(또는 이어서)한 시각. 교수 화면의 경과 시간(AC12)
        },
        "deck": _deck(row, request.app.state.deck_store, classroom_id),
        "current": {"slide": row["current_slide"], "click": row["current_click"]},
        "items": _items(db, classroom_id, session_id, student),
        # 003: 출석 창과, 교수에게는 출석·요청 수, 학생에게는 자기 상태만
        "attendance": attendance_state.live_attendance(
            db, classroom_id, session_id, now,
            granted.actor.membership_id if student else None,
        ),
        # 004: 채팅 모드와 글 목록. 보는 사람마다 다르다(학생 본인 글, 프로젝터의 공개 보기, 교수의 대기·숨김)
        "chat": {
            "mode": row["chat_mode"],  # 007: free / approval / read_only
            "on_projector": bool(row["chat_on_projector"]),
            **_chat_messages(db, classroom_id, session_id, chat_viewer, now, granted.actor.membership_id if student else None),
            "server_now": now.isoformat(),
        },
        # 005: 교수는 모든 퀴즈와 접속 수, 학생·프로젝터는 보이는 퀴즈 하나(정답·분포 없음, C4)
        "quiz": quiz_live(
            db, classroom_id, session_id, row, chat_viewer, _connected(request, classroom_id, chat_viewer),
            granted.actor.membership_id if student else None,
        ),
    }


def _connected(request, classroom_id: int, viewer: str) -> int:
    """교수 화면의 접속 M명(AC9): 002 presence의 따라가기 + 직접 넘겨 보기. 다른 화면에는 필요 없다."""
    if viewer != "professor":
        return 0
    counts = request.app.state.presence.counts(classroom_id)
    return counts["follow"] + counts["browse"]


def _chat_messages(db, classroom_id, session_id, chat_viewer, now, membership_id) -> dict:
    """교수 화면은 모든 글(AC12). 학생·프로젝터는 보이는 글의 최근 30개와 더 오래된 글이 있는지(AC34, AC21)."""
    if chat_viewer == "professor":
        return {"messages": session_messages(db, classroom_id, session_id, "professor", now), "has_more": False}
    messages, has_more = recent_messages(db, classroom_id, session_id, chat_viewer, now, membership_id)
    body: dict = {"messages": messages, "has_more": has_more}
    if chat_viewer == "student" and membership_id is not None and has_more and messages:
        # 최근 30개 바깥으로 밀려난 본인의 승인 대기·숨김 글도 함께 준다(AC10). 화면의 '이전 글' 경계는 이 글들이 아니라
        # 최근 30개의 가장 작은 `seq`(`window_seq`)여야 한다. 아니면 그 사이 글을 건너뛴다
        window_seq = min(m["seq"] for m in messages)
        kept = own_kept_outside_window(db, classroom_id, session_id, membership_id, now, window_seq)
        if kept:
            body["messages"] = [*kept, *messages]
            body["window_seq"] = window_seq
    return body
