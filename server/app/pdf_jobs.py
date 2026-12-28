"""011 회차 PDF 배경 생성(T008, plan "회차 PDF 배경 생성").

이전한 006 자료와 교체 뒤의 연결은 `pending`이다. 이 작업 하나가 차례대로 쪽수를 읽고 회차 PDF를 만든다.

- 살아 있는 `pending` 행만 다룬다. 쪽 범위가 문서를 넘는 연결은 만들지 않는다(열람 불가).
- 영구 실패(손상, 암호, 해석 불가, 파일 없음, 시간·메모리 초과)는 `unreadable`로 적고 다시 시도하지 않는다.
  일시 오류(`PdfError.code == "io"`)는 `pending`으로 두고 다음에 다시 한다.
- 회차 PDF는 임시 파일에 만들고, 쓰기 트랜잭션에서 연결과 원본이 살아 있는지 다시 본 뒤에만 제자리로 옮긴다.
- PDF를 읽는 일은 `pdf_worker`의 별도 프로세스에서 하고 DB 잠금을 잡지 않는다(C12).
"""

import logging
import os
import sqlite3
import sys
import threading
import uuid
from collections.abc import Callable
from pathlib import Path

from app import pdf_worker
from app.clock import Clock
from app.db import transaction
from app.pdf_slice import PdfError
from app.publish_pdf import PdfStore
from app.realtime import RoomBus, class_room

log = logging.getLogger(__name__)

NO_LIMIT = sys.maxsize  # 새 상한은 올리기에만 적용한다. 이전한 파일은 그대로 읽는다(AC26)
PART = ".part"

_PENDING_LINKS = """
SELECT l.id FROM session_pdf_links l
  JOIN course_pdfs p ON p.id = l.course_pdf_id AND p.classroom_id = l.classroom_id
 WHERE l.backfill_status = 'pending' AND l.removed_at IS NULL
   AND p.removed_at IS NULL AND p.backfill_status = 'ready'
   AND l.first_page <= p.page_count AND COALESCE(l.last_page, p.page_count) <= p.page_count
 ORDER BY l.id
"""
_LINK = """
SELECT l.id, l.classroom_id, l.session_id, l.course_pdf_id, l.first_page, l.last_page,
       l.backfill_status, p.page_count, s.status AS session_status, s.version
  FROM session_pdf_links l
  JOIN course_pdfs p ON p.id = l.course_pdf_id AND p.classroom_id = l.classroom_id
  JOIN class_sessions s ON s.id = l.session_id AND s.classroom_id = l.classroom_id
 WHERE l.id = ? AND l.removed_at IS NULL AND p.removed_at IS NULL
"""


def build_slice(store: PdfStore, classroom_id: int, pdf_id: int, link_id: int, first: int, last: int) -> Path:
    """회차 PDF를 `slices` 폴더의 임시 파일로 만든다. 제자리로 옮기거나 지우는 일은 호출하는 쪽이 한다."""
    source = store.path(classroom_id, pdf_id)
    if not source.is_file():
        raise PdfError("damaged", "PDF 파일을 찾을 수 없습니다. 다시 올려 주세요.")
    folder = store.slice_path(classroom_id, link_id).parent
    temp = folder / f".{uuid.uuid4().hex}{PART}"
    _claim(temp)
    try:
        pdf_worker.slice_pdf(source, temp, first, last)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise
    return temp


def _claim(temp: Path) -> None:
    """빈 임시 파일을 먼저 둔다. 폴더가 비어 있지 않아 다른 스레드의 `store.tidy`가 만드는 동안 지우지 못한다.
    폴더를 만든 직후에 지워질 수 있어 몇 번 다시 한다."""
    for attempt in range(3):
        try:
            temp.parent.mkdir(parents=True, exist_ok=True)
            temp.touch()
            return
        except OSError as err:
            if attempt == 2:
                raise PdfError("io", pdf_worker.MESSAGES["io"]) from err


