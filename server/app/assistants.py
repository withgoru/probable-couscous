"""교수의 조교 관리(007 AC18, AC19, AC21, AC22, AC29): 등록·해제·로그인 끊기·입장 링크·대기 코드.

- 권한은 `assistant.manage`(소유 교수만, C8). 보관된 강좌는 읽기만 된다. 쓰기는 409다.
- 조교의 이메일은 `classroom_assistants.email_norm`에만 있다. 기록(events)에는 조교 번호만 남긴다(C7).
- 해제·로그인 끊기는 한 트랜잭션에서 `removed_at`/`revoked_at`과 활성 챌린지 대체, 기록까지 쓰고, **커밋한 뒤에** 수업 방과
  교수 관리 화면에 알린다(C13). 열려 있는 조교 연결을 실제로 닫는 일은 수업 WebSocket이 한다(T021).
- 대기 코드는 조교가 '교수님께 알리기'를 누른 것만 보인다. 코드는 저장하지 않고 열람할 때 계산하며, 보일 때마다 같은 트랜잭션에서
  `assistant_code_viewed`를 기록한다. 기록하지 못하면 코드를 보여 주지 않는다(C6, C12).
"""

import secrets
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import assistant_challenges, events
from app.authz import Action, Granted, actor_ref, guard
from app.classrooms import TOKEN_ATTEMPTS, load_classroom
from app.db import get_db, transaction
from app.realtime import publish_admin, publish_class
from app.roster import is_valid_email, normalize_email

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard(Action.ASSISTANT_MANAGE, load_classroom))]

NAME_MAX = 50
DUPLICATE = "이미 등록된 조교 이메일입니다."
FULL = "조교는 강좌당 최대 5명까지 등록할 수 있습니다."
ARCHIVED = "보관된 강좌에서는 조교를 바꿀 수 없습니다. 강좌를 다시 연 뒤 시도해 주세요."
NOT_FOUND = "조교를 찾을 수 없습니다."
NOT_SIGNED_IN = "이 조교는 로그인 중이 아닙니다."


def _problem(status: int, field: str | None, message: str) -> HTTPException:
    # detail은 `{field, message}`라서 화면이 그 입력 칸 옆에 보여 준다(명단과 같은 모양)
    return HTTPException(status_code=status, detail={"field": field, "message": message})


