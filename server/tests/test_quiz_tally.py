"""005 T004: 집계 `tally`, 단답 묶음, 퀴즈 글 정리(AC3, AC12, AC14, AC15, AC17, AC29).

- 최종 답은 학생(멤버십)마다 가장 큰 번호의 행이다. 바꾼 기록은 모두 남고(C6), 세는 것은 마지막 답뿐이다(AC29).
- 집계에는 멤버십 번호·닉네임이 없다(AC14, C7). 교수 화면과 관리 페이지가 실제 숫자로 쓴다.
"""

import dataclasses
from datetime import UTC, datetime

import pytest
from test_quiz_schema import (
    add_choice,
    answer,
    choice_quiz,
    close_quiz,
    make_classroom,
    make_member,
    make_quiz,
    make_session,
    open_quiz,
)

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.quiz_core import (
    QuizTextError,
    clean_choice_labels,
    clean_prompt,
    clean_short_answer,
    short_answer_key,
)
from app.quiz_results import ChoiceTally, ShortTally, tally


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    yield conn
    conn.close()


# --- 최종 답과 객관식 집계 -------------------------------------------------------------


def choice_world(db):
    """선택지 셋(정답은 두 번째, "4")인 연 객관식 퀴즈와 학생 넷."""
    c = make_classroom(db)
    s = make_session(db, c)
    q, choices = choice_quiz(db, c, s)
    open_quiz(db, q)
    members = [make_member(db, c, f"학생{i}") for i in range(4)]
    return c, s, q, choices, members


def test_each_student_counts_once_with_the_last_answer(db):
    c, s, q, (a, b, d), (m1, m2, m3, _) = choice_world(db)
    answer(db, c, s, q, m1, choice_id=a, key="1")
    answer(db, c, s, q, m1, choice_id=b, key="2")  # 바꿈: 마지막 답 b만 센다
    answer(db, c, s, q, m2, choice_id=b, key="1")
    answer(db, c, s, q, m3, choice_id=d, key="1")
    answer(db, c, s, q, m3, choice_id=a, key="2")
    answer(db, c, s, q, m3, choice_id=d, key="3")  # 두 번 바꿔 처음으로 돌아옴

    res = tally(db, c, q)
    assert isinstance(res, ChoiceTally)
    assert res.total == 3
    assert [(x.choice_id, x.position, x.count, x.percent) for x in res.choices] == [
        (a, 0, 0, 0),
        (b, 1, 2, 67),
        (d, 2, 1, 33),
    ]
    assert res.correct_position == 1
    assert res.correct_percent == 67
    # 바꾼 기록은 모두 남는다(AC29, C6)
    assert db.execute("SELECT COUNT(*) FROM quiz_answers WHERE quiz_id = ?", (q,)).fetchone()[0] == 6


def test_several_devices_of_one_student_count_once(db):
    # 같은 멤버십이 여러 기기에서 낸 답(다른 client_key)도 마지막 하나로 센다(AC29)
    c, s, q, (a, b, _), (m1, *_) = choice_world(db)
    answer(db, c, s, q, m1, choice_id=a, key="phone-1")
    answer(db, c, s, q, m1, choice_id=b, key="laptop-1")
    res = tally(db, c, q)
    assert res.total == 1
    assert [x.count for x in res.choices] == [0, 1, 0]


def test_no_answers_is_an_empty_tally(db):
    # AC12 "응답이 없습니다.": 응답 인원 0, 정답률 없음
    c, _s, q, _, _ = choice_world(db)
    res = tally(db, c, q)
    assert res.total == 0
    assert [x.count for x in res.choices] == [0, 0, 0]
    assert [x.percent for x in res.choices] == [0, 0, 0]
    assert res.correct_percent is None


def test_percent_rounds_half_up(db):
    # 1/8 = 12.5% → 13 (protect와 같은 반올림)
    c = make_classroom(db)
    s = make_session(db, c)
    q, (a, b, _) = choice_quiz(db, c, s)
    open_quiz(db, q)
    for i in range(8):
        m = make_member(db, c, f"학생{i}")
        answer(db, c, s, q, m, choice_id=b if i == 0 else a)
    res = tally(db, c, q)
    assert [x.percent for x in res.choices] == [88, 13, 0]
    assert res.correct_percent == 13


def test_tally_feeds_protect(db):
    # 프로젝터·학생 결과는 tally의 칸별 수와 정답 순서로 protect를 부른다(T011)
    c, s, q, (a, b, _d), (m1, m2, m3, m4) = choice_world(db)
    for m, ch in [(m1, a), (m2, a), (m3, a), (m4, b)]:
        answer(db, c, s, q, m, choice_id=ch)
    res = tally(db, c, q)
    assert res.counts_by_position() == [3, 1, 0]


