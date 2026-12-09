"""006 T007: 퀴즈 결과 후보(AC11, C4). 마감한 퀴즈만 후보이고 값은 `public_result`(보호 규칙)만 쓴다."""

import random
from datetime import UTC, datetime

import pytest

from app import publish_quizzes
from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.publish_build import ChoiceQuiz, PublishInputs, ShortQuiz, build_files
from app.publish_paths import session_folder
from app.publish_quizzes import NotACandidate, closed_quizzes, quiz_inputs
from app.quiz_results import ChoiceCount, ChoiceTally, protect

NOW = "2026-03-01T09:00:00+00:00"
CLOSE = "2026-03-01T09:50:00+00:00"
ANSWER_TIME = "2026-03-01T09:41:17.123456+00:00"
FOLDER = session_folder(1, 1, "w")


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    conn.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (NOW,))
    conn.commit()
    yield conn
    conn.close()


def classroom(db, name="알고리즘"):
    c = db.execute(
        "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) VALUES (7, ?, ?, ?)", (name, f"t-{name}", NOW)
    ).lastrowid
    members = [
        db.execute("INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (c, f"닉{c}-{i}", NOW)).lastrowid
        for i in range(40)
    ]
    return c, members


def session(db, c, order=1):
    return db.execute(
        "INSERT INTO class_sessions(classroom_id, title, sort_order, status, started_at, created_at) VALUES (?, ?, ?, 'ended', ?, ?)",
        (c, f"{order}회차", order, NOW, NOW),
    ).lastrowid


def quiz(db, c, s, kind="choice", prompt="문제", labels=("가", "나", "다"), correct=1, state="closed", picks=(), texts=(), members=()):
    """state: ready(연 적 없음), open, closed. picks는 선택지 순서, texts는 단답 글(멤버 순서대로 응답)."""
    q = db.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, ?, ?, ?)", (c, s, kind, prompt, NOW)
    ).lastrowid
    ids = []
    if kind == "choice":
        for pos, label in enumerate(labels):
            ids.append(
                db.execute(
                    "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
                    (c, q, pos, label, int(pos == correct)),
                ).lastrowid
            )
    if state in ("open", "closed"):
        db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
        for i, pick in enumerate(picks):
            db.execute(
                "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, client_key, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (c, s, q, members[i], ids[pick], f"k{i}", ANSWER_TIME),
            )
        for i, text in enumerate(texts):
            db.execute(
                "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, text, client_key, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (c, s, q, members[i], text, f"t{i}", ANSWER_TIME),
            )
    if state == "closed":
        db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (CLOSE, q))
    return q


def doc(*quizzes):
    files = build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, quizzes=tuple(quizzes)))
    return files[0].data.decode()


# ---- 후보는 마감한 퀴즈뿐이다(C4)


@pytest.mark.constitution
def test_c4_only_closed_quizzes_are_candidates_and_others_are_refused(db):
    c, m = classroom(db)
    s = session(db, c)
    done = quiz(db, c, s, state="closed", prompt="마감", picks=[0, 1, 1], members=m)
    done_short = quiz(db, c, s, kind="short", state="closed", prompt="단답 마감", texts=["a", "b"], members=m)
    ready = quiz(db, c, s, state="ready", prompt="준비됨")
    opened = quiz(db, c, s, state="open", prompt="열림", picks=[0, 1, 1], members=m)  # 열린 퀴즈는 회차에 하나뿐이라 마지막에

    assert [r["id"] for r in closed_quizzes(db, c, s)] == [done, done_short]
    assert [type(q) for q in quiz_inputs(db, c, s, [done, done_short])] == [ChoiceQuiz, ShortQuiz]
    for bad in (ready, opened, [done, opened], [ready, done], 999_999, -1, 0):
        with pytest.raises(NotACandidate):
            quiz_inputs(db, c, s, bad if isinstance(bad, list) else [bad])
    assert quiz_inputs(db, c, s, []) == ()


@pytest.mark.constitution
def test_c4_other_sessions_and_other_classrooms_quizzes_are_refused(db):
    c1, m1 = classroom(db, "가")
    c2, m2 = classroom(db, "나")
    s1, s1b, s2 = session(db, c1, 1), session(db, c1, 2), session(db, c2, 1)
    mine = quiz(db, c1, s1, picks=[0], members=m1)
    other_session = quiz(db, c1, s1b, picks=[0], members=m1)
    other_classroom = quiz(db, c2, s2, picks=[0], members=m2)
    assert [r["id"] for r in closed_quizzes(db, c1, s1)] == [mine]
    quiz_inputs(db, c1, s1, [mine])
    for foreign in (other_session, other_classroom):
        with pytest.raises(NotACandidate):
            quiz_inputs(db, c1, s1, [foreign])
        with pytest.raises(NotACandidate):
            quiz_inputs(db, c1, s1, [mine, foreign])
    with pytest.raises(NotACandidate):  # 강좌를 바꿔 넣어도 같다
        quiz_inputs(db, c2, s1, [mine])


