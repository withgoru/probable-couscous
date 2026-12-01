"""004 채팅의 HTTP 라우트.

- 라우트는 `class_access.guard_class(...)`로 건다. `authz.guard`는 학생을 알아보지 못해 학생이 모두 익명(401)이 된다
  (T002 노트). 교수 전용 라우트도 이쪽을 써서 학생에게 AC30 문구(403)가 나가게 한다.
- 변경 요청의 `Origin` 검사는 앱 전체(`main.check_origin`)가 한다.
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app import events
from app.authz import Action, Granted
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db, transaction

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_MANAGE, load_classroom))]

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
