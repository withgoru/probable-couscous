"""011 수업용 회차 PDF `…/sessions/{회차}/slides/{연결}.pdf`(AC5, AC15, AC21, plan '수업용 경로').

- 살아 있는 `as_slides=1` 연결의 회차 PDF만 준다. 원본을 주는 길은 없고(C3), 공개용 연결·지운 연결·다른 강좌나 회차의
  번호는 없는 것과 같은 404다(C5).
- 그 강좌의 교수와 입장한 학생만이다(`class.view`). 학생은 공개이거나 그 회차가 수업 중일 때만 받는다.
- 공개 PDF는 1년 캐시한다(연결 번호가 같으면 내용이 같다). 비공개는 저장하지 않는다.
- Range(206·416·If-Range)는 `FileResponse`가 맡는다(AC15).
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse

from app.authz import Action, Granted
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.db import get_db
from app.pdf_links import link_state
from app.publish_pdf import PdfStore

router = APIRouter()

NOT_FOUND = "찾을 수 없는 슬라이드입니다."
CANNOT_OPEN = "슬라이드를 열 수 없습니다. PDF를 다시 올려 주세요."
PENDING = "PDF를 준비하고 있습니다. 잠시 뒤 다시 시도해 주세요."
LONG_CACHE = "private, max-age=31536000, immutable"
NO_CACHE = "private, no-store"
NO_STORE = {"Cache-Control": "no-store"}
SECURITY = {"Content-Security-Policy": "sandbox", "X-Content-Type-Options": "nosniff"}

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ViewGuard = Annotated[Granted, Depends(guard_class(Action.CLASS_VIEW, load_classroom))]

_SQL = """
SELECT l.public, l.first_page, l.last_page, l.backfill_status, p.page_count, s.status
  FROM session_pdf_links l
  JOIN course_pdfs p ON p.id = l.course_pdf_id AND p.classroom_id = l.classroom_id
  JOIN class_sessions s ON s.id = l.session_id AND s.classroom_id = l.classroom_id
 WHERE l.id = ? AND l.session_id = ? AND l.classroom_id = ? AND l.as_slides = 1
   AND l.removed_at IS NULL AND p.removed_at IS NULL
"""


def _refuse(status: int, detail: str) -> HTTPException:
    return HTTPException(status_code=status, detail=detail, headers=NO_STORE)


@router.get("/api/class/{classroom_id}/sessions/{session_id}/slides/{link_id}.pdf")
def slide_pdf(session_id: int, link_id: int, granted: ViewGuard, request: Request, db: Db):
    classroom_id = granted.resource.id
    row = None
    if 0 < session_id < 2**63 and 0 < link_id < 2**63:
        row = db.execute(_SQL, (link_id, session_id, classroom_id)).fetchone()
    professor = granted.actor.kind == "professor"
    # 학생이 못 받는 것은 없는 것과 같은 응답이다(어떤 연결이 있는지 알리지 않는다)
    if row is None or not (professor or row["public"] or row["status"] == "live"):
        raise _refuse(404, NOT_FOUND)
    state = link_state(row["page_count"], row["first_page"], row["last_page"], row["backfill_status"])
    if state == "pending":
        raise _refuse(409, PENDING)
    store: PdfStore = request.app.state.pdf_store
    path = store.slice_path(classroom_id, link_id)
    if state != "ready" or not path.is_file():
        raise _refuse(410, CANNOT_OPEN)
    cache = LONG_CACHE if row["public"] else NO_CACHE
    return FileResponse(path, media_type="application/pdf", headers={"Cache-Control": cache, **SECURITY})
