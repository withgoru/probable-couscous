"""006 T010: 개인 정보 경고(AC13, C3, C7). 이 강좌 명단·닉네임·이메일 모양을 찾고 낱말은 내보내지 않는다."""

import dataclasses
import inspect
import unicodedata
from datetime import UTC, datetime

import pytest

from app import publish_privacy
from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.publish_privacy import CandidateWarnings, candidate_warnings, load_check

NOW = "2026-03-01T09:00:00+00:00"


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    conn.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (NOW,))
    conn.commit()
    yield conn
    conn.close()


def classroom(db, name="알고리즘"):
    return db.execute(
        "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) VALUES (7, ?, ?, ?)", (name, f"t-{name}", NOW)
    ).lastrowid


def student(db, c, no, name, email, nick=None, removed=False):
    db.execute(
        "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at, removed_at) VALUES (?, ?, ?, ?, ?, ?)",
        (c, no, name, email, NOW, NOW if removed else None),
    )
    if nick:
        db.execute("INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (c, nick, NOW))


def session(db, c):
    return db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, status, started_at, created_at) VALUES (?, '1회차', 1, 'ended', ?, ?)",
        (c, NOW, NOW),
    ).lastrowid


def item(db, c, s, body=None, url=None, retracted=False):
    return db.execute(
        "INSERT INTO session_items(classroom_id, session_id, body, url, client_key, created_at, retracted_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (c, s, body, url, f"k{db.execute('SELECT count(*) FROM session_items').fetchone()[0]}", NOW, NOW if retracted else None),
    ).lastrowid


def quiz(db, c, s, prompt, labels=("가", "나"), closed=True):
    q = db.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'choice', ?, ?)", (c, s, prompt, NOW)
    ).lastrowid
    for pos, label in enumerate(labels):
        db.execute(
            "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
            (c, q, pos, label, int(pos == 0)),
        )
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
    if closed:
        db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (NOW, q))
    return q


@pytest.fixture
def check(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "minsu.kim@univ.ac.kr", "용감한 수달")
    student(db, c, "20230002", "Park Jiho", "jiho@univ.ac.kr", "느긋한 고래")
    student(db, c, "20230003", "이", "lee@univ.ac.kr")  # 한 글자 이름
    student(db, c, "7", "최서연", "sy@univ.ac.kr", removed=True)  # 지운 명단, 짧은 학번
    return load_check(db, c)


# ---- 낱말 찾기


@pytest.mark.parametrize(
    "text",
    [
        "김민수 님 질문 감사합니다",
        "김민수가 낸 답",  # 조사가 붙어도
        "20230001번",
        "학번 20230001",
        "minsu.kim@univ.ac.kr",
        "MINSU.KIM@UNIV.AC.KR 로 보내세요",
        "용감한 수달이 먼저 맞혔다",
        "용감한수달",
        "park jiho 발표",
        "PARK  JIHO",
        "최서연",  # 지운 명단도 학생이다
        "아무나@example.com",  # 이메일 모양
        "연락: foo.bar+x@a-b.co.kr",
        unicodedata.normalize("NFD", "김민수"),  # 풀어쓴 한글
        "김\u200b민수",  # 폭 없는 공백으로 끊어도
    ],
)
def test_warns_on_these(check, text):
    assert check.warns(text)


@pytest.mark.parametrize(
    "text",
    [
        "",
        "오늘 과제는 정렬 알고리즘입니다",
        "https://example.com/slides",
        "시간 복잡도는 O(n log n)",
        "이진 탐색 트리",  # 한 글자 이름 '이'는 낱말로 쓰지 않는다
        "202300019999",  # 긴 숫자 속 학번 모양
        "x20230001",
        "parkjiho2",  # 영문 이름은 낱말 경계에서만
        "a@b",  # 이메일 모양이 아님(도메인 점 없음)
        "골뱅이 @ 기호",
        "7번 문제",  # 3자 미만 학번은 낱말이 아니다
        "용감한 호랑이",  # 닉네임 낱말 일부만
        "김민",  # 이름 일부
        "김 민 수",  # 글자마다 띄운 글은 찾지 않는다(낱말 사이를 이은 우연 일치가 더 잦다)
    ],
)
def test_does_not_warn_on_these(check, text):
    assert not check.warns(text)


