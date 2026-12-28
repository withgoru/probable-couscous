"""011 강좌 PDF 자료(T009, AC1, AC3~AC5, AC20).

- 올리기·목록·교체·삭제는 그 강좌의 교수만 한다(`course_pdf.manage`, C8).
- 본문은 PDF 그대로, 파일 이름은 `filename` 질의 값이다. 받는 도중 상한을 넘으면 멈춘다(413).
  검사는 `pdf_worker`의 별도 프로세스에서 한다(C12). 검사를 통과한 뒤에만 행을 만들므로 실패하면 이전 파일이 그대로다.
- 교체·삭제는 쓰는 회차가 있으면 `confirmed=true`가 있어야 하고, 수업 중인 회차가 쓰면 안 된다(AC4). 둘 다 본문을 받기
  전에 보고, 쓰기 트랜잭션 안에서 다시 본다.
- 원본이나 범위가 바뀌면 새 번호다. 교체는 쓰던 회차마다 새 연결을 `pending`, 비공개로 만들고 회차 PDF는 배경에서 만든다.
- 기록에는 번호만 넣는다(파일 이름 없음, C6·C7).
"""

import contextlib
import logging
import os
import sqlite3
import uuid
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Annotated

import anyio
from fastapi import APIRouter, Depends, HTTPException, Request, Response

from app import pdf_worker
from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.clock import Clock
from app.db import get_db, transaction
from app.events import record_event
from app.pdf_links import link_item, live_links
from app.pdf_slice import PdfError, too_big
from app.publish_pdf import SAVE_FAILED, PdfStore, clean_filename
from app.realtime import publish_class

log = logging.getLogger(__name__)
router = APIRouter()

NOT_FOUND = "찾을 수 없는 PDF입니다."
LIVE = "수업 중인 회차가 쓰는 PDF는 바꾸거나 지울 수 없습니다. 수업을 종료한 뒤 다시 시도해 주세요."
IN_USE = "이 PDF를 쓰는 회차가 있습니다. 영향을 확인한 뒤 다시 진행해 주세요."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard(Action.COURSE_PDF_MANAGE, load_classroom))]


def _store(request: Request) -> PdfStore:
    return request.app.state.pdf_store


StoreDep = Annotated[PdfStore, Depends(_store)]


def _clock(request: Request) -> Clock:
    return request.app.state.clock


ClockDep = Annotated[Clock, Depends(_clock)]


def _refuse(status: int, code: str, message: str, **data: object) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message, **data})


def _live_pdf(db: sqlite3.Connection, classroom_id: int, pdf_id: int) -> sqlite3.Row:
    row = db.execute(
        "SELECT * FROM course_pdfs WHERE id = ? AND classroom_id = ? AND removed_at IS NULL", (pdf_id, classroom_id)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return row


def _using(db: sqlite3.Connection, classroom_id: int) -> dict[int, list[dict]]:
    """PDF 번호별로 그 파일을 쓰는 회차."""
    sessions = {
        r["id"]: r
        for r in db.execute("SELECT id, title, status, sort_order FROM class_sessions WHERE classroom_id = ?", (classroom_id,))
    }
    using: dict[int, list[dict]] = {}
    for row in sorted(live_links(db, classroom_id), key=lambda r: sessions[r["session_id"]]["sort_order"]):
        session, link = sessions[row["session_id"]], link_item(row)
        using.setdefault(row["course_pdf_id"], []).append(
            {
                "session_id": session["id"],
                "title": session["title"],
                "status": session["status"],
                **{k: link[k] for k in ("link_id", "first_page", "last_page", "as_slides", "public")},
                "link_status": link["status"],
            }
        )
    return using


def pdf_item(row: sqlite3.Row, sessions: list[dict]) -> dict:
    return {
        "id": row["id"],
        "original_name": row["original_name"],
        "size_bytes": row["size_bytes"],
        "page_count": row["page_count"],
        "status": row["backfill_status"],
        "uploaded_at": row["uploaded_at"],
        "sessions": sessions,
    }


def _check_change(db: sqlite3.Connection, classroom_id: int, pdf_id: int, confirmed: bool) -> list[dict]:
    """바꾸거나 지울 수 있는가. 쓰는 회차를 돌려준다."""
    _live_pdf(db, classroom_id, pdf_id)
    using = _using(db, classroom_id).get(pdf_id, [])
    if any(s["status"] == "live" for s in using):
        raise _refuse(409, "session_live", LIVE, sessions=using)
    if using and not confirmed:
        raise _refuse(409, "in_use", IN_USE, sessions=using)
    return using


def changeable(pdf_id: int, granted: ManageGuard, db: Db, confirmed: bool = False) -> int:
    """본문을 받기 전에 확인한다."""
    _check_change(db, granted.resource.id, pdf_id, confirmed)
    return pdf_id


async def _receive(request: Request, store: PdfStore) -> AsyncIterator[tuple[Path, int]]:
    """본문을 임시 파일로 받는다. 상한을 넘으면 그 자리에서 413. 요청이 끝나면 임시 파일을 지운다."""
    limit = request.app.state.settings.pdf_max_bytes
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise HTTPException(status_code=413, detail=str(too_big(limit)))
    store.uploads.mkdir(parents=True, exist_ok=True)
    path = store.uploads / f"{uuid.uuid4().hex}.tmp"
    # mkdir과 touch 사이에 await가 없어, 다른 요청의 아래 rmdir(같은 이벤트 루프)이 끼어들지 못한다.
    # 파일이 있는 동안에는 폴더가 비지 않아 지워지지 않는다
    path.touch()
    size = 0
    try:
        async with await anyio.open_file(path, "wb") as out:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status_code=413, detail=str(too_big(limit)))
                await out.write(chunk)
        yield path, size
    finally:
        path.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            store.uploads.rmdir()


