"""004 채팅의 HTTP 라우트.

- 라우트는 `class_access.guard_class(...)`로 건다. `authz.guard`는 학생을 알아보지 못해 학생이 모두 익명(401)이 된다
  (T002 노트). 교수 전용 라우트도 이쪽을 써서 학생에게 AC30 문구(403)가 나가게 한다.
- 변경 요청의 `Origin` 검사는 앱 전체(`main.check_origin`)가 한다.
"""

import sqlite3
import threading
from datetime import datetime, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import events, identity
from app.authz import Action, Granted
from app.chat_core import BodyError, clean_body, screen_message
from app.chat_messages import (
    ListViewer,
    chat_state,
    find_press,
    hidden,
    hold_waiting,
    insert_listing,
    insert_message,
    load_message,
    recent_messages,
    session_messages,
    view,
    waiting_count,
)
from app.class_access import guard_class
from app.class_state import NO_STORE, viewable_session
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot, transaction
from app.realtime import PROFESSOR_ONLY, PUBLIC_ONLY, publish_class
from app.sessions import load_session

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_MANAGE, load_classroom))]
PostGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_POST, load_classroom))]
ViewGuard = Annotated[Granted, Depends(guard_class(Action.CLASS_VIEW, load_classroom))]
ModerateGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_MODERATE, load_classroom))]

BAD_MODE = "채팅 시작 모드는 자유, 승인제, 읽기 전용 중에서 골라 주세요."
MODES = ("free", "approval", "read_only")