def test_only_one_of_several_texts_needs_to_match(check):
    assert check.warns("무관", None, "김민수")
    assert not check.warns("무관", None, "")
    assert not check.warns()


def test_boundaries_for_ascii_terms(check):
    assert check.warns("(20230001)")
    assert check.warns("id=20230001.")
    assert not check.warns("20230001a")
    assert check.warns("jiho@univ.ac.kr")


def test_other_classrooms_are_not_read(db):
    a, b = classroom(db, "A반"), classroom(db, "B반")
    student(db, a, "20230001", "김민수", "a@u.kr", "용감한 수달")
    student(db, b, "20240001", "정하늘", "b@u.kr", "느긋한 고래")
    in_a, in_b = load_check(db, a), load_check(db, b)
    assert in_a.warns("김민수") and not in_a.warns("정하늘", "느긋한 고래", "20240001")
    assert in_b.warns("정하늘 20240001") and not in_b.warns("김민수", "용감한 수달")


def test_an_empty_classroom_only_has_the_email_shape_rule(db):
    c = classroom(db)
    check = load_check(db, c)
    assert check.terms == frozenset() and check.nicknames == frozenset()
    assert check.warns("a@b.co") and not check.warns("김민수")


def test_loaded_terms_stay_out_of_repr(check):
    text = repr(check) + str(check)
    for word in ("김민수", "20230001", "용감한", "minsu"):
        assert word not in text


# ---- 후보별 경고


def test_candidate_warnings_for_items_and_quizzes(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "kim@u.kr", "용감한 수달")
    s = session(db, c)
    clean = item(db, c, s, body="정렬 자료")
    named = item(db, c, s, body="김민수 학생이 찾은 자료")
    linked = item(db, c, s, url="https://example.com/?u=kim@u.kr")
    only_url = item(db, c, s, url="https://example.com/sort")
    gone = item(db, c, s, body="김민수", retracted=True)
    q_clean = quiz(db, c, s, "정렬이란?")
    q_prompt = quiz(db, c, s, "김민수가 푼 문제는?")
    q_choice = quiz(db, c, s, "누구?", labels=("용감한 수달", "다른 답"))
    q_open = quiz(db, c, s, "김민수", closed=False)
    got = candidate_warnings(db, c, s)
    assert got == CandidateWarnings(
        items={clean: False, named: True, linked: True, only_url: False},
        quizzes={q_clean: False, q_prompt: True, q_choice: True},
    )
    assert gone not in got.items and q_open not in got.quizzes  # 후보가 아닌 것은 계산하지 않는다


def test_warnings_ignore_other_sessions_and_classrooms(db):
    c, other = classroom(db), classroom(db, "다른반")
    student(db, c, "20230001", "김민수", "kim@u.kr")
    s, s2, so = session(db, c), session(db, c), session(db, other)
    mine = item(db, c, s, body="김민수")
    item(db, c, s2, body="김민수")
    item(db, other, so, body="김민수")
    assert candidate_warnings(db, c, s).items == {mine: True}
    assert candidate_warnings(db, other, so).items != {mine: True}
    assert list(candidate_warnings(db, other, so).items.values()) == [False]  # 다른 강좌 명단에는 없는 이름


def test_the_result_has_no_words_only_booleans(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "kim@u.kr", "용감한 수달")
    s = session(db, c)
    item(db, c, s, body="김민수 용감한 수달 kim@u.kr")
    got = candidate_warnings(db, c, s)
    assert all(isinstance(v, bool) for v in [*got.items.values(), *got.quizzes.values()])
    assert [f.name for f in dataclasses.fields(got)] == ["items", "quizzes"]
    for word in ("김민수", "20230001", "용감한", "kim@u.kr"):
        assert word not in repr(got)


def test_nothing_is_written(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "kim@u.kr", "용감한 수달")
    s = session(db, c)
    item(db, c, s, body="김민수")
    before = db.total_changes
    candidate_warnings(db, c, s)
    assert db.total_changes == before
    assert not any(w in inspect.getsource(publish_privacy) for w in ("INSERT", "UPDATE", "DELETE"))


# ---- 오탐 수(plan 위험 8)