@pytest.mark.constitution
def test_c4_open_and_unopened_quizzes_leave_no_trace_in_the_files(db, monkeypatch):
    c, m = classroom(db)
    s = session(db, c)
    done = quiz(db, c, s, state="closed", prompt="마감문제", picks=[1] * 12, members=m)
    quiz(db, c, s, state="ready", prompt="준비됨비밀문제", labels=("준비선택가", "준비선택나"), correct=0)
    quiz(db, c, s, state="open", prompt="열림비밀문제", labels=("열림선택가", "열림선택나"), correct=1, picks=[1] * 12, members=m)
    called = []
    real = publish_quizzes.public_result
    monkeypatch.setattr(publish_quizzes, "public_result", lambda d, c_, q: called.append(q) or real(d, c_, q))
    text = doc(*quiz_inputs(db, c, s, [done]))
    assert called == [done]  # 열린 퀴즈의 결과는 계산조차 하지 않는다
    for secret in ("준비됨비밀문제", "열림비밀문제", "준비선택", "열림선택"):
        assert secret not in text
    assert "마감문제" in text


# ---- 값은 public_result만 쓴다(C4)


def test_values_come_straight_from_public_result(db, monkeypatch):
    c, m = classroom(db)
    s = session(db, c)
    q = quiz(db, c, s, labels=("가", "나", "다", "라"), correct=2, picks=[0], members=m)
    ids = [r["id"] for r in db.execute("SELECT id FROM quiz_choices WHERE quiz_id = ? ORDER BY position", (q,))]
    fake = {
        "correct_choice_id": ids[2],
        "distribution": [{"choice_id": ids[2], "percent": 61}, {"choice_id": ids[0], "percent": 17}],
        "other": {"choice_ids": [ids[1], ids[3]], "percent": 22},
        "correct_percent": 61,
        "correct_band": None,
    }
    monkeypatch.setattr(publish_quizzes, "public_result", lambda *_: fake)
    [one] = quiz_inputs(db, c, s, [q])
    assert one.distribution == ((2, 61), (0, 17))
    assert one.other == ((1, 3), 22)
    assert (one.correct_percent, one.correct_band) == (61, None)
    assert [ch.correct for ch in one.choices] == [False, False, True, False]
    assert [ch.text for ch in one.choices] == ["가", "나", "다", "라"]


def test_real_protection_rules_reach_the_file(db):
    c, m = classroom(db)
    s = session(db, c)
    # 12명: 다 7, 가 3, 나 1, 라 1 → 5명 미만 칸(가, 나, 라)은 "기타"로 합쳐진다
    q = quiz(db, c, s, labels=("가", "나", "다", "라"), correct=2, picks=[2] * 7 + [0] * 3 + [1, 3], members=m)
    [one] = quiz_inputs(db, c, s, [q])
    assert one.distribution == ((2, 58),) and one.other == ((0, 1, 3), 42) and one.correct_percent == 58
    text = doc(one)
    assert "- 다: 58%\n- 기타: 42%\n- 정답률: 58%" in text
    result_part = text.split("**결과**")[1]
    for hidden in ("- 가:", "- 나:", "- 라:"):
        assert hidden not in result_part


def test_under_ten_respondents_get_no_distribution_only_a_band(db):
    c, m = classroom(db)
    s = session(db, c)
    q = quiz(db, c, s, picks=[1] * 6 + [0] * 3, members=m)  # 9명, 정답 6명 = 66% → 50~75% 구간
    [one] = quiz_inputs(db, c, s, [q])
    assert one.distribution is None and one.other is None and one.correct_percent is None and one.correct_band == 50
    text = doc(one)
    assert "분포는 공개하지 않습니다" in text and "정답률: 50~75%" in text
    assert "%" not in text.split("**결과**")[1].replace("50~75%", "")


def test_a_closed_quiz_without_answers_says_so(db):
    c, _ = classroom(db)
    s = session(db, c)
    q = quiz(db, c, s)
    [one] = quiz_inputs(db, c, s, [q])
    assert one.distribution is None and one.correct_band is None
    assert "응답이 없습니다." in doc(one)


@pytest.mark.constitution
def test_c4_short_quiz_has_only_the_question_and_the_count(db):
    c, m = classroom(db)
    s = session(db, c)
    q = quiz(db, c, s, kind="short", prompt="한 줄로", texts=[f"단답비밀글{i}" for i in range(12)], members=m)
    [one] = quiz_inputs(db, c, s, [q])
    assert one == ShortQuiz(prompt="한 줄로", total=12)
    text = doc(one)
    assert "단답형 · 응답 12명" in text
    for secret in ("단답비밀글", "09:41", "2026-03-01T"):
        assert secret not in text


def test_duplicates_are_collapsed_and_the_order_is_creation_order(db):
    c, m = classroom(db)
    s = session(db, c)
    first = quiz(db, c, s, prompt="첫째", picks=[0], members=m)
    second = quiz(db, c, s, prompt="둘째", picks=[0], members=m)
    assert [q.prompt for q in quiz_inputs(db, c, s, [second, first, second])] == ["첫째", "둘째"]


