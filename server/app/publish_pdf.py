"""회차의 슬라이드 PDF 올리기·바꾸기·지우기·내려받기(006 AC7, AC12, C3, C5, C6).

- 본문은 PDF 파일 그대로이고 파일 이름은 `filename` 질의 값이다(묶음 올리기와 같은 방식). 권한(`session.manage`)과 회차를 먼저
  보고 통과한 뒤에만 본문을 임시 파일로 받는다. 받은 크기가 `PDF_MAX_BYTES`를 넘으면 그 자리에서 멈춘다(413).
  앞 5바이트가 `%PDF-`가 아니면 422다. 두 경우 모두 같은 안내 문구(스펙 AC7)다.
- 저장 순서: 임시 파일 → 한 트랜잭션에서 이전 행에 지움 표시, 새 행 만들기, 파일을 제자리로 옮기기, 기록 남기기 →
  이전 파일 지우기. 어느 단계든 실패하면 새 행과 새 파일은 남지 않고 이전 PDF는 그대로다.
- 파일은 `DATA_DIR/pdfs/{강좌}/{번호}.pdf`에 둔다. 경로에 사용자 입력이 들어가지 않는다. `/decks`로는 나가지 않고,
  내려받기는 교수만 한다. 학생에게는 공개하기 전에는 어떤 경로로도 나가지 않는다(C3).
- 회차 상태는 따지지 않는다. PDF는 수업 화면에 쓰이지 않아 진행 중에 바꿔도 따라가기에 영향이 없다.
- 기록(`pdf_uploaded`, `pdf_removed`)에는 회차·PDF 번호만 넣는다(파일 이름 없음).
- `resolve_pdf`는 공개 요청이 고른 PDF를 확인한다. 지금 살아 있는 PDF가 아니면(바꾸거나 지움) 이전 확인 상자는 쓸 수 없고,
  `pdf_notes_confirmed`가 참이 아니면 거절한다(AC12, C3). 공개 요청 처리기(T014)가 부른다.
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
from fastapi.responses import FileResponse

from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.clock import Clock
from app.db import get_db, transaction
from app.events import record_event
from app.sessions import ManageGuard, load_session

log = logging.getLogger(__name__)
router = APIRouter()

MB = 1024 * 1024
NAME_MAX = 120
DEFAULT_NAME = "slides.pdf"
MAGIC = b"%PDF-"
NO_PDF = "이 회차에 올린 PDF가 없습니다."
FILE_MISSING = "PDF 파일을 찾을 수 없습니다. 다시 올려 주세요."
SAVE_FAILED = "올리지 못했습니다. 다시 올려 주세요."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]


def refusal(limit: int) -> str:
    """PDF가 아니거나 너무 클 때의 안내(스펙 AC7)."""
    size = f"{limit // MB}MB" if limit % MB == 0 else f"{limit}바이트"
    return f"PDF 파일만 올릴 수 있습니다(최대 {size})."


def clean_filename(raw: str | None) -> str:
    """화면에 보일 파일 이름. 폴더 부분과 제어 문자를 빼고 길이를 줄인다. 저장 경로에는 쓰지 않는다."""
    name = (raw or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    if not name:
        return DEFAULT_NAME
    if len(name) > NAME_MAX:
        suffix = ".pdf" if name.lower().endswith(".pdf") else ""
        name = name[: NAME_MAX - len(suffix)].rstrip() + suffix
    return name


class PdfStore:
    """PDF 파일 보관. 경로는 강좌 번호와 PDF 번호로만 만든다."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def path(self, classroom_id: int, pdf_id: int) -> Path:
        return self.root / str(int(classroom_id)) / f"{int(pdf_id)}.pdf"

    def slice_path(self, classroom_id: int, link_id: int) -> Path:
        """회차 PDF(011). 원본 번호와 겹치지 않게 `slices` 폴더에 따로 둔다."""
        return self.root / str(int(classroom_id)) / "slices" / f"{int(link_id)}.pdf"

    def remove_slice(self, classroom_id: int, link_id: int) -> None:
        with contextlib.suppress(OSError):
            self.slice_path(classroom_id, link_id).unlink(missing_ok=True)
        self.tidy(classroom_id)

    def tidy(self, classroom_id: int) -> None:
        """빈 `slices`·강좌 폴더를 치운다."""
        folder = self.root / str(int(classroom_id))
        for empty in (folder / "slices", folder):
            with contextlib.suppress(OSError):
                empty.rmdir()

    @property
    def uploads(self) -> Path:
        return self.root / ".uploads"

    def exists(self, classroom_id: int, pdf_id: int) -> bool:
        return self.path(classroom_id, pdf_id).is_file()

    def remove(self, classroom_id: int, pdf_id: int) -> None:
        with contextlib.suppress(OSError):
            self.path(classroom_id, pdf_id).unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            self.path(classroom_id, pdf_id).parent.rmdir()  # 비면 강좌 폴더도 치운다


def _store(request: Request) -> PdfStore:
    return request.app.state.pdf_store


StoreDep = Annotated[PdfStore, Depends(_store)]


def _clock(request: Request) -> Clock:
    return request.app.state.clock


ClockDep = Annotated[Clock, Depends(_clock)]


def own_session(session_id: int, granted: ManageGuard, db: Db) -> sqlite3.Row:
    """경로의 강좌에 있는 회차. 본문을 받기 전에 확인한다."""
    return load_session(db, granted.resource.id, session_id)


OwnSession = Annotated[sqlite3.Row, Depends(own_session)]


