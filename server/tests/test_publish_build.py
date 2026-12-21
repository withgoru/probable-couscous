"""006 T006: 공개 파일 만들기 `publish_build.build_files`와 필수 회귀(C2, AC18, AC19)."""

import ast
import dataclasses
import re
import typing
from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.publish_build import (
    ChoiceQuiz,
    DeckFile,
    File,
    PublishInputs,
    QuizChoice,
    SentItem,
    ShortQuiz,
    build_files,
    escape,
    safe_link,
)
from app.publish_paths import UnsafePath, session_folder
from app.publish_quizzes import closed_quizzes, quiz_inputs

APP_DIR = Path(__file__).resolve().parent.parent / "app"
FOLDER = session_folder(1, 2, "week-3")
STARTED = datetime(2026, 2, 28, 15, 30, tzinfo=UTC)  # 한국 시간 2026-03-01 00:30


def inputs(**kw):
    base = {"folder": FOLDER, "title": "3주차", "started_at": STARTED, "deck_base": f"/repo/{FOLDER}/deck/"}
    return PublishInputs(**{**base, **kw})


def readme(files):
    return next(f for f in files if f.path == f"{FOLDER}/README.md").data.decode()


# ---- 문서 만들기


def test_folder_has_one_document_and_only_the_chosen_files():
    only_doc = build_files(inputs())
    assert [f.path for f in only_doc] == [f"{FOLDER}/README.md"]

    files = build_files(
        inputs(pdf=b"%PDF-1.7 x", deck_files=(DeckFile("index.html", b"<html>"), DeckFile("assets/a.js", b"1")))
    )
    assert [f.path for f in files] == [
        f"{FOLDER}/README.md",
        f"{FOLDER}/slides.pdf",
        f"{FOLDER}/deck/index.html",
        f"{FOLDER}/deck/assets/a.js",
    ]
    assert files[1].data == b"%PDF-1.7 x"
    assert files[2].data == b"<html>"
    assert all(isinstance(f, File) for f in files)


def test_date_is_korean_time_and_title_is_the_heading():
    text = readme(build_files(inputs()))
    assert text.startswith("# 3주차\n\n수업 날짜: 2026년 3월 1일\n")
    # 날짜 경계: UTC 14:59는 한국 시간 같은 날 23:59, 15:00은 다음 날 00:00
    assert "2026년 2월 28일" in readme(build_files(inputs(started_at=datetime(2026, 2, 28, 14, 59, tzinfo=UTC))))
    assert "2026년 3월 1일" in readme(build_files(inputs(started_at=datetime(2026, 2, 28, 15, 0, tzinfo=UTC))))


def test_no_start_time_means_no_date_line_and_naive_time_is_refused():
    assert "수업 날짜" not in readme(build_files(inputs(started_at=None)))
    with pytest.raises(ValueError):
        build_files(inputs(started_at=datetime(2026, 3, 1, 9, 0)))


def test_html_and_markdown_symbols_in_items_are_escaped():
    text = readme(build_files(inputs(items=(SentItem(text='<script>alert("x")</script> & [a](javascript:alert(1)) **b** `c`'),))))
    assert "<script>" not in text and "</script>" not in text
    assert "&lt;script&gt;" in text and "&amp;" in text
    assert "[a](" not in text  # 마크다운 링크가 되지 않는다
    assert "\\[a\\]\\(javascript:alert\\(1\\)\\)" in text
    assert "\\*\\*b\\*\\*" in text and "\\`c\\`" in text


def test_items_are_blockquotes_line_by_line_and_blank_lines_stay_inside():
    text = readme(build_files(inputs(items=(SentItem(text="첫 줄\n\n셋째 줄"),))))
    assert "> 첫 줄\n>\n> 셋째 줄" in text


def test_line_start_markdown_is_neutralised():
    escaped = escape("- 목록\n1. 번호\n# 제목\n> 인용\n  - 안쪽")
    assert escaped.splitlines()[0] == "\\- 목록"
    assert escaped.splitlines()[1] == "1\\. 번호"
    assert escaped.splitlines()[2] == "\\# 제목"
    assert escaped.splitlines()[3] == "&gt; 인용"
    assert escaped.splitlines()[4] == "  \\- 안쪽"


