"""008 T001: 마이그레이션 0012(결석 자동 면제 횟수, 오늘의 퀴즈 지정)와 C2·C6·C7 구조 회귀.

규칙
 1. 이어받기: 0011까지 적용하고 대표 행을 넣은 DB에 0012를 적용해도 행·번호·내용·색인·트리거가 그대로다.
 2. `classrooms.absence_exemption_limit`: 기본 2, 0~100만 받는다(AC24, AC25).
 3. `quizzes.is_daily`: 0/1, 회차마다 지정은 하나(부분 고유 색인, AC2). 연 퀴즈와 끝난 회차의 지정은 바꿀 수 없다(AC3).
    같은 값 쓰기는 통과한다(멱등). 복제(AC27)는 `is_daily = 1`인 준비됨 퀴즈를 넣는다.
 4. 필수 회귀 구조 반쪽: C6(점수·참여·응답률 열 없음), C2(공개 모듈이 새 열을 모른다), C7(전 표 이메일 스캔).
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
LATER = "2026-03-01T09:01:00+00:00"
APP_DIR = Path(__file__).resolve().parent.parent / "app"
NEW_MIGRATION = "0012_daily_participation"
CLOCK = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))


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


def make_session(db, classroom_id, order=1, status="scheduled"):
    started = NOW if status != "scheduled" else None
    return db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, status, created_at, first_started_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (classroom_id, f"{order}회차", order, status, NOW, started),
    ).lastrowid


def make_quiz(db, classroom_id, session_id, daily=0):
    return db.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at, is_daily) "
        "VALUES (?, ?, 'short', '질문', ?, ?)",
        (classroom_id, session_id, NOW, daily),
    ).lastrowid


def set_daily(db, quiz_id, value):
    db.execute("UPDATE quizzes SET is_daily = ? WHERE id = ?", (value, quiz_id))


def daily_of(db, quiz_id):
    return db.execute("SELECT is_daily FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()[0]


# --- 면제 횟수 -------------------------------------------------------------------------------


def test_exemption_limit_defaults_to_two_and_only_accepts_zero_to_one_hundred(db):
    c = make_classroom(db)
    assert db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == 2
    for ok in (0, 1, 100):
        db.execute("UPDATE classrooms SET absence_exemption_limit = ? WHERE id = ?", (ok, c))
    for bad in (-1, 101):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE classrooms SET absence_exemption_limit = ? WHERE id = ?", (bad, c))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE classrooms SET absence_exemption_limit = NULL WHERE id = ?", (c,))
    assert db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == 100


# --- 오늘의 퀴즈 지정 ------------------------------------------------------------------------


def test_is_daily_defaults_to_zero_and_only_accepts_zero_or_one(db):
    c = make_classroom(db)
    q = make_quiz(db, c, make_session(db, c))
    assert daily_of(db, q) == 0
    for bad in (2, -1):
        with pytest.raises(sqlite3.IntegrityError):
            set_daily(db, q, bad)
    with pytest.raises(sqlite3.IntegrityError):
        set_daily(db, q, None)


def test_a_session_has_at_most_one_daily_quiz_and_can_swap_it(db):
    c = make_classroom(db)
    s = make_session(db, c)
    other = make_session(db, c, order=2)
    a, b, elsewhere = make_quiz(db, c, s), make_quiz(db, c, s), make_quiz(db, c, other)
    set_daily(db, a, 1)
    with pytest.raises(sqlite3.IntegrityError, match="quizzes.session_id"):
        set_daily(db, b, 1)
    set_daily(db, elsewhere, 1)  # 다른 회차는 따로 하나씩
    set_daily(db, a, 0)  # 해제 뒤 교체
    set_daily(db, b, 1)
    assert (daily_of(db, a), daily_of(db, b), daily_of(db, elsewhere)) == (0, 1, 1)


def test_deleting_a_designated_ready_quiz_frees_the_slot(db):
    c = make_classroom(db)
    s = make_session(db, c)
    a, b = make_quiz(db, c, s), make_quiz(db, c, s)
    set_daily(db, a, 1)
    db.execute("DELETE FROM quizzes WHERE id = ?", (a,))
    set_daily(db, b, 1)
    assert daily_of(db, b) == 1


def test_designation_is_fixed_once_the_quiz_is_opened_but_same_value_passes(db):
    c = make_classroom(db)
    s = make_session(db, c, status="live")
    yes, no = make_quiz(db, c, s, daily=1), make_quiz(db, c, s)
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, yes))
    with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈의 오늘의 퀴즈 지정은 바꿀 수 없습니다"):
        set_daily(db, yes, 0)
    db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (LATER, yes))
    with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈"):
        set_daily(db, yes, 0)
    set_daily(db, yes, 1)  # 같은 값: 멱등
    assert daily_of(db, yes) == 1
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, no))
    with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈"):
        set_daily(db, no, 1)  # 연 퀴즈는 새로 지정할 수도 없다(이 회차에 다른 지정이 있어도 먼저 이 트리거)


def test_designation_cannot_change_in_an_ended_session_but_same_value_passes(db):
    c = make_classroom(db)
    s = make_session(db, c, status="live")
    a, b = make_quiz(db, c, s, daily=1), make_quiz(db, c, s)
    db.execute("UPDATE class_sessions SET status = 'ended', ended_at = ? WHERE id = ?", (LATER, s))
    with pytest.raises(sqlite3.IntegrityError, match="끝난 회차"):
        set_daily(db, a, 0)
    with pytest.raises(sqlite3.IntegrityError, match="끝난 회차"):
        set_daily(db, b, 1)
    set_daily(db, a, 1)  # 같은 값
    db.execute("DELETE FROM quizzes WHERE id = ?", (a,))  # 준비됨 퀴즈 지우기는 끝난 회차에서도 된다(005 AC25)
    assert db.execute("SELECT count(*) FROM quizzes WHERE session_id = ? AND is_daily = 1", (s,)).fetchone()[0] == 0


def test_a_ready_quiz_can_be_inserted_already_designated_for_cloning_but_not_opened(db):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s, daily=1)
    assert daily_of(db, q) == 1
    with pytest.raises(sqlite3.IntegrityError, match="준비됨"):
        db.execute(
            "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at, is_daily, opened_at) "
            "VALUES (?, ?, 'short', 'x', ?, 1, ?)",
            (c, make_session(db, c, order=2), NOW, NOW),
        )
    with pytest.raises(sqlite3.IntegrityError):  # 같은 회차에 지정을 둘 넣을 수 없다
        make_quiz(db, c, s, daily=1)


def test_existing_quiz_triggers_ignore_the_new_column(db):
    # 005 트리거가 새 열 때문에 막히거나 새 열 변경이 005 규칙을 건드리지 않는다
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    set_daily(db, q, 1)
    db.execute("UPDATE quizzes SET prompt = '고침' WHERE id = ?", (q,))
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
    with pytest.raises(sqlite3.IntegrityError, match="되돌릴 수 없습니다"):
        db.execute("UPDATE quizzes SET opened_at = NULL WHERE id = ?", (q,))


# --- 이어받기 ----------------------------------------------------------------------------------


def objects(conn):
    rows = conn.execute("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
    return {(r["type"], r["name"]): (r["tbl_name"], r["sql"]) for r in rows}


def dump(conn, table):
    return [tuple(r) for r in conn.execute(f"SELECT * FROM {table} ORDER BY id")]


def test_upgrading_from_0011_keeps_rows_and_existing_objects_and_is_idempotent(tmp_path):
    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem < NEW_MIGRATION:
            shutil.copy(path, old / path.name)
    conn = connect(tmp_path / "app.db")
    migrate(conn, old, CLOCK)
    c = make_classroom(conn)
    s = make_session(conn, c, status="live")
    q = conn.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'short', '질문', ?)",
        (c, s, NOW),
    ).lastrowid
    conn.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
    roster = conn.execute(
        "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at) "
        "VALUES (?, '2024001', '학생', 'a@x.kr', ?)",
        (c, NOW),
    ).lastrowid
    member = conn.execute(
        "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, '용감한 수달', ?)", (c, NOW)
    ).lastrowid
    conn.execute(
        "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, text, client_key, created_at) "
        "VALUES (?, ?, ?, ?, '답', 'k1', ?)",
        (c, s, q, member, NOW),
    )
    conn.execute(
        "INSERT INTO attendance_marks(classroom_id, session_id, roster_entry_id, kind, actor_kind, actor_ref, "
        "created_at) VALUES (?, ?, ?, 'manual_present', 'professor', 7, ?)",
        (c, s, roster, NOW),
    )
    conn.execute(
        "INSERT INTO events(classroom_id, type, actor_kind, actor_ref, payload, created_at) "
        "VALUES (?, 'quiz_created', 'professor', 1, '{}', ?)",
        (c, NOW),
    )
    before_objects = objects(conn)
    before = {
        t: dump(conn, t) for t in ("class_sessions", "events", "quiz_answers", "attendance_marks", "roster_entries")
    }
    before_quiz = [tuple(r)[:9] for r in conn.execute("SELECT * FROM quizzes")]

    assert migrate(conn, MIGRATIONS_DIR, CLOCK) == [NEW_MIGRATION, "0013_course_pdfs", "0014_slidev_repo_sync"]
    assert {t: dump(conn, t) for t in before} == before
    assert [tuple(r)[:9] for r in conn.execute("SELECT * FROM quizzes")] == before_quiz
    assert conn.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == 2
    assert daily_of(conn, q) == 0
    after_objects = objects(conn)
    assert {k: v for k, v in after_objects.items() if k in before_objects and k != ("table", "quizzes")
            and k != ("table", "classrooms")} == {
        k: v for k, v in before_objects.items() if k not in (("table", "quizzes"), ("table", "classrooms"))
    }
    assert {("index", "quizzes_one_daily"), ("trigger", "quizzes_daily_fixed_after_open"),
            ("trigger", "quizzes_daily_not_in_ended_session")} <= set(after_objects)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert migrate(conn, MIGRATIONS_DIR, CLOCK) == []  # 두 번째는 아무것도 하지 않는다
    conn.close()


# --- 필수 회귀 구조 반쪽 (constitution 표시) -----------------------------------------------------


@pytest.mark.constitution
def test_c6_no_table_stores_a_score_or_participation_or_rate(db):
    # 점수·응답 횟수·응답률은 읽을 때마다 계산하는 파생 값이다. 어느 표에도 저장하는 열이 없다
    tables = [r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
    offenders = [
        (t, r["name"])
        for t in tables
        for r in db.execute(f"PRAGMA table_info({t})")
        if re.search(r"(score|participation|rate|exempt)", r["name"], re.IGNORECASE) and r["name"] != "absence_exemption_limit"
    ]
    assert offenders == []
    assert not [t for t in tables if re.search(r"(score|participation)", t)]


@pytest.mark.constitution
def test_c2_publish_modules_never_name_the_new_columns():
    offenders = [
        (p.name, word)
        for p in sorted(APP_DIR.glob("publish*.py"))
        for word in ("is_daily", "absence_exemption_limit", "participation")
        if word in p.read_text()
    ]
    assert offenders == []


@pytest.mark.constitution
def test_c7_the_new_columns_hold_no_personal_data(db):
    # 새 열은 숫자뿐이고 허용 표 목록(이메일을 가져도 되는 표)이 늘지 않는다. 전 표 스캔은 test_c7_email_scan.py
    cols = {r["name"]: r["type"] for r in db.execute("PRAGMA table_info(classrooms)")}
    assert cols["absence_exemption_limit"] == "INTEGER"
    assert {r["name"]: r["type"] for r in db.execute("PRAGMA table_info(quizzes)")}["is_daily"] == "INTEGER"
    from test_c7_email_scan import ALLOWED

    assert ALLOWED == {
        "accounts", "roster_entries", "join_requests", "login_challenges", "mail_outbox", "classroom_assistants"
    }
