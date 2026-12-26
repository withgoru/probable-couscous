"""007 T001: 마이그레이션 0010·0011(채팅 3단 모드, 행위자 일반화, 공개 순서 기록, 금칙어, 조교)과 C6·C7 스키마 검사.

두 부분이다.
 1. 이어받기: 0009까지 적용하고 대표 행을 넣은 DB에 0010·0011을 적용해도 행·번호·내용·색인·트리거가 그대로다(plan 위험 1).
 2. 새 규칙: 새 표·열이 DB에서 직접 막는 것(추가만, 전이, 상한, 작성자 종류)과 이메일 열 범위.
"""

import re
import shutil
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

NOW = "2026-03-01T09:00:00+00:00"
LATER = "2026-03-01T09:00:05+00:00"
CLOCK = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
LAST_OLD = "0009_classroom_deleted"
NEW_MIGRATIONS = ("0010_chat_moderation", "0011_assistants")


# --- 이어받기(plan 위험 1) -------------------------------------------------------------


def old_schema_dir(tmp_path: Path) -> Path:
    """0009까지의 마이그레이션만 든 폴더."""
    target = tmp_path / "old_migrations"
    target.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem <= LAST_OLD:
            shutil.copy(path, target / path.name)
    return target


def objects(conn: sqlite3.Connection) -> set[tuple[str, str]]:
    rows = conn.execute("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    return {(r["type"], r["name"]) for r in rows}


def dump(conn: sqlite3.Connection, sql: str) -> list[tuple]:
    return [tuple(r) for r in conn.execute(sql)]


def seed_old(conn: sqlite3.Connection) -> None:
    """0009 스키마에 대표 행을 넣는다. 새 열에 옮겨질 값(읽기 전용, 숨김 기록, 처리 기록)을 일부러 섞는다."""
    conn.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (NOW,))
    conn.execute(
        "INSERT INTO classrooms(id, owner_github_id, name, invite_token, created_at, chat_start_read_only) "
        "VALUES (1, 7, '알고리즘', 'tok-a', ?, 1), (2, 7, '자료구조', 'tok-b', ?, 0)",
        (NOW, NOW),
    )
    conn.execute(
        "INSERT INTO class_sessions(id, classroom_id, title, sort_order, status, created_at, first_started_at, "
        "chat_read_only, chat_on_projector) VALUES (1, 1, '1회차', 1, 'live', ?, ?, 1, 1), "
        "(2, 1, '2회차', 2, 'scheduled', ?, NULL, 0, 0), (3, 2, '1회차', 1, 'ended', ?, ?, 0, 0)",
        (NOW, NOW, NOW, NOW, NOW),
    )
    conn.execute(
        "INSERT INTO memberships(id, classroom_id, nickname, created_at) VALUES (1, 1, '수달', ?), (2, 1, '너구리', ?)",
        (NOW, NOW),
    )
    conn.execute(
        "INSERT INTO roster_entries(id, classroom_id, student_no, name, email_norm, created_at) "
        "VALUES (1, 1, '2024001', '홍길동', 'a@x.kr', ?), (2, 1, '2024002', '김철수', 'b@x.kr', ?)",
        (NOW, NOW),
    )
    # 글: 학생 둘, 교수 하나. 같은 번호 공간(멤버십 1, 계정 7)이어도 서로 막지 않는다
    conn.execute(
        "INSERT INTO chat_messages(id, classroom_id, session_id, author_kind, membership_id, github_id, body, "
        "client_key, created_at, visible_at) VALUES "
        "(1, 1, 1, 'student', 1, NULL, '질문 있어요', 'k1', ?, ?), "
        "(2, 1, 1, 'professor', NULL, 7, '답변입니다', 'p1', ?, ?), "
        "(3, 1, 1, 'student', 2, NULL, '저도요', 'k2', ?, ?)",
        (NOW, LATER, NOW, NOW, NOW, LATER),
    )
    conn.execute(
        "INSERT INTO chat_moderation(id, classroom_id, session_id, message_id, action, github_id, created_at) "
        "VALUES (1, 1, 1, 1, 'hide', 7, ?), (2, 1, 1, 1, 'restore', 7, ?), (3, 1, 1, 3, 'hide', 7, ?)",
        (NOW, LATER, LATER),
    )
    conn.execute(
        "INSERT INTO identity_lookups(id, classroom_id, session_id, message_id, reason, github_id, created_at) "
        "VALUES (1, 1, 1, 3, 'threat', 7, ?)",
        (NOW,),
    )
    # 출석: 요청 → 승인·거절 처리, 코드 출석과 수기 기록
    conn.execute(
        "INSERT INTO attendance_requests(id, classroom_id, session_id, roster_entry_id, membership_id, reason, "
        "created_at) VALUES (1, 1, 1, 1, 1, '지각', ?), (2, 1, 1, 2, 2, '고장', ?)",
        (NOW, NOW),
    )
    conn.execute(
        "INSERT INTO attendance_decisions(request_id, classroom_id, decision, github_id, decided_at) "
        "VALUES (1, 1, 'approved', 7, ?), (2, 1, 'rejected', 7, ?)",
        (NOW, LATER),
    )
    conn.execute(
        "INSERT INTO attendance_marks(id, classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind, "
        "actor_ref, request_id, client_key, created_at) VALUES "
        "(1, 1, 1, 1, NULL, 'request_approved', 'professor', 7, 1, NULL, ?), "
        "(2, 1, 1, 2, 2, 'code', 'student', 2, NULL, 'a2', ?), "
        "(3, 1, 1, 2, NULL, 'manual_absent', 'professor', 7, NULL, NULL, ?)",
        (NOW, NOW, LATER),
    )
    conn.execute(
        "INSERT INTO events(id, classroom_id, type, actor_kind, actor_ref, subject_roster_entry_id, payload, "
        "created_at) VALUES (1, 1, 'chat_mode_changed', 'professor', 7, NULL, '{\"read_only\": true}', ?), "
        "(2, 1, 'attendance_extended', 'professor', 7, NULL, '{}', ?), (3, 2, 'pii_purged', 'system', NULL, NULL, '{}', ?)",
        (NOW, NOW, NOW),
    )


