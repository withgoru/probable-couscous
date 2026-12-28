"""복제할 때 회차와 슬라이드 묶음을 새 강좌로 복사한다(002 AC42, C5).

회차는 같은 이름·순서로 '예정' 상태가 된다. 위치, 시작·종료 시각, 보낸 항목은 복사하지 않는다.
살아 있는 묶음은 새 강좌의 새 번호로 생기고 파일은 `DeckStore.copy`가 둔다. 파일이 사라진 원본 묶음은 건너뛴다
(회차는 묶음 없이 생기고, 교수가 다시 올리면 된다). 묶음의 원래 파일 이름·크기·올린 시각은 그대로다.

005: 회차마다 퀴즈와 선택지를 문제·순서·정답 그대로 '준비됨'으로 복사한다(AC6). 열기·마감 시각, 응답,
보이는 퀴즈는 복사하지 않는다.

008: 오늘의 퀴즈 지정(`is_daily`)도 퀴즈와 함께 복사한다(AC27). 원본이 마감됐어도 복사본은 준비됨이고 지정이 따라간다.
회차마다 지정은 최대 하나라 새 회차의 고유 색인과 부딪히지 않는다. 새 퀴즈는 원본을 만든 순서대로 새 번호를 받고(목록은 번호 순서), 만든 시각은
회차처럼 복제한 시각이다.

011: 자료 포함이면 살아 있는 강좌 PDF와 회차 연결도 새 번호와 파일로 만든다(`copy_pdfs`). 연결은 언제나 비공개다.
자료 제외면 묶음, PDF, 연결을 만들지 않는다(AC25). 회차와 퀴즈는 어느 쪽이든 복사한다.

001 `classrooms`의 복제가 강좌를 만든 쓰기 트랜잭션 안에서 부른다. 실패하면 그 트랜잭션이 되돌려지고,
이미 둔 파일은 부른 쪽이 `copied`로 지운다.
"""

import os
import shutil
import sqlite3
from pathlib import Path

from app.deck_store import DeckStore
from app.publish_pdf import PdfStore

_SOURCE_SQL = """
SELECT s.id, s.title, s.sort_order,
       d.id AS deck_id, d.original_name, d.slide_count, d.size_bytes, d.uploaded_at
  FROM class_sessions s
  LEFT JOIN decks d ON d.session_id = s.id AND d.classroom_id = s.classroom_id AND d.removed_at IS NULL
 WHERE s.classroom_id = ?
 ORDER BY s.sort_order, s.id
"""


def copy_sessions(
    db: sqlite3.Connection,
    store: DeckStore,
    source_id: int,
    classroom_id: int,
    now: str,
    copied: list[int],
    with_decks: bool = True,
) -> dict[int, int]:
    """원본 강좌의 회차와 묶음을 새 강좌에 만든다. 파일을 둔 묶음 번호를 `copied`에 더한다.
    `{원본 회차 번호: 새 회차 번호}`를 돌려준다."""
    sessions: dict[int, int] = {}
    for row in db.execute(_SOURCE_SQL, (source_id,)).fetchall():
        session_id = db.execute(
            "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, ?, ?, ?)",
            (classroom_id, row["title"], row["sort_order"], now),
        ).lastrowid
        sessions[row["id"]] = session_id
        _copy_quizzes(db, source_id, row["id"], classroom_id, session_id, now)
        if not with_decks or row["deck_id"] is None or not store.exists(source_id, row["deck_id"]):
            continue
        deck_id = db.execute(
            "INSERT INTO decks(classroom_id, session_id, original_name, slide_count, size_bytes, uploaded_at) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            (classroom_id, session_id, row["original_name"], row["slide_count"], row["size_bytes"], row["uploaded_at"]),
        ).lastrowid
        copied.append(deck_id)
        store.copy(source_id, row["deck_id"], classroom_id, deck_id)
    return sessions


def _place(source: Path, dest: Path, made: list[Path]) -> None:
    """바뀌지 않는 PDF 파일을 새 자리에도 둔다. 같은 디스크면 하드 링크라 쓰기 잠금을 오래 잡지 않는다."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    made.append(dest)
    dest.unlink(missing_ok=True)  # 되돌린 번호가 남긴 파일
    try:
        os.link(source, dest)
    except OSError:
        shutil.copyfile(source, dest)


def copy_pdfs(
    db: sqlite3.Connection,
    store: PdfStore,
    source_id: int,
    classroom_id: int,
    sessions: dict[int, int],
    now: str,
    made: list[Path],
) -> None:
    """살아 있는 강좌 PDF와 회차 연결을 새 강좌에 만든다. 둔 파일을 `made`에 더한다.

    원본 파일이 없거나 읽을 수 없는 자료와 그 연결은 건너뛴다. `pending`은 `pending`으로 복사해 배경 작업이 만든다.
    """
    pdfs: dict[int, int] = {}
    for row in db.execute(
        "SELECT * FROM course_pdfs WHERE classroom_id = ? AND removed_at IS NULL "
        "AND backfill_status <> 'unreadable' ORDER BY id",
        (source_id,),
    ).fetchall():
        source = store.path(source_id, row["id"])
        if not source.is_file():
            continue
        pdfs[row["id"]] = db.execute(
            "INSERT INTO course_pdfs(classroom_id, original_name, size_bytes, page_count, backfill_status, "
            "uploaded_at) VALUES (?, ?, ?, ?, ?, ?)",
            (
                classroom_id, row["original_name"], row["size_bytes"], row["page_count"], row["backfill_status"],
                row["uploaded_at"],
            ),
        ).lastrowid
        _place(source, store.path(classroom_id, pdfs[row["id"]]), made)

    for link in db.execute(
        "SELECT * FROM session_pdf_links WHERE classroom_id = ? AND removed_at IS NULL "
        "AND backfill_status <> 'unreadable' ORDER BY id",
        (source_id,),
    ).fetchall():
        if link["course_pdf_id"] not in pdfs:
            continue
        source = store.slice_path(source_id, link["id"])
        ready = link["backfill_status"] == "ready" and source.is_file()
        link_id = db.execute(
            "INSERT INTO session_pdf_links(classroom_id, session_id, course_pdf_id, first_page, last_page, "
            "as_slides, public, slice_bytes, backfill_status, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
            (
                classroom_id, sessions[link["session_id"]], pdfs[link["course_pdf_id"]], link["first_page"],
                link["last_page"], link["as_slides"], link["slice_bytes"] if ready else None,
                "ready" if ready else "pending", now,
            ),
        ).lastrowid
        if ready:
            _place(source, store.slice_path(classroom_id, link_id), made)


def _copy_quizzes(
    db: sqlite3.Connection, source_id: int, source_session: int, classroom_id: int, session_id: int, now: str
) -> None:
    """원본 회차의 퀴즈를 새 회차에 '준비됨'으로 만든다. 선택지 자리와 정답 표시는 그대로다."""
    quizzes = db.execute(
        "SELECT id, kind, prompt, is_daily FROM quizzes WHERE classroom_id = ? AND session_id = ? ORDER BY id",
        (source_id, source_session),
    ).fetchall()
    for quiz in quizzes:
        quiz_id = db.execute(
            "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, is_daily, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            (classroom_id, session_id, quiz["kind"], quiz["prompt"], quiz["is_daily"], now),
        ).lastrowid
        db.execute(
            "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) "
            "SELECT ?, ?, position, label, is_correct FROM quiz_choices WHERE classroom_id = ? AND quiz_id = ? "
            "ORDER BY position",
            (classroom_id, quiz_id, source_id, quiz["id"]),
        )
