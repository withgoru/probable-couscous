"""교수의 '대기 중인 인증' 목록(AC45, AC47, AC48).

학생이 '교수님께 알리기'를 누른 코드만 목록에 오르고, 그 코드는 이때 서버 비밀값으로 다시 계산해 보여 준다(저장하지 않는다).
코드를 보여 줄 때마다 `code_revealed`를 같은 트랜잭션에서 기록한다. 기록하지 못하면 코드를 보여 주지 않는다(C6).
목록은 학번·이름·시각·상태·코드(와 그 만료 시각)만 준다. 이메일과 닉네임, 멤버십과의 연결은 싣지 않는다(C9).
"""

import sqlite3
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app import assistant_challenges, events
from app.authz import Action, Granted, guard
from app.challenges import code_for
from app.classrooms import load_classroom
from app.db import get_db, transaction

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(get_db)]
ViewGuard = Annotated[Granted, Depends(guard(Action.PENDINGAUTH_VIEW, load_classroom))]

_ROWS_SQL = """
SELECT c.id, c.status, c.expires_at, c.used_at, c.professor_notified_at,
       r.id AS roster_id, r.student_no, r.name
  FROM login_challenges c
  JOIN roster_entries r
    ON r.classroom_id = c.classroom_id AND r.email_norm = c.email_norm AND r.removed_at IS NULL
 WHERE c.classroom_id = ? AND c.professor_notified_at IS NOT NULL AND c.status != 'superseded'
 ORDER BY c.professor_notified_at DESC, c.id DESC
"""


def _status(row: sqlite3.Row, now: datetime) -> str:
    if row["status"] == "used":
        return "used"
    if row["status"] == "expired" or now >= datetime.fromisoformat(row["expires_at"]):
        return "expired"  # 시간이 지났거나 틀린 횟수를 다 썼다
    return "waiting"


@router.get("/api/classrooms/{classroom_id}/pending-auth")
def list_pending(granted: ViewGuard, db: Db, request: Request):
    now = request.app.state.clock.now()
    secret = request.app.state.settings.server_secret
    classroom_id = granted.resource.id
    rows = db.execute(_ROWS_SQL, (classroom_id,)).fetchall()
    items = []
    with transaction(db):
        for r in rows:
            status = _status(r, now)
            item = {
                "id": r["id"],
                "student_no": r["student_no"],
                "name": r["name"],
                "notified_at": r["professor_notified_at"],
                "status": status,
            }
            if status == "waiting":
                item["code"] = code_for(db, secret, r["id"])
                item["expires_at"] = r["expires_at"]  # 화면이 시간이 지나면 스스로 '만료됨'으로 바꾼다
                events.record_event(
                    db, classroom_id, "code_revealed", "professor", granted.actor.github_id, r["roster_id"],
                    {"challenge_id": r["id"]}, now,
                )
            elif status == "used":
                item["used_at"] = r["used_at"]
            items.append(item)
    return JSONResponse({"items": items}, headers={"Cache-Control": "no-store"})


@router.get("/api/classrooms/{classroom_id}/waiting")
def waiting(granted: ViewGuard, db: Db, request: Request):
    """수강생 탭 이름 옆에 보일 대기 건수(009 AC12). 개수만 주고 코드·이메일·이름을 싣지 않는다.

    `pending-auth` 목록은 코드를 보일 때마다 `code_revealed`를, 조교 `pending-codes` 목록은 `assistant_code_viewed`를 기록하므로(C6, C9) 건수에는 쓸 수 없다.
    이 API는 코드를 계산하지 않고 기록도 남기지 않는다. 대기 중인 인증은 목록과 같은 규칙(`_status`)으로 센다.
    """
    now = request.app.state.clock.now()
    classroom_id = granted.resource.id
    pending_auth = sum(1 for r in db.execute(_ROWS_SQL, (classroom_id,)) if _status(r, now) == "waiting")
    join_requests = db.execute(
        "SELECT COUNT(*) FROM join_requests WHERE classroom_id = ? AND status = 'pending'", (classroom_id,)
    ).fetchone()[0]
    # 조교가 '교수님께 알리기'를 누른 쓸 수 있는 코드(007 AC21). 계산하지 않고 기록도 남기지 않는다(열람은 pending-codes)
    assistant_codes = sum(
        1 for r in assistant_challenges.pending_rows(db, classroom_id) if assistant_challenges.pending_status(r, now) == "waiting"
    )
    return JSONResponse(
        {"join_requests": join_requests, "pending_auth": pending_auth, "assistant_codes": assistant_codes},
        headers={"Cache-Control": "no-store"},
    )