# 옮겨 담는 표의 모든 행(번호 포함). 열 이름이 바뀌는 표는 새 이름으로 같은 값을 읽는다
OLD_VIEWS = {
    "events": "SELECT id, classroom_id, type, actor_kind, actor_ref, subject_roster_entry_id, payload, created_at "
    "FROM events ORDER BY id",
    "attendance_marks": "SELECT id, classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind, "
    "actor_ref, request_id, client_key, created_at FROM attendance_marks ORDER BY id",
    "attendance_requests": "SELECT * FROM attendance_requests ORDER BY id",
    "identity_lookups": "SELECT * FROM identity_lookups ORDER BY id",
    "chat_messages": "SELECT id, classroom_id, session_id, author_kind, membership_id, github_id, body, client_key, "
    "created_at, visible_at FROM chat_messages ORDER BY id",
}


@pytest.fixture
def upgraded(tmp_path):
    """(0009에서의 행 덤프, 0009 객체, 0010·0011을 적용한 DB)."""
    conn = connect(tmp_path / "app.db")
    migrate(conn, old_schema_dir(tmp_path), CLOCK)
    seed_old(conn)
    before = {name: dump(conn, sql) for name, sql in OLD_VIEWS.items()}
    before["chat_moderation"] = dump(
        conn,
        "SELECT id, classroom_id, session_id, message_id, action, 'professor', github_id, created_at "
        "FROM chat_moderation ORDER BY id",
    )
    before["attendance_decisions"] = dump(
        conn,
        "SELECT request_id, classroom_id, decision, 'professor', github_id, decided_at FROM attendance_decisions "
        "ORDER BY request_id",
    )
    old_objects = objects(conn)
    assert all(rows for rows in before.values())  # 시드가 비지 않았다
    applied = migrate(conn, MIGRATIONS_DIR, CLOCK)
    assert applied[: len(NEW_MIGRATIONS)] == list(NEW_MIGRATIONS)  # 뒤 마이그레이션(0012~)이 더 있어도 0010·0011이 먼저다
    yield before, old_objects, conn
    conn.close()