class PdfBackfill:
    def __init__(
        self,
        open_db: Callable[[], sqlite3.Connection],
        store: PdfStore,
        get_bus: Callable[[], RoomBus],
        clock: Clock,
    ) -> None:
        self._open_db = open_db
        self._store = store
        self._get_bus = get_bus
        self._clock = clock
        self._wake = threading.Event()
        self._idle = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # 스레드 ---------------------------------------------------------------------------------------

    def start(self) -> None:
        """서버가 요청을 받기 전에 부른다. 지난 실행이 남긴 임시 파일을 지우고 작업 스레드를 띄운다."""
        if self.is_running():
            return
        for stale in self._store.root.glob(f"*/slices/*{PART}"):
            stale.unlink(missing_ok=True)
        self._stop.clear()
        self._idle.clear()
        self._wake.set()
        self._thread = threading.Thread(target=self._run, name="pdf-backfill", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def wake(self) -> None:
        """새 `pending` 행을 커밋한 뒤에 부른다."""
        self._idle.clear()
        self._wake.set()

    def wait_idle(self, timeout: float) -> bool:
        return self._idle.wait(timeout)

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.wait()
            self._wake.clear()
            if self._stop.is_set():
                return
            try:
                self.run_once()
            except Exception:
                log.exception("회차 PDF를 만드는 작업 중 오류가 났습니다. 다음에 다시 합니다.")
            if not self._wake.is_set():
                self._idle.set()

    # 처리 -----------------------------------------------------------------------------------------

    def run_once(self) -> None:
        db = self._open_db()
        try:
            for row in db.execute(
                "SELECT id, classroom_id FROM course_pdfs "
                "WHERE backfill_status = 'pending' AND removed_at IS NULL ORDER BY id"
            ).fetchall():
                if self._stop.is_set():
                    return
                self._guarded(self._count_pages, db, row["classroom_id"], row["id"])
            for row in db.execute(_PENDING_LINKS).fetchall():
                if self._stop.is_set():
                    return
                self._guarded(self.make_slice, db, row["id"])
        finally:
            db.close()

    def _guarded(self, work: Callable, *args: object) -> None:
        try:
            work(*args)
        except Exception:  # 한 항목이 실패해도 다음 항목을 계속한다
            log.exception("PDF 항목 하나를 처리하지 못했습니다(%s). 다음에 다시 합니다.", args[1:])

    def _count_pages(self, db: sqlite3.Connection, classroom_id: int, pdf_id: int) -> None:
        source = self._store.path(classroom_id, pdf_id)
        pages = None
        if source.is_file():
            try:
                pages = pdf_worker.inspect_pdf(source, "course.pdf", max_bytes=NO_LIMIT, max_pages=NO_LIMIT)
            except PdfError as err:
                if err.code == "io":
                    return
        with transaction(db):
            changed = db.execute(
                "UPDATE course_pdfs SET page_count = ?, backfill_status = ? "
                "WHERE id = ? AND classroom_id = ? AND removed_at IS NULL AND backfill_status = 'pending'",
                (pages, "unreadable" if pages is None else "ready", pdf_id, classroom_id),
            ).rowcount
            if changed and pages is None:
                db.execute(
                    "UPDATE session_pdf_links SET backfill_status = 'unreadable' "
                    "WHERE course_pdf_id = ? AND classroom_id = ? AND removed_at IS NULL "
                    "AND backfill_status = 'pending'",
                    (pdf_id, classroom_id),
                )
        for row in db.execute(
            "SELECT id FROM session_pdf_links WHERE course_pdf_id = ? AND classroom_id = ? AND removed_at IS NULL",
            (pdf_id, classroom_id),
        ).fetchall():
            self._tell(db, row["id"])

    def make_slice(self, db: sqlite3.Connection, link_id: int) -> PdfError | None:
        """연결의 회차 PDF를 만든다. 만들었거나 할 일이 없으면 None, 실패하면 그 오류.

        `ready`인데 파일만 없으면 다시 만들어 둔다(DB의 값은 그대로다).
        """
        link = db.execute(_LINK, (link_id,)).fetchone()
        if link is None or link["page_count"] is None or link["backfill_status"] == "unreadable":
            return None
        cid = link["classroom_id"]
        last = link["last_page"] or link["page_count"]
        if max(link["first_page"], last) > link["page_count"]:
            return PdfError("range", "쪽 범위가 문서를 넘습니다. 범위를 다시 지정해 주세요.")
        temp = None
        try:
            temp = build_slice(self._store, cid, link["course_pdf_id"], link_id, link["first_page"], last)
            size = temp.stat().st_size
            final = self._store.slice_path(cid, link_id)
            moved_new = False  # 이번에 처음 둔 파일. 기록에 실패하면 지운다
            try:
                with transaction(db):  # 그 사이 교체·해제·삭제됐으면 옮기지 않는다
                    if db.execute(_LINK, (link_id,)).fetchone() is None:
                        return None
                    recorded = db.execute(
                        "UPDATE session_pdf_links SET last_page = ?, slice_bytes = ?, backfill_status = 'ready' "
                        "WHERE id = ? AND backfill_status = 'pending'",
                        (last, size, link_id),
                    ).rowcount
                    os.replace(temp, final)
                    moved_new = recorded == 1
            except BaseException:
                if moved_new:  # 옮긴 뒤 커밋에 실패했다
                    final.unlink(missing_ok=True)
                raise
        except OSError:
            log.warning("회차 PDF %s를 저장하지 못했습니다. 다음에 다시 합니다.", link_id, exc_info=True)
            return PdfError("io", pdf_worker.MESSAGES["io"])
        except PdfError as err:
            if err.code != "io":
                with transaction(db):
                    db.execute(
                        "UPDATE session_pdf_links SET backfill_status = 'unreadable' "
                        "WHERE id = ? AND removed_at IS NULL AND backfill_status = 'pending'",
                        (link_id,),
                    )
                self._tell(db, link_id)
            return err
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
            self._store.tidy(cid)
        self._tell(db, link_id)
        return None

    def ensure_slice(self, db: sqlite3.Connection, link_id: int) -> None:
        """공개하려는데 회차 PDF가 없을 때 한 번 만든다(006 공개). 쪽수를 아직 읽지 못한 이전 자료는 먼저 읽는다.
        만들었는지는 부른 쪽이 파일로 확인한다."""
        link = db.execute(_LINK, (link_id,)).fetchone()
        if link is None:
            return
        if link["page_count"] is None:
            self._guarded(self._count_pages, db, link["classroom_id"], link["course_pdf_id"])
        self._guarded(self.make_slice, db, link_id)

    def _tell(self, db: sqlite3.Connection, link_id: int) -> None:
        """상태가 바뀐 회차의 화면에 다시 받으라고 알린다. 커밋한 뒤에 부른다(C13)."""
        link = db.execute(_LINK, (link_id,)).fetchone()
        if link is None:
            return
        event = {
            "type": "session.updated",
            "session_id": link["session_id"],
            "status": link["session_status"],
            "version": link["version"],
        }
        try:
            self._get_bus().publish(class_room(link["classroom_id"]), event)
        except Exception:
            log.exception("화면에 알리지 못했습니다. 저장은 끝났습니다.")