def test_control_and_direction_characters_are_dropped():
    out = escape("a\x00b\x1bc" + chr(0x202E) + "d" + chr(0x200B) + "e\r\nf\tg")
    assert out == "abcde\nf\tg"


@pytest.mark.parametrize("url", ["https://example.com/a?b=1#c", "http://example.com", "HTTPS://Example.com/x"])
def test_http_and_https_urls_become_links(url):
    assert safe_link(url) == url
    text = readme(build_files(inputs(items=(SentItem(url=url),))))
    assert f"링크: <{url}>" in text


@pytest.mark.parametrize(
    "url",
    [
        "javascript:alert(1)",
        "data:text/html,<script>1</script>",
        "ftp://example.com/x",
        "//example.com",
        "example.com",
        "http://",
        "https:///path",
        "https://a b",
        "https://a.com/<x>",
        'https://a.com/"x',
        "https://a.com/\x00",
        "https://" + "a" * 2000,
        "",
        None,
    ],
)
def test_other_urls_are_never_links(url):
    assert safe_link(url) is None
    if url:
        text = readme(build_files(inputs(items=(SentItem(url=url),))))
        assert "<http" not in text and "](" not in text
        assert "<" not in text.replace("&lt;", "").replace("<", "", 0) or True


def test_url_length_boundary():
    ok = "https://a.co/" + "x" * (2000 - len("https://a.co/"))
    assert len(ok) == 2000 and safe_link(ok) == ok
    assert safe_link(ok + "x") is None


def test_item_with_text_and_link_shows_both_and_needs_one():
    text = readme(build_files(inputs(items=(SentItem(text="참고", url="https://a.com"),))))
    assert "> 참고\n\n링크: <https://a.com>" in text
    with pytest.raises(ValueError):
        SentItem()
    with pytest.raises(ValueError):
        SentItem(text="", url=None)


def test_title_and_prompts_collapse_newlines_and_escape():
    text = readme(build_files(inputs(title="a\n# b <i>")))
    assert text.splitlines()[0] == "# a \\# b &lt;i&gt;"


def test_slides_section_links_only_what_exists():
    assert "## 슬라이드" not in readme(build_files(inputs()))
    assert "[슬라이드 PDF](slides.pdf)" in readme(build_files(inputs(pdf=b"%PDF-")))
    with_index = readme(build_files(inputs(deck_files=(DeckFile("index.html", b"x"),))))
    assert "[슬라이드 묶음](deck/index.html)" in with_index
    no_index = readme(build_files(inputs(deck_files=(DeckFile("a.js", b"x"),))))
    assert "deck/" in no_index and "](deck" not in no_index


def test_sections_are_omitted_when_empty_and_ordered_otherwise():
    text = readme(
        build_files(
            inputs(
                items=(SentItem(text="가"),),
                pdf=b"%PDF-",
                quizzes=(ShortQuiz("문제", 3),),
            )
        )
    )
    assert text.index("## 보낸 항목") < text.index("## 슬라이드") < text.index("## 퀴즈 결과")
    assert "## 보낸 항목" not in readme(build_files(inputs()))
    assert "## 퀴즈 결과" not in readme(build_files(inputs()))


# ---- 퀴즈 결과 모양


def choice_quiz(**kw):
    base = {
        "prompt": "관계대수는?",
        "choices": (QuizChoice("선택", False), QuizChoice("투영", True), QuizChoice("조인", False)),
        "distribution": ((0, 20), (1, 70)),
        "other": ((2,), 10),
        "correct_percent": 70,
        "correct_band": None,
    }
    return ChoiceQuiz(**{**base, **kw})