@pytest.mark.constitution
def test_upgrade_keeps_every_row_number_and_value(upgraded):
    before, _, conn = upgraded
    after = {name: dump(conn, sql) for name, sql in OLD_VIEWS.items()}
    after["chat_moderation"] = dump(
        conn,
        "SELECT id, classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at "
        "FROM chat_moderation ORDER BY id",
    )
    after["attendance_decisions"] = dump(
        conn,
        "SELECT request_id, classroom_id, decision, actor_kind, actor_ref, decided_at FROM attendance_decisions "
        "ORDER BY request_id",
    )
    assert after == before


@pytest.mark.constitution
def test_upgrade_keeps_every_index_and_trigger_and_adds_the_new_ones(upgraded):
    _, old_objects, conn = upgraded
    now = objects(conn)
    assert old_objects - now == set(), f"사라진 객체: {old_objects - now}"
    added = {name for kind, name in now - old_objects}
    assert {
        "chat_listing", "chat_filter_words", "classroom_assistants", "assistant_challenges", "assistant_logins",
    } <= added  # fmt: skip


@pytest.mark.constitution
def test_upgrade_passes_database_checks(upgraded):
    _, _, conn = upgraded
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1  # 마이그레이션이 끝나면 다시 켜진다


@pytest.mark.constitution
def test_upgrade_twice_is_the_same(upgraded):
    _, _, conn = upgraded
    snapshot = objects(conn)
    rows = dump(conn, "SELECT * FROM chat_listing ORDER BY id")
    assert migrate(conn, MIGRATIONS_DIR, CLOCK) == []
    assert objects(conn) == snapshot
    assert dump(conn, "SELECT * FROM chat_listing ORDER BY id") == rows
    versions = [r["version"] for r in conn.execute("SELECT version FROM schema_migrations")]
    assert versions[9:11] == list(NEW_MIGRATIONS)


def test_upgrade_moves_the_read_only_flags_into_the_three_level_mode(upgraded):
    _, _, conn = upgraded
    assert dump(conn, "SELECT id, chat_start_mode FROM classrooms ORDER BY id") == [(1, "read_only"), (2, "free")]
    assert dump(conn, "SELECT id, chat_mode, chat_on_projector FROM class_sessions ORDER BY id") == [
        (1, "read_only", 1),
        (2, "free", 0),
        (3, "free", 0),
    ]
    for table, old in (("classrooms", "chat_start_read_only"), ("class_sessions", "chat_read_only")):
        assert old not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}


def test_upgrade_gives_every_old_message_a_post_row_in_message_order(upgraded):
    _, _, conn = upgraded
    rows = dump(
        conn, "SELECT message_id, kind, actor_kind, actor_ref, created_at FROM chat_listing ORDER BY id"
    )
    assert rows == [
        (1, "post", "student", 1, NOW),
        (2, "post", "professor", 7, NOW),
        (3, "post", "student", 2, NOW),
    ]


def test_upgrade_keeps_the_append_only_triggers_working(upgraded):
    _, _, conn = upgraded
    for table in ("events", "attendance_marks", "attendance_decisions", "chat_messages", "chat_moderation"):
        with pytest.raises(sqlite3.DatabaseError, match="추가만"):
            conn.execute(f"UPDATE {table} SET classroom_id = classroom_id")
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        conn.execute("DELETE FROM events")
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        conn.execute(
            "INSERT OR REPLACE INTO events(id, classroom_id, type, actor_kind, payload, created_at) "
            "VALUES (1, 1, 'forged', 'system', '{}', ?)",
            (NOW,),
        )
    assert conn.execute("SELECT type FROM events WHERE id = 1").fetchone()[0] == "chat_mode_changed"


# --- 새 규칙 -----------------------------------------------------------------------------


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, CLOCK)
    yield conn
    conn.close()


def make_classroom(db, name="알고리즘"):
    owner = abs(hash(name)) % 10_000 + 2
    db.execute("INSERT OR IGNORE INTO professors(github_id, login, created_at) VALUES (?, 'p', ?)", (owner, NOW))
    return db.execute(
        "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) VALUES (?, ?, ?, ?)",
        (owner, name, f"tok-{name}", NOW),
    ).lastrowid


def make_session(db, classroom_id, order=1):
    return db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, ?, ?, ?)",
        (classroom_id, f"{order}회차", order, NOW),
    ).lastrowid


