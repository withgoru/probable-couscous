"""012 소스 저장소 연결(T004, plan "인터페이스" HTTP, AC1·AC2·AC4).

GitHub 앱, 인증 콜백(`/api/publish/github/setup`), 서명 쿠키는 006의 것을 함께 쓴다. 연결 기록은 `slidev_source_links`에
추가만 하며(C6) 공개 저장소(`publish_links`)와 섞이지 않는다. 연결을 바꾸거나 끊어도 회차와 묶음은 그대로다.
"""

from __future__ import annotations

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from app import publish_connect as publish
from app.authz import Action, Granted, _deny, decide, guard
from app.classrooms import load_classroom
from app.config import PUBLISH_NOT_CONFIGURED
from app.db import transaction
from app.publish_github import GitHubClient, PublishError
from app.slidev_source_github import open_source

router = APIRouter()

ACTIONS_PERMISSION = "GitHub 앱에서 Actions 읽기 권한을 승인해 주세요."
UNREACHABLE = "소스 저장소에 접근할 수 없습니다. GitHub에서 앱 설치와 읽기 권한을 확인하고 다시 연결해 주세요."
RECENT_RUNS = 20

ReadGuard = Annotated[Granted, Depends(guard(Action.SLIDEV_SYNC_READ, load_classroom))]
RunGuard = Annotated[Granted, Depends(guard(Action.SLIDEV_SYNC_RUN, load_classroom))]
BASE = "/api/classrooms/{classroom_id}/slidev-source"


def _failure(err: PublishError) -> tuple[str, str]:
    """(연결 상태, 안내 문구)."""
    return {
        "actions_permission": ("permission", ACTIONS_PERMISSION),
        "no_access": ("unreachable", UNREACHABLE),
        "app_key": ("unknown", publish.APP_KEY),
        "rate_limit": ("unknown", publish.RATE_LIMITED),
    }.get(err.code, ("unknown", publish.UNKNOWN))


def _http_failure(err: PublishError) -> HTTPException:
    return HTTPException(status_code=502, detail=_failure(err)[1])


def current_source(db: sqlite3.Connection, classroom_id: int) -> sqlite3.Row | None:
    """지금 연결. 강좌의 마지막 기록이 `connect`일 때만 있다."""
    row = db.execute(
        "SELECT * FROM slidev_source_links WHERE classroom_id = ? ORDER BY id DESC LIMIT 1", (classroom_id,)
    ).fetchone()
    return row if row is not None and row["kind"] == "connect" else None


def _add(
    db: sqlite3.Connection, classroom_id: int, kind: str, installation: int, repo_id: int, name: str,
    reason: str | None, now: str,
) -> None:
    db.execute(
        "INSERT INTO slidev_source_links(classroom_id, kind, installation_id, repo_id, repo_name, reason, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (classroom_id, kind, installation, repo_id, name, reason, now),
    )


def _connection(github: GitHubClient | None, link: sqlite3.Row) -> dict:
    """상태는 볼 때마다 GitHub에서 읽고 저장하지 않는다."""
    name, status, message = link["repo_name"], "unknown", None
    if github is not None:
        try:
            name, status = open_source(github, link["installation_id"], link["repo_id"]).full_name, "connected"
        except PublishError as err:
            status, message = _failure(err)
    return {"repo": name, "status": status, "message": message}


@router.get(BASE)
def source_card(request: Request, granted: ReadGuard, db: publish.Db):
    github, oauth = request.app.state.publish_github, request.app.state.publish_oauth
    link = current_source(db, granted.resource.id)
    runs = db.execute(
        "SELECT id, commit_sha, status, added_count, updated_count, deferred_count, blocked_count, error_kind, "
        "created_at FROM slidev_sync_runs WHERE classroom_id = ? ORDER BY id DESC LIMIT ?",
        (granted.resource.id, RECENT_RUNS),
    ).fetchall()
    items: dict[int, list[dict]] = {r["id"]: [] for r in runs}
    if runs:
        marks = ", ".join("?" * len(items))
        for row in db.execute(
            "SELECT run_id, source_key, session_id, action, reason_kind FROM slidev_sync_items "
            f"WHERE classroom_id = ? AND run_id IN ({marks}) ORDER BY id",
            (granted.resource.id, *items),
        ):
            items[row["run_id"]].append(
                {"source_key": row["source_key"], "session_id": row["session_id"], "action": row["action"],
                 "reason": row["reason_kind"]}
            )
    return JSONResponse(
        {
            "configured": github is not None,
            "message": None if github is not None else PUBLISH_NOT_CONFIGURED,
            "connection": None if link is None else _connection(github, link),
            "settings_url": None if oauth is None else oauth.settings_url,
            "runs": [dict(r) | {"items": items[r["id"]]} for r in runs],
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get(BASE + "/github/install")
def install(request: Request, granted: RunGuard):
    return publish._to_github(
        request, granted.resource.id, granted.actor.github_id, installing=False, flow=publish.SOURCE
    )


@router.get(BASE + "/repos")
def repositories(request: Request, granted: RunGuard):
    github, oauth = publish._configured(request)
    allowed = publish._allowed(request, granted, publish.SOURCE)
    try:
        repos = [
            r for i in sorted(set(allowed.values())) for r in github.installation_repos(i) if allowed.get(r.id) == i
        ]
    except PublishError as err:
        raise _http_failure(err) from None
    return JSONResponse(
        {
            "repos": [{"id": r.id, "name": r.name, "visibility": publish._visibility(r.private)} for r in repos],
            "settings_url": oauth.settings_url,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post(BASE + "/link")
def connect_source(body: publish.LinkBody, request: Request, granted: RunGuard, db: publish.Db):
    github, _ = publish._configured(request)
    chosen = publish._allowed(request, granted, publish.SOURCE).get(body.repo_id)
    if chosen is None:
        raise HTTPException(status_code=422, detail=publish.NOT_LISTED)
    try:
        if all(r.id != body.repo_id for r in github.installation_repos(chosen)):
            raise HTTPException(status_code=422, detail=publish.NOT_LISTED)  # 그사이 설치에서 뺐다
        name = open_source(github, chosen, body.repo_id).full_name  # 읽기 권한이 있는지 여기서 드러난다
    except PublishError as err:
        raise _http_failure(err) from None

    classroom_id = granted.resource.id
    now = request.app.state.clock.now().isoformat()
    with transaction(db):
        decision = decide(granted.actor, Action.SLIDEV_SYNC_RUN, load_classroom(classroom_id, db))
        if not decision:
            raise _deny(decision)  # GitHub를 부르는 사이 보관됐다
        current = current_source(db, classroom_id)
        if current is not None and (current["installation_id"], current["repo_id"]) == (chosen, body.repo_id):
            return {"repo": name}
        if current is not None:
            _add(db, classroom_id, "disconnect", current["installation_id"], current["repo_id"],
                 current["repo_name"], "change", now)
        _add(db, classroom_id, "connect", chosen, body.repo_id, name, None, now)
    return {"repo": name}


@router.delete(BASE + "/link", status_code=204)
def disconnect_source(request: Request, granted: RunGuard, db: publish.Db):
    classroom_id = granted.resource.id
    now = request.app.state.clock.now().isoformat()
    with transaction(db):
        current = current_source(db, classroom_id)
        if current is not None:
            _add(db, classroom_id, "disconnect", current["installation_id"], current["repo_id"],
                 current["repo_name"], None, now)
    return Response(status_code=204)
