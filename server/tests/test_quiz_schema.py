"""005 T001: 퀴즈 스키마(0007). 퀴즈와 선택지(수업 준비물), 응답(추가만), 회차의 보이는 퀴즈 열.

C7(개인정보 열 없음)과 C5 분류는 `test_schema.py`가 모든 표에 대해 확인한다.
여기서는 DB가 직접 막아야 하는 규칙과 C6(응답은 추가만, 연 퀴즈는 그대로)을 본다.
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
QUIZ_TABLES = ("quizzes", "quiz_choices", "quiz_answers")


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


def make_quiz(db, classroom_id, session_id, kind="choice", prompt="2 + 2는?"):
    return db.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, ?, ?, ?)",
        (classroom_id, session_id, kind, prompt, NOW),
    ).lastrowid


def add_choice(db, classroom_id, quiz_id, position, label, correct=0):
    return db.execute(
        "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
        (classroom_id, quiz_id, position, label, correct),
    ).lastrowid


def open_quiz(db, quiz_id, at=NOW):
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (at, quiz_id))


def close_quiz(db, quiz_id, by="professor", at=LATER):
    db.execute("UPDATE quizzes SET closed_at = ?, closed_by = ? WHERE id = ?", (at, by, quiz_id))


def answer(db, classroom_id, session_id, quiz_id, membership_id, choice_id=None, text=None, key="k1"):
    return db.execute(
        "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, text, client_key, "
        "created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (classroom_id, session_id, quiz_id, membership_id, choice_id, text, key, NOW),
    ).lastrowid


def choice_quiz(db, c, s, prompt="2 + 2는?"):
    """선택지 셋(정답은 두 번째)인 객관식 퀴즈. (퀴즈, [선택지 번호])"""
    q = make_quiz(db, c, s, prompt=prompt)
    ids = [add_choice(db, c, q, i, label, int(i == 1)) for i, label in enumerate(("3", "4", "5"))]
    return q, ids


def seeded(db):
    """강좌·회차·학생 하나와, 연 객관식 퀴즈에 응답 하나가 있는 상태."""
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    q, choices = choice_quiz(db, c, s)
    open_quiz(db, q)
    answer(db, c, s, q, m, choice_id=choices[0])
    return c, s, m, q, choices


# --- 필수 회귀 (constitution 표시) ---------------------------------------------------


@pytest.mark.constitution
def test_c6_answers_cannot_be_updated_or_overwritten(db):
    c, s, m, q, choices = seeded(db)
    first = db.execute("SELECT id FROM quiz_answers").fetchone()[0]
    with pytest.raises(sqlite3.DatabaseError, match="추가만"):
        db.execute("UPDATE quiz_answers SET choice_id = ?", (choices[1],))
    attempts = [
        (  # 같은 번호로 바꿔치기
            (
                "INSERT OR REPLACE INTO quiz_answers(id, classroom_id, session_id, quiz_id, membership_id, choice_id, "
                "client_key, created_at) VALUES (?, ?, ?, ?, ?, ?, 'k9', ?)"
            ),
            (first, c, s, q, m, choices[1], NOW),
        ),
        (  # 같은 누름(client_key)으로 덮어쓰기
            (
                "INSERT OR REPLACE INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, "
                "client_key, created_at) VALUES (?, ?, ?, ?, ?, 'k1', ?)"
            ),
            (c, s, q, m, choices[1], NOW),
        ),
    ]
    for sql, args in attempts:
        with pytest.raises(sqlite3.IntegrityError, match="추가만"):
            db.execute(sql, args)
    assert [r[0] for r in db.execute("SELECT choice_id FROM quiz_answers")] == [choices[0]]


@pytest.mark.constitution
def test_c6_an_opened_quiz_keeps_its_prompt_and_choices(db):
    # 한 번 연 퀴즈는 문제·선택지·정답이 연 때 그대로다(AC5). 응답의 뜻이 바뀌지 않게 DB가 막는다
    c, _, _, q, choices = seeded(db)
    for sql, args in (
        ("UPDATE quizzes SET prompt = '바꾼 문제' WHERE id = ?", (q,)),
        ("UPDATE quizzes SET kind = 'short' WHERE id = ?", (q,)),
        ("UPDATE quiz_choices SET label = '바꾼 답' WHERE id = ?", (choices[0],)),
        ("UPDATE quiz_choices SET is_correct = 1 - is_correct WHERE quiz_id = ?", (q,)),
        ("UPDATE quiz_choices SET position = position + 3 WHERE id = ?", (choices[0],)),
    ):
        with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈"):
            db.execute(sql, args)
    with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈"):  # 선택지를 더할 수도 없다
        add_choice(db, c, q, 3, "6")
    with pytest.raises(sqlite3.IntegrityError, match="연 퀴즈"):  # 번호를 그대로 두고 바꿔치기
        db.execute(
            "INSERT OR REPLACE INTO quiz_choices(id, classroom_id, quiz_id, position, label, is_correct) "
            "VALUES (?, ?, ?, 0, '바꾼 답', 1)",
            (choices[0], c, q),
        )
    assert db.execute("SELECT prompt FROM quizzes").fetchone()[0] == "2 + 2는?"
    labels = [r[0] for r in db.execute("SELECT label FROM quiz_choices ORDER BY position")]
    assert labels == ["3", "4", "5"]


@pytest.mark.constitution
def test_c6_open_and_close_times_only_move_forward_once(db):
    *_, q, _ = seeded(db)
    with pytest.raises(sqlite3.IntegrityError, match="되돌릴 수 없"):
        db.execute("UPDATE quizzes SET opened_at = NULL WHERE id = ?", (q,))
    with pytest.raises(sqlite3.IntegrityError, match="되돌릴 수 없"):
        db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (LATER, q))
    close_quiz(db, q)
    for sql in (
        "UPDATE quizzes SET closed_at = NULL, closed_by = NULL WHERE id = ?",
        "UPDATE quizzes SET closed_at = '2026-03-01T09:05:00+00:00' WHERE id = ?",
        "UPDATE quizzes SET closed_by = 'session_end' WHERE id = ?",
    ):
        with pytest.raises(sqlite3.IntegrityError, match="되돌릴 수 없"):
            db.execute(sql, (q,))
    row = db.execute("SELECT opened_at, closed_at, closed_by FROM quizzes WHERE id = ?", (q,)).fetchone()
    assert tuple(row) == (NOW, LATER, "professor")


_QUIZ_PREP = r"(quizzes|quiz_choices)"
_REMOVE = r"(DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO)\s+"
_ANSWER_TOUCH = re.compile(r"(DELETE\s+FROM|REPLACE\s+INTO|INSERT\s+OR\s+REPLACE\s+INTO|UPDATE)\s+quiz_answers", re.IGNORECASE)
_PREP_REMOVE = re.compile(_REMOVE + r"\b" + _QUIZ_PREP + r"\b", re.IGNORECASE)
# 표 이름을 변수로 넘기는 지우기(purge.py처럼 f"DELETE FROM {table}")
_DYNAMIC_REMOVE = re.compile(r"DELETE\s+FROM\s+\{|REPLACE\s+INTO\s+\{", re.IGNORECASE)
_QUIZ_NAMES = re.compile(r"\b(quizzes|quiz_choices|quiz_answers)\b")


def quiz_row_offender(name: str, text: str) -> bool:
    """이 파일이 퀴즈 기록을 정해진 곳 밖에서 지우거나 고치는가.

    - 보관 6개월 정리(`purge.py`)만 세 표를 모두 지운다.
    - 관리 페이지 지우기와 회차 지우기(`quizzes.py`)는 연 적 없는 퀴즈와 그 선택지만 지운다. 응답은 지우지 않는다.
    - 응답(`quiz_answers`)은 어디서도 고치지 않는다(UPDATE). 정리 말고는 지우지도 않는다.
    """
    if name == "purge.py":
        return bool(re.search(r"UPDATE\s+quiz_answers", text, re.IGNORECASE))
    if _ANSWER_TOUCH.search(text):
        return True
    if name == "quizzes.py":
        return bool(_DYNAMIC_REMOVE.search(text) and _QUIZ_NAMES.search(text))
    return bool(_PREP_REMOVE.search(text) or (_DYNAMIC_REMOVE.search(text) and _QUIZ_NAMES.search(text)))


@pytest.mark.constitution
def test_c6_only_the_purge_and_the_quiz_delete_handler_remove_quiz_rows():
    # 보관 6개월 정리는 모든 퀴즈를, 관리 페이지·회차 지우기는 연 적 없는 퀴즈만 지운다.
    # 트리거로 막으면 정리도 못 하므로 지우는 코드가 이 두 곳뿐임을 고정한다. 응답은 어디서도 고치지 않는다
    offenders = [
        path.name for path in sorted(APP_DIR.rglob("*.py")) if quiz_row_offender(path.name, path.read_text(encoding="utf-8"))
    ]
    assert offenders == [], f"퀴즈 기록을 지우거나 고치는 코드가 정해진 곳 밖에 있다: {offenders}"


@pytest.mark.constitution
def test_c6_the_quiz_row_scan_catches_what_it_should():
    # 지금 app 코드에 걸리는 것이 없어도 검사가 살아 있는지 표본으로 확인한다(T001 변이 검사)
    dynamic = 'TABLES = ("quizzes",)\nfor t in TABLES:\n    db.execute(f"DELETE FROM {t} WHERE classroom_id = ?")'
    caught = [
        ("chat.py", "db.execute('DELETE FROM quizzes WHERE id = ?')"),
        ("chat.py", "db.execute('DELETE FROM quiz_choices WHERE quiz_id = ?')"),
        ("chat.py", "db.execute('INSERT OR REPLACE INTO quizzes(id) VALUES (1)')"),
        ("chat.py", dynamic),
        ("quizzes.py", "db.execute('DELETE FROM quiz_answers WHERE quiz_id = ?')"),
        ("quizzes.py", "db.execute('UPDATE quiz_answers SET text = ?')"),
        ("quizzes.py", dynamic),
        ("purge.py", "db.execute('UPDATE quiz_answers SET text = NULL')"),
    ]
    allowed = [
        ("quizzes.py", "db.execute('DELETE FROM quiz_choices WHERE quiz_id = ?')"),
        ("quizzes.py", "db.execute('DELETE FROM quizzes WHERE id = ? AND opened_at IS NULL')"),
        ("purge.py", dynamic),
        ("purge.py", "db.execute('DELETE FROM quiz_answers WHERE classroom_id = ?')"),
        ("chat.py", "db.execute('UPDATE quizzes SET opened_at = ?')"),  # 열기·마감은 트리거가 지킨다
        ("chat.py", "db.execute('DELETE FROM chat_messages WHERE id = ?')"),
    ]
    assert [(n, t) for n, t in caught if not quiz_row_offender(n, t)] == []
    assert [(n, t) for n, t in allowed if quiz_row_offender(n, t)] == []


@pytest.mark.constitution
def test_c7_quiz_tables_are_checked_for_personal_data(db):
    # test_schema.py의 C7 검사가 새 표를 실제로 훑는지, 그리고 이 표들에는 이름 종류의 열이 하나도 없는지
    names = {r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert set(QUIZ_TABLES) <= names
    for table in QUIZ_TABLES:
        cols = [r["name"] for r in db.execute(f"PRAGMA table_info({table})")]
        assert "classroom_id" in cols
        assert not [c for c in cols if re.search(r"(email|student|name|phone|roster|nickname)", c)]


@pytest.mark.constitution
def test_c7_answers_point_to_a_membership_only(db):
    # 응답은 멤버십 번호로만 학생을 가리킨다. 계정·명단으로 가는 열이 없다
    cols = {r["name"] for r in db.execute("PRAGMA table_info(quiz_answers)")}
    assert cols == {
        "id", "classroom_id", "session_id", "quiz_id", "membership_id", "choice_id", "text", "client_key", "created_at"
    }


# --- 퀴즈와 선택지 ---------------------------------------------------------------------


def test_quiz_kind_and_prompt_rules(db):
    c = make_classroom(db)
    s = make_session(db, c)
    make_quiz(db, c, s, prompt="가" * 300)
    make_quiz(db, c, s, kind="short", prompt="👍🏽" * 150)  # 코드 포인트 300개
    for kind, prompt in (
        ("choice", ""),
        ("choice", "   "),
        ("choice", "가" * 301),
        ("multi", "문제"),  # 여러 개 고르기·서술형은 범위 밖
        (None, "문제"),
        ("choice", None),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            make_quiz(db, c, s, kind=kind, prompt=prompt)
    with pytest.raises(sqlite3.IntegrityError):
        make_quiz(db, c, s, prompt="문제".encode())


def test_quiz_points_to_a_session_of_the_same_classroom(db):
    a, b = make_classroom(db, "A"), make_classroom(db, "B")
    sa = make_session(db, a)
    with pytest.raises(sqlite3.IntegrityError):
        make_quiz(db, b, sa)
    with pytest.raises(sqlite3.IntegrityError):
        make_quiz(db, a, sa + 999)


def test_quiz_identity_cannot_move_even_before_opening(db):
    c = make_classroom(db)
    s1, s2 = make_session(db, c, 1), make_session(db, c, 2)
    q = make_quiz(db, c, s1)
    db.execute("UPDATE quizzes SET prompt = '고친 문제' WHERE id = ?", (q,))  # 열기 전 고치기는 된다(AC4)
    for sql, args in (
        ("UPDATE quizzes SET session_id = ? WHERE id = ?", (s2, q)),
        ("UPDATE quizzes SET classroom_id = ? WHERE id = ?", (make_classroom(db, "B"), q)),
        ("UPDATE quizzes SET created_at = ? WHERE id = ?", (LATER, q)),
        ("UPDATE quizzes SET id = id + 100 WHERE id = ?", (q,)),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(sql, args)


def test_close_needs_open_and_a_known_closer(db):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    with pytest.raises(sqlite3.IntegrityError):  # 열지 않은 퀴즈는 마감할 수 없다
        close_quiz(db, q)
    open_quiz(db, q)
    for closed_at, by in ((LATER, None), (None, "professor"), (LATER, "teacher")):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE quizzes SET closed_at = ?, closed_by = ? WHERE id = ?", (closed_at, by, q))
    with pytest.raises(sqlite3.IntegrityError):  # 연 시각보다 먼저 마감할 수 없다
        close_quiz(db, q, at="2026-03-01T08:59:00+00:00")
    close_quiz(db, q, by="session_end")


def test_only_one_open_quiz_per_session(db):
    c = make_classroom(db)
    s1, s2 = make_session(db, c, 1), make_session(db, c, 2)
    a, b = make_quiz(db, c, s1), make_quiz(db, c, s1)
    other = make_quiz(db, c, s2)
    open_quiz(db, a)
    with pytest.raises(sqlite3.IntegrityError):
        open_quiz(db, b)
    open_quiz(db, other)  # 다른 회차는 따로다
    close_quiz(db, a)
    open_quiz(db, b)  # 마감한 뒤에는 다음 퀴즈를 연다


def test_choice_rules(db):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    add_choice(db, c, q, 0, "가" * 100, 1)
    add_choice(db, c, q, 4, "👍🏽" * 50)  # 코드 포인트 100개, 마지막 자리
    for position, label, correct in (
        (0, "겹친 자리", 0),
        (5, "여섯째", 0),
        (-1, "음수", 0),
        (1, "", 0),
        (1, "  ", 0),
        (1, "가" * 101, 0),
        (1, "정답 값", 2),
        (1, None, 0),
    ):
        with pytest.raises(sqlite3.IntegrityError):
            add_choice(db, c, q, position, label, correct)


def test_choices_belong_to_a_choice_quiz_of_the_same_classroom(db):
    c, other = make_classroom(db, "A"), make_classroom(db, "B")
    s = make_session(db, c)
    short = make_quiz(db, c, s, kind="short")
    with pytest.raises(sqlite3.IntegrityError, match="단답"):
        add_choice(db, c, short, 0, "선택지")
    q = make_quiz(db, c, s)
    with pytest.raises(sqlite3.IntegrityError):
        add_choice(db, other, q, 0, "다른 강좌")
    with pytest.raises(sqlite3.IntegrityError):
        add_choice(db, c, q + 999, 0, "없는 퀴즈")


def test_choices_can_be_replaced_before_opening(db):
    # 열기 전 고치기는 선택지를 지우고 다시 넣는다(plan)
    c = make_classroom(db)
    s = make_session(db, c)
    q, _ = choice_quiz(db, c, s)
    db.execute("DELETE FROM quiz_choices WHERE quiz_id = ?", (q,))
    add_choice(db, c, q, 0, "O", 1)
    add_choice(db, c, q, 1, "X")
    db.execute("UPDATE quiz_choices SET is_correct = 1 - is_correct WHERE quiz_id = ?", (q,))
    assert [r[0] for r in db.execute("SELECT label FROM quiz_choices WHERE is_correct = 1")] == ["X"]


def test_a_quiz_starts_ready(db):
    # 퀴즈는 '준비됨'으로만 생긴다. 열린 채 만들면 선택지를 넣을 수 없고, 덮어쓰기로 다른 열린 퀴즈를 밀어낼 수 있다
    c = make_classroom(db)
    s = make_session(db, c)
    for opened, closed, by in ((NOW, None, None), (NOW, LATER, "professor"), (None, None, "professor")):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(
                "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at, opened_at, closed_at, closed_by) "
                "VALUES (?, ?, 'short', '문제', ?, ?, ?, ?)",
                (c, s, NOW, opened, closed, by),
            )


def test_opened_quiz_cannot_be_replaced_in_place(db):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s, kind="short")
    open_quiz(db, q)
    with pytest.raises(sqlite3.IntegrityError, match="덮어쓸 수 없"):
        db.execute(
            "INSERT OR REPLACE INTO quizzes(id, classroom_id, session_id, kind, prompt, created_at) "
            "VALUES (?, ?, ?, 'short', '바꾼 문제', ?)",
            (q, c, s, NOW),
        )
    assert db.execute("SELECT opened_at FROM quizzes WHERE id = ?", (q,)).fetchone()[0] == NOW


def test_kind_can_change_before_opening_but_a_short_quiz_has_no_choices(db):
    # 열기 전 고치기(AC4)는 유형도 바꾼다. 순서: 선택지 지우기 → 유형 바꾸기 → (객관식이면) 선택지 넣기
    c = make_classroom(db)
    s = make_session(db, c)
    q, _ = choice_quiz(db, c, s)
    with pytest.raises(sqlite3.IntegrityError, match="단답"):  # 선택지가 남은 채 단답으로 바꿀 수 없다
        db.execute("UPDATE quizzes SET kind = 'short' WHERE id = ?", (q,))
    db.execute("DELETE FROM quiz_choices WHERE quiz_id = ?", (q,))
    db.execute("UPDATE quizzes SET kind = 'short' WHERE id = ?", (q,))
    db.execute("UPDATE quizzes SET kind = 'choice' WHERE id = ?", (q,))
    add_choice(db, c, q, 0, "O", 1)
    add_choice(db, c, q, 1, "X")


def test_close_at_the_same_instant_as_open(db):
    # 시계를 멈춘 테스트나 같은 순간의 열기·마감에서도 마감할 수 있다
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    open_quiz(db, q)
    close_quiz(db, q, at=NOW)


def test_choice_cannot_move_to_another_quiz_even_before_opening(db):
    c = make_classroom(db)
    s = make_session(db, c)
    _, ids = choice_quiz(db, c, s)
    other = make_quiz(db, c, s, prompt="다른 문제")
    for sql, args in (
        ("UPDATE quiz_choices SET quiz_id = ? WHERE id = ?", (other, ids[0])),
        ("UPDATE quiz_choices SET id = id + 100 WHERE id = ?", (ids[0],)),
    ):
        with pytest.raises(sqlite3.IntegrityError, match="옮길 수 없"):
            db.execute(sql, args)


# --- 응답 ------------------------------------------------------------------------------


def test_answers_stack_and_one_press_is_recorded_once(db):
    c, s, m, q, choices = seeded(db)
    answer(db, c, s, q, m, choice_id=choices[1], key="k2")  # 답 바꾸기는 새 행(AC29)
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, c, s, q, m, choice_id=choices[2], key="k2")
    other = make_member(db, c, "다른 학생")
    answer(db, c, s, q, other, choice_id=choices[1], key="k2")  # 같은 키라도 다른 학생은 따로
    assert db.execute("SELECT count(*) FROM quiz_answers").fetchone()[0] == 3


def test_unique_index_alone_still_blocks_a_repeated_press(db):
    # 덮어쓰기 막기 트리거가 먼저 막으므로, 트리거를 걷어 내고 유일 색인만으로도 막히는지 본다(마지막 방어선)
    c, s, m, q, choices = seeded(db)
    db.execute("DROP TRIGGER quiz_answers_no_replace")
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, c, s, q, m, choice_id=choices[1], key="k1")


def test_answer_kind_matches_the_quiz(db):
    c, s, m, q, choices = seeded(db)
    short = make_quiz(db, c, s, kind="short", prompt="한 단어로")
    close_quiz(db, q)
    open_quiz(db, short)
    answer(db, c, s, short, m, text="가" * 100, key="s1")
    answer(db, c, s, short, m, text="👍🏽" * 50, key="s2")
    bad = [
        (short, None, None),  # 답이 없다
        (short, choices[0], None),  # 단답에 선택지
        (short, choices[0], "글"),  # 둘 다
        (short, None, ""),
        (short, None, "   "),
        (short, None, "가" * 101),
    ]
    for n, (quiz, choice, text) in enumerate(bad):
        with pytest.raises(sqlite3.IntegrityError):
            answer(db, c, s, quiz, m, choice_id=choice, text=text, key=f"bad{n}")


def test_choice_answer_cannot_also_carry_text(db):
    c, s, m, q, choices = seeded(db)
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, c, s, q, m, choice_id=choices[1], text="글", key="both")


def test_choice_answer_needs_a_choice_of_that_quiz(db):
    c, s, m, q, choices = seeded(db)
    close_quiz(db, q)
    q2, choices2 = choice_quiz(db, c, s, prompt="두 번째")
    open_quiz(db, q2)
    answer(db, c, s, q2, m, choice_id=choices2[0], key="ok")
    for n, (choice, text) in enumerate(((choices[0], None), (None, "글"), (None, None), (choices2[0] + 999, None))):
        with pytest.raises(sqlite3.IntegrityError):
            answer(db, c, s, q2, m, choice_id=choice, text=text, key=f"bad{n}")


def test_answers_are_taken_only_while_the_quiz_is_open(db):
    # 마감 뒤 도착한 답은 받지 않는다(오류 표). 처리기가 먼저 막고, DB가 마지막으로 막는다
    c = make_classroom(db)
    s = make_session(db, c)
    m = make_member(db, c)
    q, choices = choice_quiz(db, c, s)
    with pytest.raises(sqlite3.IntegrityError, match="열린 퀴즈"):
        answer(db, c, s, q, m, choice_id=choices[0], key="before")
    open_quiz(db, q)
    answer(db, c, s, q, m, choice_id=choices[0], key="during")
    close_quiz(db, q)
    with pytest.raises(sqlite3.IntegrityError, match="열린 퀴즈"):
        answer(db, c, s, q, m, choice_id=choices[1], key="after")


def test_answer_points_to_a_quiz_session_and_member_of_the_same_classroom(db):
    c, s, m, q, choices = seeded(db)
    other = make_classroom(db, "B")
    outsider = make_member(db, other, "다른 강좌 학생")
    s2 = make_session(db, c, 2)
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, c, s, q, outsider, choice_id=choices[0], key="x1")
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, c, s2, q, m, choice_id=choices[0], key="x2")
    with pytest.raises(sqlite3.IntegrityError):
        answer(db, other, s, q, outsider, choice_id=choices[0], key="x3")


def test_client_key_length(db):
    c, s, m, q, choices = seeded(db)
    answer(db, c, s, q, m, choice_id=choices[1], key="k" * 64)
    for n, key in enumerate(("", "k" * 65, None)):
        with pytest.raises(sqlite3.IntegrityError):
            answer(db, c, s, q, m, choice_id=choices[1], key=key)


# --- 회차의 보이는 퀴즈 ---------------------------------------------------------------------


def test_shown_quiz_columns_default_to_nothing_shown(db):
    c = make_classroom(db)
    s = make_session(db, c)
    row = db.execute("SELECT quiz_shown_id, quiz_result_shown FROM class_sessions WHERE id = ?", (s,)).fetchone()
    assert tuple(row) == (None, 0)
    for bad in (2, -1, None):
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("UPDATE class_sessions SET quiz_result_shown = ? WHERE id = ?", (bad, s))


def test_shown_quiz_must_be_an_opened_quiz_of_that_session(db):
    c = make_classroom(db)
    s1, s2 = make_session(db, c, 1), make_session(db, c, 2)
    ready = make_quiz(db, c, s1)
    elsewhere = make_quiz(db, c, s2)
    open_quiz(db, elsewhere)
    show = "UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = ? WHERE id = ?"
    for quiz in (ready, elsewhere, ready + 999):  # 연 적 없는 퀴즈, 다른 회차의 퀴즈, 없는 퀴즈
        with pytest.raises(sqlite3.IntegrityError, match="보이는 퀴즈"):
            db.execute(show, (quiz, 0, s1))
    open_quiz(db, ready)
    db.execute(show, (ready, 0, s1))
    db.execute(show, (None, 0, s1))  # 내리기


def test_result_is_shown_only_for_a_closed_quiz(db):
    # 열린 퀴즈의 정답과 통계는 학생·프로젝터에 나가지 않는다(C4). 결과 보임 표시는 마감한 퀴즈에만 선다
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    open_quiz(db, q)
    show = "UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = ? WHERE id = ?"
    db.execute(show, (q, 0, s))
    with pytest.raises(sqlite3.IntegrityError, match="결과"):
        db.execute(show, (q, 1, s))
    with pytest.raises(sqlite3.IntegrityError, match="결과"):
        db.execute(show, (None, 1, s))
    close_quiz(db, q)
    db.execute(show, (q, 1, s))


def test_switching_the_shown_quiz_keeps_the_result_rule(db):
    # 결과를 보이는 중에 보이는 퀴즈만 열린 퀴즈로 바꾸면 결과 표시가 남아 열린 퀴즈의 통계가 나간다(C4)
    c = make_classroom(db)
    s = make_session(db, c)
    a, b = make_quiz(db, c, s), make_quiz(db, c, s, prompt="두 번째")
    open_quiz(db, a)
    close_quiz(db, a)
    db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 1 WHERE id = ?", (a, s))
    open_quiz(db, b, at=LATER)
    with pytest.raises(sqlite3.IntegrityError, match="결과"):
        db.execute("UPDATE class_sessions SET quiz_shown_id = ? WHERE id = ?", (b, s))
    with pytest.raises(sqlite3.IntegrityError, match="결과"):  # 비울 때도 결과 표시를 함께 내린다(T011·T012)
        db.execute("UPDATE class_sessions SET quiz_shown_id = NULL WHERE id = ?", (s,))
    db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 0 WHERE id = ?", (b, s))


def test_other_session_columns_still_change_while_a_quiz_is_shown(db):
    # 보이는 퀴즈를 확인하는 트리거가 슬라이드 넘기기 같은 다른 회차 갱신을 막지 않는다
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    open_quiz(db, q)
    db.execute("UPDATE class_sessions SET quiz_shown_id = ? WHERE id = ?", (q, s))
    db.execute("UPDATE class_sessions SET current_slide = 3, version = version + 1 WHERE id = ?", (s,))
    assert db.execute("SELECT current_slide FROM class_sessions WHERE id = ?", (s,)).fetchone()[0] == 3


# --- 정리와 마이그레이션 --------------------------------------------------------------------


def test_quiz_rows_can_still_be_deleted_for_the_retention_purge(db):
    # 사용자 결정: 보관 6개월 정리 때 지운다(spec 미결정, 2026-12-06). 순서는 응답 → 선택지 → 퀴즈
    c, *_ = seeded(db)
    for table in ("quiz_answers", "quiz_choices", "quizzes"):
        db.execute(f"DELETE FROM {table} WHERE classroom_id = ?", (c,))
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0


def test_upgrading_from_0006_keeps_existing_sessions_with_no_quiz_shown(tmp_path):
    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("*.sql")):
        if path.name < "0007":
            shutil.copy(path, old / path.name)
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    conn = connect(tmp_path / "app.db")
    migrate(conn, old, clock)
    c = make_classroom(conn)
    s = make_session(conn, c)
    assert migrate(conn, MIGRATIONS_DIR, clock)[0] == "0007_quiz"  # 뒤 마이그레이션이 더 있어도 0007이 먼저 적용된다
    row = conn.execute("SELECT quiz_shown_id, quiz_result_shown FROM class_sessions WHERE id = ?", (s,)).fetchone()
    assert tuple(row) == (None, 0)
    assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
    assert migrate(conn, MIGRATIONS_DIR, clock) == []  # 두 번째는 아무것도 하지 않는다
    conn.close()