def make_member(db, classroom_id, nickname="수달"):
    return db.execute(
        "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (classroom_id, nickname, NOW)
    ).lastrowid


def message(db, c, s, kind="student", key="k1", member=None, github=None, assistant=None, body="글"):
    return db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, assistant_id, "
        "body, client_key, created_at, visible_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (c, s, kind, member, github, assistant, body, key, NOW, LATER),
    ).lastrowid


def student_message(db, c, s, m, key="k1"):
    return message(db, c, s, "student", key, member=m)


def listing(db, c, s, msg, kind, actor_kind="professor", actor_ref=7):
    return db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (c, s, msg, kind, actor_kind, actor_ref, NOW),
    ).lastrowid


def scene(db):
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    return c, s, m


def assistant(db, c, name="조교", email="ta@x.kr", removed_at=None):
    return db.execute(
        "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at, removed_at) VALUES (?, ?, ?, ?, ?)",
        (c, name, email, NOW, removed_at),
    ).lastrowid


def columns(db, table):
    return [r["name"] for r in db.execute(f"PRAGMA table_info({table})")]


# 채팅 모드 ---------------------------------------------------------------------------


def test_mode_columns_default_to_free_and_accept_only_the_three_values(db):
    c, s, _ = scene(db)
    assert db.execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == "free"
    assert db.execute("SELECT chat_mode FROM class_sessions WHERE id = ?", (s,)).fetchone()[0] == "free"
    for value in ("approval", "read_only", "free"):
        db.execute("UPDATE classrooms SET chat_start_mode = ? WHERE id = ?", (value, c))
        db.execute("UPDATE class_sessions SET chat_mode = ? WHERE id = ?", (value, s))
    for bad in ("moderated", "", None, 1):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE classrooms SET chat_start_mode = ? WHERE id = ?", (bad, c))
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE class_sessions SET chat_mode = ? WHERE id = ?", (bad, s))


# 행위자 일반화 -----------------------------------------------------------------------


def test_events_accept_the_assistant_actor_and_stay_append_only(db):
    c, _, _ = scene(db)
    db.execute(
        "INSERT INTO events(classroom_id, type, actor_kind, actor_ref, payload, created_at) "
        "VALUES (?, 'chat_mode_changed', 'assistant', 3, '{}', ?)",
        (c, NOW),
    )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT INTO events(classroom_id, type, actor_kind, payload, created_at) VALUES (?, 'x', 'robot', '{}', ?)",
            (c, NOW),
        )
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("UPDATE events SET type = 'y'")
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("DELETE FROM events")


def test_attendance_marks_allow_assistants_only_for_manual_changes(db):
    c, s, m = scene(db)
    roster = db.execute(
        "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at) VALUES (?, '1', '이름', 'a@x.kr', ?)",
        (c, NOW),
    ).lastrowid
    sql = (
        "INSERT INTO attendance_marks(classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind, "
        "actor_ref, client_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    db.execute(sql, (c, s, roster, None, "manual_present", "assistant", 3, None, NOW))
    db.execute(sql, (c, s, roster, None, "manual_absent", "professor", 7, None, LATER))
    with pytest.raises(sqlite3.IntegrityError):  # 코드 출석은 학생 본인만
        db.execute(sql, (c, s, roster, m, "code", "assistant", m, "k", NOW))
    with pytest.raises(sqlite3.IntegrityError):  # 수기 기록은 학생이 할 수 없다
        db.execute(sql, (c, s, roster, None, "manual_present", "student", m, None, NOW))
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("UPDATE attendance_marks SET kind = kind")


def test_attendance_decisions_record_who_decided_by_kind_and_number(db):
    c, s, m = scene(db)
    roster = db.execute(
        "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at) VALUES (?, '1', '이름', 'a@x.kr', ?)",
        (c, NOW),
    ).lastrowid
    req = db.execute(
        "INSERT INTO attendance_requests(classroom_id, session_id, roster_entry_id, membership_id, reason, created_at) "
        "VALUES (?, ?, ?, ?, '지각', ?)",
        (c, s, roster, m, NOW),
    ).lastrowid
    sql = (
        "INSERT INTO attendance_decisions(request_id, classroom_id, decision, actor_kind, actor_ref, decided_at) "
        "VALUES (?, ?, 'approved', ?, ?, ?)"
    )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(sql, (req, c, "student", 1, NOW))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(sql, (req, c, "assistant", None, NOW))
    db.execute(sql, (req, c, "assistant", 3, NOW))
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute(sql, (req, c, "professor", 7, NOW))
    assert "github_id" not in columns(db, "attendance_decisions")


def test_chat_moderation_records_who_acted_and_still_refuses_non_student_messages(db):
    c, s, m = scene(db)
    msg = student_message(db, c, s, m)
    sql = (
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)"
    )
    db.execute(sql, (c, s, msg, "hide", "assistant", 3, NOW))
    db.execute(sql, (c, s, msg, "restore", "professor", 7, LATER))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(sql, (c, s, msg, "hide", "student", m, NOW))
    assert "github_id" not in columns(db, "chat_moderation")
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("UPDATE chat_moderation SET action = 'hide'")