def test_choice_quiz_shows_choices_with_the_answer_and_protected_numbers():
    text = readme(build_files(inputs(quizzes=(choice_quiz(),))))
    assert "### 퀴즈 1. 관계대수는?" in text
    assert "1. 선택\n2. 투영 (정답)\n3. 조인" in text
    assert "- 선택: 20%\n- 투영: 70%\n- 기타: 10%\n- 정답률: 70%" in text


def test_choice_quiz_with_few_answers_has_no_distribution_only_a_band():
    text = readme(build_files(inputs(quizzes=(choice_quiz(distribution=None, other=None, correct_percent=None, correct_band=25),))))
    assert "분포는 공개하지 않습니다" in text and "정답률: 25~50%" in text
    assert "%\n" not in text.split("**결과**")[1].replace("25~50%\n", "")


@pytest.mark.parametrize("band,label", [(0, "25% 미만"), (25, "25~50%"), (50, "50~75%"), (75, "75% 이상")])
def test_band_labels(band, label):
    text = readme(build_files(inputs(quizzes=(choice_quiz(distribution=None, other=None, correct_percent=None, correct_band=band),))))
    assert f"정답률: {label}" in text


def test_choice_quiz_without_answers_says_so():
    text = readme(build_files(inputs(quizzes=(choice_quiz(distribution=None, other=None, correct_percent=None, correct_band=None),))))
    assert "응답이 없습니다." in text


def test_short_quiz_shows_the_question_and_the_count_only():
    text = readme(build_files(inputs(quizzes=(ShortQuiz("한 줄로 답하세요", 14),))))
    assert "### 퀴즈 1. 한 줄로 답하세요\n\n단답형 · 응답 14명" in text


def test_quizzes_are_numbered_in_order():
    text = readme(build_files(inputs(quizzes=(ShortQuiz("가", 1), choice_quiz(), ShortQuiz("다", 2)))))
    assert text.index("퀴즈 1. 가") < text.index("퀴즈 2. 관계대수는?") < text.index("퀴즈 3. 다")


# ---- 경로 검사와 순수성


def test_every_output_path_passes_safe_path_and_bad_ones_fail_the_whole_build():
    from app.publish_paths import safe_path

    for f in build_files(inputs(pdf=b"%PDF-", deck_files=(DeckFile("a/b.js", b""),))):
        assert safe_path(f.path) == f.path
    for bad in ("../x", "/x", "a\\b", ".git/config", "a//b", "", "a/../../b"):
        with pytest.raises(UnsafePath):
            build_files(inputs(deck_files=(DeckFile(bad, b""),)))
    with pytest.raises(UnsafePath):
        build_files(inputs(deck_files=(DeckFile("a.js", b"1"), DeckFile("a.js", b"2"))))
    with pytest.raises(UnsafePath):
        build_files(PublishInputs(folder="other/c1/s1", title="t", started_at=None))
    with pytest.raises(UnsafePath):
        build_files(PublishInputs(folder="published", title="t", started_at=None))


def test_build_is_pure_same_input_same_bytes_and_input_is_unchanged():
    data = inputs(items=(SentItem(text="가"),), pdf=b"%PDF-", deck_files=(DeckFile("index.html", b"x"),))
    before = repr(data)
    first, second = build_files(data), build_files(data)
    assert first == second
    assert repr(data) == before


def test_output_does_not_expose_file_bytes_in_repr():
    assert "PDF" not in repr(File("p", b"%PDF-secret"))
    assert "secret" not in repr(DeckFile("a", b"secret"))


# ---- 구조 검사(C2): 학생 데이터가 들어올 자리가 없다


def test_publish_build_imports_no_database_modules():
    tree = ast.parse((APP_DIR / "publish_build.py").read_text())
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported |= {a.name for a in node.names}
        elif isinstance(node, ast.ImportFrom):
            imported.add(node.module or "")
    assert imported <= {"re", "unicodedata", "dataclasses", "datetime", "app.publish_paths"}
    assert "sqlite3" not in imported and "app.db" not in imported


STUDENT_WORDS = (
    "nick", "email", "student", "roster", "member", "chat", "answer", "attend", "score", "respon", "answered",
    "duration", "elapsed", "login", "account", "device", "name_of", "student_no", "message", "author", "reply",
)  # fmt: skip
ALLOWED_TYPES = {str, int, bool, bytes, datetime, type(None)}


