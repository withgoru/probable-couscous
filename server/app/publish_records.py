"""공개 기록 읽기(006 T018, AC24·AC25, C6·C7). `GET /api/classrooms/{id}/publish/records`.

연결 변경(`publish_links`)과 공개 시도·결과(`publish_attempts`·`publish_results`)를 시각순(최신이 위)으로 합쳐 보인다.
읽기만 한다. 지우거나 고치는 경로는 만들지 않는다(C6). 학생을 가리키는 열이 기록 표에 없고, 시도의 선택은 항목 종류와 번호만
다시 걸러서 내보낸다(C7). 복구 표식(`token`)과 올린 파일 목록(`files`)은 내보내지 않고 파일 수만 센다.
"""

from __future__ import annotations

import json
import sqlite3
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse

from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.db import get_db
from app.publish_connect import RATE_LIMITED, SHA
from app.publish_oauth import WEB_URL
from app.publish_run import FAILED

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]


def _numbers(value: object) -> list[int]:
    return sorted({v for v in value if type(v) is int}) if isinstance(value, list) else []


def _number(value: object) -> int | None:
    return value if type(value) is int else None


def clean_selection(raw: str) -> dict:
    """저장된 선택에서 항목 종류와 번호만 꺼낸다. 모양이 다르면 빈 선택이다(글이 새지 않게 값은 정수만 받는다)."""
    try:
        data = json.loads(raw)
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    return {
        "items": _numbers(data.get("items")),
        "pdf": _number(data.get("pdf")),
        "deck": _number(data.get("deck")),
        "quizzes": _numbers(data.get("quizzes")),
    }


def _file_count(raw: str) -> int:
    try:
        data = json.loads(raw)
    except ValueError:
        return 0
    return len(data) if isinstance(data, list) else 0


def _repo_url(web: str, name: str) -> str:
    return f"{web}/{quote(name, safe='/')}"


def _result(outcome: str | None, error: str | None) -> dict:
    if outcome is None:
        return {"state": "running", "error_code": None, "message": None}
    if outcome == "succeeded":
        return {"state": "succeeded", "error_code": None, "message": None}
    return {"state": "failed", "error_code": error, "message": RATE_LIMITED if error == "rate_limit" else FAILED}


def _base(kind: str, at: str, repo: str, web: str) -> dict:
    return {
        "kind": kind,
        "at": at,
        "session_id": None,
        "session_title": None,
        "repo": repo,
        "repo_url": _repo_url(web, repo),
        "previous_repo": None,
        "file_count": None,
        "selection": None,
        "commit_url": None,
        "result": {"state": "succeeded", "error_code": None, "message": None},
    }


def link_records(db: sqlite3.Connection, classroom_id: int, web: str) -> list[tuple]:
    """연결 변경 행. 저장소 바꾸기는 끊기(`reason=change`) 행과 바로 뒤 연결 행이 한 쌍이라 한 줄로 합친다."""
    rows = db.execute(
        "SELECT id, kind, repo_name, reason, created_at FROM publish_links WHERE classroom_id = ? ORDER BY id", (classroom_id,)
    ).fetchall()
    out: list[tuple] = []
    for i, row in enumerate(rows):
        after = rows[i + 1] if i + 1 < len(rows) else None
        before = rows[i - 1] if i else None
        if row["kind"] == "disconnect" and row["reason"] == "change":
            if after is not None and after["kind"] == "connect":
                rec = _base("change", row["created_at"], after["repo_name"], web)
                rec["previous_repo"] = row["repo_name"]
                out.append((row["created_at"], 0, row["id"], rec))
            else:  # 짝이 없으면(있을 수 없는 모양) 끊기로 보인다
                out.append((row["created_at"], 0, row["id"], _base("disconnect", row["created_at"], row["repo_name"], web)))
        elif row["kind"] == "connect" and before is not None and before["kind"] == "disconnect" and before["reason"] == "change":
            continue  # 위 바꾸기 줄에 들어갔다
        else:
            out.append((row["created_at"], 0, row["id"], _base(row["kind"], row["created_at"], row["repo_name"], web)))
    return out


def attempt_records(db: sqlite3.Connection, classroom_id: int, web: str) -> list[tuple]:
    rows = db.execute(
        "SELECT a.id, a.kind, a.session_id, a.selection, a.created_at, s.title, l.repo_name, "
        "r.outcome, r.commit_sha, r.files, r.error_kind "
        "FROM publish_attempts a "
        "JOIN class_sessions s ON s.id = a.session_id AND s.classroom_id = a.classroom_id "
        "JOIN publish_links l ON l.id = a.link_id AND l.classroom_id = a.classroom_id "
        "LEFT JOIN publish_results r ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE a.classroom_id = ? ORDER BY a.id",
        (classroom_id,),
    ).fetchall()
    out = []
    for row in rows:
        rec = _base(row["kind"], row["created_at"], row["repo_name"], web)
        sha = row["commit_sha"]
        rec.update(
            session_id=row["session_id"],
            session_title=row["title"],
            selection=clean_selection(row["selection"]),
            file_count=None if row["outcome"] is None else _file_count(row["files"]),
            commit_url=f"{rec['repo_url']}/commit/{sha}" if sha is not None and SHA.fullmatch(sha) else None,
            result=_result(row["outcome"], row["error_kind"]),
        )
        out.append((row["created_at"], 1, row["id"], rec))
    return out


@router.get("/api/classrooms/{classroom_id}/publish/records")
def publish_records(request: Request, granted: ReadGuard, db: Db):
    classroom_id = granted.resource.id
    oauth = request.app.state.publish_oauth
    web = WEB_URL if oauth is None else oauth.web_url
    merged = link_records(db, classroom_id, web) + attempt_records(db, classroom_id, web)
    merged.sort(key=lambda t: (t[0], t[1], t[2]), reverse=True)  # 같은 시각이면 시도가 연결 뒤에 일어난 것이다
    return JSONResponse({"records": [rec for *_, rec in merged]}, headers={"Cache-Control": "no-store"})