def test_a_later_answer_change_is_counted_once_per_student(db):
    c, m = classroom(db)
    s = session(db, c)
    q = quiz(db, c, s, state="open", labels=("가", "나"), picks=[0] * 12, members=m)  # 12명이 모두 가를 골랐다가
    ids = [r["id"] for r in db.execute("SELECT id FROM quiz_choices WHERE quiz_id = ? ORDER BY position", (q,))]
    for i in range(6):  # 여섯 명은 나로 바꾼다(마감 전에 바꾼 기록, 최종 답만 센다)
        db.execute(
            "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, client_key, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, q, m[i], ids[1], f"again{i}", ANSWER_TIME),
        )
    db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (CLOSE, q))
    [one] = quiz_inputs(db, c, s, [q])
    assert one.distribution == ((0, 50), (1, 50)) and one.correct_percent == 50  # 정답은 나(순서 1). 처음 답이 아니라 마지막 답을 센다


# ---- 무작위 표 수천 개: 공개 파일의 숫자만으로 5명 미만 칸이 드러나지 않는다(C4)


@pytest.mark.constitution
def test_c4_random_tables_never_reveal_a_small_cell_in_the_file(db, monkeypatch):
    c, _ = classroom(db)
    s = session(db, c)
    by_size = {}
    for n in (2, 3, 4, 5):
        by_size[n] = quiz(db, c, s, labels=tuple(f"라벨{p}번" for p in range(n)), correct=n - 1, picks=[], members=[])
    choice_ids = {
        q: [r["id"] for r in db.execute("SELECT id FROM quiz_choices WHERE quiz_id = ? ORDER BY position", (q,))]
        for q in by_size.values()
    }
    table = {}

    def fake_tally(_db, _classroom, quiz_id):
        counts = table["counts"]
        ids = choice_ids[quiz_id]
        total = sum(counts)
        return ChoiceTally(
            total=total,
            choices=tuple(ChoiceCount(ids[p], p, n, 0) for p, n in enumerate(counts)),
            correct_position=len(ids) - 1,
            correct_percent=None,
        )

    monkeypatch.setattr("app.quizzes.tally", fake_tally)
    rng = random.Random(20261210)
    for _ in range(3000):
        n = rng.randint(2, 5)
        total = rng.randint(0, 150)
        counts = [0] * n
        for _ in range(total):
            counts[rng.choices(range(n), weights=[1, 2, 3, 5, 8][:n])[0]] += 1
        table["counts"] = counts
        [one] = quiz_inputs(db, c, s, [by_size[n]])
        text = doc(one)
        results = text.split("**결과**")[1]
        shown = {p for p in range(n) if f"- 라벨{p}번:" in results}
        if total < 10:
            assert not shown and "기타" not in results
            continue
        assert all(counts[p] >= 5 for p in shown), (counts, shown)
        merged = set(range(n)) - shown
        if merged:
            assert "- 기타:" in results
            assert len(merged) >= 2 and sum(counts[p] for p in merged) >= 5, counts
        else:
            assert "기타" not in results
        # 공개 파일의 비율 합계에서 한 칸이 곧바로 빠지지 않는다: 보이는 칸은 5명 이상이다(위), 합친 칸은 두 칸 이상이다.
        assert one.other is None or len(one.other[0]) >= 2
        # protect와 같은 결과다(공개 경로가 값을 다시 계산하지 않는다)
        expected = protect(counts, n - 1)
        assert [p for p, _ in (one.distribution or ())] == [cell.position for cell in (expected.distribution or ())]


def test_creation_order_holds_even_when_ids_are_far_apart(db):
    c, m = classroom(db)
    s, other = session(db, c, 1), session(db, c, 2)
    first = quiz(db, c, s, prompt="처음", picks=[0], members=m)
    for _ in range(6):  # 번호를 벌려 놓는다(1과 8처럼 집합 순서가 달라질 수 있는 값)
        quiz(db, c, other, state="ready")
    last = quiz(db, c, s, prompt="나중", picks=[0], members=m)
    assert last - first >= 7
    assert [q.prompt for q in quiz_inputs(db, c, s, [last, first])] == ["처음", "나중"]
    assert [q.prompt for q in quiz_inputs(db, c, s, {last, first})] == ["처음", "나중"]


def test_choices_follow_their_position_not_the_insert_order(db):
    c, m = classroom(db)
    s = session(db, c)
    q = db.execute(
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'choice', '순서', ?)", (c, s, NOW)
    ).lastrowid
    second = db.execute(
        "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, 1, '둘째', 1)", (c, q)
    ).lastrowid
    first = db.execute(
        "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, 0, '첫째', 0)", (c, q)
    ).lastrowid
    db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
    for i in range(12):  # 둘째(정답) 8명, 첫째 4명
        db.execute(
            "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, client_key, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (c, s, q, m[i], second if i < 8 else first, f"k{i}", ANSWER_TIME),
        )
    db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (CLOSE, q))
    [one] = quiz_inputs(db, c, s, [q])
    assert [(ch.text, ch.correct) for ch in one.choices] == [("첫째", False), ("둘째", True)]
    # 첫째는 4명(5명 미만)이라 "기타"로 합쳐진다. 칸 번호는 position 기준이다
    assert one.other is not None and set(one.other[0]) == {0, 1}
