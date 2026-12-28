"""011 회차와 강좌 PDF의 연결(T010, AC6, AC7, AC20, AC21).

- `PUT .../sessions/{sid}/pdf`는 JSON `{pdf_id, first_page, last_page, as_slides, replace_deck}`이다. 쪽을 비우면 문서 전체다.
  `as_slides=true`는 수업 슬라이드다. Slidev 묶음이 있으면 `replace_deck=true`일 때만 그 묶음을 지우고 바꾼다(AC6).
  범위가 그대로이고 `as_slides`만 다르면 번호와 파일을 그대로 두고 바꾼다(비공개가 된다).
- 저장할 때 쪽 범위만 담은 회차 PDF를 만든다. 범위가 바뀌면 새 번호와 새 파일이다. 만들지 못하면 이전 연결이 그대로다.
- `GET`은 교수 미리 보기다. 회차 PDF만 주고 원본은 주지 않는다(C3). 학생에게 나가는 길은 없다.
- 기록(`session_pdf_linked`, `session_pdf_unlinked`)에는 번호만 넣는다.
"""

import contextlib
import logging
import os
import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import FileResponse
from pydantic import BaseModel

from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.clock import Clock
from app.db import get_db, transaction
from app.decks import live_deck, record_deck, reset_position
from app.events import record_event
from app.pdf_jobs import build_slice
from app.pdf_links import OUT_OF_RANGE, link_item, live_link
from app.pdf_slice import PdfError
from app.publish_pdf import FILE_MISSING, NO_PDF, SAVE_FAILED, PdfStore
from app.realtime import publish_class
from app.sessions import ManageGuard, load_session

log = logging.getLogger(__name__)
router = APIRouter()

PDF_NOT_FOUND = "찾을 수 없는 PDF입니다."
LIVE = "수업 중에는 PDF 연결을 바꿀 수 없습니다. 수업을 종료한 뒤 다시 시도해 주세요."
REPLACE_DECK = "이 회차의 슬라이드 묶음이 해제됩니다. 바꾸려면 확인해 주세요."
NOT_A_BOOL = "참 또는 거짓으로 보내 주세요."
UNREADABLE = "이 PDF는 읽을 수 없습니다. 다시 올려 주세요."
PENDING = "PDF를 준비하고 있습니다. 잠시 뒤 다시 시도해 주세요."
RANGE_AGAIN = "PDF가 바뀌어 쪽 범위가 문서를 넘습니다. 범위를 다시 지정해 주세요."
PICK_PDF = "PDF를 골라 주세요."
CHANGED = "PDF 연결이 그사이 바뀌었습니다. 다시 저장해 주세요."
NOT_A_NUMBER = "쪽 번호는 1 이상의 정수로 입력해 주세요."
FIRST_AFTER_LAST = "시작 쪽이 끝 쪽보다 클 수 없습니다."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]


def _store(request: Request) -> PdfStore:
    return request.app.state.pdf_store


StoreDep = Annotated[PdfStore, Depends(_store)]


def _clock(request: Request) -> Clock:
    return request.app.state.clock


ClockDep = Annotated[Clock, Depends(_clock)]


class LinkBody(BaseModel):
    # 형식 검사는 직접 해서 어느 칸이 틀렸는지 한국어로 알린다
    pdf_id: object = None
    first_page: object = None
    last_page: object = None
    as_slides: object = False
    replace_deck: object = False


def _field(field: str, message: str) -> HTTPException:
    return HTTPException(status_code=422, detail={"field": field, "message": message})


def _page_range(body: LinkBody, pages: int) -> tuple[int, int]:
    first = 1 if body.first_page is None else body.first_page
    last = pages if body.last_page is None else body.last_page
    if type(first) is not int or first < 1:
        raise _field("first_page", NOT_A_NUMBER)
    if type(last) is not int or last < 1:
        raise _field("last_page", NOT_A_NUMBER)
    if last > pages:
        raise _field("last_page", f"끝 쪽은 전체 {pages}쪽을 넘을 수 없습니다.")
    if first > last:
        raise _field("first_page", FIRST_AFTER_LAST)
    return first, last