SURNAMES = "김이박최정강조윤장임한오서신권황안송류홍".strip()
GIVEN = ["민수", "서연", "지호", "하늘", "도윤", "수빈", "예준", "지우", "서준", "하은", "민재", "유진", "현우", "채원", "승민", "다은", "준영", "소율", "태민", "나연"]
LECTURE = [
    "오늘 다룰 내용은 정렬 알고리즘과 시간 복잡도입니다",
    "이진 탐색은 정렬된 배열에서 절반씩 줄여 가며 찾습니다",
    "해시 테이블의 충돌을 해결하는 방법 두 가지를 비교해 보세요",
    "과제 제출 기한은 다음 주 금요일 자정입니다",
    "참고 자료: 교재 3장과 4장, 아래 링크의 영상",
    "그래프 탐색에서 너비 우선과 깊이 우선의 차이를 정리했습니다",
    "스택과 큐는 선입선출과 후입선출의 대표 예입니다",
    "재귀 호출의 종료 조건을 먼저 정하고 시작하세요",
    "동적 계획법은 부분 문제의 답을 저장해 다시 쓰는 방법입니다",
    "퀴즈: 최악의 경우 퀵 정렬의 시간 복잡도는?",
    "정답은 이차 시간이며 피벗을 잘 고르면 평균 n log n입니다",
    "다음 시간에는 트리와 힙을 다룹니다 준비해 오세요",
    "시험 범위는 1주차부터 7주차까지입니다",
    "강의 노트와 코드는 수업 뒤 저장소에 공개합니다",
    "연결 리스트에서 삽입과 삭제는 상수 시간에 가능합니다",
    "우선순위 큐는 힙으로 구현하는 것이 일반적입니다",
    "정리: 문제를 작게 나누고 합치는 분할 정복",
    "지난 시간 복습 문제의 풀이를 올립니다",
    "오류가 나면 입력 범위부터 확인해 보세요",
    "발표 순서는 추첨으로 정했고 변경은 어렵습니다",
]


def test_false_positives_on_a_seed_roster_of_200(db):
    """실제 같은 200명 명단(성 20 × 이름 20 중 200명)과 강의 글 스무 줄. 낱말이 흔하면 오탐이 얼마나 나는지 센다."""
    c = classroom(db)
    n = 0
    for i, surname in enumerate(SURNAMES):
        for j, given in enumerate(GIVEN):
            if n >= 200:
                break
            student(db, c, f"2023{n:04d}", surname + given, f"s{n}@univ.ac.kr")
            n += 1
    check = load_check(db, c)
    hits = [text for text in LECTURE if check.warns(text)]
    # 2글자 이름 "하늘", "소율" 같은 낱말이 일상 단어와 겹칠 수 있다. 실제 수는 notes/T010.md에 적는다
    assert len(hits) <= 2, hits


# ---- 변형 검사에서 드러난 경계


def test_length_floors_for_names_and_student_numbers(db):
    c = classroom(db)
    student(db, c, "123", "하늘", "a@u.kr")
    student(db, c, "12", "이 수", "b@u.kr")
    student(db, c, "9", "윤", "c@u.kr")
    check = load_check(db, c)
    assert check.warns("하늘") and check.warns("이수") and check.warns("이 수")  # 공백을 뺀 길이로 두 글자
    assert check.warns("123") and not check.warns("12") and not check.warns("윤")


def test_ascii_terms_need_both_boundaries_and_spaced_names_do_not(db):
    c = classroom(db)
    student(db, c, "B20230001", "Park Jiho", "Kim@School", "Brave Otter")
    check = load_check(db, c)
    assert not check.warns("920230001") and not check.warns("b20230001x") and check.warns("b20230001")
    assert check.warns("ParkJiho 발표") and check.warns("xpark jihoy")  # 공백이 든 낱말은 경계를 보지 않는다
    assert check.warns("brave otter") and check.warns("kim@school")
    assert not check.warns("@example.co")


def test_a_blank_nickname_does_not_flag_everything(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "a@u.kr", " ")
    assert not load_check(db, c).warns("무관한 글")


def test_a_quiz_of_another_session_is_not_a_candidate_here(db):
    c = classroom(db)
    student(db, c, "20230001", "김민수", "a@u.kr")
    s = session(db, c)
    other = db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, status, started_at, created_at) VALUES (?, '2회차', 2, 'ended', ?, ?)",
        (c, NOW, NOW),
    ).lastrowid
    elsewhere = quiz(db, c, other, "김민수")
    assert elsewhere not in candidate_warnings(db, c, s).quizzes
    assert candidate_warnings(db, c, other).quizzes == {elsewhere: True}