class ChatStartMode(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다. `read_only`는 호환 기간(T010 전까지)의 옛 요청이다
    mode: object = None
    read_only: object = None


def _wanted_mode(body: ChatStartMode, current: str, error: str) -> str:
    """요청이 바라는 모드. `mode`(3단)가 정식이고, 옛 `read_only`(불리언)도 받는다. 둘을 함께 보내면 422.

    옛 요청은 읽기 전용 여부만 다루므로 승인제를 자유로 덮어쓰지 않는다(`read_only: false`이고 지금 승인제면 그대로).
    """
    sent = body.model_fields_set
    if "mode" in sent and "read_only" in sent:
        raise HTTPException(status_code=422, detail=error)
    if "mode" in sent:
        mode = body.mode
        if type(mode) is not str or mode not in MODES:
            raise HTTPException(status_code=422, detail=error)
        return mode
    if "read_only" in sent:
        read_only = body.read_only
        if type(read_only) is not bool:  # 1·0, "true"는 받지 않는다
            raise HTTPException(status_code=422, detail=error)
        if read_only:
            return "read_only"
        return current if current != "read_only" else "free"
    raise HTTPException(status_code=422, detail=error)


@router.put("/api/classrooms/{classroom_id}/chat-start-mode")
def set_chat_start_mode(body: ChatStartMode, granted: ManageGuard, db: Db, request: Request):
    """강좌의 채팅 시작 모드(AC1, AC11). 다음에 시작하는 수업부터 쓰인다. 바뀌었을 때만 강좌 범위로 기록한다(C6)."""
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        (before,) = db.execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()
        mode = _wanted_mode(body, before, BAD_MODE)
        if before != mode:
            db.execute("UPDATE classrooms SET chat_start_mode = ? WHERE id = ?", (mode, classroom_id))
            # 강좌 설정이라 회차 번호가 없다(plan 데이터 모델)
            events.record_event(
                db,
                classroom_id,
                "chat_start_mode_changed",
                "professor",
                granted.actor.github_id,
                None,
                {"from": before, "to": mode},
                now,
            )
    return {"chat_start_mode": mode, "chat_start_read_only": mode == "read_only"}


# --- 글 보내기(AC2~AC6, AC10, AC14, T005) ------------------------------------------------------

BUMPER = timedelta(seconds=5)  # 학생 글의 공개 대기(사용자 결정 2026-11-30)
CLIENT_KEY_MAX = 64
BAD_KEY = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."
NOT_LIVE = "진행 중인 수업에서만 쓸 수 있습니다."
READ_ONLY = "교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다."  # 스펙 AC9
SLOW_DOWN = "잠시 뒤에 보내 주세요."  # 스펙 AC4
TOO_MANY_WAITING = "승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요."  # 스펙 AC3(007)
WAITING_MAX = 5  # 승인제에서 한 학생이 한 회차에 둘 수 있는 승인 대기 글(007 AC3)
NOT_ON_ROSTER = "이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."  # authz와 같은 문구


class NewMessage(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다
    body: object = None
    client_key: object = None


def _clean_key(value: object) -> str:
    # NUL은 SQLite length()를 거기서 끊어 CHECK에 걸리고, 짝 없는 서로게이트는 저장할 수 없다(500 대신 422)
    if (
        not isinstance(value, str)
        or not 1 <= len(value) <= CLIENT_KEY_MAX
        or "\x00" in value
        or any("\ud800" <= ch <= "\udfff" for ch in value)
    ):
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
                viewer: ListViewer = "student" if is_student else "professor"
                shaped = chat_state(again, viewer, hidden(db, again["id"]), now, actor.membership_id if is_student else None)
                return JSONResponse(status_code=201, content={"message": shaped})
            session = db.execute(
                "SELECT status, chat_mode FROM class_sessions WHERE id = ? AND classroom_id = ?",
                (session_id, classroom_id),
            ).fetchone()
            if session["status"] != "live":
                raise HTTPException(status_code=409, detail=NOT_LIVE)
            if is_student and session["chat_mode"] == "read_only":
                raise HTTPException(status_code=409, detail=READ_ONLY)
            approval = is_student and session["chat_mode"] == "approval"
            # 쓰기 잠금 안에서 센다: 동시에 온 여섯 번째 전송이 둘 다 통과하지 못한다. 3초 제한은 아직 쓰지 않았다(AC3)
            if approval and waiting_count(db, session_id, actor.membership_id) >= WAITING_MAX:
                return JSONResponse(status_code=429, content={"detail": TOO_MANY_WAITING})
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
            # 승인제 학생 글은 공개 시각이 없다(보낸 시각과 같게 두고 `hold`로 쓴다). 승인해야 공개된다
            visible_at = now + BUMPER if is_student and not approval else now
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
                "hold" if approval else "post",
            )
            row = load_message(db, message_id)
    except Exception:
        if taken_at is not None:  # 저장하지 못한 보내기는 세지 않는다
            limiter.release(limiter_key, taken_at)
        raise
    if approval:
        # 운영 화면에만, 대기 모양으로. 다른 학생·프로젝터는 승인될 때까지 아무것도 받지 않는다. 공개 작업에도 넣지 않는다
        publish_class(
            request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id,
            message=chat_state(row, "professor", False, now, None),
        )
    elif is_student:
        publish_class(
            request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id,
            message=view(row, "professor"),
        )
        request.app.state.chat_releaser.schedule(row["id"], visible_at)
    else:
        publish_class(request, classroom_id, "chat.message", session_id=session_id, message=view(row, "public"))
    if is_student:
        return {"message": chat_state(row, "student", False, now, actor.membership_id)}
    return {"message": view(row, "public")}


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


# --- 이전 글 더 보기(AC34, T030) ------------------------------------------------------------

# 화면은 이 응답의 문구를 보이지 않고 스펙의 "이전 글을 불러오지 못했습니다. 다시 눌러 주세요."를 보인다(T032)
BAD_BEFORE = "이전 글의 기준 번호가 올바르지 않습니다."
OLDER_NOT_LIVE = "진행 중인 수업에서만 이전 글을 불러올 수 있습니다."
_MAX_ID = 2**63 - 1  # SQLite 정수 범위


def _before(raw: str | None) -> int:
    if raw is None or not raw.isascii() or not raw.isdigit():
        raise HTTPException(status_code=422, detail=BAD_BEFORE)
    number = int(raw)
    if not 1 <= number <= _MAX_ID:
        raise HTTPException(status_code=422, detail=BAD_BEFORE)
    return number


@router.get("/api/class/{classroom_id}/sessions/{session_id}/chat/older")
def older_messages(session_id: int, granted: ViewGuard, db: Db, request: Request, before: str | None = None):
    """`before`보다 번호가 작은 보이는 글 30개(번호 순)와 그보다 오래된 보이는 글이 있는지(AC34).

    보는 사람의 규칙은 `live`와 같다: 학생은 본인 글 포함, 프로젝터(`?role=projector`)는 공개 보기, 교수는 교수 보기.
    학생 화면만 부른다(교수 화면은 모든 글을 가졌고 프로젝터에는 더 보기가 없다, AC12·AC21).
    진행 중인 회차만 된다. 끝난 회차는 다시 보기 목록이 모든 글이다(AC8).
    """
    boundary = _before(before)
    classroom_id = granted.resource.id
    student = granted.actor.kind == "student"
    if student:
        viewer = "student"
    else:
        viewer = "projector" if request.query_params.get("role") == "projector" else "professor"
    now = request.app.state.clock.now()
    with read_snapshot(db):
        row = viewable_session(db, classroom_id, session_id, student)
        if row["status"] != "live":
            raise HTTPException(status_code=409, detail=OLDER_NOT_LIVE)
        messages, has_more = recent_messages(
            db, classroom_id, session_id, viewer, now, granted.actor.membership_id if student else None, boundary
        )
    return JSONResponse({"messages": messages, "has_more": has_more}, headers=NO_STORE)


# --- 관리 페이지의 회차 글 목록(AC24, T010) ------------------------------------------------------

_ADMIN_FIELDS = ("id", "seq", "nickname", "at", "body", "hidden")


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/chat/messages")
def admin_messages(session_id: int, granted: ManageGuard, db: Db, request: Request):
    """회차의 학생 글(쓴 순서). 작성자 확인(T011)에서 글 하나를 고르는 목록이다. 교수 글은 없다(AC24).

    끝난 회차와 보관된 강좌도 된다(`chat.manage`). 대기 중인 글도 싣는다(교수는 수업 화면에서도 본다, AC13).
    닉네임만 싣고 학번·이름·멤버십 번호는 싣지 않는다(C7). 숨김 여부는 교수 보기와 같은 규칙으로 읽는다.
    """
    classroom_id = granted.resource.id
    with read_snapshot(db):
        load_session(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
        listed = session_messages(db, classroom_id, session_id, "professor", request.app.state.clock.now())
    return {
        "messages": [
            {**{k: m[k] for k in _ADMIN_FIELDS}, **({"review": m["review"]} if "review" in m else {})}
            for m in listed
            if m["author"] == "student"
        ]
    }


# --- 숨김·복원(AC15~AC18, T008) --------------------------------------------------------------

MESSAGE_NOT_FOUND = "찾을 수 없는 글입니다."
# 숨김·복원은 커밋부터 알림까지를 하나씩 한다. 교수 화면 둘이 거의 같이 눌러도 알림이 커밋 순서대로 나간다
# (채팅 알림에는 version이 없어 화면이 순서를 가릴 수 없다, 리뷰). 단일 프로세스라 프로세스 잠금으로 충분하다
_MODERATION_ORDER = threading.Lock()


APPROVE_NOT_LIVE = "진행 중인 수업에서만 승인할 수 있습니다."


def _moderate(
    request: Request, db: sqlite3.Connection, granted: Granted, session_id: int, message_id: int,
    action: Literal["hide", "restore", "approve"],
) -> dict:
    """숨기거나 복원하거나 승인한다. 이미 그 상태면 기록하지 않고 그대로 돌려준다(C6: 바뀔 때만 쌓는다).

    알림은 기록을 커밋한 뒤에 보낸다(C13). 공개 작업(T006)은 숨김 여부를 읽고 알리는 것까지 쓰기 잠금 안에서 하므로,
    공개 전에 커밋된 숨김은 그 글을 막고, 공개가 먼저 끝났으면 이 숨김 알림이 공개 알림 뒤에 간다.
    - 승인(007 AC4): 진행 중인 회차에서 마지막 행이 `hold`이고 숨기지 않은 글만 `approve`를 쌓는다(`seq` 맨 뒤).
      이미 승인됐거나 숨겼거나 승인제 글이 아니면 변화 없이 현재 상태를 돌려준다. 종료 회차는 409(AC12).
    - 복원(AC7): 마지막 행이 `hold`인 글은 공개하지 않고 운영 화면만 바꾼다.
    - 운영 화면(`PROFESSOR_ONLY`)은 `chat.created`로 같은 번호의 글을 바꾸고, 학생·프로젝터(`PUBLIC_ONLY`)는 `chat.message`를 받는다.
    """
    classroom_id = granted.resource.id
    with _MODERATION_ORDER:
        with transaction(db):
            now = request.app.state.clock.now()
            session = load_session(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
            if action == "approve" and session["status"] != "live":
                raise HTTPException(status_code=409, detail=APPROVE_NOT_LIVE)
            row = load_message(db, message_id)
            # 이 강좌·이 회차의 학생 글만(교수·조교 글은 숨기지도 승인하지도 않는다, AC5). 아니면 있는지도 알리지 않는다
            if (
                row is None
                or row["classroom_id"] != classroom_id
                or row["session_id"] != session_id
                or row["author_kind"] != "student"
            ):
                raise HTTPException(status_code=404, detail=MESSAGE_NOT_FOUND)
            was_hidden = hidden(db, message_id)
            if action == "approve":
                changed = row["listing_kind"] == "hold" and not was_hidden
                if changed:
                    insert_listing(
                        db, classroom_id, session_id, message_id, "approve", "professor", granted.actor.github_id, now
                    )
                    row = load_message(db, message_id)  # 새 `seq`와 마지막 행
                now_hidden = was_hidden
            else:
                changed = was_hidden != (action == "hide")
                if changed:
                    db.execute(
                        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, "
                        "created_at) VALUES (?, ?, ?, ?, 'professor', ?, ?)",
                        (classroom_id, session_id, message_id, action, granted.actor.github_id, now.isoformat()),
                    )
                now_hidden = action == "hide" if changed else was_hidden
        shaped = chat_state(row, "professor", now_hidden, now, None)
        public = view(row, "public")
        if not changed:
            pass
        elif action == "hide":
            # 모두에게. 학생은 그 글을 빼고(본인은 숨김 안내로 바꾸고), 프로젝터는 빼고, 교수는 숨김 표시로 바꾼다
            publish_class(request, classroom_id, "chat.hidden", session_id=session_id, message_id=message_id)
        elif action == "approve":
            publish_class(
                request, classroom_id, "chat.message", to=PUBLIC_ONLY, session_id=session_id, message=public
            )
            publish_class(request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id, message=shaped)
        elif row["listing_kind"] != "hold" and (
            row["listing_kind"] == "approve" or datetime.fromisoformat(row["visible_at"]) <= now
        ):
            # 이미 공개 상태인 글: 학생·프로젝터에게 다시 낸다(원래 자리, AC18). 운영 화면은 교체 이벤트를 받는다
            publish_class(
                request, classroom_id, "chat.message", to=PUBLIC_ONLY, session_id=session_id, message=public
            )
            publish_class(request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id, message=shaped)
        else:
            # 승인 대기(`hold`) 글이나 공개 전에 복원: 공개하지 않는다. 운영 화면만 바꾼다(공개 작업이 그 시각에 처음 낸다, AC7)
            publish_class(request, classroom_id, "chat.created", to=PROFESSOR_ONLY, session_id=session_id, message=shaped)
    return {"message": shaped}


_MODERATE = "/api/classrooms/{classroom_id}/sessions/{session_id}/chat/{message_id}/"


@router.post(_MODERATE + "hide")
def hide_message(session_id: int, message_id: int, granted: ModerateGuard, db: Db, request: Request):
    return _moderate(request, db, granted, session_id, message_id, "hide")


@router.post(_MODERATE + "restore")
def restore_message(session_id: int, message_id: int, granted: ModerateGuard, db: Db, request: Request):
    return _moderate(request, db, granted, session_id, message_id, "restore")


@router.post(_MODERATE + "approve")
def approve_message(session_id: int, message_id: int, granted: ModerateGuard, db: Db, request: Request):
    return _moderate(request, db, granted, session_id, message_id, "approve")


# --- 읽기 전용과 프로젝터 표시(AC9, AC10, AC20, AC22, T009) ----------------------------------------

BAD_SETTINGS = "채팅 설정 값이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."
SETTINGS_NOT_LIVE = "진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다."


class ChatSettings(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다. 보내지 않은 값은 그대로 둔다. `read_only`는 호환 기간의 옛 요청이다
    mode: object = None
    read_only: object = None
    on_projector: object = None


@router.put("/api/classrooms/{classroom_id}/sessions/{session_id}/chat-settings")
def set_chat_settings(session_id: int, body: ChatSettings, granted: ModerateGuard, db: Db, request: Request):
    """회차의 채팅 모드(자유·승인제·읽기 전용)와 프로젝터 표시를 바꾼다. 진행 중인 수업만(T004 노트).

    바뀐 값이 있으면 같은 트랜잭션에서 회차 `version`을 한 번 올리고 값마다 회차 번호와 함께 기록한 뒤(C6), 커밋하고
    `chat.settings`를 모두에게 보낸다(C13). 같은 값이면 아무것도 하지 않는다.
    - 자유 → 승인제: 쓰기 잠금을 얻은 뒤 읽은 지금 시각으로, 아직 공개 시각이 오지 않은 학생 글에 `hold`를 쌓고
      커밋 뒤 `chat.held`(글 번호만)를 낸다. 정각이면 이미 공개 상태라 쌓지 않는다. 공개 작업과는 먼저 커밋된 쪽이 이긴다(AC8).
    - 승인제 → 자유: 기존 `hold`는 그대로다. 읽기 전용은 새 글만 막고 대기 글은 그대로 남는다(AC9).
    """
    sent = body.model_fields_set
    if "mode" in sent and "read_only" in sent:
        raise HTTPException(status_code=422, detail=BAD_SETTINGS)
    if "mode" in sent and (type(body.mode) is not str or body.mode not in MODES):
        raise HTTPException(status_code=422, detail=BAD_SETTINGS)
    if "read_only" in sent and type(body.read_only) is not bool:  # 1·0, "true", null은 받지 않는다
        raise HTTPException(status_code=422, detail=BAD_SETTINGS)
    if "on_projector" in sent and type(body.on_projector) is not bool:
        raise HTTPException(status_code=422, detail=BAD_SETTINGS)
    if not sent & {"mode", "read_only", "on_projector"}:
        raise HTTPException(status_code=422, detail=BAD_SETTINGS)
    classroom_id = granted.resource.id
    held: list[int] = []
    with _MODERATION_ORDER:  # 커밋부터 알림까지 한 줄로(숨김·승인과 같은 잠금)
        with transaction(db):
            now = request.app.state.clock.now()  # 쓰기 잠금을 얻은 뒤의 시각
            load_session(db, classroom_id, session_id)  # 다른 강좌의 회차는 404
            row = db.execute(
                "SELECT status, chat_mode, chat_on_projector, version FROM class_sessions "
                "WHERE id = ? AND classroom_id = ?",
                (session_id, classroom_id),
            ).fetchone()
            if row["status"] != "live":
                raise HTTPException(status_code=409, detail=SETTINGS_NOT_LIVE)
            before = row["chat_mode"]
            after = before
            if "mode" in sent:
                after = body.mode
            elif "read_only" in sent:
                after = "read_only" if body.read_only else ("free" if before == "read_only" else before)
            projector = bool(row["chat_on_projector"])
            wanted_projector = body.on_projector if "on_projector" in sent else projector
            version = row["version"]
            changed = False
            if after != before:
                db.execute(
                    "UPDATE class_sessions SET chat_mode = ? WHERE id = ? AND classroom_id = ?",
                    (after, session_id, classroom_id),
                )
                events.record_event(
                    db, classroom_id, "chat_mode_changed", "professor", granted.actor.github_id, None,
                    {"session_id": session_id, "from": before, "to": after}, now,
                )
                if before == "free" and after == "approval":
                    held = hold_waiting(db, classroom_id, session_id, granted.actor.github_id, now)
                changed = True
            if wanted_projector != projector:
                db.execute(
                    "UPDATE class_sessions SET chat_on_projector = ? WHERE id = ? AND classroom_id = ?",
                    (int(wanted_projector), session_id, classroom_id),
                )
                events.record_event(
                    db, classroom_id, "chat_projector_changed", "professor", granted.actor.github_id, None,
                    {"session_id": session_id, "on_projector": wanted_projector}, now,
                )
                changed = True
            if changed:
                db.execute(
                    "UPDATE class_sessions SET version = version + 1 WHERE id = ? AND classroom_id = ?",
                    (session_id, classroom_id),
                )
                version += 1
        result = {
            "mode": after, "read_only": after == "read_only", "on_projector": wanted_projector, "version": version,
        }
        if changed:
            publish_class(request, classroom_id, "chat.settings", session_id=session_id, **result)
            if held:
                publish_class(request, classroom_id, "chat.held", session_id=session_id, message_ids=held)
    return result
