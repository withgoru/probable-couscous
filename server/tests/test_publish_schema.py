"""006 T001: 공개 스키마(0008). PDF, 저장소 연결, 공개 시도와 결과.

C7(개인정보 열 없음)과 C5 분류는 `test_schema.py`가 모든 표에 대해 확인한다.
여기서는 DB가 직접 막아야 하는 규칙과 C6(연결·시도·결과는 추가만, PDF는 지움 표시만)을 본다.
"""

import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

NOW = "2026-03-01T09:00:00+00:00"
LATER = "2026-03-01T09:01:00+00:00"
APP_DIR = Path(__file__).resolve().parent.parent / "app"
PUBLISH_TABLES = ("session_pdfs", "publish_links", "publish_attempts", "publish_results")
APPEND_ONLY = ("publish_links", "publish_attempts", "publish_results")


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


def add_pdf(db, c, s, name="slides.pdf", size=1000):
    return db.execute(
        "INSERT INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at) VALUES (?, ?, ?, ?, ?)",
        (c, s, name, size, NOW),
    ).lastrowid


def add_link(db, c, kind="connect", repo="withgoru/lecture", reason=None, installation=11, repo_id=22):
    return db.execute(
        "INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, reason, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (c, kind, installation, repo_id, repo, reason, NOW),
    ).lastrowid


def add_attempt(db, c, s, link, kind="publish", folder="published/c1/s1-week-1", token=None, selection="[]"):
    token = token or f"tok{db.execute('SELECT COUNT(*) FROM publish_attempts').fetchone()[0]}-" + "x" * 16
    return db.execute(
        "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (c, s, kind, link, folder, selection, token, NOW),
    ).lastrowid


def add_result(db, c, attempt, outcome="succeeded", sha="a" * 40, files="[]", error=None):
    return db.execute(
        "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, files, error_kind, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (c, attempt, outcome, sha, files, error, NOW),
    ).lastrowid


