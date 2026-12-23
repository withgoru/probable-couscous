"""조교가 입장 링크로 들어오는 단계: 링크 열기, 이메일 확인, 코드 확인, 다시 받기, 교수님께 알리기, 내 상태(007 AC20, AC21, AC23).

`join.py`(학생)와 같은 단계를 조교용으로 둔다. 다른 점은 아래뿐이다.

- 열쇠는 `classrooms.assistant_invite_token`이고 학생 초대 토큰과 열도 색인도 따로라 서로 풀리지 않는다. 틀린 토큰, 폐기된 토큰,
  삭제된 강좌의 토큰은 같은 404다. 보관된 강좌는 `assistant.enter`를 `authz.decide`로 판단해 막는다(C8).
- 챌린지는 `assistant_challenges`(조교 번호가 열쇠), 메일은 `kind='assistant_code'`, 로그인은 `assistant_logins`다. 같은 이메일의 학생
  챌린지·세션과 서로 영향이 없다(AC23). 이 모듈은 학생 계정·멤버십·닉네임·출석 대상을 만들지 않는다.
- 등록되지 않았거나 해제된 이메일은 422이고 메일을 보내지 않는다(AC20).
- 챌린지와 메일 요청은 한 쓰기 트랜잭션에서 저장하고(C13), 코드 확인과 로그인 만들기도 한 트랜잭션이다.
- 로그인 쿠키는 강좌별 `authz.assistant_cookie(강좌)`다(HttpOnly, SameSite=Lax). 이 쿠키만으로는 조교가 되지 않고 요청이 조교로
  밝혀야 한다(`authz.resolve_actor`).
"""

import secrets
import sqlite3
from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import assistant_challenges, authz
from app.auth import hash_token
from app.authz import Action, ClassroomRef, Granted, classroom_ref, guard
from app.challenges import (
    DEVICE_COOKIE,
    RESEND_INTERVAL,
    Outcome,
    ResendTooSoon,
    ensure_device,
    find_device,
)
from app.db import get_db, transaction
from app.join import DEVICE_MAX_AGE, NOTIFIED, NOTIFY_FAILURES, REVOKED, mask_email
from app.mail import enqueue_assistant_code_mail
from app.realtime import publish_admin
from app.roster import is_valid_email, normalize_email

router = APIRouter()
Db = Annotated[sqlite3.Connection, Depends(get_db)]

NOT_REGISTERED = "이 강좌의 조교로 등록되지 않은 이메일입니다."
LOGIN_MAX_AGE = 60 * 60 * 24 * 365  # 쿠키 수명 1년(서버의 로그인 상태는 강좌가 보관될 때까지)
SESSION_LIMIT = timedelta(hours=24)  # 로그인 유지를 끈 로그인의 안전 상한


def load_by_assistant_token(token: str, db: Db) -> ClassroomRef:
    """조교 입장 토큰으로 강좌를 찾는다. 없거나, 폐기됐거나, 삭제된 강좌의 토큰은 구별하지 않고 같은 404다."""
    row = db.execute(
        "SELECT id, owner_github_id, status, deleted_at FROM classrooms WHERE assistant_invite_token = ? AND deleted_at IS NULL",
        (token,),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=REVOKED)
    return classroom_ref(row)


EnterGuard = Annotated[Granted, Depends(guard(Action.ASSISTANT_ENTER, load_by_assistant_token))]


def _problem(status: int, field: str | None, message: str, **extra: object) -> HTTPException:
    return HTTPException(status_code=status, detail={"field": field, "message": message, **extra})


def _secure(request: Request) -> bool:
    return request.app.state.settings.base_url.lower().startswith("https://")


def _device(request: Request, db: sqlite3.Connection):
    return ensure_device(db, request.cookies.get(DEVICE_COOKIE), request.app.state.clock.now())


def _set_device_cookie(request: Request, response: JSONResponse, token: str) -> None:
    # 학생과 같은 `device` 쿠키를 쓴다. 기기는 권한이 아니라 코드를 요청한 기기를 알아보는 표시다
    response.set_cookie(
        DEVICE_COOKIE, token, max_age=DEVICE_MAX_AGE, httponly=True, secure=_secure(request), samesite="lax", path="/"
    )


class EmailBody(BaseModel):
    email: object = None