async def new_upload(request: Request, store: StoreDep, _: ManageGuard) -> AsyncIterator[tuple[Path, int]]:
    async with contextlib.asynccontextmanager(_receive)(request, store) as received:
        yield received


async def replacement(
    request: Request, store: StoreDep, _: Annotated[int, Depends(changeable)]
) -> AsyncIterator[tuple[Path, int]]:
    async with contextlib.asynccontextmanager(_receive)(request, store) as received:
        yield received


NewUpload = Annotated[tuple[Path, int], Depends(new_upload)]
Replacement = Annotated[tuple[Path, int], Depends(replacement)]


def _inspect(request: Request, path: Path, name: str) -> int:
    settings = request.app.state.settings
    try:
        return pdf_worker.inspect_pdf(
            path, name, max_bytes=settings.pdf_max_bytes, max_pages=settings.pdf_max_pages
        )
    except PdfError as err:
        if err.code == "io":
            raise HTTPException(status_code=500, detail=SAVE_FAILED) from None
        raise HTTPException(status_code=413 if err.code == "too_big" else 422, detail=str(err)) from None


def _insert(
    db: sqlite3.Connection, store: PdfStore, classroom_id: int, temp: Path, name: str, size: int, pages: int, now: str
) -> tuple[int, Path]:
    """행을 만들고 임시 파일을 제자리로 옮긴다. 트랜잭션 안에서 부른다."""
    pdf_id = db.execute(
        "INSERT INTO course_pdfs(classroom_id, original_name, size_bytes, page_count, backfill_status, uploaded_at) "
        "VALUES (?, ?, ?, ?, 'ready', ?)",
        (classroom_id, name, size, pages, now),
    ).lastrowid
    final = store.path(classroom_id, pdf_id)
    final.parent.mkdir(parents=True, exist_ok=True)
    os.replace(temp, final)
    return pdf_id, final


def _record(db: sqlite3.Connection, granted: Granted, kind: str, payload: dict, clock: Clock) -> None:
    record_event(db, granted.resource.id, kind, "professor", granted.actor.github_id, None, payload, clock.now())


@contextlib.contextmanager
def _saving(db: sqlite3.Connection, classroom_id: int):
    """쓰기 트랜잭션. 실패하면 `made`에 담긴 새 파일을 지우고, 안내가 아닌 오류는 저장 실패로 바꾼다."""
    made: list[Path] = []
    try:
        with transaction(db):
            yield made
    except BaseException as err:
        for path in made:
            with contextlib.suppress(OSError):
                path.unlink(missing_ok=True)
        if isinstance(err, HTTPException) or not isinstance(err, Exception):
            raise
        log.exception("강좌 PDF를 저장하지 못했습니다(강좌 %s)", classroom_id)
        raise HTTPException(status_code=500, detail=SAVE_FAILED) from None


def _tell(request: Request, db: sqlite3.Connection, classroom_id: int, sessions: list[dict]) -> None:
    for item in sessions:
        row = db.execute(
            "SELECT status, version FROM class_sessions WHERE id = ? AND classroom_id = ?",
            (item["session_id"], classroom_id),
        ).fetchone()
        if row is not None:
            publish_class(
                request, classroom_id, "session.updated", session_id=item["session_id"],
                status=row["status"], version=row["version"],
            )