def seeded(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    attempt = add_attempt(db, c, s, link)
    result = add_result(db, c, attempt)
    return c, s, link, attempt, result


# --- 필수 회귀 (constitution 표시) ---------------------------------------------------


@pytest.mark.constitution
def test_c7_publish_tables_have_no_personal_data_columns(db):
    names = {r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(PUBLISH_TABLES) <= names
    for table in PUBLISH_TABLES:
        cols = [r["name"] for r in db.execute(f"PRAGMA table_info({table})")]
        assert "classroom_id" in cols  # C5
        assert not [c for c in cols if re.search(r"(email|student|nick|phone|roster|member|account)", c)]
        assert "name" not in cols and "real_name" not in cols


@pytest.mark.constitution
def test_c7_exact_columns_of_the_append_only_tables(db):
    # 열이 늘면 개인정보가 들어갈 자리가 생기므로 목록을 고정한다. 바꾸려면 이 테스트와 plan을 함께 고친다
    def cols(table):
        return {r["name"] for r in db.execute(f"PRAGMA table_info({table})")}

    assert cols("publish_links") == {
        "id", "classroom_id", "kind", "installation_id", "repo_id", "repo_name", "reason", "created_at"
    }
    assert cols("publish_attempts") == {
        "id", "classroom_id", "session_id", "kind", "link_id", "folder", "selection", "token", "created_at"
    }
    assert cols("publish_results") == {
        "id", "classroom_id", "attempt_id", "outcome", "commit_sha", "files", "error_kind", "created_at"
    }
    assert cols("session_pdfs") == {
        "id", "classroom_id", "session_id", "original_name", "size_bytes", "uploaded_at", "removed_at"
    }


@pytest.mark.constitution
@pytest.mark.parametrize("table", APPEND_ONLY)
def test_c6_append_only_tables_cannot_be_updated(db, table):
    seeded(db)
    column = {"publish_links": "repo_name", "publish_attempts": "folder", "publish_results": "outcome"}[table]
    value = {"publish_links": "x/y", "publish_attempts": "published/z", "publish_results": "failed"}[table]
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute(f"UPDATE {table} SET {column} = ?", (value,))
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute(f"UPDATE {table} SET created_at = ?", (LATER,))


@pytest.mark.constitution
def test_c6_append_only_tables_cannot_be_overwritten_with_replace(db):
    c, s, link, attempt, result = seeded(db)
    forged = [
        (
            ("INSERT OR REPLACE INTO publish_links(id, classroom_id, kind, installation_id, repo_id, repo_name, created_at) "
            "VALUES (?, ?, 'connect', 1, 2, 'a/b', ?)"),
            (link, c, NOW),
        ),
        (
            ("INSERT OR REPLACE INTO publish_attempts(id, classroom_id, session_id, kind, link_id, folder, selection, "
            "token, created_at) VALUES (?, ?, ?, 'publish', ?, 'published/c1/s1-week-1', '[]', 'forged-token-0000000000', ?)"),
            (attempt, c, s, link, NOW),
        ),
        (  # 같은 번호로
            ("INSERT OR REPLACE INTO publish_results(id, classroom_id, attempt_id, outcome, error_kind, created_at) "
            "VALUES (?, ?, ?, 'failed', 'unknown', ?)"),
            (result, c, attempt, NOW),
        ),
        (  # 같은 시도의 결과(고유 색인 충돌로 이전 행이 지워지는 길)
            ("INSERT OR REPLACE INTO publish_results(classroom_id, attempt_id, outcome, error_kind, created_at) "
            "VALUES (?, ?, 'failed', 'unknown', ?)"),
            (c, attempt, NOW),
        ),
        (  # 같은 시도 표식(고유 색인 충돌)
            ("INSERT OR REPLACE INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, "
            "token, created_at) VALUES (?, ?, 'publish', ?, 'published/c1/s1-week-1', '[]', "
            "(SELECT token FROM publish_attempts WHERE id = ?), ?)"),
            (c, s, link, attempt, NOW),
        ),
    ]
    for sql, args in forged:
        with pytest.raises(sqlite3.IntegrityError, match="추가만"):
            db.execute(sql, args)
    assert db.execute("SELECT outcome FROM publish_results").fetchall()[0][0] == "succeeded"
    assert db.execute("SELECT COUNT(*) FROM publish_attempts").fetchone()[0] == 1
    assert db.execute("SELECT COUNT(*) FROM publish_links").fetchone()[0] == 1


# 지우는 코드는 보관 6개월 정리(purge.py)뿐이어야 한다. 트리거로 막으면 정리도 못 하므로 소스를 검사한다(004·005와 같다)
_REMOVE = re.compile(
    r"(DELETE\s+FROM\s+(session_pdfs|publish_links|publish_attempts|publish_results)\b"
    r"|INSERT\s+OR\s+REPLACE\s+INTO\s+(session_pdfs|publish_links|publish_attempts|publish_results)\b"
    r"|REPLACE\s+INTO\s+(session_pdfs|publish_links|publish_attempts|publish_results)\b)",
    re.IGNORECASE,
)
_UPDATE = re.compile(r"UPDATE\s+(publish_links|publish_attempts|publish_results)\b", re.IGNORECASE)
_NAMES = re.compile(r"""["'](session_pdfs|publish_links|publish_attempts|publish_results)["']""")
_DYNAMIC = re.compile(r"DELETE\s+FROM\s+\{", re.IGNORECASE)
_PDF_UPDATE_OTHER = re.compile(r"UPDATE\s+session_pdfs\s+SET\s+(?!removed_at\s*=)", re.IGNORECASE)


def publish_row_offender(name: str, text: str) -> bool:
    if name == "purge.py":
        return bool(_UPDATE.search(text) or _PDF_UPDATE_OTHER.search(text))
    return bool(
        _REMOVE.search(text) or _UPDATE.search(text) or _PDF_UPDATE_OTHER.search(text)
        or (_DYNAMIC.search(text) and _NAMES.search(text))
    )


@pytest.mark.constitution
def test_c6_only_the_purge_removes_or_changes_publish_rows():
    offenders = [
        path.name for path in sorted(APP_DIR.rglob("*.py")) if publish_row_offender(path.name, path.read_text(encoding="utf-8"))
    ]
    assert offenders == [], f"공개 기록을 지우거나 고치는 코드가 정리 작업 밖에 있다: {offenders}"


@pytest.mark.constitution
def test_c6_the_publish_row_scan_catches_what_it_should():
    dynamic = 'TABLES = ("publish_links",)\nfor t in TABLES:\n    db.execute(f"DELETE FROM {t} WHERE classroom_id = ?")'
    caught = [
        ("publish.py", "db.execute('DELETE FROM publish_results WHERE id = ?')"),
        ("publish.py", "db.execute('DELETE FROM session_pdfs WHERE id = ?')"),
        ("publish.py", "db.execute('INSERT OR REPLACE INTO publish_links(id) VALUES (1)')"),
        ("publish.py", "db.execute('REPLACE INTO publish_attempts(id) VALUES (1)')"),
        ("publish.py", "db.execute('UPDATE publish_results SET outcome = ?')"),
        ("publish.py", "db.execute('UPDATE session_pdfs SET original_name = ?')"),
        ("publish.py", "db.execute('DELETE FROM publish_links WHERE id = ?')"),
        ("publish.py", "db.execute('DELETE FROM publish_attempts WHERE id = ?')"),
        ("publish.py", "db.execute('UPDATE publish_attempts SET folder = ?')"),
        ("publish.py", "db.execute('INSERT  OR  REPLACE INTO session_pdfs(id) VALUES (1)')"),
        ("publish.py", "db.execute('delete from publish_results where id = 1')"),
        ("publish.py", "db.execute('update session_pdfs set size_bytes=1')"),
        ("publish.py", "db.execute('Update publish_links set x=1')"),
        ("publish.py", "db.execute('UPDATE session_pdfs SET removed_at_x = 1')"),
        ("publish.py", 'TABLES = ("session_pdfs",)\nfor t in TABLES:\n    db.execute(f"delete from {t}")'),
        ("publish.py", 'TABLES = ("publish_results",)\nfor t in TABLES:\n    db.execute(f"DELETE FROM {t}")'),
        ("purge.py", "db.execute('UPDATE session_pdfs SET original_name = ?')"),
        ("publish.py", dynamic),
        ("purge.py", "db.execute('UPDATE publish_links SET repo_name = NULL')"),
    ]
    allowed = [
        ("purge.py", dynamic),
        ("purge.py", "db.execute('DELETE FROM publish_attempts WHERE classroom_id = ?')"),
        ("publish.py", "db.execute('UPDATE session_pdfs SET removed_at = ? WHERE id = ?')"),
        ("publish.py", "db.execute('SELECT * FROM publish_results')"),
        ("publish.py", "db.execute('UPDATE session_pdfs SET removed_at=? WHERE id = ?')"),
        ("publish.py", 'TABLES = ("chat_messages",)\nfor t in TABLES:\n    db.execute(f"DELETE FROM {t}")'),
        ("publish.py", 'NAME = "publish_links"\ndb.execute("SELECT 1")'),
        ("chat.py", "db.execute('DELETE FROM chat_messages WHERE id = ?')"),
    ]
    assert [(n, t) for n, t in caught if not publish_row_offender(n, t)] == []
    assert [(n, t) for n, t in allowed if publish_row_offender(n, t)] == []


def test_the_source_scan_reaches_subdirectories():
    assert len(list(APP_DIR.rglob("*.py"))) >= len(list(APP_DIR.glob("*.py")))
    # 하위 폴더가 생기면 같은 검사가 그 안도 훑는다(glob이 아니라 rglob을 쓴다)
    assert "rglob" in Path(__file__).read_text(encoding="utf-8").split("def test_c6_only_the_purge")[1][:400]


# --- 공통 규칙 -------------------------------------------------------------------------


def test_all_publish_tables_are_scoped_to_one_classroom_and_session(db):
    a, b = make_classroom(db, "A"), make_classroom(db, "B")
    sa = make_session(db, a)
    link_a, link_b = add_link(db, a), add_link(db, b)
    with pytest.raises(sqlite3.IntegrityError):  # 다른 강좌의 회차
        add_pdf(db, b, sa)
    with pytest.raises(sqlite3.IntegrityError):
        add_attempt(db, b, sa, link_b)
    with pytest.raises(sqlite3.IntegrityError):  # 다른 강좌의 연결
        add_attempt(db, a, sa, link_b)
    attempt = add_attempt(db, a, sa, link_a)
    with pytest.raises(sqlite3.IntegrityError):  # 다른 강좌의 시도
        add_result(db, b, attempt)


# --- 슬라이드 PDF ----------------------------------------------------------------------


def test_one_live_pdf_per_session_and_replacing_marks_the_old_one(db):
    c = make_classroom(db)
    s = make_session(db, c)
    first = add_pdf(db, c, s)
    with pytest.raises(sqlite3.IntegrityError):
        add_pdf(db, c, s, "second.pdf")
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (LATER, first))
    second = add_pdf(db, c, s, "second.pdf")
    assert second != first
    other = make_session(db, c, 2)
    add_pdf(db, c, other)  # 다른 회차는 따로 하나


def test_pdf_cannot_replace_the_live_one_in_place(db):
    c = make_classroom(db)
    s = make_session(db, c)
    first = add_pdf(db, c, s)
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT OR REPLACE INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at) "
            "VALUES (?, ?, 'new.pdf', 1, ?)",
            (c, s, NOW),
        )
    with pytest.raises(sqlite3.IntegrityError):
        db.execute(
            "INSERT OR REPLACE INTO session_pdfs(id, classroom_id, session_id, original_name, size_bytes, uploaded_at) "
            "VALUES (?, ?, ?, 'new.pdf', 1, ?)",
            (first, c, s, NOW),
        )
    assert db.execute("SELECT original_name FROM session_pdfs").fetchall()[0][0] == "slides.pdf"