@pytest.mark.constitution
def test_c6_c9_professor_and_assistant_messages_can_be_neither_hidden_nor_looked_up(db):
    c, s, m = scene(db)
    prof = message(db, c, s, "professor", "p1", github=7)
    ta = message(db, c, s, "assistant", "t1", assistant=3)
    hide = (
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, 'hide', 'professor', 7, ?)"
    )
    look = (
        "INSERT INTO identity_lookups(classroom_id, session_id, message_id, reason, github_id, created_at) "
        "VALUES (?, ?, ?, 'threat', 7, ?)"
    )
    for msg in (prof, ta):
        with pytest.raises(sqlite3.DatabaseError, match="학생 글에만"):
            db.execute(hide, (c, s, msg, NOW))
        with pytest.raises(sqlite3.DatabaseError, match="학생 글에만"):
            db.execute(look, (c, s, msg, NOW))
    student = student_message(db, c, s, m)
    db.execute(hide, (c, s, student, NOW))
    db.execute(look, (c, s, student, NOW))


# 글: 조교 작성자 ----------------------------------------------------------------------


def test_assistant_message_needs_only_an_assistant_number(db):
    c, s, m = scene(db)
    message(db, c, s, "assistant", "t1", assistant=3)
    bad = [
        {"kind": "assistant"},  # 번호가 없다
        {"kind": "assistant", "assistant": 3, "member": m},
        {"kind": "assistant", "assistant": 3, "github": 7},
        {"kind": "student", "member": m, "assistant": 3},
        {"kind": "professor", "github": 7, "assistant": 3},
        {"kind": "admin", "assistant": 3},
    ]
    for n, kwargs in enumerate(bad):
        with pytest.raises(sqlite3.IntegrityError):
            message(db, c, s, key=f"bad{n}", **kwargs)


def test_assistant_press_dedup_includes_the_assistant_number(db):
    c, s, m = scene(db)
    message(db, c, s, "assistant", "same", assistant=3)
    with pytest.raises(sqlite3.IntegrityError):
        message(db, c, s, "assistant", "same", assistant=3)
    message(db, c, s, "assistant", "same", assistant=4)  # 다른 조교
    message(db, c, s, "assistant", "num", assistant=m)
    message(db, c, s, "student", "num", member=m)  # 같은 번호라도 작성자 종류가 다르면 된다
    with pytest.raises(sqlite3.IntegrityError, match="추가만"):
        db.execute(
            "INSERT OR REPLACE INTO chat_messages(classroom_id, session_id, author_kind, assistant_id, body, "
            "client_key, created_at, visible_at) VALUES (?, ?, 'assistant', 3, '바꾼 글', 'same', ?, ?)",
            (c, s, NOW, LATER),
        )


# 공개 순서 기록 ----------------------------------------------------------------------


@pytest.mark.constitution
def test_c6_chat_listing_cannot_be_updated_or_overwritten(db):
    c, s, m = scene(db)
    msg = student_message(db, c, s, m)
    row = listing(db, c, s, msg, "post", "student", m)
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("UPDATE chat_listing SET kind = kind")
    with pytest.raises(sqlite3.IntegrityError, match="추가만"):
        db.execute(
            "INSERT OR REPLACE INTO chat_listing(id, classroom_id, session_id, message_id, kind, actor_kind, "
            "actor_ref, created_at) VALUES (?, ?, ?, ?, 'hold', 'professor', 7, ?)",
            (row, c, s, msg, NOW),
        )
    assert db.execute("SELECT kind FROM chat_listing WHERE id = ?", (row,)).fetchone()[0] == "post"


