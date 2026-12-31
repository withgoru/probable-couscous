"""011 T007: 마이그레이션 0013(강좌 PDF, 회차 연결)과 006 회차 PDF 이전(AC26, AC22, C5, C7)."""

import shutil
import sqlite3
from datetime import UTC, datetime

import pytest

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

NEW = "0013_course_pdfs"
CLOCK = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
NOW = "2026-03-01T09:00:00+00:00"


def classroom(db) -> int:
    n = db.execute("SELECT COUNT(*) FROM classrooms").fetchone()[0]
    db.execute("INSERT OR IGNORE INTO professors(github_id, login, created_at) VALUES (1, 'p', ?)", (NOW,))
    return db.execute(
        "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) VALUES (1, 'c', ?, ?)",
        (f"token-{n}-{'x' * 20}", NOW),
    ).lastrowid


def session(db, c) -> int:
    n = db.execute("SELECT COUNT(*) FROM class_sessions").fetchone()[0]
    return db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, 's', ?, ?)",
        (c, n + 1, NOW),
    ).lastrowid


def old_pdf(db, c, s, name="a.pdf", size=10) -> int:
    return db.execute(
        "INSERT INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at) "
        "VALUES (?, ?, ?, ?, ?)",
        (c, s, name, size, NOW),
    ).lastrowid


def course_pdf(db, c, **extra) -> int:
    values = {"classroom_id": c, "original_name": "a.pdf", "size_bytes": 1, "uploaded_at": NOW}
    return insert(db, "course_pdfs", values | extra)


def link(db, c, s, p, **extra) -> int:
    values = {"classroom_id": c, "session_id": s, "course_pdf_id": p, "first_page": 1, "created_at": NOW}
    return insert(db, "session_pdf_links", values | extra)


def insert(db, table, values) -> int:
    marks = ", ".join("?" * len(values))
    sql = f"INSERT INTO {table}({', '.join(values)}) VALUES ({marks})"
    return db.execute(sql, tuple(values.values())).lastrowid


def deck(db, c, s, removed=None) -> int:
    return db.execute(
        "INSERT INTO decks(classroom_id, session_id, original_name, slide_count, size_bytes, uploaded_at, "
        "removed_at) VALUES (?, ?, 'd.zip', 1, 1, ?, ?)",
        (c, s, NOW, removed),
    ).lastrowid


def rows(db, table):
    return [dict(r) for r in db.execute(f"SELECT * FROM {table} ORDER BY id")]


def old_database(tmp_path) -> sqlite3.Connection:
    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem < NEW:
            shutil.copy(path, old / path.name)
    conn = connect(tmp_path / "app.db")
    migrate(conn, old, CLOCK)
    return conn


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, CLOCK)
    yield conn
    conn.close()


def test_006의_살아_있는_PDF만_같은_번호로_옮긴다(tmp_path):
    db = old_database(tmp_path)
    c = classroom(db)
    s1, s2, s3 = session(db, c), session(db, c), session(db, c)
    gone = old_pdf(db, c, s1, "gone.pdf")
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, gone))
    live1 = old_pdf(db, c, s1, "one.pdf", 111)
    live2 = old_pdf(db, c, s2, "two.pdf", 222)
    newest_removed = old_pdf(db, c, s3, "three.pdf")
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, newest_removed))
    before = rows(db, "session_pdfs")

    assert migrate(db, MIGRATIONS_DIR, CLOCK) == [NEW, "0014_slidev_repo_sync"]

    assert rows(db, "session_pdfs") == before
    assert rows(db, "course_pdfs") == [
        {
            "id": pid, "classroom_id": c, "original_name": name, "size_bytes": size, "page_count": None,
            "backfill_status": "pending", "uploaded_at": NOW, "removed_at": None,
        }
        for pid, name, size in ((live1, "one.pdf", 111), (live2, "two.pdf", 222))
    ]
    assert rows(db, "session_pdf_links") == [
        {
            "id": pid, "classroom_id": c, "session_id": sid, "course_pdf_id": pid, "first_page": 1,
            "last_page": None, "as_slides": 0, "public": 0, "slice_bytes": None,
            "backfill_status": "pending", "created_at": NOW, "removed_at": None,
        }
        for pid, sid in ((live1, s1), (live2, s2))
    ]
    # 지운 006 PDF의 번호도 다시 쓰지 않는다(지난 공개 선택, 브라우저에 남은 회차 PDF와 겹치지 않게)
    assert course_pdf(db, c) > newest_removed
    assert link(db, c, s3, course_pdf(db, c)) > newest_removed
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert migrate(db, MIGRATIONS_DIR, CLOCK) == []
    db.close()


def test_지운_번호는_다시_쓰지_않는다(db):
    c = classroom(db)
    s = session(db, c)
    p = course_pdf(db, c)
    first = link(db, c, s, p)
    db.execute("DELETE FROM session_pdf_links")
    db.execute("DELETE FROM course_pdfs")
    again = course_pdf(db, c)
    assert again > p and link(db, c, s, again) > first