def test_pdf_only_removed_at_changes_and_only_once(db):
    c = make_classroom(db)
    s = make_session(db, c)
    pdf = add_pdf(db, c, s)
    for column, value in (("original_name", "x.pdf"), ("size_bytes", 5), ("uploaded_at", LATER), ("session_id", 99)):
        with pytest.raises(sqlite3.DatabaseError):
            db.execute(f"UPDATE session_pdfs SET {column} = ? WHERE id = ?", (value, pdf))
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, pdf))
    for value in (LATER, None):
        with pytest.raises(sqlite3.DatabaseError, match="되돌릴 수 없"):
            db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (value, pdf))


def test_pdf_starts_alive_and_has_sane_values(db):
    c = make_classroom(db)
    s = make_session(db, c)
    with pytest.raises(sqlite3.IntegrityError):  # 지움 표시를 가진 채 만들 수 없다
        db.execute(
            "INSERT INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at, removed_at) "
            "VALUES (?, ?, 'a.pdf', 1, ?, ?)",
            (c, s, NOW, NOW),
        )
    with pytest.raises(sqlite3.IntegrityError):
        add_pdf(db, c, s, size=-1)
    with pytest.raises(sqlite3.IntegrityError):
        add_pdf(db, c, s, name="")


# --- 저장소 연결 -----------------------------------------------------------------------