@pytest.mark.constitution
def test_c6_chat_listing_transitions_are_enforced_by_the_database(db):
    c, s, m = scene(db)
    first, second, third = (student_message(db, c, s, m, key=f"k{i}") for i in range(3))

    # 승인제 글: hold(처음) → approve. 승인은 마지막 행이 hold일 때만
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, first, "approve")  # 행이 없다
    listing(db, c, s, first, "hold", "system", None)
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, first, "hold")  # 이미 보류
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, first, "post", "student", m)  # 글마다 post는 처음 한 번
    listing(db, c, s, first, "approve")
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, first, "approve")  # 두 번 승인하지 않는다
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, first, "hold")  # 승인한 글을 다시 보류하지 않는다

    # 자유 모드 글: post → hold(승인제로 전환) → approve
    listing(db, c, s, second, "post", "student", m)
    listing(db, c, s, second, "hold", "professor", 7)
    listing(db, c, s, second, "approve", "assistant", 3)

    # post 뒤에는 바로 approve할 수 없다
    listing(db, c, s, third, "post", "student", m)
    with pytest.raises(sqlite3.DatabaseError, match="전이"):
        listing(db, c, s, third, "approve")


def test_chat_listing_actor_rules_and_same_classroom_pointer(db):
    c, s, m = scene(db)
    msg = student_message(db, c, s, m)
    listing(db, c, s, msg, "hold", "system", None)  # 시스템 행은 행위자 번호가 없다
    other = student_message(db, c, s, m, key="k2")
    with pytest.raises(sqlite3.IntegrityError):
        listing(db, c, s, other, "post", "professor", None)  # 시스템이 아니면 번호가 있어야 한다
    with pytest.raises(sqlite3.IntegrityError):
        listing(db, c, s, other, "post", "robot", 1)
    with pytest.raises(sqlite3.IntegrityError):
        listing(db, c, s, other, "reject", "professor", 7)
    c2 = make_classroom(db, "다른강좌")
    with pytest.raises(sqlite3.IntegrityError):  # 다른 강좌로 적을 수 없다
        listing(db, c2, s, other, "post", "student", m)


def test_chat_listing_has_the_indexes_the_reads_need(db):
    names = {r["name"] for r in db.execute("PRAGMA index_list(chat_listing)")}
    assert {"chat_listing_latest", "chat_listing_by_session"} <= names


# 금칙어 ------------------------------------------------------------------------------


def word(db, c, text, key=None, removed_at=None, removed_by=None):
    return db.execute(
        "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref, "
        "removed_at, removed_by_ref) VALUES (?, ?, ?, ?, 'professor', 7, ?, ?)",
        (c, text, key or text.casefold(), NOW, removed_at, removed_by),
    ).lastrowid


def test_filter_words_are_2_to_50_characters_and_unique_among_live_words(db):
    c, _, _ = scene(db)
    word(db, c, "금칙")
    word(db, c, "가" * 50)
    for bad in ("가", "", "  ", "가" * 51, b"bytes"):
        with pytest.raises(sqlite3.IntegrityError):
            word(db, c, bad, key="x")
    with pytest.raises(sqlite3.IntegrityError):
        word(db, c, "금칙")  # 같은 낱말
    word(db, c, "ABC", key="abc")
    with pytest.raises(sqlite3.IntegrityError):
        word(db, c, "abc", key="abc")  # 대소문자만 다르면 같은 낱말(정리한 열쇠가 같다)
    word(db, make_classroom(db, "다른강좌"), "금칙")  # 강좌마다 따로 센다