def test_회차마다_살아_있는_연결은_하나다(db):
    c = classroom(db)
    s = session(db, c)
    p = course_pdf(db, c)
    first = link(db, c, s, p)
    with pytest.raises(sqlite3.IntegrityError):
        link(db, c, s, p)
    with pytest.raises(sqlite3.IntegrityError):
        insert(db, "session_pdf_links", {
            "id": first, "classroom_id": c, "session_id": s, "course_pdf_id": p, "first_page": 1,
            "created_at": NOW,
        })
    db.execute("UPDATE session_pdf_links SET removed_at = ? WHERE id = ?", (NOW, first))
    assert link(db, c, s, p) != first


def test_다른_강좌의_회차나_PDF는_가리킬_수_없다(db):
    mine, other = classroom(db), classroom(db)
    s, p = session(db, mine), course_pdf(db, mine)
    other_s, other_p = session(db, other), course_pdf(db, other)
    for c, sid, pid in ((mine, other_s, p), (mine, s, other_p), (other, s, p)):
        with pytest.raises(sqlite3.IntegrityError):
            link(db, c, sid, pid)


def test_묶음과_수업용_PDF는_함께_있을_수_없다(db):
    c = classroom(db)
    p = course_pdf(db, c)
    with_deck = session(db, c)
    deck(db, c, with_deck)
    with pytest.raises(sqlite3.IntegrityError):
        link(db, c, with_deck, p, as_slides=1)
    shared = link(db, c, with_deck, p)  # 공개용 연결은 된다
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE session_pdf_links SET as_slides = 1 WHERE id = ?", (shared,))

    with_pdf = session(db, c)
    link(db, c, with_pdf, p, as_slides=1)
    with pytest.raises(sqlite3.IntegrityError):
        deck(db, c, with_pdf)
    hidden = deck(db, c, with_pdf, removed=NOW)  # 올리는 중인 묶음은 지운 상태로 먼저 생긴다
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE decks SET removed_at = NULL WHERE id = ?", (hidden,))


def test_공개는_수업용_연결만_된다(db):
    c = classroom(db)
    p = course_pdf(db, c)
    with pytest.raises(sqlite3.IntegrityError):
        link(db, c, session(db, c), p, public=1)
    one = link(db, c, session(db, c), p, as_slides=1, public=1)
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE session_pdf_links SET as_slides = 0 WHERE id = ?", (one,))
    db.execute("UPDATE session_pdf_links SET as_slides = 0, public = 0 WHERE id = ?", (one,))


@pytest.mark.parametrize(
    ("table", "column", "value"),
    [
        ("course_pdfs", "page_count", 3),
        ("session_pdf_links", "last_page", 3),
        ("session_pdf_links", "slice_bytes", 30),
    ],
)
def test_빈_값은_한_번만_채운다(db, table, column, value):
    c = classroom(db)
    p = course_pdf(db, c)
    ids = {"course_pdfs": p, "session_pdf_links": link(db, c, session(db, c), p)}
    sql = f"UPDATE {table} SET {column} = ? WHERE id = ?"
    db.execute(sql, (value, ids[table]))
    db.execute(sql, (value, ids[table]))  # 같은 값 다시 쓰기는 바뀌는 것이 아니다
    for other in (value + 1, None):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql, (other, ids[table]))


@pytest.mark.parametrize("table", ["course_pdfs", "session_pdf_links"])
@pytest.mark.parametrize("final", ["ready", "unreadable"])
def test_상태는_pending에서_한_번만_바뀐다(db, table, final):
    c = classroom(db)
    p = course_pdf(db, c)
    ids = {"course_pdfs": p, "session_pdf_links": link(db, c, session(db, c), p)}
    sql = f"UPDATE {table} SET backfill_status = ? WHERE id = ?"
    db.execute(sql, (final, ids[table]))
    for other in ("pending", "ready" if final == "unreadable" else "unreadable"):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql, (other, ids[table]))


def test_나머지_값은_바꿀_수_없고_지움_표시는_되돌릴_수_없다(db):
    c = classroom(db)
    p = course_pdf(db, c)
    one = link(db, c, session(db, c), p)
    for sql in (
        "UPDATE course_pdfs SET original_name = 'b.pdf'",
        "UPDATE course_pdfs SET size_bytes = 9",
        "UPDATE session_pdf_links SET first_page = 2",
        f"UPDATE session_pdf_links SET course_pdf_id = {course_pdf(db, c)}",
    ):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql)
    for table, row in (("course_pdfs", p), ("session_pdf_links", one)):
        db.execute(f"UPDATE {table} SET removed_at = ? WHERE id = ?", (NOW, row))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(f"UPDATE {table} SET removed_at = NULL WHERE id = ?", (row,))


def test_범위_값의_모양(db):
    c = classroom(db)
    p = course_pdf(db, c)
    for extra in ({"first_page": 0}, {"first_page": 3, "last_page": 2}, {"backfill_status": "done"}):
        with pytest.raises(sqlite3.IntegrityError):
            link(db, c, session(db, c), p, **extra)


@pytest.mark.constitution
def test_c5_c7_새_표에는_강좌_번호가_있고_개인정보_열이_없다(db):
    for table in ("course_pdfs", "session_pdf_links"):
        columns = {r["name"] for r in db.execute(f"PRAGMA table_info({table})")}
        assert "classroom_id" in columns
        assert not {c for c in columns if "email" in c or c in ("name", "student_no", "membership_id")}
