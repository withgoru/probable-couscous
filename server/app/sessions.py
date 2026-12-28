"""회차 만들기·이름 바꾸기·삭제·목록(002 AC1~AC4).

모든 라우트는 `session.manage`로 권한 판단을 거친다(C8). 보관된 강좌도 교수는 회차를 관리한다(001 결정).
회차는 언제나 경로의 강좌 안에서만 찾는다. 다른 강좌의 회차 번호는 없는 것과 같다(C5).
시작·종료·이어서 하기는 T007, 슬라이드 묶음 올리기는 T005가 맡는다.
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel

from app import purge
from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.clock import Clock
from app.db import get_db, transaction
from app.deck_store import DeckStore
from app.events import record_event
from app.pdf_links import link_item, live_link, live_links
from app.quizzes import delete_unopened_session_quizzes

router = APIRouter()

TITLE_MAX = 40
TITLE_REQUIRED = "회차 이름을 입력해 주세요."
TITLE_TOO_LONG = f"회차 이름은 {TITLE_MAX}자 이하로 입력해 주세요."
NOT_FOUND = "찾을 수 없는 회차입니다."
STARTED_CANNOT_DELETE = "한 번이라도 시작한 회차는 삭제할 수 없습니다."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard(Action.SESSION_MANAGE, load_classroom))]


def _clock(request: Request) -> Clock:
    return request.app.state.clock


ClockDep = Annotated[Clock, Depends(_clock)]

_COLUMNS = "id, title, status, sort_order, first_started_at, created_at"
# 회차와 그 회차의 살아 있는 슬라이드 묶음(AC5: 업로드됨/비어 있음, 파일 이름, 시각, 슬라이드 수),
# 퀴즈 수. 연결한 PDF(009 AC19, 011)는 `pdf_links`가 한 번에 읽는다. 회차마다 따로 부르지 않는다
_LIST_SQL = """
SELECT s.id, s.title, s.status, s.sort_order, s.first_started_at, s.created_at,
       d.id AS deck_id, d.original_name, d.slide_count, d.size_bytes, d.uploaded_at, d.public,
       (SELECT COUNT(*) FROM quizzes q WHERE q.session_id = s.id AND q.classroom_id = s.classroom_id) AS quiz_count
  FROM class_sessions s
  LEFT JOIN decks d ON d.session_id = s.id AND d.classroom_id = s.classroom_id AND d.removed_at IS NULL
 WHERE s.classroom_id = ?