def test_tally_is_per_quiz_and_classroom(db):
    c, s, q, (a, *_), (m1, *_) = choice_world(db)
    answer(db, c, s, q, m1, choice_id=a)
    q2, (a2, *_) = choice_quiz(db, c, s, prompt="다른 문제")
    close_quiz(db, q)
    open_quiz(db, q2, at="2026-03-01T09:02:00+00:00")
    answer(db, c, s, q2, m1, choice_id=a2)
    answer(db, c, s, q2, make_member(db, c, "학생9"), choice_id=a2)
    assert tally(db, c, q).total == 1
    assert tally(db, c, q2).total == 2
    other = make_classroom(db, "자료구조")
    with pytest.raises(LookupError):
        tally(db, other, q)  # 다른 강좌 번호로는 찾지 않는다(C5)


def test_tally_has_no_member_or_nickname(db):
    # AC14, C7: 누가 무엇을 냈는지는 집계에 없다
    fields = {f.name for f in dataclasses.fields(ChoiceTally)} | {f.name for f in dataclasses.fields(ShortTally)}
    assert not {name for name in fields if "member" in name or "nickname" in name or "student" in name}
    c, s, q, (a, *_), (m1, *_) = choice_world(db)
    answer(db, c, s, q, m1, choice_id=a)
    assert "학생0" not in repr(tally(db, c, q))


# --- 단답 묶음 ---------------------------------------------------------------------------


def short_world(db):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s, kind="short", prompt="수도는?")
    open_quiz(db, q)
    return c, s, q


def test_short_answers_group_by_english_case_only(db):
    c, s, q = short_world(db)
    texts = ["Seoul", "서울", "seoul", "SEOUL", "서울", "부산", "Busan"]
    for i, t in enumerate(texts):
        answer(db, c, s, q, make_member(db, c, f"학생{i}"), text=t)
    res = tally(db, c, q)
    assert isinstance(res, ShortTally)
    assert res.total == 7
    # 많은 것부터, 같으면 먼저 들어온 것부터. 보이는 글은 그 묶음의 가장 먼저 들어온 답
    assert [(g.text, g.count) for g in res.groups] == [("Seoul", 3), ("서울", 2), ("부산", 1), ("Busan", 1)]


def test_short_answers_use_the_last_answer_of_each_student(db):
    c, s, q = short_world(db)
    m1, m2 = make_member(db, c, "학생1"), make_member(db, c, "학생2")
    answer(db, c, s, q, m1, text="부산", key="1")
    answer(db, c, s, q, m2, text="서울", key="1")
    answer(db, c, s, q, m1, text="서울", key="2")  # 바꿈
    res = tally(db, c, q)
    assert res.total == 2
    assert [(g.text, g.count) for g in res.groups] == [("서울", 2)]


def test_short_group_text_is_the_first_arrived_final_answer(db):
    c, s, q = short_world(db)
    m1, m2 = make_member(db, c, "학생1"), make_member(db, c, "학생2")
    answer(db, c, s, q, m1, text="SEOUL", key="1")
    answer(db, c, s, q, m2, text="seoul", key="1")
    answer(db, c, s, q, m1, text="Seoul", key="2")  # m1이 고쳐 써서 이 행이 m2보다 늦다
    assert [(g.text, g.count) for g in tally(db, c, q).groups] == [("seoul", 2)]


def test_short_tally_with_no_answers(db):
    c, _s, q = short_world(db)
    res = tally(db, c, q)
    assert (res.total, res.groups) == (0, ())


def test_short_answer_key_lowers_only_english_letters():
    assert short_answer_key("Seoul") == short_answer_key("SEOUL") == "seoul"
    assert short_answer_key("서울") == "서울"
    # 영문이 아닌 대소문자(그리스 문자, 전각 영문)와 독일어 ß는 그대로 둔다(스펙 "영문 대소문자")
    assert short_answer_key("Σ") == "Σ"
    assert short_answer_key("Ａ") == "Ａ"
    assert short_answer_key("É") == "É"
    assert short_answer_key("STRASSE") != short_answer_key("straße")


# --- 글 정리 -----------------------------------------------------------------------------