def test_link_kinds_and_reason(db):
    c = make_classroom(db)
    add_link(db, c)
    add_link(db, c, "disconnect", reason="change")
    add_link(db, c, "disconnect")
    with pytest.raises(sqlite3.IntegrityError):
        add_link(db, c, "pause")
    with pytest.raises(sqlite3.IntegrityError):  # 이유는 끊기 행에만
        add_link(db, c, "connect", reason="change")
    with pytest.raises(sqlite3.IntegrityError):
        add_link(db, c, "disconnect", reason="because")
    with pytest.raises(sqlite3.IntegrityError):  # 저장소 이름은 소유자/이름
        add_link(db, c, repo="no-slash")
    with pytest.raises(sqlite3.IntegrityError):
        add_link(db, c, repo="a/b/c")


# --- 공개 시도 -------------------------------------------------------------------------


def test_attempt_rules(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    for kind in ("publish", "republish", "unpublish"):
        add_attempt(db, c, s, link, kind, token=f"token-{kind}-0000000000")
    with pytest.raises(sqlite3.IntegrityError):
        add_attempt(db, c, s, link, "merge")
    with pytest.raises(sqlite3.IntegrityError):  # 폴더는 published/ 아래
        add_attempt(db, c, s, link, folder="docs/c1")
    with pytest.raises(sqlite3.IntegrityError):
        add_attempt(db, c, s, link, folder="published/../x")
    with pytest.raises(sqlite3.IntegrityError):  # 선택은 JSON
        add_attempt(db, c, s, link, selection="not json")
    with pytest.raises(sqlite3.IntegrityError):  # 표식은 충분히 길다
        add_attempt(db, c, s, link, token="short")
    with pytest.raises(sqlite3.IntegrityError):  # 표식은 고유
        add_attempt(db, c, s, link, token="token-publish-0000000000")


def test_a_session_keeps_the_same_folder_for_every_attempt(db):
    c = make_classroom(db)
    s, s2 = make_session(db, c), make_session(db, c, 2)
    link = add_link(db, c)
    add_attempt(db, c, s, link, folder="published/c1/s1-a")
    add_attempt(db, c, s, link, folder="published/c1/s1-a", kind="republish")
    with pytest.raises(sqlite3.IntegrityError, match="폴더"):
        add_attempt(db, c, s, link, folder="published/c1/s1-b", kind="republish")
    add_attempt(db, c, s2, link, folder="published/c1/s2-b")  # 다른 회차는 다른 폴더


# --- 공개 결과 -------------------------------------------------------------------------


def test_result_rules(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    a1, a2, a3, a4 = (add_attempt(db, c, s, link) for _ in range(4))
    add_result(db, c, a1, "succeeded", sha="b" * 40)
    add_result(db, c, a2, "failed", sha=None, error="rate_limit")
    with pytest.raises(sqlite3.IntegrityError):  # 성공에는 커밋 번호가 있고 오류 코드가 없다
        add_result(db, c, a3, "succeeded", sha=None)
    with pytest.raises(sqlite3.IntegrityError):
        add_result(db, c, a3, "succeeded", error="unknown")
    with pytest.raises(sqlite3.IntegrityError):  # 실패에는 오류 코드가 있고 커밋 번호가 없다
        add_result(db, c, a3, "failed", sha=None, error=None)
    with pytest.raises(sqlite3.IntegrityError):
        add_result(db, c, a3, "failed", sha="b" * 40, error="unknown")
    with pytest.raises(sqlite3.IntegrityError):
        add_result(db, c, a3, "pending")
    with pytest.raises(sqlite3.IntegrityError):  # 시도마다 결과는 하나
        add_result(db, c, a1, "failed", sha=None, error="unknown")
    with pytest.raises(sqlite3.IntegrityError):  # 올린 파일 목록은 JSON
        add_result(db, c, a4, files="nope")
    with pytest.raises(sqlite3.IntegrityError):  # 오류 코드는 글자 없는 코드(소문자와 밑줄)
        add_result(db, c, a4, "failed", sha=None, error="GitHub 오류: 잠시 뒤")
    with pytest.raises(sqlite3.IntegrityError):
        add_result(db, c, a4, "failed", sha=None, error="x" * 41)


def test_a_result_needs_its_attempt(db):
    c = make_classroom(db)
    with pytest.raises(sqlite3.IntegrityError):
        add_result(db, c, 999)


def test_events_accept_the_new_kinds_without_a_schema_change(db):
    c = make_classroom(db)
    for kind in ("pdf_uploaded", "pdf_removed"):
        db.execute(
            "INSERT INTO events(classroom_id, type, actor_kind, actor_ref, payload, created_at) "
            "VALUES (?, ?, 'professor', 1, '{\"session_id\": 1}', ?)",
            (c, kind, NOW),
        )
    assert db.execute("SELECT COUNT(*) FROM events WHERE type LIKE 'pdf_%'").fetchone()[0] == 2


def test_rows_can_still_be_deleted_for_the_retention_purge(db):
    c, s, *_ = seeded(db)
    add_pdf(db, c, s)
    for table in ("publish_results", "publish_attempts", "publish_links", "session_pdfs"):
        db.execute(f"DELETE FROM {table} WHERE classroom_id = ?", (c,))
        assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_applying_the_migration_twice_changes_nothing(tmp_path):
    conn = connect(tmp_path / "app.db")
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    migrate(conn, MIGRATIONS_DIR, clock)
    migrate(conn, MIGRATIONS_DIR, clock)
    versions = [r["version"] for r in conn.execute("SELECT version FROM schema_migrations")]
    assert versions.count("0008_publish") == 1
    conn.close()


def test_upgrading_from_0007_keeps_existing_data(tmp_path):
    import shutil

    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.stem < "0008":
            shutil.copy(path, old / path.name)
    conn = connect(tmp_path / "app.db")
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    migrate(conn, old, clock)
    c = make_classroom(conn)
    s = make_session(conn, c)
    migrate(conn, MIGRATIONS_DIR, clock)
    assert conn.execute("SELECT COUNT(*) FROM class_sessions WHERE id = ?", (s,)).fetchone()[0] == 1
    add_pdf(conn, c, s)
    conn.close()


# --- 경계값과 빠뜨리기 쉬운 규칙(변형 검사에서 살아남은 것) ------------------------------------


def test_pdf_value_boundaries(db):
    c = make_classroom(db)
    sessions = [make_session(db, c, i) for i in range(1, 6)]
    add_pdf(db, c, sessions[0], size=0)  # 빈 파일 크기도 값으로는 허용(검사는 앱이 한다)
    add_pdf(db, c, sessions[1], name="a" * 255)
    for bad in ("   ", "", "a" * 256):
        with pytest.raises(sqlite3.IntegrityError):
            add_pdf(db, c, sessions[2], name=bad)
    with pytest.raises(sqlite3.IntegrityError):
        add_pdf(db, c, sessions[3], name=sqlite3.Binary(b"x\x00"))


def test_link_repo_name_boundaries(db):
    c = make_classroom(db)
    add_link(db, c, repo="a/b")
    add_link(db, c, repo="a/" + "b" * 198)  # 200자
    for bad in ("a/", "/b", "ab", "a/" + "b" * 199, "/", sqlite3.Binary(b"a/b")):
        with pytest.raises(sqlite3.IntegrityError):
            add_link(db, c, repo=bad)


def test_attempt_folder_and_token_boundaries(db):
    c = make_classroom(db)
    link = add_link(db, c)
    ok = "published/" + "a" * 190  # 200자
    for i, (folder, token) in enumerate(((ok, "t" * 16), ("published/a-b.c", "t" * 64))):
        s = make_session(db, c, i + 1)
        add_attempt(db, c, s, link, folder=folder, token=token + str(i) if len(token) < 64 else token)
    s = make_session(db, c, 9)
    for bad in (
        "published/", "xpublished/a", "publishedx/a", "published/a..", "published/..x", "published\\a",
        "published/a\\b", "published/" + "a" * 191,
    ):
        with pytest.raises(sqlite3.IntegrityError):
            add_attempt(db, c, s, link, folder=bad)
    for bad in ("t" * 15, "t" * 65):
        with pytest.raises(sqlite3.IntegrityError):
            add_attempt(db, c, s, link, token=bad)
    add_attempt(db, c, s, link, token="u" * 16)


def test_result_error_kind_shape_and_files_default(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    a1, a2 = add_attempt(db, c, s, link), add_attempt(db, c, s, link)
    for bad in ("", "RateLimit", "err2", "rate-limit"):
        with pytest.raises(sqlite3.IntegrityError):
            add_result(db, c, a1, "failed", sha=None, error=bad)
    db.execute(
        "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, created_at) VALUES (?, ?, 'succeeded', ?, ?)",
        (c, a2, "c" * 40, NOW),
    )
    assert db.execute("SELECT files FROM publish_results WHERE attempt_id = ?", (a2,)).fetchone()[0] == "[]"


def test_pdf_identity_columns_cannot_change(db):
    c = make_classroom(db)
    other = make_classroom(db, "B")
    s, s2 = make_session(db, c, 1), make_session(db, c, 2)
    pdf = add_pdf(db, c, s)
    for sql, args in (
        ("UPDATE session_pdfs SET id = ? WHERE id = ?", (pdf + 50, pdf)),
        ("UPDATE session_pdfs SET classroom_id = ? WHERE id = ?", (other, pdf)),
        ("UPDATE session_pdfs SET session_id = ? WHERE id = ?", (s2, pdf)),  # 같은 강좌의 다른 회차
    ):
        with pytest.raises(sqlite3.DatabaseError, match="바꿀 수 없"):
            db.execute(sql, args)


def test_pdf_removed_at_may_be_set_to_its_current_value(db):
    c = make_classroom(db)
    pdf = add_pdf(db, c, make_session(db, c))
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, pdf))
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, pdf))  # 같은 값 다시 쓰기는 바뀌는 것이 아니다