"""


class SessionTitle(BaseModel):
    # 형식 검사는 직접 해서 사람이 읽을 수 있는 한국어 안내를 준다
    title: object = None


def clean_title(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise HTTPException(status_code=422, detail=TITLE_REQUIRED)
    title = value.strip()
    if len(title) > TITLE_MAX:
        raise HTTPException(status_code=422, detail=TITLE_TOO_LONG)
    return title


def _store(request: Request) -> DeckStore:
    return request.app.state.deck_store


StoreDep = Annotated[DeckStore, Depends(_store)]


def deck_item(row: sqlite3.Row, deck_id: int, available: bool) -> dict:
    """회차의 슬라이드 묶음. `available`이 거짓이면 파일이 없어 열 수 없다(오류 동작 "슬라이드 묶음이 열리지 않음")."""
    return {
        "id": deck_id,
        "kind": "slidev",
        "original_name": row["original_name"],
        "slide_count": row["slide_count"],
        "size_bytes": row["size_bytes"],
        "uploaded_at": row["uploaded_at"],
        "available": available,
        "public": bool(row["public"]),  # 학생에게 공개(AC47). 새로 올린 묶음은 비공개
    }


def _item(row: sqlite3.Row, store: DeckStore, classroom_id: int, linked: sqlite3.Row | None) -> dict:
    deck = None
    if row["deck_id"] is not None:
        deck = deck_item(row, row["deck_id"], store.exists(classroom_id, row["deck_id"]))
    return {
        "id": row["id"],
        "title": row["title"],
        "status": row["status"],
        "sort_order": row["sort_order"],
        "created_at": row["created_at"],
        "can_delete": row["first_started_at"] is None,  # AC4: 한 번도 시작하지 않은 회차만
        "deck": deck,
        "pdf": None if linked is None else link_item(linked),
        "quiz_count": row["quiz_count"],
    }


def _listed(db: sqlite3.Connection, store: DeckStore, classroom_id: int, session_id: int) -> dict:
    row = db.execute(_LIST_SQL + " AND s.id = ?", (classroom_id, session_id)).fetchone()
    return _item(row, store, classroom_id, live_link(db, classroom_id, session_id))


def load_session(db: sqlite3.Connection, classroom_id: int, session_id: int) -> sqlite3.Row:
    """경로의 강좌에 속한 회차. 없거나 다른 강좌의 회차면 404."""
    row = db.execute(
        f"SELECT {_COLUMNS} FROM class_sessions WHERE id = ? AND classroom_id = ?", (session_id, classroom_id)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return row


def _record(db: sqlite3.Connection, granted: Granted, type: str, session_id: int, clock: Clock) -> None:
    # 회차 이름은 교수가 입력한 값이지만, 기록에는 번호만 남긴다(이름은 표에 있다)
    record_event(
        db, granted.resource.id, type, "professor", granted.actor.github_id, None, {"session_id": session_id}, clock.now()
    )


@router.get("/api/classrooms/{classroom_id}/sessions")
def list_sessions(granted: ManageGuard, db: Db, store: StoreDep):
    rows = db.execute(_LIST_SQL + " ORDER BY s.sort_order, s.id", (granted.resource.id,)).fetchall()
    links = {r["session_id"]: r for r in live_links(db, granted.resource.id)}
    return {"items": [_item(r, store, granted.resource.id, links.get(r["id"])) for r in rows]}


@router.post("/api/classrooms/{classroom_id}/sessions", status_code=201)
def create_session(body: SessionTitle, granted: ManageGuard, db: Db, clock: ClockDep, store: StoreDep):
    title = clean_title(body.title)
    classroom_id = granted.resource.id
    with transaction(db):
        (last,) = db.execute(
            "SELECT COALESCE(MAX(sort_order), 0) FROM class_sessions WHERE classroom_id = ?", (classroom_id,)
        ).fetchone()
        cursor = db.execute(
            "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, ?, ?, ?)",
            (classroom_id, title, last + 1, clock.now().isoformat()),
        )
        _record(db, granted, "session_created", cursor.lastrowid, clock)
    return _listed(db, store, classroom_id, cursor.lastrowid)


@router.patch("/api/classrooms/{classroom_id}/sessions/{session_id}")
def rename_session(
    session_id: int, body: SessionTitle, granted: ManageGuard, db: Db, clock: ClockDep, store: StoreDep
):
    title = clean_title(body.title)
    classroom_id = granted.resource.id
    with transaction(db):
        load_session(db, classroom_id, session_id)
        db.execute(
            "UPDATE class_sessions SET title = ? WHERE id = ? AND classroom_id = ?", (title, session_id, classroom_id)
        )
        _record(db, granted, "session_renamed", session_id, clock)
    return _listed(db, store, classroom_id, session_id)


@router.delete("/api/classrooms/{classroom_id}/sessions/{session_id}", status_code=204)
def delete_session(session_id: int, granted: ManageGuard, db: Db, clock: ClockDep, request: Request):
    """시작한 기록이 남지 않은 회차만 지운다. 그 회차의 슬라이드 묶음 기록과 파일, 퀴즈(005)도 함께 지운다(AC4).

    시작했다가 취소한 회차(AC55)도 여기에 들어온다. 그 회차에는 시작이 연 출석 창이 남아 있어 먼저 지운다.
    창은 코드 난수와 시각뿐이고 학생 기록이 아니다. 열고 닫은 사실은 `events`에 남는다(C6).
    """
    classroom_id = granted.resource.id
    with transaction(db):
        row = load_session(db, classroom_id, session_id)
        if row["first_started_at"] is not None:
            raise HTTPException(status_code=409, detail=STARTED_CANNOT_DELETE)
        deck_ids = [
            r["id"]
            for r in db.execute("SELECT id FROM decks WHERE session_id = ? AND classroom_id = ?", (session_id, classroom_id))
        ]
        db.execute("DELETE FROM decks WHERE session_id = ? AND classroom_id = ?", (session_id, classroom_id))
        link_ids = purge.delete_session_pdf_rows(db, classroom_id, session_id)  # 011: 연결과 회차 PDF만. 원본은 남는다
        delete_unopened_session_quizzes(db, classroom_id, session_id)  # 005: 퀴즈도 수업 준비물이라 함께 지운다
        purge.delete_cancelled_session_windows(db, classroom_id, session_id)  # 출석 창을 지우는 코드는 purge뿐이다(C6)
        db.execute("DELETE FROM class_sessions WHERE id = ? AND classroom_id = ?", (session_id, classroom_id))
        _record(db, granted, "session_deleted", session_id, clock)
    for deck_id in deck_ids:  # 기록을 지운 뒤 파일을 지운다
        request.app.state.deck_store.remove(classroom_id, deck_id)
    for link_id in link_ids:
        request.app.state.pdf_store.remove_slice(classroom_id, link_id)
    return Response(status_code=204)