def test_filter_word_limit_is_100_live_words_per_classroom(db):
    c, _, _ = scene(db)
    for n in range(100):
        word(db, c, f"낱말{n:03d}")
    with pytest.raises(sqlite3.DatabaseError, match="100개"):
        word(db, c, "낱말100")
    word(db, make_classroom(db, "다른강좌"), "낱말000")  # 다른 강좌는 따로 센다
    first = db.execute("SELECT id FROM chat_filter_words ORDER BY id LIMIT 1").fetchone()[0]
    db.execute("UPDATE chat_filter_words SET removed_at = ?, removed_by_ref = 7 WHERE id = ?", (NOW, first))
    word(db, c, "낱말100")  # 지운 낱말은 세지 않는다
    with pytest.raises(sqlite3.DatabaseError, match="100개"):
        word(db, c, "낱말101")


def test_filter_word_removal_is_a_one_way_soft_delete(db):
    c, _, _ = scene(db)
    w = word(db, c, "금칙")
    with pytest.raises(sqlite3.DatabaseError):
        db.execute("UPDATE chat_filter_words SET word = '바꿈' WHERE id = ?", (w,))
    with pytest.raises(sqlite3.IntegrityError):  # 지운 시각과 지운 사람은 함께 채운다
        db.execute("UPDATE chat_filter_words SET removed_at = ? WHERE id = ?", (NOW, w))
    db.execute("UPDATE chat_filter_words SET removed_at = ?, removed_by_ref = 7 WHERE id = ?", (NOW, w))
    with pytest.raises(sqlite3.DatabaseError):  # 되살리지 않는다
        db.execute("UPDATE chat_filter_words SET removed_at = NULL, removed_by_ref = NULL WHERE id = ?", (w,))
    word(db, c, "금칙")  # 지운 뒤에는 같은 낱말을 다시 등록할 수 있다(새 행)
    with pytest.raises(sqlite3.IntegrityError, match="추가만|UNIQUE|덮어"):
        db.execute(
            "INSERT OR REPLACE INTO chat_filter_words(id, classroom_id, word, word_key, created_at, created_by_kind, "
            "created_by_ref) VALUES (?, ?, '바꿈', '바꿈', ?, 'professor', 7)",
            (w, c, NOW),
        )
    with pytest.raises(sqlite3.IntegrityError, match="덮어"):
        db.execute(
            "INSERT OR REPLACE INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, "
            "created_by_ref) VALUES (?, '금칙', '금칙', ?, 'professor', 7)",
            (c, NOW),
        )


# 조교 ---------------------------------------------------------------------------------


def test_assistant_limit_is_5_live_assistants_per_classroom(db):
    c, _, _ = scene(db)
    ids = [assistant(db, c, f"조교{n}", f"ta{n}@x.kr") for n in range(5)]
    with pytest.raises(sqlite3.DatabaseError, match="5명"):
        assistant(db, c, "여섯째", "ta5@x.kr")
    assistant(db, make_classroom(db, "다른강좌"), "다른", "ta0@x.kr")  # 다른 강좌는 따로 센다, 같은 이메일도 된다
    db.execute("UPDATE classroom_assistants SET removed_at = ? WHERE id = ?", (NOW, ids[0]))
    assistant(db, c, "여섯째", "ta5@x.kr")  # 해제한 조교는 세지 않는다
    with pytest.raises(sqlite3.DatabaseError, match="5명"):
        assistant(db, c, "일곱째", "ta6@x.kr")


def test_assistant_email_is_unique_among_live_ones_and_can_be_registered_again_after_removal(db):
    c, _, _ = scene(db)
    first = assistant(db, c)
    with pytest.raises(sqlite3.IntegrityError):
        assistant(db, c, "다른 이름")
    with pytest.raises(sqlite3.IntegrityError, match="덮어"):
        db.execute(
            "INSERT OR REPLACE INTO classroom_assistants(classroom_id, name, email_norm, created_at) "
            "VALUES (?, '덮음', 'ta@x.kr', ?)",
            (c, NOW),
        )
    db.execute("UPDATE classroom_assistants SET removed_at = ? WHERE id = ?", (NOW, first))
    again = assistant(db, c)
    assert again != first  # 새 행: 해제 전의 기록은 이전 번호에 남는다