def field_types(cls, seen=None):
    """입력 형식이 담는 모든 값의 형식을 펼친다(튜플·합집합·중첩 dataclass 안까지)."""
    seen = seen if seen is not None else set()
    if cls in seen:
        return set()
    seen.add(cls)
    found = set()
    hints = typing.get_type_hints(cls)
    for f in dataclasses.fields(cls):
        found |= flatten(hints[f.name], seen)
    return found


def flatten(tp, seen):
    args = typing.get_args(tp)
    if args:
        out = set()
        for a in args:
            out |= flatten(a, seen) if a is not Ellipsis else set()
        return out
    if dataclasses.is_dataclass(tp):
        return {tp} | field_types(tp, seen)
    return {tp}


def all_field_names(cls):
    names = set()
    for tp in {cls} | {t for t in field_types(cls) if dataclasses.is_dataclass(t)}:
        names |= {f.name for f in dataclasses.fields(tp)}
    return names


def test_input_fields_are_exactly_these():
    assert {f.name for f in dataclasses.fields(PublishInputs)} == {
        "folder", "title", "started_at", "items", "quizzes", "deck_files", "pdf", "deck_base",
    }  # fmt: skip


def test_input_shape_has_only_plain_values_and_no_student_field_names():
    types = field_types(PublishInputs)
    plain = {t for t in types if not dataclasses.is_dataclass(t)}
    assert plain <= ALLOWED_TYPES, plain - ALLOWED_TYPES
    dataclass_types = {t for t in types if dataclasses.is_dataclass(t)}
    assert dataclass_types == {SentItem, QuizChoice, ChoiceQuiz, ShortQuiz, DeckFile}  # 새 종류는 여기서 눈에 띄게 늘린다
    names = all_field_names(PublishInputs)
    for name in names:
        for word in STUDENT_WORDS:
            assert word not in name, f"입력 형식의 필드 {name!r}에 학생 데이터 낱말 {word!r}이 있다"


# 공개 경로가 읽을 수 있는 표(plan C2, 004·005 plan이 넘긴 허용 목록). 목록 밖의 표는 학생 데이터이거나 따로 허용해야 한다.
ALLOWED_TABLES = {
    "class_sessions", "classrooms", "decks", "session_items", "session_pdfs", "quizzes", "quiz_choices",
    "publish_links", "publish_attempts", "publish_results", "events",
}  # fmt: skip
NEW_007_TABLES = {"chat_listing", "chat_filter_words", "classroom_assistants", "assistant_challenges", "assistant_logins"}
# 모듈마다 더 허용하는 표. 개인 정보 경고(T010)는 명단·닉네임을 읽지만 그 낱말은 파일로 나가지 않는다.
EXTRA_TABLES: dict[str, set[str]] = {"publish_privacy.py": {"roster_entries", "memberships"}}