def _clean_email(value: object) -> str:
    raw = value.strip() if isinstance(value, str) else ""
    if not raw:
        raise _problem(422, "email", "이메일을 입력해 주세요.")
    if not is_valid_email(raw):
        raise _problem(422, "email", "이메일 형식을 확인해 주세요.")
    return normalize_email(raw)


def _find_assistant(db: sqlite3.Connection, classroom_id: int, email_norm: str) -> sqlite3.Row | None:
    """이 강좌에 등록된 해제하지 않은 조교. 해제한 조교와 다른 강좌의 조교는 찾지 않는다."""
    return db.execute(
        "SELECT id, email_norm FROM classroom_assistants WHERE classroom_id = ? AND email_norm = ? AND removed_at IS NULL",
        (classroom_id, email_norm),
    ).fetchone()


# --- 링크 열기 ---------------------------------------------------------------------------------------------------


@router.get("/api/assistant/{token}")
def open_link(granted: EnterGuard, request: Request, db: Db):
    """입장 링크를 연다. 강좌 이름만 알려 주고, 이 기기에 기기 쿠키를 심는다(없을 때만). 로그인 상태는 만들지 않는다."""
    row = db.execute("SELECT name FROM classrooms WHERE id = ?", (granted.resource.id,)).fetchone()
    response = JSONResponse({"name": row["name"]}, headers={"Cache-Control": "no-store"})
    device = _device(request, db)
    if device.is_new:
        _set_device_cookie(request, response, device.token)
    return response


# --- 이메일 확인과 다시 받기 --------------------------------------------------------------------------------------


def _request_code(request: Request, db: sqlite3.Connection, classroom_id: int, email: str):
    """등록된 조교면 코드 메일을 요청하고, 아니면 422로 알린다(메일은 보내지 않는다). 첫 요청과 다시 받기가 같다."""
    if _find_assistant(db, classroom_id, email) is None:
        raise _problem(422, "email", NOT_REGISTERED)
    device = _device(request, db)  # 등록된 이메일일 때만 기기 행을 만든다
    now = request.app.state.clock.now()
    try:
        with transaction(db):
            assistant = _find_assistant(db, classroom_id, email)  # 같은 쓰기 잠금 안에서 다시 본다(해제와 엇갈림)
            if assistant is None:
                raise _problem(422, "email", NOT_REGISTERED)
            superseded = assistant_challenges.notified_active_ids(db, classroom_id, assistant["id"])
            challenge_id = assistant_challenges.issue_challenge_unlocked(
                db, request.app.state.settings.server_secret, classroom_id, assistant["id"], device.device_id, now
            )
            enqueue_assistant_code_mail(db, classroom_id, challenge_id, assistant["email_norm"], now)
    except ResendTooSoon as err:
        raise _problem(429, None, str(err), wait_seconds=err.seconds, maskedEmail=mask_email(email)) from err
    for old_id in superseded:  # 저장이 끝난 뒤에 알린다
        publish_admin(request, classroom_id, "assistant_pending.updated", id=old_id)
    response = JSONResponse(
        {"next": "code", "wait_seconds": int(RESEND_INTERVAL.total_seconds()), "maskedEmail": mask_email(email)}
    )
    if device.is_new:
        _set_device_cookie(request, response, device.token)
    return response


@router.post("/api/assistant/{token}/email")
def check_email(body: EmailBody, granted: EnterGuard, request: Request, db: Db):
    return _request_code(request, db, granted.resource.id, _clean_email(body.email))


@router.post("/api/assistant/{token}/resend")
def resend_code(body: EmailBody, granted: EnterGuard, request: Request, db: Db):
    """코드 다시 받기. 직전 요청 60초 뒤부터 새 코드를 보내고 이전 코드는 쓸 수 없게 한다."""
    return _request_code(request, db, granted.resource.id, _clean_email(body.email))


# --- 교수님께 알리기 (AC21) -----------------------------------------------------------------------------------------


