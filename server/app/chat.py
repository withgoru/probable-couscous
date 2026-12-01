"""004 채팅의 HTTP 라우트.

- 라우트는 `class_access.guard_class(...)`로 건다. `authz.guard`는 학생을 알아보지 못해 학생이 모두 익명(401)이 된다
  (T002 노트). 교수 전용 라우트도 이쪽을 써서 학생에게 AC30 문구(403)가 나가게 한다.
- 변경 요청의 `Origin` 검사는 앱 전체(`main.check_origin`)가 한다.
"""

import sqlite3
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import events, identity
from app.authz import Action, Granted
from app.chat_core import BodyError, clean_body, screen_message
from app.chat_messages import find_press, insert_message, load_message, session_messages, view
from app.class_access import guard_class
from app.class_state import viewable_session
from app.classrooms import load_classroom
from app.db import get_db, transaction
from app.realtime import PROFESSOR_ONLY, publish_class
from app.sessions import load_session

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_MANAGE, load_classroom))]
PostGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_POST, load_classroom))]
ViewGuard = Annotated[Granted, Depends(guard_class(Action.CLASS_VIEW, load_classroom))]

BAD_MODE = "채팅 시작 모드는 자유 또는 읽기 전용 중에서 골라 주세요."


class ChatStartMode(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다
    read_only: object = None


@router.put("/api/classrooms/{classroom_id}/chat-start-mode")
def set_chat_start_mode(body: ChatStartMode, granted: ManageGuard, db: Db, request: Request):
    """강좌의 채팅 시작 모드(AC11). 다음에 시작하는 수업부터 쓰인다. 바뀌었을 때만 강좌 범위로 기록한다(C6)."""
    if type(body.read_only) is not bool:  # 1·0, "true"는 받지 않는다
        raise HTTPException(status_code=422, detail=BAD_MODE)
    read_only = body.read_only
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        (before,) = db.execute(
            "SELECT chat_start_read_only FROM classrooms WHERE id = ?", (classroom_id,)
        ).fetchone()
        if bool(before) != read_only:
            db.execute("UPDATE classrooms SET chat_start_read_only = ? WHERE id = ?", (int(read_only), classroom_id))
            # 강좌 설정이라 회차 번호가 없다(plan 데이터 모델)
            events.record_event(
                db,
                classroom_id,
                "chat_start_mode_changed",
                "professor",
                granted.actor.github_id,
                None,
                {"from": bool(before), "to": read_only},
                now,
            )
    return {"chat_start_read_only": read_only}


# --- 글 보내기(AC2~AC6, AC10, AC14, T005) ------------------------------------------------------

BUMPER = timedelta(seconds=5)  # 학생 글의 공개 대기(사용자 결정 2026-11-30)
CLIENT_KEY_MAX = 64
BAD_KEY = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."
NOT_LIVE = "진행 중인 수업에서만 쓸 수 있습니다."
READ_ONLY = "교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다."  # 스펙 AC9
SLOW_DOWN = "잠시 뒤에 보내 주세요."  # 스펙 AC4
NOT_ON_ROSTER = "이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."  # authz와 같은 문구


class NewMessage(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다
    body: object = None
    client_key: object = None


def _clean_key(value: object) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= CLIENT_KEY_MAX:
        raise HTTPException(status_code=422, detail=BAD_KEY)
    return value


@router.post("/api/class/{classroom_id}/sessions/{session_id}/chat", status_code=201)
def post_message(session_id: int, body: NewMessage, granted: PostGuard, db: Db, request: Request):
    """학생·교수의 글쓰기. 순서가 중요하다.

    0. 학생은 쓰기 잠금 안에서 지금 명단에 있는지 다시 본다(AC31).
    1. 같은 누름(같은 `client_key`)을 다시 보냈으면 처음 글을 그대로 돌려준다(3초 안이어도, 수업이 끝났거나
       읽기 전용이 됐어도. 기록은 하나).
    2. 진행 중인 회차가 아니면 409, 학생은 읽기 전용이면 409(AC9, AC10). 글 길이는 422(AC3). 필터 자리(C15).
    3. 학생은 저장 바로 앞에서 3초 제한(AC4). 거절된 시도는 3초를 쓰지 않고, 저장하지 못하면 3초를 돌려준다.
    4. 저장(학생은 공개 시각 = 보낸 시각 + 5초)하고 커밋한 뒤 알린다(C13).
       학생 글은 교수 화면에만 바로(`chat.created`), 다른 학생·프로젝터에는 공개 작업이 5초 뒤에 보낸다(T006).
       교수 글은 모두에게 바로(`chat.message`).
    """
    classroom_id = granted.resource.id
    actor = granted.actor
    is_student = actor.kind == "student"
    author_kind = "student" if is_student else "professor"
    author_ref = actor.membership_id if is_student else actor.github_id
    client_key = _clean_key(body.client_key)
    limiter = request.app.state.chat_limiter
    limiter_key = (classroom_id, author_ref)
    taken_at = None
    try:
        with transaction(db):
            now = request.app.state.clock.now()
            load_session(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
            # 권한 판단(입장한 학생) 뒤 쓰기 잠금 안에서 지금 명단에 있는지 다시 본다. 그사이 빠졌으면 쓰지 않는다
            # (003 check_in과 같음, AC31). 잠금을 기다리는 사이 빠진 학생도 막는다
            if is_student and identity.roster_entry_of(db, classroom_id, actor.membership_id) is None:
                raise HTTPException(status_code=403, detail=NOT_ON_ROSTER)
            again = find_press(db, session_id, author_kind, author_ref, client_key)
            if again is not None:
                return JSONResponse(status_code=201, content={"message": view(again, _own(is_student))})
            session = db.execute(
                "SELECT status, chat_read_only FROM class_sessions WHERE id = ? AND classroom_id = ?",
                (session_id, classroom_id),
            ).fetchone()
            if session["status"] != "live":
                raise HTTPException(status_code=409, detail=NOT_LIVE)
            if is_student and session["chat_read_only"]:
                raise HTTPException(status_code=409, detail=READ_ONLY)
            try:
                text = clean_body(body.body)
            except BodyError as err:
                raise HTTPException(status_code=422, detail=str(err)) from None
            refused = screen_message(text)
            if refused is not None:
                raise HTTPException(status_code=422, detail=refused)
            if is_student:
                left = limiter.try_send(limiter_key, now)
                if left:
                    return JSONResponse(
                        status_code=429,
                        content={"detail": SLOW_DOWN, "retry_after": left},
                        headers={"Retry-After": str(left)},
                    )
                taken_at = now
            visible_at = now + BUMPER if is_student else now
            message_id = insert_message(
                db,
                classroom_id,
                session_id,
                author_kind,
                actor.membership_id if is_student else None,
                None if is_student else actor.github_id,
                text,
                client_key,
                now,
                visible_at,
            )
            row = load_message(db, message_id)
    except Exception:
        if taken_at is not None:  # 저장하지 못한 보내기는 세지 않는다
            limiter.release(limiter_key, taken_at)
        raise
    if is_student:
        publish_class(
            request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id,
            message=view(row, "professor"),
        )
        request.app.state.chat_releaser.schedule(row["id"], visible_at)
    else:
        publish_class(request, classroom_id, "chat.message", session_id=session_id, message=view(row, "public"))
    return {"message": view(row, _own(is_student))}


def _own(is_student: bool):
    return "author" if is_student else "public"


# --- 끝난 회차 다시 보기의 채팅(AC8, T007) ----------------------------------------------------


@router.get("/api/class/{classroom_id}/sessions/{session_id}/chat")
def replay_messages(session_id: int, granted: ViewGuard, db: Db, request: Request):
    """회차의 공개되고 숨기지 않은 글(다시 보기, AC8). 내 글은 `mine`, 숨긴 글과 공개 전 글은 없다. 예정 회차는 빈 목록.

    진행 중인 회차에 불러도 같은 규칙이다(`live`의 `chat`보다 좁다). 수업 화면은 `live`를 쓴다.
    교수도 같은 공개 보기다(교수 전체 보기는 관리 페이지 목록, T010).
    """
    classroom_id = granted.resource.id
    student = granted.actor.kind == "student"
    row = viewable_session(db, classroom_id, session_id, student)
    if row["status"] == "scheduled":
        return {"messages": []}
    messages = session_messages(
        db, classroom_id, session_id, "replay", request.app.state.clock.now(),
        granted.actor.membership_id if student else None,
    )
    return {"messages": messages}