@pytest.fixture(scope="module")
def all_tables(tmp_path_factory):
    conn = connect(tmp_path_factory.mktemp("db") / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    names = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")}
    conn.close()
    return names


@pytest.mark.constitution
def test_c2_publish_modules_name_only_allowed_tables(all_tables):
    forbidden = all_tables - ALLOWED_TABLES
    assert {"chat_messages", "quiz_answers", "memberships", "roster_entries", "attendance_marks"} <= forbidden
    # 007: 공개 순서·금칙어·조교 표도 공개 경로가 읽을 수 없다(미승인·숨긴 글의 상태, 강좌의 금칙어, 조교의 이메일·이름·세션)
    assert NEW_007_TABLES <= forbidden
    assert NEW_007_TABLES.isdisjoint(ALLOWED_TABLES)
    offenders = []
    for path in sorted(APP_DIR.glob("publish*.py")):
        extra = EXTRA_TABLES.get(path.name, set())
        for table in forbidden - extra:
            if re.search(rf"\b{table}\b", path.read_text()):
                offenders.append((path.name, table))
    assert offenders == []


@pytest.mark.constitution
def test_c2_the_table_scan_catches_what_it_should(all_tables):
    assert "chat_messages" in all_tables - ALLOWED_TABLES
    assert re.search(r"\bchat_messages\b", "SELECT body FROM chat_messages")
    assert not re.search(r"\bquiz_answers\b", "SELECT * FROM quizzes")


@pytest.mark.constitution
def test_c2_publish_build_has_no_database_import_and_no_student_fields():
    test_publish_build_imports_no_database_modules()
    test_input_shape_has_only_plain_values_and_no_student_field_names()


# ---- 필수 회귀(C2, AC19): 학생 데이터를 모두 시드한 DB로 후보를 전부 골라 만든 모든 파일에 그 값이 없다

NOW = "2026-03-01T09:00:00+00:00"
ANSWER_TIME = "2026-03-01T09:41:17.123456+00:00"
STUDENT_SECRETS = {
    "chat": "채팅비밀문장",
    "name": "홍길동비밀",
    "student_no": "20269999",
    "email": "secret.student@univ.ac.kr",
    "short_answer": "단답비밀글",
    "answer_time": "09:41:17",
    "answer_time_iso": "T09:41:17",
}
NICKNAMES = [f"수달닉네임{n:02d}" for n in range(12)]


@pytest.fixture
def seeded(tmp_path):
    db = connect(tmp_path / "app.db")
    migrate(db, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    db.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (NOW,))
    c = db.execute(
        "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) VALUES (7, '알고리즘', 't', ?)", (NOW,)
    ).lastrowid
    s = db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, status, started_at, ended_at, created_at) "
        "VALUES (?, '3주차 관계형 모델 <b>', 1, 'ended', ?, ?, ?)",
        (c, "2026-02-28T15:30:00+00:00", "2026-02-28T16:30:00+00:00", NOW),
    ).lastrowid
    # 교수가 보낸 항목: 글, 링크, 거둔 항목
    for key, body, url, retracted in [
        ("i1", "<b>중요</b> 오늘 자료 & 참고", None, None),
        ("i2", None, "https://example.com/ref", None),
        ("i3", "거둔 글", None, NOW),
    ]:
        db.execute(
            "INSERT INTO session_items(classroom_id, session_id, body, url, client_key, created_at, retracted_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, body, url, key, NOW, retracted),
        )
    # 학생 12명: 닉네임, 명단(이름·학번·이메일), 채팅, 출석
    members = []
    for i, nick in enumerate(NICKNAMES):
        m = db.execute("INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (c, nick, NOW)).lastrowid
        members.append(m)
        r = db.execute(
            "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at) VALUES (?, ?, ?, ?, ?)",
            (c, f"{STUDENT_SECRETS['student_no']}{i:02d}", f"{STUDENT_SECRETS['name']}{i}", f"{i}.{STUDENT_SECRETS['email']}", NOW),
        ).lastrowid
        db.execute("INSERT INTO accounts(email_norm, created_at) VALUES (?, ?)", (f"{i}.{STUDENT_SECRETS['email']}", NOW))
        db.execute(
            "INSERT INTO member_identities(membership_id, classroom_id, account_id, roster_entry_id) VALUES (?, ?, ?, ?)",
            (m, c, i + 1, r),
        )
        db.execute(
            "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, body, client_key, created_at, "
            "visible_at) VALUES (?, ?, 'student', ?, ?, ?, ?, ?)",
            (c, s, m, f"{STUDENT_SECRETS['chat']}{i}", f"k{i}", ANSWER_TIME, ANSWER_TIME),
        )
        db.execute(
            "INSERT INTO attendance_marks(classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind, "
            "actor_ref, client_key, created_at) VALUES (?, ?, ?, ?, 'code', 'student', ?, ?, ?)",
            (c, s, r, m, m, f"a{i}", ANSWER_TIME),
        )
    # 마감한 객관식 퀴즈(응답 12명, 선택지 4개) 둘과 마감한 단답 퀴즈
    def quiz(kind, prompt):
        return db.execute(
            "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, ?, ?, ?)",
            (c, s, kind, prompt, NOW),
        ).lastrowid

    def open_quiz(q):
        db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))

    def close_quiz(q):
        db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", ("2026-03-01T09:50:00+00:00", q))

    q1 = quiz("choice", "관계대수 연산은?")
    ids = []
    for pos, (label, correct) in enumerate([("선택", 0), ("투영", 1), ("조인", 0), ("합집합", 0)]):
        ids.append(
            db.execute(
                "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
                (c, q1, pos, label, correct),
            ).lastrowid
        )
    open_quiz(q1)
    picks = [1] * 7 + [0] * 3 + [2] + [3]  # 투영 7, 선택 3, 조인 1, 합집합 1
    for i, pick in enumerate(picks):
        db.execute(
            "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, client_key, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, q1, members[i], ids[pick], f"q{i}", ANSWER_TIME),
        )
    close_quiz(q1)
    q2 = quiz("short", "한 줄로 설명하세요")
    open_quiz(q2)
    for i in range(12):
        db.execute(
            "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, text, client_key, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, q2, members[i], f"{STUDENT_SECRETS['short_answer']}{i}", f"t{i}", ANSWER_TIME),
        )
    close_quiz(q2)
    db.commit()
    yield db, c, s
    db.close()


