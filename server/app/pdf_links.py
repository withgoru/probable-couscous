"""011 회차와 강좌 PDF의 연결을 읽는 곳. 회차 목록, 강좌 PDF API, 회차 PDF API, 공개 준비가 함께 쓴다.

여기서는 읽기만 한다. 다른 모듈을 가져오지 않는다(순환 가져오기를 막는다).
"""

import sqlite3

OUT_OF_RANGE = "out_of_range"

_SQL = """
SELECT l.*, p.original_name, p.page_count, p.uploaded_at
  FROM session_pdf_links l
  JOIN course_pdfs p ON p.id = l.course_pdf_id AND p.classroom_id = l.classroom_id
 WHERE l.classroom_id = ? AND l.removed_at IS NULL AND p.removed_at IS NULL
"""


def live_link(db: sqlite3.Connection, classroom_id: int, session_id: int) -> sqlite3.Row | None:
    return db.execute(_SQL + " AND l.session_id = ?", (classroom_id, session_id)).fetchone()


def live_links(db: sqlite3.Connection, classroom_id: int) -> list[sqlite3.Row]:
    return db.execute(_SQL + " ORDER BY l.session_id", (classroom_id,)).fetchall()


def link_state(page_count: int | None, first: int, last: int | None, status: str) -> str:
    """`ready`, `pending`(만드는 중), `unreadable`(다시 올려야 함), `out_of_range`(범위를 다시 지정해야 함)."""
    if page_count is not None and max(first, last or first) > page_count:
        return OUT_OF_RANGE
    return status


def slide_count(first: int, last: int | None, page_count: int | None) -> int:
    """PDF 수업 슬라이드의 장 수. 회차 PDF의 1쪽이 시작 쪽이다(AC13)."""
    return (last or page_count or first) - first + 1


def pdf_deck(link_id: int, first: int, last: int | None, page_count: int | None, status: str,
             public: int, size_bytes: int | None, has_file: bool) -> dict:
    """수업 상태의 `deck`(`kind: pdf`). `id`는 연결 번호다(수업용 경로 `…/slides/{id}.pdf`)."""
    return {
        "id": link_id,
        "kind": "pdf",
        "slide_count": slide_count(first, last, page_count),
        "available": has_file and link_state(page_count, first, last, status) == "ready",
        "public": bool(public),
        "size_bytes": size_bytes,
    }


def link_item(row: sqlite3.Row) -> dict:
    last = row["last_page"] or row["page_count"]
    return {
        "link_id": row["id"],
        "pdf_id": row["course_pdf_id"],
        "original_name": row["original_name"],
        "first_page": row["first_page"],
        "last_page": last,
        "page_count": row["page_count"],
        "as_slides": bool(row["as_slides"]),
        "public": bool(row["public"]),
        "size_bytes": row["slice_bytes"],
        "status": link_state(row["page_count"], row["first_page"], row["last_page"], row["backfill_status"]),
    }