def _source(db: sqlite3.Connection, classroom_id: int, pdf_id: object) -> sqlite3.Row:
    if type(pdf_id) is not int:
        raise _field("pdf_id", PICK_PDF)
    row = None
    if 0 < pdf_id < 2**63:
        row = db.execute(
            "SELECT * FROM course_pdfs WHERE id = ? AND classroom_id = ? AND removed_at IS NULL",
            (pdf_id, classroom_id),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=PDF_NOT_FOUND)
    if row["backfill_status"] == "unreadable":
        raise _field("pdf_id", UNREADABLE)
    if row["page_count"] is None:
        raise HTTPException(status_code=409, detail=PENDING)
    return row


def _check_not_live(db: sqlite3.Connection, classroom_id: int, session_id: int) -> sqlite3.Row:
    session = load_session(db, classroom_id, session_id)
    if session["status"] == "live":
        raise HTTPException(status_code=409, detail=LIVE)
    return session


def _record(db: sqlite3.Connection, granted: Granted, kind: str, payload: dict, clock: Clock) -> None:
    record_event(db, granted.resource.id, kind, "professor", granted.actor.github_id, None, payload, clock.now())


def _tell(request: Request, db: sqlite3.Connection, classroom_id: int, session_id: int) -> None:
    row = db.execute(
        "SELECT status, version FROM class_sessions WHERE id = ? AND classroom_id = ?", (session_id, classroom_id)
    ).fetchone()
    publish_class(
        request, classroom_id, "session.updated", session_id=session_id, status=row["status"], version=row["version"]
    )


def _deck_to_replace(db: sqlite3.Connection, classroom_id: int, session_id: int, body: LinkBody) -> sqlite3.Row | None:
    """수업 슬라이드로 고를 때 해제할 Slidev 묶음. 확인(`replace_deck`)이 없으면 409."""
    if not body.as_slides:
        return None
    deck = live_deck(db, classroom_id, session_id)
    if deck is not None and not body.replace_deck:
        raise HTTPException(status_code=409, detail={"field": "replace_deck", "message": REPLACE_DECK})
    return deck


def _remove_deck(db: sqlite3.Connection, granted: Granted, session_id: int, deck: sqlite3.Row | None, clock: Clock) -> None:
    if deck is not None:
        db.execute("UPDATE decks SET removed_at = ? WHERE id = ?", (clock.now().isoformat(), deck["id"]))
        record_deck(db, granted, "deck_removed", session_id, deck["id"], clock)


def _same(link: sqlite3.Row | None, pdf_id: int, first: int, last: int) -> bool:
    """고른 쪽이 지금 연결과 같은가. 같으면 번호를 바꾸지 않아 지난 공개 선택이 이어진다."""
    return (
        link is not None
        and link["course_pdf_id"] == pdf_id
        and (link["first_page"], link["last_page"] or link["page_count"]) == (first, last)
        and link["backfill_status"] == "ready"
    )