def _require_active(db: sqlite3.Connection, classroom_id: int) -> None:
    """쓰기 트랜잭션 안에서 보관 여부를 다시 본다. 보관과 엇갈려도 보관된 강좌는 바뀌지 않는다."""
    status = db.execute("SELECT status FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()["status"]
    if status != "active":
        raise HTTPException(status_code=409, detail=ARCHIVED)


def _live_assistant(db: sqlite3.Connection, classroom_id: int, assistant_id: int) -> sqlite3.Row:
    """이 강좌의 해제하지 않은 조교. 없거나, 해제했거나, 다른 강좌의 조교면 404다(C5)."""
    row = db.execute(
        "SELECT id FROM classroom_assistants WHERE id = ? AND classroom_id = ? AND removed_at IS NULL",
        (assistant_id, classroom_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return row


# --- 목록과 등록 -----------------------------------------------------------------------------------------------


@router.get("/api/classrooms/{classroom_id}/assistants")
def list_assistants(granted: ManageGuard, db: Db, request: Request):
    now = request.app.state.clock.now().isoformat()
    rows = db.execute(
        "SELECT a.id, a.name, a.email_norm, a.created_at, EXISTS ("
        "  SELECT 1 FROM assistant_logins l WHERE l.assistant_id = a.id AND l.classroom_id = a.classroom_id "
        "  AND l.revoked_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ?)) AS signed_in "
        "FROM classroom_assistants a WHERE a.classroom_id = ? AND a.removed_at IS NULL ORDER BY a.id",
        (now, granted.resource.id),
    ).fetchall()
    items = [
        {"id": r["id"], "name": r["name"], "email": r["email_norm"], "signed_in": bool(r["signed_in"]), "created_at": r["created_at"]}
        for r in rows
    ]
    return JSONResponse({"items": items}, headers={"Cache-Control": "no-store"})


class NewAssistant(BaseModel):
    name: object = None
    email: object = None


def _clean_name(value: object) -> str:
    name = value.strip() if isinstance(value, str) else ""
    if not name:
        raise _problem(422, "name", "조교 이름을 입력해 주세요.")
    if len(name) > NAME_MAX:
        raise _problem(422, "name", f"조교 이름은 {NAME_MAX}자 이하로 입력해 주세요.")
    return name


def _clean_email(value: object) -> str:
    raw = value.strip() if isinstance(value, str) else ""
    if not raw:
        raise _problem(422, "email", "이메일을 입력해 주세요.")
    if not is_valid_email(raw):
        raise _problem(422, "email", "이메일 형식을 확인해 주세요.")
    return normalize_email(raw)


@router.post("/api/classrooms/{classroom_id}/assistants", status_code=201)
def add_assistant(body: NewAssistant, granted: ManageGuard, db: Db, request: Request):
    name, email = _clean_name(body.name), _clean_email(body.email)
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        _require_active(db, classroom_id)
        # 같은 쓰기 잠금 안에서 센다. 중복이 상한보다 구체적이라 먼저 알린다
        if db.execute(
            "SELECT 1 FROM classroom_assistants WHERE classroom_id = ? AND email_norm = ? AND removed_at IS NULL",
            (classroom_id, email),
        ).fetchone():
            raise _problem(409, "email", DUPLICATE)
        live = db.execute(
            "SELECT COUNT(*) FROM classroom_assistants WHERE classroom_id = ? AND removed_at IS NULL", (classroom_id,)
        ).fetchone()[0]
        if live >= 5:
            raise _problem(409, None, FULL)
        try:
            assistant_id = db.execute(
                "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at) VALUES (?, ?, ?, ?)",
                (classroom_id, name, email, now.isoformat()),
            ).lastrowid
        except sqlite3.IntegrityError as err:  # 위 검사를 비껴간 경우도 DB가 한 번 더 막는다. 아는 두 경우만 바꾸고 나머지는 그대로 올린다
            reason = str(err)
            if "최대 5명" in reason:
                raise _problem(409, None, FULL) from err
            if "덮어쓸 수 없습니다" in reason or "UNIQUE" in reason:
                raise _problem(409, "email", DUPLICATE) from err
            raise
        events.record_event(
            db, classroom_id, "assistant_added", *actor_ref(granted.actor), None, {"assistant_id": assistant_id}, now
        )
    return JSONResponse(
        {"id": assistant_id, "name": name, "email": email, "signed_in": False, "created_at": now.isoformat()}, status_code=201
    )


# --- 해제와 로그인 끊기 ------------------------------------------------------------------------------------------


def _announce(request: Request, classroom_id: int, assistant_id: int, reason: str, gone_codes: list[int]) -> None:
    """저장이 끝난 뒤에 알린다: 수업 방(그 조교의 연결을 닫도록)과 교수 관리 화면(사라진 대기 코드)."""
    for challenge_id in gone_codes:
        publish_admin(request, classroom_id, "assistant_pending.updated", id=challenge_id)
    publish_class(request, classroom_id, "assistant_revoked", assistant_id=assistant_id, reason=reason)


@router.delete("/api/classrooms/{classroom_id}/assistants/{assistant_id}")
def remove_assistant(assistant_id: int, granted: ManageGuard, db: Db, request: Request):
    """해제(AC22). 조교 권한과 모든 기기 세션이 바로 끝나고, 받아 둔 코드는 쓸 수 없다. 해제한 이메일은 다시 등록할 수 있다."""
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        _require_active(db, classroom_id)
        _live_assistant(db, classroom_id, assistant_id)
        gone = assistant_challenges.notified_active_ids(db, classroom_id, assistant_id)
        db.execute("UPDATE classroom_assistants SET removed_at = ? WHERE id = ?", (now.isoformat(), assistant_id))
        db.execute(
            "UPDATE assistant_logins SET revoked_at = ? WHERE assistant_id = ? AND revoked_at IS NULL",
            (now.isoformat(), assistant_id),
        )
        assistant_challenges.supersede_active(db, classroom_id, assistant_id)
        events.record_event(
            db, classroom_id, "assistant_removed", *actor_ref(granted.actor), None, {"assistant_id": assistant_id}, now
        )
    _announce(request, classroom_id, assistant_id, "assistant_removed", gone)
    return {"id": assistant_id, "removed": True}


@router.post("/api/classrooms/{classroom_id}/assistants/{assistant_id}/logout")
def sign_out_assistant(assistant_id: int, granted: ManageGuard, db: Db, request: Request):
    """로그인 끊기(AC22). 이 조교의 모든 기기가 로그아웃된다. 조교로 등록된 채이고, 다시 입장하려면 이메일 인증이 필요하다."""
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        _require_active(db, classroom_id)
        _live_assistant(db, classroom_id, assistant_id)
        live = db.execute(
            "SELECT 1 FROM assistant_logins WHERE assistant_id = ? AND revoked_at IS NULL "
            "AND (expires_at IS NULL OR expires_at > ?) LIMIT 1",
            (assistant_id, now.isoformat()),
        ).fetchone()
        if live is None:
            raise HTTPException(status_code=409, detail=NOT_SIGNED_IN)
        gone = assistant_challenges.notified_active_ids(db, classroom_id, assistant_id)
        db.execute(
            "UPDATE assistant_logins SET revoked_at = ? WHERE assistant_id = ? AND revoked_at IS NULL",
            (now.isoformat(), assistant_id),
        )
        assistant_challenges.supersede_active(db, classroom_id, assistant_id)
        events.record_event(
            db, classroom_id, "assistant_logout", *actor_ref(granted.actor), None, {"assistant_id": assistant_id}, now
        )
    _announce(request, classroom_id, assistant_id, "assistant_signed_out", gone)
    return {"id": assistant_id, "revoked": True}


# --- 입장 링크 (AC19) ------------------------------------------------------------------------------------------


def _link(request: Request, token: str | None) -> JSONResponse:
    base = request.app.state.settings.base_url.rstrip("/")
    body = {"token": token, "url": None if token is None else f"{base}/assistant/join/{token}"}
    return JSONResponse(body, headers={"Cache-Control": "no-store"})  # 링크가 중간 저장소에 남지 않게 한다


@router.get("/api/classrooms/{classroom_id}/assistants/invite")
def get_assistant_invite(granted: ManageGuard, db: Db, request: Request):
    row = db.execute("SELECT assistant_invite_token FROM classrooms WHERE id = ?", (granted.resource.id,)).fetchone()
    return _link(request, row["assistant_invite_token"])


@router.post("/api/classrooms/{classroom_id}/assistants/invite/regenerate")
def regenerate_assistant_invite(granted: ManageGuard, db: Db, request: Request):
    """새 토큰으로 바꾼다. 이전 링크는 바로 쓸 수 없게 된다. 학생 초대 링크와 열이 달라 서로 영향이 없다. 토큰이 겹치면 다시 시도한다."""
    for _ in range(TOKEN_ATTEMPTS):
        token = secrets.token_urlsafe(16)
        try:
            with transaction(db):
                _require_active(db, granted.resource.id)
                db.execute("UPDATE classrooms SET assistant_invite_token = ? WHERE id = ?", (token, granted.resource.id))
        except sqlite3.IntegrityError as err:
            if "assistant_invite_token" not in str(err):
                raise
            continue
        return _link(request, token)
    raise HTTPException(status_code=503, detail="링크를 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.")


# --- 대기 중인 인증 코드 (AC21, C12) -------------------------------------------------------------------------------


@router.get("/api/classrooms/{classroom_id}/assistants/pending-codes")
def list_pending_codes(granted: ManageGuard, db: Db, request: Request):
    now = request.app.state.clock.now()
    secret = request.app.state.settings.server_secret
    classroom_id = granted.resource.id
    items = []
    with transaction(db):  # 코드를 보이는 것과 기록이 함께 저장된다. 기록하지 못하면 코드를 보이지 않는다
        for r in assistant_challenges.pending_rows(db, classroom_id):
            status = assistant_challenges.pending_status(r, now)
            item = {
                "id": r["id"],
                "assistant_id": r["assistant_id"],
                "name": r["name"],
                "notified_at": r["professor_notified_at"],
                "status": status,
            }
            if status == "waiting":
                item["code"] = assistant_challenges.code_for(db, secret, r["id"])
                item["expires_at"] = r["expires_at"]  # 화면이 시간이 지나면 스스로 '만료됨'으로 바꾼다
                events.record_event(
                    db, classroom_id, "assistant_code_viewed", *actor_ref(granted.actor), None,
                    {"assistant_id": r["assistant_id"]}, now,
                )
            elif status == "used":
                item["used_at"] = r["used_at"]
            items.append(item)
    return JSONResponse({"items": items}, headers={"Cache-Control": "no-store"})