def _unlink(db: sqlite3.Connection, classroom_id: int, pdf_id: int, now: str) -> list[sqlite3.Row]:
    """PDF와 그 연결에 지움 표시를 하고 살아 있던 연결을 돌려준다. 트랜잭션 안에서 부른다."""
    links = db.execute(
        "SELECT * FROM session_pdf_links WHERE course_pdf_id = ? AND classroom_id = ? AND removed_at IS NULL",
        (pdf_id, classroom_id),
    ).fetchall()
    db.execute(
        "UPDATE session_pdf_links SET removed_at = ? "
        "WHERE course_pdf_id = ? AND classroom_id = ? AND removed_at IS NULL",
        (now, pdf_id, classroom_id),
    )
    db.execute("UPDATE course_pdfs SET removed_at = ? WHERE id = ? AND classroom_id = ?", (now, pdf_id, classroom_id))
    return links


def _remove_files(store: PdfStore, classroom_id: int, pdf_id: int, links: list[sqlite3.Row]) -> None:
    for link in links:
        store.remove_slice(classroom_id, link["id"])
    store.remove(classroom_id, pdf_id)


@router.get("/api/classrooms/{classroom_id}/pdfs")
def list_course_pdfs(granted: ManageGuard, db: Db):
    classroom_id = granted.resource.id
    using = _using(db, classroom_id)
    rows = db.execute(
        "SELECT * FROM course_pdfs WHERE classroom_id = ? AND removed_at IS NULL ORDER BY id", (classroom_id,)
    )
    return {"items": [pdf_item(row, using.get(row["id"], [])) for row in rows]}


@router.post("/api/classrooms/{classroom_id}/pdfs", status_code=201)
def upload_course_pdf(
    request: Request,
    granted: ManageGuard,
    upload: NewUpload,
    db: Db,
    clock: ClockDep,
    store: StoreDep,
    filename: str | None = None,
):
    classroom_id = granted.resource.id
    temp, size = upload
    name = clean_filename(filename)
    pages = _inspect(request, temp, name)
    now = clock.now().isoformat()
    with _saving(db, classroom_id) as made:
        pdf_id, final = _insert(db, store, classroom_id, temp, name, size, pages, now)
        made.append(final)
        _record(db, granted, "course_pdf_uploaded", {"pdf_id": pdf_id}, clock)
    return {"pdf": pdf_item(_live_pdf(db, classroom_id, pdf_id), [])}


@router.put("/api/classrooms/{classroom_id}/pdfs/{pdf_id}")
def replace_course_pdf(
    pdf_id: int,
    request: Request,
    granted: ManageGuard,
    upload: Replacement,
    db: Db,
    clock: ClockDep,
    store: StoreDep,
    filename: str | None = None,
    confirmed: bool = False,
):
    classroom_id = granted.resource.id
    temp, size = upload
    name = clean_filename(filename)
    pages = _inspect(request, temp, name)
    now = clock.now().isoformat()
    with _saving(db, classroom_id) as made:
        _check_change(db, classroom_id, pdf_id, confirmed)  # 받는 사이에 달라졌을 수 있다
        new_id, final = _insert(db, store, classroom_id, temp, name, size, pages, now)
        made.append(final)
        links = _unlink(db, classroom_id, pdf_id, now)
        for link in links:
            db.execute(
                "INSERT INTO session_pdf_links(classroom_id, session_id, course_pdf_id, first_page, last_page, "
                "as_slides, public, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
                (
                    classroom_id, link["session_id"], new_id, link["first_page"], link["last_page"],
                    link["as_slides"], now,
                ),
            )
            if link["as_slides"]:  # 수업 화면의 자료가 바뀌었으므로 처음부터다
                db.execute(
                    "UPDATE class_sessions SET current_slide = 1, current_click = 0, version = version + 1 WHERE id = ? AND classroom_id = ?",
                    (link["session_id"], classroom_id),
                )
        _record(db, granted, "course_pdf_replaced", {"pdf_id": new_id, "replaced_pdf_id": pdf_id}, clock)
    _remove_files(store, classroom_id, pdf_id, links)
    sessions = _using(db, classroom_id).get(new_id, [])
    if links:
        request.app.state.pdf_backfill.wake()
        _tell(request, db, classroom_id, sessions)
    return {"pdf": pdf_item(_live_pdf(db, classroom_id, new_id), sessions), "sessions": sessions}


@router.delete("/api/classrooms/{classroom_id}/pdfs/{pdf_id}", status_code=204)
def delete_course_pdf(
    pdf_id: int,
    request: Request,
    granted: ManageGuard,
    db: Db,
    clock: ClockDep,
    store: StoreDep,
    confirmed: bool = False,
):
    classroom_id = granted.resource.id
    with _saving(db, classroom_id):
        sessions = _check_change(db, classroom_id, pdf_id, confirmed)
        links = _unlink(db, classroom_id, pdf_id, clock.now().isoformat())
        _record(db, granted, "course_pdf_removed", {"pdf_id": pdf_id}, clock)
    _remove_files(store, classroom_id, pdf_id, links)
    _tell(request, db, classroom_id, sessions)
    return Response(status_code=204)