async def pdf_upload(request: Request, store: StoreDep, _: OwnSession) -> AsyncIterator[tuple[Path, int]]:
    """본문을 임시 파일로 받는다. 상한을 넘으면 413, PDF가 아니면 422. 요청이 끝나면 임시 파일을 지운다."""
    limit = request.app.state.settings.pdf_max_bytes
    declared = request.headers.get("content-length")
    if declared and declared.isdigit() and int(declared) > limit:
        raise HTTPException(status_code=413, detail=refusal(limit))
    store.uploads.mkdir(parents=True, exist_ok=True)
    path = store.uploads / f"{uuid.uuid4().hex}.tmp"
    size = 0
    try:
        async with await anyio.open_file(path, "wb") as out:
            async for chunk in request.stream():
                size += len(chunk)
                if size > limit:
                    raise HTTPException(status_code=413, detail=refusal(limit))
                await out.write(chunk)
        with path.open("rb") as written:
            if written.read(len(MAGIC)) != MAGIC:
                raise HTTPException(status_code=422, detail=refusal(limit))
        yield path, size
    finally:
        path.unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            store.uploads.rmdir()


Upload = Annotated[tuple[Path, int], Depends(pdf_upload)]


def live_pdf(db: sqlite3.Connection, classroom_id: int, session_id: int) -> sqlite3.Row | None:
    return db.execute(
        "SELECT * FROM session_pdfs WHERE session_id = ? AND classroom_id = ? AND removed_at IS NULL",
        (session_id, classroom_id),
    ).fetchone()


def pdf_item(row: sqlite3.Row) -> dict:
    return {
        "id": row["id"],
        "original_name": row["original_name"],
        "size_bytes": row["size_bytes"],
        "uploaded_at": row["uploaded_at"],
    }


def _record(db: sqlite3.Connection, granted: Granted, kind: str, session_id: int, pdf_id: int, clock: Clock) -> None:
    payload = {"session_id": session_id, "pdf_id": pdf_id}
    record_event(db, granted.resource.id, kind, "professor", granted.actor.github_id, None, payload, clock.now())


@router.put("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf")
def upload_pdf(
    session_id: int,
    granted: ManageGuard,
    session: OwnSession,
    upload: Upload,
    db: Db,
    clock: ClockDep,
    store: StoreDep,
    filename: str | None = None,
):
    classroom_id = granted.resource.id
    temp, size = upload
    now = clock.now().isoformat()
    final: Path | None = None
    old = None
    try:
        with transaction(db):
            old = live_pdf(db, classroom_id, session_id)
            if old is not None:
                db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (now, old["id"]))
            pdf_id = db.execute(
                "INSERT INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (classroom_id, session_id, clean_filename(filename), size, now),
            ).lastrowid
            final = store.path(classroom_id, pdf_id)
            final.parent.mkdir(parents=True, exist_ok=True)
            os.replace(temp, final)
            _record(db, granted, "pdf_uploaded", session_id, pdf_id, clock)
    except BaseException as err:
        if final is not None:  # 이전 PDF의 파일은 번호가 달라 건드리지 않는다
            with contextlib.suppress(OSError):
                final.unlink(missing_ok=True)
        if isinstance(err, HTTPException):
            raise
        log.exception("슬라이드 PDF를 저장하지 못했습니다(강좌 %s, 회차 %s)", classroom_id, session_id)
        raise HTTPException(status_code=500, detail=SAVE_FAILED) from None
    if old is not None:
        store.remove(classroom_id, old["id"])
    return {"pdf": pdf_item(db.execute("SELECT * FROM session_pdfs WHERE id = ?", (pdf_id,)).fetchone())}


@router.delete("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf", status_code=204)
def remove_pdf(session_id: int, granted: ManageGuard, session: OwnSession, db: Db, clock: ClockDep, store: StoreDep):
    classroom_id = granted.resource.id
    with transaction(db):
        pdf = live_pdf(db, classroom_id, session_id)
        if pdf is None:
            raise HTTPException(status_code=404, detail=NO_PDF)
        db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (clock.now().isoformat(), pdf["id"]))
        _record(db, granted, "pdf_removed", session_id, pdf["id"], clock)
    store.remove(classroom_id, pdf["id"])
    return Response(status_code=204)


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/pdf")
def download_pdf(session_id: int, granted: ReadGuard, db: Db, store: StoreDep):
    """교수 미리보기용. 학생에게는 어떤 경로로도 나가지 않는다."""
    classroom_id = granted.resource.id
    load_session(db, classroom_id, session_id)
    pdf = live_pdf(db, classroom_id, session_id)
    if pdf is None:
        raise HTTPException(status_code=404, detail=NO_PDF)
    path = store.path(classroom_id, pdf["id"])
    if not path.is_file():
        raise HTTPException(status_code=410, detail=FILE_MISSING)
    return FileResponse(
        path,
        media_type="application/pdf",
        filename=pdf["original_name"],
        content_disposition_type="inline",
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",
        },
    )


class PdfChoiceError(Exception):
    """공개 요청이 고른 PDF를 쓸 수 없다. `kind`: `not_current`(바꾸었거나 지웠거나 이 회차의 PDF가 아님), `not_confirmed`."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


def resolve_pdf(
    db: sqlite3.Connection, classroom_id: int, session_id: int, pdf_id: int | None, notes_confirmed: bool
) -> sqlite3.Row | None:
    """공개 요청이 고른 PDF(없으면 None). 지금 살아 있는 PDF여야 하고 발표자 노트가 없다는 확인이 있어야 한다."""
    if pdf_id is None:
        return None
    live = live_pdf(db, classroom_id, session_id)
    if live is None or live["id"] != pdf_id:
        raise PdfChoiceError("not_current")
    if notes_confirmed is not True:
        raise PdfChoiceError("not_confirmed")
    return live