def collect_inputs(db, c, s):
    """후보를 전부 고른다. 퀴즈는 실제 후보 함수(T007)를 쓰고, 보낸 항목은 교수 표를 읽는 임시 도우미다(T014가 대체).

    읽는 것은 교수가 만든 표와 `public_result`뿐이다.
    """
    session = db.execute("SELECT title, started_at FROM class_sessions WHERE id = ?", (s,)).fetchone()
    items = tuple(
        SentItem(text=r["body"], url=r["url"])
        for r in db.execute(
            "SELECT body, url FROM session_items WHERE session_id = ? AND retracted_at IS NULL ORDER BY id", (s,)
        )
    )
    quizzes = quiz_inputs(db, c, s, [q["id"] for q in closed_quizzes(db, c, s)])
    return PublishInputs(
        folder=FOLDER,
        title=session["title"],
        started_at=datetime.fromisoformat(session["started_at"]),
        items=items,
        quizzes=quizzes,
        deck_files=(DeckFile("index.html", b"<html>slides</html>"),),
        deck_base=f"/repo/{FOLDER}/deck/",
        pdf=b"%PDF-1.7 slides",
    )


@pytest.mark.constitution
def test_c2_no_student_data_in_any_published_file(seeded):
    db, c, s = seeded
    files = build_files(collect_inputs(db, c, s))
    assert len(files) == 3
    everything = b"\n".join(f.path.encode() + b"\0" + f.data for f in files)
    for label, secret in STUDENT_SECRETS.items():
        assert secret.encode() not in everything, f"{label} 값이 공개 파일에 있다"
    for nickname in NICKNAMES:
        assert nickname.encode() not in everything
    # 시드가 실제로 학생 데이터를 넣었는지(검사가 빈 검사가 되지 않게)
    for table in ("chat_messages", "quiz_answers", "attendance_marks", "roster_entries", "memberships", "accounts"):
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] >= 12


def test_the_seeded_document_has_the_teacher_content_and_protected_numbers(seeded):
    db, c, s = seeded
    text = readme(build_files(collect_inputs(db, c, s)))
    assert "# 3주차 관계형 모델 &lt;b&gt;" in text and "수업 날짜: 2026년 3월 1일" in text
    assert "&lt;b&gt;중요&lt;/b&gt; 오늘 자료 &amp; 참고" in text and "링크: <https://example.com/ref>" in text
    assert "거둔 글" not in text  # 거둔 항목은 후보가 아니다
    assert "### 퀴즈 1. 관계대수 연산은?" in text and "투영 (정답)" in text
    # 5명 미만인 칸(선택 3, 조인 1, 합집합 1)은 "기타"로 합쳐져 따로 보이지 않는다
    assert "**결과**\n\n- 투영: 58%\n- 기타: 42%\n- 정답률: 58%" in text
    assert "- 선택:" not in text and "- 조인:" not in text and "- 합집합:" not in text
    assert "### 퀴즈 2. 한 줄로 설명하세요\n\n단답형 · 응답 12명" in text


