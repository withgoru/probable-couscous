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
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot
from app.deck_store import DeckStore
from app.pdf_links import pdf_deck
from app.quizzes import quiz_live

router = APIRouter()

NOT_FOUND = "찾을 수 없는 회차입니다."
NO_STORE = {"Cache-Control": "no-store"}

Db = Annotated[sqlite3.Connection, Depends(get_db)]
# 수업 상태·회차 목록은 class.live(교수·학생·조교). 조교 응답은 진행 중·종료 회차만이고 슬라이드 묶음·위치·출석코드가 없다(007 AC24)
ViewGuard = Annotated[Granted, Depends(guard_class(Action.CLASS_LIVE, load_classroom))]
LIVE_ONLY = "진행 중인 수업만 열 수 있습니다."

_SESSION_SQL = """
SELECT s.id, s.title, s.status, s.sort_order, s.version, s.current_slide, s.current_click,
       s.started_at, s.ended_at, s.chat_mode, s.chat_on_projector, s.quiz_shown_id, s.quiz_result_shown,
       d.id AS deck_id, d.slide_count, d.uploaded_at, d.public,
       l.id AS link_id, l.first_page, l.last_page, l.backfill_status, l.public AS pdf_public, l.slice_bytes,
       p.page_count
  FROM class_sessions s
  LEFT JOIN decks d ON d.session_id = s.id AND d.classroom_id = s.classroom_id AND d.removed_at IS NULL
  LEFT JOIN session_pdf_links l
    ON l.session_id = s.id AND l.classroom_id = s.classroom_id AND l.as_slides = 1 AND l.removed_at IS NULL
  LEFT JOIN course_pdfs p ON p.id = l.course_pdf_id AND p.classroom_id = l.classroom_id AND p.removed_at IS NULL
 WHERE s.classroom_id = ?
"""


def _is_student(granted: Granted) -> bool:
    return granted.actor.kind == "student"


def _is_assistant(granted: Granted) -> bool:
    return granted.actor.kind == "assistant"


def _deck(row: sqlite3.Row, state, classroom_id: int) -> dict | None:
    """수업 슬라이드. Slidev 묶음이거나 PDF 연결이다(둘은 함께 있지 않다, AC6). 공개용 PDF는 나오지 않는다."""
    if row["link_id"] is not None:
        has_file = state.pdf_store.slice_path(classroom_id, row["link_id"]).is_file()
        return pdf_deck(
            row["link_id"], row["first_page"], row["last_page"], row["page_count"], row["backfill_status"],
            row["pdf_public"], row["slice_bytes"], has_file,
        )
    if row["deck_id"] is None:
        return None
    store: DeckStore = state.deck_store
    return {
        "id": row["deck_id"],
        "kind": "slidev",
        "slide_count": row["slide_count"],
        "available": store.exists(classroom_id, row["deck_id"]),
        "public": bool(row["public"]),
    }


def _student_sees(row: sqlite3.Row) -> bool:
    """학생에게 보이는 회차: 진행 중, 종료, 공개 슬라이드(묶음·PDF)가 있는 예정 회차(AC23, AC39, AC49)."""
    return row["status"] in ("live", "ended") or bool(row["public"] or row["pdf_public"])


@router.get("/api/class/{classroom_id}/sessions")
def list_class_sessions(granted: ViewGuard, db: Db, request: Request):
    classroom_id = granted.resource.id
    if _is_student(granted):
        # 진행 중 → 미리 볼 수 있는 예정 회차(회차 순서) → 종료 회차(최근에 끝난 것부터)(AC23, AC39, AC49)
        rows = db.execute(
            _SESSION_SQL + " AND (s.status IN ('live', 'ended') OR d.public = 1 OR l.public = 1) "
            "ORDER BY CASE s.status WHEN 'live' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END, "
            "CASE WHEN s.status = 'scheduled' THEN s.sort_order END, s.ended_at DESC, s.id DESC",
            (classroom_id,),
        ).fetchall()
    elif _is_assistant(granted):
        # 조교: 진행 중·종료 회차만(대기 화면에서 지난 회차의 출석 현황으로 가려고, AC24·AC26). 예정 회차는 없다
        rows = db.execute(
            _SESSION_SQL + " AND s.status IN ('live', 'ended') ORDER BY s.sort_order, s.id", (classroom_id,)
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
            # 조교에게는 슬라이드 묶음 정보가 없다(조교 화면에 슬라이드가 없다, C16)
            **({} if _is_assistant(granted) else {"deck": _deck(r, request.app.state, classroom_id)}),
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
    elif _is_assistant(granted):  # 조교는 프로젝터 보기를 고를 수 없다. 교수와 같은 운영 보기다(AC25)
        chat_viewer = "professor"
    else:  # 프로젝터 화면은 교수 로그인으로 열리므로 WebSocket처럼 `?role=projector`로 공개 보기를 고른다(T007)
        chat_viewer = "projector" if request.query_params.get("role") == "projector" else "professor"
    with read_snapshot(db):  # 회차·출석·채팅을 한 시점에서 읽는다
        body = _live_body(db, request, granted, classroom_id, session_id, student, chat_viewer, now)
    return JSONResponse(body, headers=NO_STORE)


def _live_body(db, request, granted, classroom_id, session_id, student, chat_viewer, now) -> dict:
    row = viewable_session(db, classroom_id, session_id, student)
    if _is_assistant(granted):
        if row["status"] != "live":  # 예정·종료 회차의 채팅·상태는 조교에게 없다(AC26)
            raise HTTPException(status_code=409, detail=LIVE_ONLY)
        return _assistant_live_body(db, request, granted, classroom_id, session_id, row, now)
    return {
        "session": {
            "id": row["id"],
            "title": row["title"],
            "status": row["status"],
            "version": row["version"],
            "started_at": row["started_at"],  # 마지막으로 시작(또는 이어서)한 시각. 교수 화면의 경과 시간(AC12)
        },
        "deck": _deck(row, request.app.state, classroom_id),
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


def _assistant_live_body(db, request, granted, classroom_id: int, session_id: int, row, now) -> dict:
    """조교의 수업 상태(007 AC24, AC25). 교수 화면에서 슬라이드 묶음·현재 위치를 뺀 것이다. 출석코드는 원래 이 응답에 없다.

    채팅은 교수와 같은 운영 보기(대기·숨김 글과 조교 글 포함), 퀴즈는 교수와 같은 목록과 실제 숫자다.
    닉네임은 채팅 글에만, 학번·이름은 출석 현황(별도 API)에만 있고 두 응답을 잇는 열쇠는 없다(C9).
    """
    return {
        "session": {
            "id": row["id"],
            "title": row["title"],
            "status": row["status"],
            "version": row["version"],
            "started_at": row["started_at"],
        },
        "items": _items(db, classroom_id, session_id, False),
        "attendance": attendance_state.live_attendance(db, classroom_id, session_id, now, None),
        "chat": {
            "mode": row["chat_mode"],
            "on_projector": bool(row["chat_on_projector"]),
            **_chat_messages(db, classroom_id, session_id, "professor", now, None),
            "server_now": now.isoformat(),
        },
        "quiz": quiz_live(db, classroom_id, session_id, row, "assistant", _connected(request, classroom_id, "professor"), None),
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