def test_replace_by_id_is_refused_even_when_nothing_else_collides(db):
    c = make_classroom(db)
    s = make_session(db, c)
    pdf = add_pdf(db, c, s)
    db.execute("UPDATE session_pdfs SET removed_at = ? WHERE id = ?", (NOW, pdf))  # 살아 있는 PDF가 없어도
    with pytest.raises(sqlite3.IntegrityError, match="덮어쓸"):
        db.execute(
            "INSERT OR REPLACE INTO session_pdfs(id, classroom_id, session_id, original_name, size_bytes, uploaded_at) "
            "VALUES (?, ?, ?, 'n.pdf', 1, ?)",
            (pdf, c, s, NOW),
        )
    link = add_link(db, c)
    a1, a2 = add_attempt(db, c, s, link), add_attempt(db, c, s, link)
    result = add_result(db, c, a1)
    with pytest.raises(sqlite3.IntegrityError, match="덮어쓸"):  # 다른 시도의 결과로 같은 번호 바꿔치기
        db.execute(
            "INSERT OR REPLACE INTO publish_results(id, classroom_id, attempt_id, outcome, commit_sha, created_at) "
            "VALUES (?, ?, ?, 'succeeded', ?, ?)",
            (result, c, a2, "d" * 40, NOW),
        )
    assert db.execute("SELECT attempt_id FROM publish_results WHERE id = ?", (result,)).fetchone()[0] == a1


def test_unknown_classroom_is_refused_by_every_table(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    attempt = add_attempt(db, c, s, link)
    for sql, args in (
        (
            "INSERT INTO session_pdfs(classroom_id, session_id, original_name, size_bytes, uploaded_at) VALUES (99999, ?, 'a', 1, ?)",
            (s, NOW),
        ),
        (
            ("INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, created_at) "
            "VALUES (99999, 'connect', 1, 2, 'a/b', ?)"),
            (NOW,),
        ),
        (
            ("INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
            "VALUES (99999, ?, 'publish', ?, 'published/x', '[]', 'zzzzzzzzzzzzzzzzzz', ?)"),
            (s, link, NOW),
        ),
        (
            ("INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, created_at) "
            "VALUES (99999, ?, 'succeeded', ?, ?)"),
            (attempt, "e" * 40, NOW),
        ),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql, args)


def test_lookup_indexes_exist(db):
    names = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'index'")}
    assert {"publish_links_by_classroom", "publish_attempts_by_session", "session_pdfs_one_live"} <= names
