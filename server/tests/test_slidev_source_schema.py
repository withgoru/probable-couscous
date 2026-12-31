"""012 T001: 마이그레이션 0014(소스 저장소 연결, 동기화 기록, 회차 매핑)(AC1, AC9, AC15, C5~C7, C13)."""

import shutil
import sqlite3
from datetime import UTC, datetime

import pytest
from attendance_world import make_classroom as api_classroom
from attendance_world import make_session as api_session
from conftest import ORIGIN
from slidev_source_rows import TABLES, add_item, add_run, add_source_link, map_session
from test_course_pdf_schema import classroom, rows, session

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

NEW = "0014_slidev_repo_sync"
CLOCK = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
APPEND_ONLY = ("slidev_source_links", "slidev_sync_runs", "slidev_sync_items")


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, CLOCK)
    yield conn
    conn.close()


def seeded(db):
    c = classroom(db)
    s = session(db, c)
    link = add_source_link(db, c)
    run = add_run(db, c, link)
    item = add_item(db, c, run, session_id=s, deck_id=1)
    return c, s, link, run, item


def healthy(db):
    assert db.execute("PRAGMA foreign_key_check").fetchall() == []
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def test_0013_DB에_적용해도_기존_행이_그대로고_두_번_적용해도_같다(tmp_path):
    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem < NEW:
            shutil.copy(path, old / path.name)
    db = connect(tmp_path / "app.db")
    migrate(db, old, CLOCK)
    c = classroom(db)
    session(db, c)
    tables = ("classrooms", "class_sessions")
    before = {t: rows(db, t) for t in tables}

    assert migrate(db, MIGRATIONS_DIR, CLOCK) == [NEW]

    assert {t: rows(db, t) for t in tables} == before
    healthy(db)
    schema = [tuple(r) for r in db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")]
    assert migrate(db, MIGRATIONS_DIR, CLOCK) == []
    assert [tuple(r) for r in db.execute("SELECT type, name, sql FROM sqlite_master ORDER BY type, name")] == schema
    db.close()


@pytest.mark.constitution
@pytest.mark.parametrize("table", APPEND_ONLY)
def test_c6_기록_표는_고치거나_덮어쓸_수_없다(db, table):
    c, _, link, run, item = seeded(db)
    before = [tuple(r) for r in db.execute(f"SELECT * FROM {table}")]
    for sql in (f"UPDATE {table} SET created_at = '2027-01-01'", f"UPDATE OR REPLACE {table} SET id = id"):
        with pytest.raises(sqlite3.IntegrityError, match="추가만"):
            db.execute(sql)
    again = {
        "slidev_source_links": lambda verb: add_source_link(db, c, verb, id=link),
        "slidev_sync_runs": lambda verb: add_run(db, c, link, verb, id=run),
        "slidev_sync_items": lambda verb: add_item(db, c, run, verb, id=item),
    }[table]
    for verb in ("INSERT OR REPLACE", "REPLACE"):
        with pytest.raises(sqlite3.IntegrityError, match="추가만"):
            again(verb)
    assert [tuple(r) for r in db.execute(f"SELECT * FROM {table}")] == before


def test_회차_매핑은_강좌마다_키와_회차가_하나씩이다(db):
    c = classroom(db)
    s1, s2 = session(db, c), session(db, c)
    map_session(db, c, s1, "01-intro")
    for s, key in ((s2, "01-intro"), (s1, "02-next")):
        with pytest.raises(sqlite3.IntegrityError, match="UNIQUE"):
            map_session(db, c, s, key)
    other = classroom(db)
    map_session(db, other, session(db, other), "01-intro")  # 같은 키라도 다른 강좌는 된다


@pytest.mark.constitution
def test_c5_다른_강좌의_회차_연결_실행은_가리킬_수_없다(db):
    c, s, link, run, _ = seeded(db)
    other = classroom(db)
    other_link = add_source_link(db, other)
    other_run = add_run(db, other, other_link)
    for attempt in (
        lambda: map_session(db, other, s),
        lambda: add_run(db, other, link),
        lambda: add_item(db, other, run),
        lambda: add_item(db, other, other_run, session_id=s),
        lambda: add_item(db, c, run, session_id=999),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            attempt()


def test_값의_모양(db):
    c, _, link, run, _ = seeded(db)
    for attempt in (
        lambda: add_source_link(db, c, kind="other"),
        lambda: add_source_link(db, c, repo_name="no-slash"),
        lambda: add_source_link(db, c, reason="change"),  # reason은 끊기 행에만
        lambda: add_run(db, c, link, status="done"),
        lambda: add_run(db, c, link, commit_sha="abc"),
        lambda: add_run(db, c, link, commit_sha="g" * 40),
        lambda: add_run(db, c, link, added_count=-1),
        lambda: add_run(db, c, link, error_kind="GitHub 오류"),
        lambda: add_item(db, c, run, action="deleted"),
        lambda: add_item(db, c, run, source_key=""),
        lambda: add_item(db, c, run, reason_kind="Bad Code"),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            attempt()
    add_source_link(db, c, kind="disconnect", reason="change")
    add_run(db, c, link, status="partial", commit_sha="a" * 40, artifact_run_id=7, error_kind="rate_limited")
    for action in ("updated", "deferred_live", "deferred_pdf", "blocked_notes", "blocked_invalid", "unchanged"):
        add_item(db, c, run, action=action, reason_kind="notes_found")


@pytest.mark.constitution
def test_c5_c7_새_표에는_강좌_번호가_있고_개인정보_열이_없다(db):
    for table in TABLES:
        columns = {r["name"]: r for r in db.execute(f"PRAGMA table_info({table})")}
        assert columns["classroom_id"]["notnull"] == 1
        assert not {n for n in columns if "email" in n or "nickname" in n or n in ("name", "student_no", "membership_id")}


def test_동기화한_수업_전_회차를_지우면_매핑만_지워지고_기록은_남는다(world):
    prof, cid = api_classroom(world)
    sid = api_session(prof, cid)
    with world.db() as db:
        run = add_run(db, cid, add_source_link(db, cid))
        add_item(db, cid, run, session_id=sid)
        map_session(db, cid, sid)

    res = prof.delete(f"/api/classrooms/{cid}/sessions/{sid}", headers=ORIGIN)

    assert res.status_code == 204, res.text
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM slidev_session_links").fetchone()[0] == 0
        assert [r["session_id"] for r in db.execute("SELECT session_id FROM slidev_sync_items")] == [sid]
        healthy(db)