def test_prompt_is_normalized_and_limited():
    nfd = "가"  # "가"의 NFD
    assert clean_prompt(f"  {nfd}  ") == "가"
    assert clean_prompt("가" * 300) == "가" * 300
    for bad in ["", "   ", "가" * 301, "\ud800", "\x00질문", "가\x00나", None]:
        with pytest.raises(QuizTextError) as e:
            clean_prompt(bad)  # type: ignore[arg-type]
        assert (e.value.field, e.value.index, str(e.value)) == ("prompt", None, "문제는 1~300자로 써 주세요.")


def test_choice_labels_are_cleaned_one_by_one():
    assert clean_choice_labels([" 3 ", "4", "가" * 100]) == ["3", "4", "가" * 100]
    with pytest.raises(QuizTextError) as e:
        clean_choice_labels(["3", "  ", "5"])
    assert (e.value.field, e.value.index, str(e.value)) == ("choices", 1, "선택지는 1~100자로 써 주세요.")
    with pytest.raises(QuizTextError) as e:
        clean_choice_labels(["3", "4", "가" * 101])
    assert e.value.index == 2
    for bad in ["\x00", "\ud800", None]:
        with pytest.raises(QuizTextError) as e:
            clean_choice_labels(["3", bad])  # type: ignore[list-item]
        assert (e.value.field, e.value.index, str(e.value)) == ("choices", 1, "선택지는 1~100자로 써 주세요.")


def test_same_choices_are_rejected_after_cleaning():
    # AC3: 정리한 뒤 같은 글이면 뒤의 칸에 문구
    with pytest.raises(QuizTextError) as e:
        clean_choice_labels(["3", "4", " 3"])
    assert (e.value.field, e.value.index, str(e.value)) == (
        "choices", 2, "같은 선택지가 있습니다. 하나를 고쳐 주세요."
    )
    nfc, nfd = "가", "가"
    with pytest.raises(QuizTextError):
        clean_choice_labels([nfc, nfd])
    # 영문 대소문자가 다르면 다른 선택지다(선택지는 그대로 보이는 글이다)
    assert clean_choice_labels(["A", "a"]) == ["A", "a"]


def test_short_answer_is_cleaned_with_the_student_messages():
    assert clean_short_answer("  서울 ") == "서울"
    assert clean_short_answer("가" * 100) == "가" * 100
    for blank in ["", "  \n "]:
        with pytest.raises(QuizTextError) as e:
            clean_short_answer(blank)
        assert (e.value.field, str(e.value)) == ("text", "답을 고르거나 써 주세요.")  # AC17
    for bad in ["가" * 101, "\ud800", "\x00서울"]:
        with pytest.raises(QuizTextError) as e:
            clean_short_answer(bad)
        assert (e.value.field, str(e.value)) == ("text", "답은 1~100자로 써 주세요.")  # AC17
    for not_text in [None, 3, ["서울"]]:
        with pytest.raises(QuizTextError) as e:
            clean_short_answer(not_text)  # type: ignore[arg-type]
        assert str(e.value) == "답을 고르거나 써 주세요."


def test_cleaned_short_answer_fits_the_table(db):
    # 정리한 100자 답은 DB CHECK(코드 포인트 1~100)를 지난다
    c, s, q = short_world(db)
    answer(db, c, s, q, make_member(db, c), text=clean_short_answer(" " + "👍" * 100 + " "))


def test_choice_quiz_without_choices_is_rejected_by_tally(db):
    # 객관식인데 선택지가 없으면(있을 수 없음) 정답 순서를 정할 수 없다
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    add_choice(db, c, q, 0, "3")
    add_choice(db, c, q, 1, "4")
    with pytest.raises(ValueError):
        tally(db, c, q)  # 정답이 없다


def test_choice_positions_must_run_from_zero(db):
    # 자리가 0, 2처럼 비면 정답 자리가 protect의 칸 순서와 어긋난다. 고치기는 자리를 다시 매긴다(T005)
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    add_choice(db, c, q, 0, "3")
    add_choice(db, c, q, 2, "4", correct=1)
    with pytest.raises(ValueError):
        tally(db, c, q)


@pytest.mark.parametrize(
    ("labels", "correct"),
    [(["3", "4", "5"], [1, 2]), (["4"], [0])],  # 정답 둘, 선택지 하나: 스키마는 막지 않는다(처리기가 막는다, T005)
)
def test_tally_refuses_a_choice_quiz_that_cannot_exist(db, labels, correct):
    c = make_classroom(db)
    s = make_session(db, c)
    q = make_quiz(db, c, s)
    for i, label in enumerate(labels):
        add_choice(db, c, q, i, label, correct=int(i in correct))
    with pytest.raises(ValueError):
        tally(db, c, q)