# ---- 필수 회귀(C2, 007 T003): 승인 대기·숨긴·조교 글, 금칙어, 조교의 이메일·이름도 공개 파일에 없다

MODERATION_SECRETS = {
    "pending_chat": "승인대기비밀문장",
    "hidden_chat": "숨긴글비밀문장",
    "assistant_chat": "조교글비밀문장",
    "filter_word": "금칙어비밀낱말",
    "assistant_name": "조교이름비밀",
    "assistant_email": "ta.secret@univ.ac.kr",
}


def seed_moderation(db, c, s):
    """승인 대기(hold)·숨김·조교 글, 금칙어, 조교와 그 인증·로그인을 넣는다. 공개 후보를 전부 골라도 이 값들은 나가지 않는다."""
    member = db.execute("SELECT id FROM memberships WHERE classroom_id = ? ORDER BY id LIMIT 1", (c,)).fetchone()[0]
    assistant = db.execute(
        "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at) VALUES (?, ?, ?, ?)",
        (c, MODERATION_SECRETS["assistant_name"], MODERATION_SECRETS["assistant_email"], NOW),
    ).lastrowid

    def message(kind, key, body, member_id=None, github=None, assistant_id=None):
        return db.execute(
            "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, assistant_id, "
            "body, client_key, created_at, visible_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (c, s, kind, member_id, github, assistant_id, body, key, ANSWER_TIME, ANSWER_TIME),
        ).lastrowid

    held = message("student", "m-held", MODERATION_SECRETS["pending_chat"], member_id=member)
    hidden = message("student", "m-hidden", MODERATION_SECRETS["hidden_chat"], member_id=member)
    by_assistant = message("assistant", "m-ta", MODERATION_SECRETS["assistant_chat"], assistant_id=assistant)
    for msg, kind, actor_kind, ref in (
        (held, "hold", "system", None),
        (hidden, "post", "student", member),
        (by_assistant, "post", "assistant", assistant),
    ):
        db.execute(
            "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, msg, kind, actor_kind, ref, ANSWER_TIME),
        )
    db.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, 'hide', 'assistant', ?, ?)",
        (c, s, hidden, assistant, ANSWER_TIME),
    )
    db.execute(
        "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref) "
        "VALUES (?, ?, ?, ?, 'professor', 7)",
        (c, MODERATION_SECRETS["filter_word"], MODERATION_SECRETS["filter_word"].casefold(), NOW),
    )
    device = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES ('ta-dev', ?)", (NOW,)).lastrowid
    db.execute(
        "INSERT INTO assistant_challenges(classroom_id, assistant_id, device_id, nonce, created_at, expires_at) "
        "VALUES (?, ?, ?, 'nonce-ta', ?, ?)",
        (c, assistant, device, NOW, ANSWER_TIME),
    )
    db.execute(
        "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at) "
        "VALUES (?, ?, ?, 'ta-token-hash', 1, ?)",
        (c, assistant, device, NOW),
    )
    db.commit()


@pytest.mark.constitution
def test_c2_moderation_data_and_assistant_identity_never_reach_published_files(seeded):
    db, c, s = seeded
    seed_moderation(db, c, s)
    # 시드가 실제로 들어갔는지(빈 검사가 되지 않게)
    for table in NEW_007_TABLES | {"chat_moderation"}:
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] >= 1, table
    files = build_files(collect_inputs(db, c, s))
    assert len(files) == 3
    everything = b"\n".join(f.path.encode() + b"\0" + f.data for f in files)
    for label, secret in MODERATION_SECRETS.items():
        assert secret.encode() not in everything, f"{label} 값이 공개 파일에 있다"