@router.post("/api/assistant/{token}/notify-professor")
def notify_professor_route(body: EmailBody, granted: EnterGuard, request: Request, db: Db):
    """메일이 오지 않을 때 교수가 코드를 알려 줄 수 있게 교수의 대기 코드 목록에 올린다. 번호만 알린다."""
    email = _clean_email(body.email)
    classroom_id = granted.resource.id
    assistant = _find_assistant(db, classroom_id, email)
    device_id = find_device(db, request.cookies.get(DEVICE_COOKIE))
    if assistant is None:  # 등록되지 않은 이메일은 알릴 코드가 없는 것과 같다
        outcome, challenge_id = "none", None
    else:
        outcome, challenge_id = assistant_challenges.notify_professor(
            db, classroom_id, assistant["id"], device_id, request.app.state.clock.now()
        )
    if outcome not in ("ok", "again"):
        raise _problem(422, None, NOTIFY_FAILURES[outcome])
    if outcome == "ok":  # 처음 알렸을 때만 알린다. 반복하면 화면이 다시 불러오고, 불러올 때마다 코드 열람이 기록된다
        publish_admin(request, classroom_id, "assistant_pending.created", id=challenge_id)
    return {"next": "notified", "message": NOTIFIED}


# --- 코드 확인 ----------------------------------------------------------------------------------------------------


class CodeBody(BaseModel):
    email: object = None
    code: object = None
    keep_login: object = True  # '이 기기에서 로그인 유지'는 처음부터 켜져 있다(AC20)


@router.post("/api/assistant/{token}/code")
def check_code(body: CodeBody, granted: EnterGuard, request: Request, db: Db):
    """코드를 확인한다. 맞으면 이 기기의 조교 로그인을 만들고 강좌별 쿠키를 심는다.

    코드 확인과 로그인 만들기는 한 트랜잭션이다. 중간에 실패하면 코드는 쓰이지 않은 채로 남는다.
    학생 계정·멤버십·닉네임은 만들지 않는다(AC23).
    """
    email = _clean_email(body.email)
    if not isinstance(body.code, str):
        raise _problem(422, "code", "코드는 6자리 숫자입니다. 메일의 코드를 확인해 주세요.", outcome="bad_format", remaining=None)
    keep_login = body.keep_login if isinstance(body.keep_login, bool) else True
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    device_id = find_device(db, request.cookies.get(DEVICE_COOKIE))  # 쿠키가 없으면 None: 다른 기기와 같은 응답이다
    with transaction(db):
        assistant = _find_assistant(db, classroom_id, email)
        if assistant is None:  # 코드를 받은 뒤 해제됐다
            raise _problem(422, "email", NOT_REGISTERED)
        result = assistant_challenges.verify_code_unlocked(
            db, request.app.state.settings.server_secret, classroom_id, assistant["id"], device_id, body.code, now
        )
        if result.outcome is not Outcome.OK:
            failure = _problem(422, "code", result.message, outcome=result.outcome.value, remaining=result.remaining)
        else:
            failure = None
            token = secrets.token_urlsafe(16)  # 128비트. DB에는 해시만 둔다
            db.execute(
                "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at, expires_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    classroom_id,
                    assistant["id"],
                    device_id,
                    hash_token(token),
                    1 if keep_login else 0,
                    now.isoformat(),
                    None if keep_login else (now + SESSION_LIMIT).isoformat(),
                ),
            )
    if failure is not None:
        raise failure  # 틀린 횟수 등의 기록은 위에서 이미 저장됐다
    if assistant_challenges.was_notified(db, result.challenge_id):  # 교수에게 알린 코드가 쓰였다
        publish_admin(request, classroom_id, "assistant_pending.updated", id=result.challenge_id)
    response = JSONResponse({"classroom_id": classroom_id})
    response.set_cookie(
        authz.assistant_cookie(classroom_id),
        token,
        max_age=LOGIN_MAX_AGE if keep_login else None,  # 끄면 브라우저를 닫을 때 사라지는 쿠키
        httponly=True,
        secure=_secure(request),
        samesite="lax",
        path="/",
    )
    return response


# --- 내 상태 ------------------------------------------------------------------------------------------------------


@router.get("/api/assistant/{token}/me")
def my_state(granted: EnterGuard, request: Request, db: Db):
    """이 기기가 이 강좌에 이미 조교로 들어와 있으면 entered, 아니면 login(이메일 인증 필요)."""
    classroom_id = granted.resource.id
    if authz.assistant_actor(request, db, classroom_id) is None:
        return {"state": "login"}
    return {"state": "entered", "classroom_id": classroom_id}
