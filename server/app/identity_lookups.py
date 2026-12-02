"""작성자 확인과 조회 기록(004 T011, C9).

- `POST /api/classrooms/{id}/identity-lookups {message_id, reason}` → 201 `{student_no, name, removed}`.
  한 트랜잭션에서: 글 확인 → 조회 기록 쓰기 → 명단의 학번·이름 읽기 → 커밋 → 응답. 커밋되지 않으면 결과가 없다.
- `GET /api/classrooms/{id}/identity-lookups` → 조회 기록(최근 것부터). 학번·이름은 싣지 않는다(AC28).
- 권한은 `identity.lookup` 하나(소유 교수만, 보관된 강좌도). 어떤 화면에도 알리지 않는다(AC29).
  WebSocket에는 이 요청이 없다(수업 화면·프로젝터로는 요청할 수 없다).
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Request
from pydantic import BaseModel

from app import identity
from app.authz import Action, Granted
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot, transaction

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
LookupGuard = Annotated[Granted, Depends(guard_class(Action.IDENTITY_LOOKUP, load_classroom))]

# 사유 목록(AC25). 화면은 이 값에 한국어 이름을 붙인다. 목록 밖이나 직접 쓴 사유는 받지 않는다
REASONS = ("threat", "harassment", "self_harm", "illegal", "cheating")
NO_REASON = "사유를 목록에서 골라 주세요."
NO_MESSAGE = "확인할 글을 골라 주세요."
MESSAGE_NOT_FOUND = "찾을 수 없는 글입니다."
EXCERPT = 40  # 조회 기록에 보일 내용 앞부분(코드 포인트)


class LookupRequest(BaseModel):
    # 형식 검사는 직접 해서 한국어 안내를 준다(사유부터, C9)
    message_id: object = None
    reason: object = None


@router.post("/api/classrooms/{classroom_id}/identity-lookups", status_code=201)
def look_up(granted: LookupGuard, db: Db, request: Request, body: Annotated[LookupRequest, Body(default_factory=LookupRequest)]):
    """작성자 한 명의 학번·이름. 사유부터 확인하고, 조회 기록을 쓴 트랜잭션이 커밋된 뒤에만 돌려준다(C9)."""
    reason = body.reason
    if not isinstance(reason, str) or reason not in REASONS:
        raise HTTPException(status_code=422, detail=NO_REASON)
    message_id = body.message_id
    if type(message_id) is not int:  # 참·거짓, 문자열, 소수는 받지 않는다
        raise HTTPException(status_code=422, detail=NO_MESSAGE)
    if not 0 < message_id < 2**63:  # SQLite 정수 범위 밖은 있을 수 없는 글이다
        raise HTTPException(status_code=404, detail=MESSAGE_NOT_FOUND)
    classroom_id = granted.resource.id
    with transaction(db):
        now = request.app.state.clock.now()
        row = db.execute(
            "SELECT session_id, author_kind, membership_id FROM chat_messages WHERE id = ? AND classroom_id = ?",
            (message_id, classroom_id),
        ).fetchone()
        # 이 강좌의 학생 글만. 교수 글이나 다른 강좌의 글은 있는지도 알리지 않는다
        if row is None or row["author_kind"] != "student":
            raise HTTPException(status_code=404, detail=MESSAGE_NOT_FOUND)
        # 기록이 먼저다. 이 기록이 같이 커밋되지 않으면 아래 결과도 나가지 않는다(C9)
        db.execute(
            "INSERT INTO identity_lookups(classroom_id, session_id, message_id, reason, github_id, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (classroom_id, row["session_id"], message_id, reason, granted.actor.github_id, now.isoformat()),
        )
        author = identity.author_of(db, classroom_id, row["membership_id"])
        if author is None:
            # 보관 6개월 뒤 명단을 정리한 강좌(글은 T012 정리 전까지 남는다). 작성자를 알 수 없으니 기록도 되돌린다
            raise HTTPException(status_code=404, detail=MESSAGE_NOT_FOUND)
    return {"student_no": author.student_no, "name": author.name, "removed": author.removed}


@router.get("/api/classrooms/{classroom_id}/identity-lookups")
def lookup_history(granted: LookupGuard, db: Db):
    """조회 기록. 최근 것부터. 시각·사유·대상 글(회차, 닉네임, 내용 앞부분)·조회자. 학번·이름은 없다(AC28)."""
    classroom_id = granted.resource.id
    with read_snapshot(db):
        rows = db.execute(
            "SELECT l.id, l.created_at, l.reason, l.session_id, s.title AS session_title, l.message_id, "
            "mb.nickname, m.body, p.login FROM identity_lookups l "
            "JOIN chat_messages m ON m.id = l.message_id AND m.classroom_id = l.classroom_id "
            "JOIN class_sessions s ON s.id = l.session_id AND s.classroom_id = l.classroom_id "
            "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id "
            "LEFT JOIN professors p ON p.github_id = l.github_id "
            "WHERE l.classroom_id = ? ORDER BY l.id DESC",
            (classroom_id,),
        ).fetchall()
    return {
        "lookups": [
            {
                "id": r["id"],
                "at": r["created_at"],
                "reason": r["reason"],
                "session_id": r["session_id"],
                "session_title": r["session_title"],
                "message_id": r["message_id"],
                "nickname": r["nickname"],
                "excerpt": _excerpt(r["body"]),
                "viewer": r["login"],
            }
            for r in rows
        ]
    }


def _excerpt(body: str) -> str:
    return body if len(body) <= EXCERPT else body[:EXCERPT] + "…"