def test_assistant_name_and_removal_rules(db):
    c, _, _ = scene(db)
    for bad in ("", "   ", "가" * 51, None):
        with pytest.raises(sqlite3.IntegrityError):
            assistant(db, c, bad, f"{abs(hash(str(bad)))}@x.kr")
    assistant(db, c, "가" * 50, "long@x.kr")
    a = assistant(db, c)
    with pytest.raises(sqlite3.DatabaseError):  # 이름·이메일·강좌는 바꾸지 않는다
        db.execute("UPDATE classroom_assistants SET email_norm = 'z@x.kr' WHERE id = ?", (a,))
    db.execute("UPDATE classroom_assistants SET removed_at = ? WHERE id = ?", (NOW, a))
    with pytest.raises(sqlite3.DatabaseError):  # 해제는 되돌리지 않는다
        db.execute("UPDATE classroom_assistants SET removed_at = NULL WHERE id = ?", (a,))


def test_assistant_invite_token_is_unique_when_set_and_may_be_empty_for_many(db):
    a, b = make_classroom(db, "A"), make_classroom(db, "B")
    assert db.execute("SELECT assistant_invite_token FROM classrooms WHERE id = ?", (a,)).fetchone()[0] is None
    db.execute("UPDATE classrooms SET assistant_invite_token = 'same' WHERE id = ?", (a,))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE classrooms SET assistant_invite_token = 'same' WHERE id = ?", (b,))
    # 학생 초대 토큰과는 다른 열이라 같은 값이어도 서로 풀리지 않는다
    db.execute("UPDATE classrooms SET assistant_invite_token = 'tok-B' WHERE id = ?", (a,))


def test_assistant_challenges_and_logins_point_to_an_assistant_of_the_same_classroom(db):
    a, b = make_classroom(db, "A"), make_classroom(db, "B")
    ta = assistant(db, a)
    device = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES ('d1', ?)", (NOW,)).lastrowid
    challenge = (
        "INSERT INTO assistant_challenges(classroom_id, assistant_id, device_id, nonce, created_at, expires_at) "
        "VALUES (?, ?, ?, 'n', ?, ?)"
    )
    login = (
        "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at) "
        "VALUES (?, ?, ?, ?, 1, ?)"
    )
    db.execute(challenge, (a, ta, device, NOW, LATER))
    db.execute(login, (a, ta, device, "t1", NOW))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(challenge, (b, ta, device, NOW, LATER))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(login, (b, ta, device, "t2", NOW))
    with pytest.raises(sqlite3.IntegrityError):  # 로그인 토큰은 겹치지 않는다
        db.execute(login, (a, ta, device, "t1", NOW))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "UPDATE assistant_challenges SET status = 'done' WHERE assistant_id = ?", (ta,)
        )
    # 코드는 저장하지 않는다(서버 비밀값과 챌린지 번호·난수에서 계산한다)
    assert not [c for c in columns(db, "assistant_challenges") if "code" in c]
    assert "nonce" in columns(db, "assistant_challenges")


# C7: 이메일 열 범위 ---------------------------------------------------------------------


NEW_TABLES = (
    "chat_listing", "chat_filter_words", "classroom_assistants", "assistant_challenges", "assistant_logins",
)  # fmt: skip
EMAILISH = re.compile(r"(email|mail|address)")
ACTOR_TABLES = ("events", "attendance_marks", "attendance_decisions", "chat_moderation", "chat_messages", "chat_listing")


@pytest.mark.constitution
def test_c7_only_classroom_assistants_email_norm_is_an_email_column_among_the_new_tables(db):
    found = {
        (table, col)
        for table in NEW_TABLES + ACTOR_TABLES
        for col in columns(db, table)
        if EMAILISH.search(col)
    }
    assert found == {("classroom_assistants", "email_norm")}


@pytest.mark.constitution
def test_c5_new_tables_carry_classroom_id_and_assistant_rows_hold_no_student_columns(db):
    for table in NEW_TABLES:
        cols = {r["name"]: r for r in db.execute(f"PRAGMA table_info({table})")}
        assert cols["classroom_id"]["notnull"] == 1, table
    for table in ("assistant_challenges", "assistant_logins", "chat_listing", "chat_filter_words"):
        assert not [c for c in columns(db, table) if re.search(r"(student|roster|name|phone|account)", c)], table
    assert set(columns(db, "classroom_assistants")) == {
        "id", "classroom_id", "name", "email_norm", "created_at", "removed_at",
    }  # fmt: skip
