"""004 T001: 채팅 스키마(0005). 글, 숨김·복원 기록, 작성자 확인 기록, 채팅 모드 열.

C7(개인정보 열 없음)과 C5 분류는 `test_schema.py`가 모든 표에 대해 확인한다.
여기서는 DB가 직접 막아야 하는 규칙과 C6(추가만)을 본다.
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
APP_DIR = Path(__file__).resolve().parent.parent / "app"
CHAT_TABLES = ("chat_messages", "chat_moderation", "chat_listing", "identity_lookups")
REASONS = ("threat", "harassment", "self_harm", "illegal", "cheating")


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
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


def make_member(db, classroom_id, nickname="용감한 수달"):
    return db.execute(
        "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (classroom_id, nickname, NOW)
    ).lastrowid


def student_message(db, classroom_id, session_id, membership_id, key="k1", body="질문 있어요", visible_at=LATER):
    return db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, body, client_key, "
        "created_at, visible_at) VALUES (?, ?, 'student', ?, ?, ?, ?, ?)",
        (classroom_id, session_id, membership_id, body, key, NOW, visible_at),
    ).lastrowid


def professor_message(db, classroom_id, session_id, key="p1", body="좋은 질문입니다", github_id=7):
    return db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, github_id, body, client_key, created_at, "
        "visible_at) VALUES (?, ?, 'professor', ?, ?, ?, ?, ?)",
        (classroom_id, session_id, github_id, body, key, NOW, NOW),
    ).lastrowid


def moderate(db, classroom_id, session_id, message_id, action="hide"):
    return db.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, 'professor', 7, ?)",
        (classroom_id, session_id, message_id, action, NOW),
    ).lastrowid


def lookup(db, classroom_id, session_id, message_id, reason="threat"):
    return db.execute(
        "INSERT INTO identity_lookups(classroom_id, session_id, message_id, reason, github_id, created_at) "
        "VALUES (?, ?, ?, ?, 7, ?)",
        (classroom_id, session_id, message_id, reason, NOW),
    ).lastrowid


def seeded(db):
    """강좌·회차·학생 하나와, 학생 글에 숨김·작성자 확인이 하나씩 있는 상태."""
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    msg = student_message(db, c, s, m)
    db.execute(  # 007: 글마다 공개 순서 기록이 있다(수정·삭제 검사가 빈 표를 지나치지 않게)
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, 'post', 'student', ?, ?)",
        (c, s, msg, m, NOW),
    )
    moderate(db, c, s, msg)
    lookup(db, c, s, msg)
    return c, s, m, msg


# --- 필수 회귀 (constitution 표시) ---------------------------------------------------


@pytest.mark.constitution
def test_c6_chat_records_cannot_be_updated(db):
    seeded(db)
    for table in CHAT_TABLES:
        with pytest.raises(sqlite3.DatabaseError, match="추가만"):
            db.execute(f"UPDATE {table} SET classroom_id = classroom_id")


@pytest.mark.constitution
def test_c6_chat_records_cannot_be_overwritten_with_replace(db):
    c, s, m, msg = seeded(db)
    mod = db.execute("SELECT id FROM chat_moderation").fetchone()[0]
    look = db.execute("SELECT id FROM identity_lookups").fetchone()[0]
    attempts = [
        (  # 같은 번호로 글 바꿔치기
            ("INSERT OR REPLACE INTO chat_messages(id, classroom_id, session_id, author_kind, membership_id, body, "
            "client_key, created_at, visible_at) VALUES (?, ?, ?, 'student', ?, '바꾼 글', 'k9', ?, ?)"),
            (msg, c, s, m, NOW, LATER),
        ),
        (  # 같은 누름(client_key)으로 덮어쓰기
            ("INSERT OR REPLACE INTO chat_messages(classroom_id, session_id, author_kind, membership_id, body, "
            "client_key, created_at, visible_at) VALUES (?, ?, 'student', ?, '바꾼 글', 'k1', ?, ?)"),
            (c, s, m, NOW, LATER),
        ),
        (
            ("INSERT OR REPLACE INTO chat_moderation(id, classroom_id, session_id, message_id, action, actor_kind, "
            "actor_ref, created_at) VALUES (?, ?, ?, ?, 'restore', 'professor', 7, ?)"),
            (mod, c, s, msg, NOW),
        ),
        (
            ("INSERT OR REPLACE INTO identity_lookups(id, classroom_id, session_id, message_id, reason, github_id, "
            "created_at) VALUES (?, ?, ?, ?, 'cheating', 7, ?)"),
            (look, c, s, msg, NOW),
        ),
    ]
    for sql, args in attempts:
        with pytest.raises(sqlite3.IntegrityError, match="추가만"):
            db.execute(sql, args)
    assert db.execute("SELECT body FROM chat_messages WHERE id = ?", (msg,)).fetchone()[0] == "질문 있어요"
    assert db.execute("SELECT action FROM chat_moderation").fetchone()[0] == "hide"
    assert db.execute("SELECT reason FROM identity_lookups").fetchone()[0] == "threat"


@pytest.mark.constitution
def test_c6_only_the_purge_deletes_or_replaces_chat_records():
    # 채팅·조회 기록은 보관 6개월 정리 때만 지운다(사용자 결정, plan). 트리거로 막으면 정리도 못 하므로 코드로 고정한다
    forbidden = re.compile(
        r"(DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO|UPDATE)\s+(chat_messages|chat_moderation|"
        r"chat_listing|identity_lookups)",
        re.IGNORECASE,
    )
    # 표 이름을 변수로 넘기는 지우기(purge.py처럼 f"DELETE FROM {table}")도 잡는다. 다른 표를 지우는 문장이나
    # 문자열 replace() 같은 것은 잡지 않는다(채팅 모듈과 identity.py가 거짓으로 걸리지 않게, T001 리뷰)
    names = re.compile(r"(chat_messages|chat_moderation|chat_listing|identity_lookups)")
    destructive = re.compile(r"DELETE\s+FROM\s+\{|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE", re.IGNORECASE)
    offenders = []
    for path in sorted(APP_DIR.rglob("*.py")):
        if path.name == "purge.py":
            continue
        text = path.read_text(encoding="utf-8")
        if forbidden.search(text) or (names.search(text) and destructive.search(text)):
            offenders.append(path.name)
    assert offenders == [], f"채팅·조회 기록을 고치거나 지우는 코드가 정리 작업 밖에 있다: {offenders}"


@pytest.mark.constitution
def test_c7_chat_tables_are_checked_for_personal_data(db):
    # test_schema.py의 C7 검사가 새 표를 실제로 훑는지, 그리고 이 표들에는 이름 종류의 열이 하나도 없는지
    names = {r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(CHAT_TABLES) <= names
    for table in CHAT_TABLES:
        cols = [r["name"] for r in db.execute(f"PRAGMA table_info({table})")]
        assert "classroom_id" in cols
        assert not [c for c in cols if re.search(r"(email|student|name|phone|roster)", c)]


@pytest.mark.constitution
def test_c9_identity_lookup_log_stores_no_student_identity(db):
    # 작성자 확인 결과(학번·이름)는 응답에서만 보이고 기록에 남기지 않는다(AC28). 멤버십 번호도 넣지 않는다
    cols = {r["name"] for r in db.execute("PRAGMA table_info(identity_lookups)")}
    assert cols == {"id", "classroom_id", "session_id", "message_id", "reason", "github_id", "created_at"}


# --- 채팅 모드 열 ----------------------------------------------------------------------


def test_chat_mode_columns_default_free_and_projector_accepts_only_0_or_1(db):
    # 채팅 모드(자유·승인제·읽기 전용)의 값 검사는 007 스키마 시험(test_chat_moderation_schema)이 한다
    c = make_classroom(db)
    s = make_session(db, c)
    assert db.execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == "free"
    row = db.execute("SELECT chat_mode, chat_on_projector FROM class_sessions WHERE id = ?", (s,)).fetchone()
    assert tuple(row) == ("free", 0)
    for value in (1, 0):
        db.execute("UPDATE class_sessions SET chat_on_projector = ? WHERE id = ?", (value, s))
    for bad in (2, -1, None):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE class_sessions SET chat_on_projector = ? WHERE id = ?", (bad, s))


# --- 글 ------------------------------------------------------------------------------


def test_one_message_per_press_per_author(db):
    # 다시 누른 글은 두 번 기록되지 않는다(오류 표). 같은 키라도 다른 작성자·다른 회차는 따로다
    c = make_classroom(db)
    s1, s2 = make_session(db, c, 1), make_session(db, c, 2)
    a, b = make_member(db, c, "가"), make_member(db, c, "나")
    student_message(db, c, s1, a, key="k1")
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, c, s1, a, key="k1")
    student_message(db, c, s1, b, key="k1")
    student_message(db, c, s2, a, key="k1")
    professor_message(db, c, s1, key="k1")
    with pytest.raises(sqlite3.IntegrityError):
        professor_message(db, c, s1, key="k1")
    professor_message(db, c, s1, key="k1", github_id=8)  # 다른 교수 계정(관리자는 005)


def test_student_and_professor_with_the_same_number_and_key_do_not_block_each_other(db):
    # 멤버십 번호와 GitHub 계정 번호는 같은 수 공간이다. 작성자 종류가 키에 있어야 서로의 글을 막지 않는다
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    student_message(db, c, s, m, key="same")
    professor_message(db, c, s, key="same", github_id=m)


def test_unique_index_alone_still_blocks_a_repeated_press(db):
    # 덮어쓰기 막기 트리거가 먼저 막으므로, 트리거를 걷어 내고 유일 색인만으로도 막히는지 본다(마지막 방어선)
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    db.execute("DROP TRIGGER chat_messages_no_replace")
    student_message(db, c, s, m, key="k1")
    professor_message(db, c, s, key="p1")
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, c, s, m, key="k1")
    with pytest.raises(sqlite3.IntegrityError):
        professor_message(db, c, s, key="p1")
    student_message(db, c, s, m, key="dup")
    professor_message(db, c, s, key="dup", github_id=m)  # 같은 번호라도 작성자 종류가 다르면 된다


def test_message_author_must_match_its_kind(db):
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    base = (
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, body, client_key, "
        "created_at, visible_at) VALUES (?, ?, ?, ?, ?, '글', ?, ?, ?)"
    )
    bad = [
        ("student", None, None, "k"),  # 학생 글에 멤버십이 없다
        ("student", m, 7, "k"),  # 학생 글에 교수 계정이 붙었다
        ("professor", None, None, "k"),  # 교수 글에 계정이 없다
        ("professor", m, 7, "k"),  # 교수 글에 멤버십이 붙었다
        ("admin", None, 7, "k"),  # 없는 작성자 종류(조교는 005)
        ("student", m, None, ""),  # 빈 client_key
        ("student", m, None, "k" * 65),  # client_key는 64자까지
        ("student", m, None, None),  # client_key가 없다
    ]
    for kind, member, github, key in bad:
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(base, (c, s, kind, member, github, key, NOW, LATER))
    db.execute(base, (c, s, "student", m, None, "k" * 64, NOW, LATER))  # 64자는 된다


def test_message_body_is_1_to_200_characters_and_not_blank(db):
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    student_message(db, c, s, m, key="a", body="가" * 200)
    student_message(db, c, s, m, key="b", body="👍🏽" * 100)  # 코드 포인트 200개
    for n, bad in enumerate(("", "   ", "가" * 201, "👍🏽" * 100 + "가"), start=1):
        with pytest.raises(sqlite3.IntegrityError):
            student_message(db, c, s, m, key=f"bad{n}", body=bad)


def test_message_becomes_visible_no_earlier_than_it_was_sent(db):
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, c, s, m, key="early", visible_at="2026-03-01T08:59:59+00:00")
    student_message(db, c, s, m, key="same", visible_at=NOW)  # 같은 순간은 된다(교수 글)
    # 글자 비교가 아니라 시각 비교다: 09:00:05Z는 18:00+09:00(= 09:00Z)보다 늦다
    student_message(db, c, s, m, key="offset", visible_at="2026-03-01T18:00:05+09:00")
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, c, s, m, key="offset-early", visible_at="2026-03-01T17:59:59+09:00")


def test_message_body_must_be_text(db):
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, c, s, m, key="blob", body="질문".encode())


def test_message_points_to_a_session_and_membership_of_the_same_classroom(db):
    a, b = make_classroom(db, "A"), make_classroom(db, "B")
    sa = make_session(db, a)
    other = make_member(db, b)
    with pytest.raises(sqlite3.IntegrityError):
        student_message(db, a, sa, other)
    with pytest.raises(sqlite3.IntegrityError):
        professor_message(db, b, sa)


# --- 숨김·복원과 작성자 확인 ---------------------------------------------------------------


def test_moderation_and_lookups_point_to_a_student_message_of_the_same_session(db):
    c = make_classroom(db)
    s1, s2 = make_session(db, c, 1), make_session(db, c, 2)
    m = make_member(db, c)
    msg = student_message(db, c, s1, m)
    prof = professor_message(db, c, s1)
    other = make_classroom(db, "B")
    for record in (moderate, lookup):
        record(db, c, s1, msg)
        with pytest.raises(sqlite3.IntegrityError):  # 다른 회차로 적을 수 없다
            record(db, c, s2, msg)
        with pytest.raises(sqlite3.IntegrityError):  # 다른 강좌로 적을 수 없다
            record(db, other, s1, msg)
        with pytest.raises(sqlite3.IntegrityError):  # 없는 글
            record(db, c, s1, msg + 999)
        with pytest.raises(sqlite3.IntegrityError, match="학생 글"):  # 교수 글은 숨기거나 확인하지 않는다
            record(db, c, s1, prof)


def test_moderation_action_is_hide_or_restore_and_stacks(db):
    c = make_classroom(db)
    s = make_session(db, c)
    msg = student_message(db, c, s, make_member(db, c))
    for action in ("hide", "restore", "hide"):  # 기록은 몇 번이든 쌓인다(상태는 마지막 기록)
        moderate(db, c, s, msg, action)
    with pytest.raises(sqlite3.IntegrityError):
        moderate(db, c, s, msg, "delete")


def test_lookup_reason_is_one_of_the_five(db):
    c = make_classroom(db)
    s = make_session(db, c)
    msg = student_message(db, c, s, make_member(db, c))
    for reason in REASONS:
        lookup(db, c, s, msg, reason)  # 같은 글을 다시 확인하면 다시 기록된다(AC27)
    for bad in ("", "other", "욕설", None):
        with pytest.raises(sqlite3.IntegrityError):
            lookup(db, c, s, msg, bad)


# --- 정리와 마이그레이션 --------------------------------------------------------------------


def test_records_can_still_be_deleted_for_the_retention_purge(db):
    # 사용자 결정: 보관 6개월 정리 때 지운다. 순서는 작성자 확인 → 공개 순서 → 숨김 기록 → 글
    c, *_ = seeded(db)
    for table in ("identity_lookups", "chat_listing", "chat_moderation", "chat_messages"):
        db.execute(f"DELETE FROM {table} WHERE classroom_id = ?", (c,))
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_upgrading_from_0004_keeps_existing_classrooms_and_sessions_in_free_mode(tmp_path):
    old = tmp_path / "old"
    old.mkdir()
    for name in ("0001_core_schema.sql", "0002_class_sessions.sql", "0003_deck_visibility.sql", "0004_attendance.sql"):
        shutil.copy(MIGRATIONS_DIR / name, old / name)
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    conn = connect(tmp_path / "app.db")
    migrate(conn, old, clock)
    c = make_classroom(conn)
    s = make_session(conn, c)
    assert migrate(conn, MIGRATIONS_DIR, clock)[:2] == ["0005_chat", "0006_chat_recent"]  # 뒤 스펙의 파일이 이어 붙는다
    assert conn.execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (c,)).fetchone()[0] == "free"
    row = conn.execute("SELECT chat_mode, chat_on_projector FROM class_sessions WHERE id = ?", (s,)).fetchone()
    assert tuple(row) == ("free", 0)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    assert migrate(conn, MIGRATIONS_DIR, clock) == []  # 두 번째는 아무것도 하지 않는다
    conn.close()