@router.put("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf")
def link_pdf(
    session_id: int,
    body: LinkBody,
    request: Request,
    granted: ManageGuard,
    db: Db,
    clock: ClockDep,
    store: StoreDep,
):
    classroom_id = granted.resource.id
    _check_not_live(db, classroom_id, session_id)
    for name in ("as_slides", "replace_deck"):
        if type(getattr(body, name)) is not bool:
            raise _field(name, NOT_A_BOOL)
    source = _source(db, classroom_id, body.pdf_id)
    first, last = _page_range(body, source["page_count"])
    _deck_to_replace(db, classroom_id, session_id, body)  # 파일을 만들기 전에 확인한다
    current = live_link(db, classroom_id, session_id)
    if _same(current, source["id"], first, last) and store.slice_path(classroom_id, current["id"]).is_file():
        if bool(current["as_slides"]) == body.as_slides:
            return {"pdf": link_item(current)}
        with transaction(db):
            _check_not_live(db, classroom_id, session_id)
            current = live_link(db, classroom_id, session_id)
            if not _same(current, source["id"], first, last):
                raise HTTPException(status_code=409, detail=CHANGED)
            deck = None
            if bool(current["as_slides"]) != body.as_slides:  # 먼저 끝난 요청이 있으면 그대로 둔다
                deck = _deck_to_replace(db, classroom_id, session_id, body)
                _remove_deck(db, granted, session_id, deck, clock)
                db.execute(
                    "UPDATE session_pdf_links SET as_slides = ?, public = 0 WHERE id = ?",
                    (int(body.as_slides), current["id"]),
                )
                if body.as_slides:
                    reset_position(db, classroom_id, session_id)
                payload = {"session_id": session_id, "pdf_id": source["id"], "link_id": current["id"]}
                _record(db, granted, "session_pdf_linked", payload, clock)
        if deck is not None:
            request.app.state.deck_store.remove(classroom_id, deck["id"])
        _tell(request, db, classroom_id, session_id)
        return {"pdf": link_item(live_link(db, classroom_id, session_id))}

    now = clock.now().isoformat()
    temp = final = old = deck = None
    try:
        temp = build_slice(store, classroom_id, source["id"], 0, first, last)  # 번호를 받기 전에 만든다
        size = temp.stat().st_size
        with transaction(db):  # 만드는 사이에 달라졌을 수 있다
            _check_not_live(db, classroom_id, session_id)
            _source(db, classroom_id, source["id"])
            old = live_link(db, classroom_id, session_id)
            deck = _deck_to_replace(db, classroom_id, session_id, body)
            _remove_deck(db, granted, session_id, deck, clock)
            db.execute(
                "UPDATE session_pdf_links SET removed_at = ? "
                "WHERE session_id = ? AND classroom_id = ? AND removed_at IS NULL",
                (now, session_id, classroom_id),
            )
            link_id = db.execute(
                "INSERT INTO session_pdf_links(classroom_id, session_id, course_pdf_id, first_page, last_page, "
                "as_slides, slice_bytes, backfill_status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)",
                (classroom_id, session_id, source["id"], first, last, int(body.as_slides), size, now),
            ).lastrowid
            final = store.slice_path(classroom_id, link_id)
            os.replace(temp, final)
            if body.as_slides:
                reset_position(db, classroom_id, session_id)
            payload = {"session_id": session_id, "pdf_id": source["id"], "link_id": link_id}
            _record(db, granted, "session_pdf_linked", payload, clock)
    except BaseException as err:
        if final is not None:
            with contextlib.suppress(OSError):
                final.unlink(missing_ok=True)
        if isinstance(err, HTTPException) or not isinstance(err, Exception):
            raise
        if isinstance(err, PdfError) and err.code != "io":
            raise HTTPException(status_code=422, detail=str(err)) from None
        log.exception("회차 PDF를 저장하지 못했습니다(강좌 %s, 회차 %s)", classroom_id, session_id)
        raise HTTPException(status_code=500, detail=SAVE_FAILED) from None
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)
        store.tidy(classroom_id)
    if old is not None:
        store.remove_slice(classroom_id, old["id"])
    if deck is not None:
        request.app.state.deck_store.remove(classroom_id, deck["id"])
    _tell(request, db, classroom_id, session_id)
    return {"pdf": link_item(live_link(db, classroom_id, session_id))}


@router.delete("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf", status_code=204)
def unlink_pdf(
    session_id: int, request: Request, granted: ManageGuard, db: Db, clock: ClockDep, store: StoreDep
):
    classroom_id = granted.resource.id
    with transaction(db):
        _check_not_live(db, classroom_id, session_id)
        link = live_link(db, classroom_id, session_id)
        if link is None:
            raise HTTPException(status_code=404, detail=NO_PDF)
        db.execute("UPDATE session_pdf_links SET removed_at = ? WHERE id = ?", (clock.now().isoformat(), link["id"]))
        payload = {"session_id": session_id, "pdf_id": link["course_pdf_id"], "link_id": link["id"]}
        _record(db, granted, "session_pdf_unlinked", payload, clock)
    store.remove_slice(classroom_id, link["id"])
    _tell(request, db, classroom_id, session_id)
    return Response(status_code=204)


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf")
def download_pdf(session_id: int, granted: ReadGuard, db: Db, store: StoreDep):
    """교수 미리 보기용 회차 PDF. 학생에게는 어떤 경로로도 나가지 않는다."""
    classroom_id = granted.resource.id
    load_session(db, classroom_id, session_id)
    link = live_link(db, classroom_id, session_id)
    if link is None:
        raise HTTPException(status_code=404, detail=NO_PDF)
    status = link_item(link)["status"]
    if status == OUT_OF_RANGE:
        raise HTTPException(status_code=410, detail=RANGE_AGAIN)
    if status == "unreadable":
        raise HTTPException(status_code=410, detail=UNREADABLE)
    path = store.slice_path(classroom_id, link["id"])
    if not path.is_file():
        if status == "pending":
            raise HTTPException(status_code=409, detail=PENDING)
        raise HTTPException(status_code=410, detail=FILE_MISSING)
    return FileResponse(
        path,
        media_type="application/pdf",
        filename=link["original_name"],
        content_disposition_type="inline",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
        },
    )
