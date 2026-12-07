"""005 T007: 보관 정리와 내보내기에서 퀴즈 다루기(AC26). C1, C2, C6, C11.

- 보관 6개월 정리가 그 강좌의 `quiz_answers` → `quiz_choices` → `quizzes`를 지운다(가리키는 쪽부터).
  지운 수는 `pii_purged` 기록에 들어간다. 다른 강좌 것은 남는다.
- 회차의 '보이는 퀴즈'(`quiz_shown_id`)는 외래 키가 없어, 정리할 때 함께 비운다(없는 퀴즈를 가리키지 않게).
- 출석부 CSV(003)에는 퀴즈 문제·선택지·응답이 없다.
"""

import csv
import io
import json
from datetime import timedelta

import pytest
from attendance_world import act, entered_student, make_classroom, make_session
from test_attendance_purge import DUE, archive, count, run
from test_quiz_manage import CHOICE, SHORT, answer_rows, create, made, set_state

from app import purge

QUIZ_TABLES = list(purge.QUIZ_TABLES)  # 정리 코드와 같은 목록
PROMPT = "정리되어야 할 퀴즈 문제"
CHOICE_LABEL = "정리되어야 할 선택지"
ANSWER = "정리되어야 할 단답"
EXPECTED = {"quiz_answers": 3, "quiz_choices": 3, "quizzes": 2}


def quizzed_classroom(world, name="웹 프로그래밍", owner="kim"):
    """세 퀴즈 표 모두에 행이 있는 끝난 강좌: 마감한 객관식(응답 둘, 결과 보이는 중)과 마감한 단답(응답 하나)."""
    prof, cid = make_classroom(world, owner=owner, name=name)
    for i in (1, 2):
        entered_student(world, prof, cid, f"{owner}-{len(name)}-{i}@x.kr", no=str(i), name=f"학생{i}")
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    choice = made(create(prof, cid, sid, {**CHOICE, "prompt": PROMPT, "choices": ["3", CHOICE_LABEL, "5"]}))
    short = made(create(prof, cid, sid, SHORT))
    for quiz, picks in ((choice, [c["id"] for c in choice["choices"][:2]]), (short, [ANSWER])):
        set_state(world, quiz["id"], opened=True)  # 회차에서 한 번에 하나만 열린다
        answer_rows(world, cid, sid, quiz["id"], picks)
        set_state(world, quiz["id"], closed=True)
    assert act(prof, cid, sid, "end").status_code == 200
    # 종료는 보이는 카드를 비운다(T012). 끝난 뒤 결과를 보인 회차다(T011 사용자 결정)
    with world.db() as db:
        db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 1 WHERE id = ?", (choice["id"], sid))
    return prof, cid, sid


def due(world):
    world.clock.set(DUE + timedelta(days=1))  # 보관한 뒤 6개월이 지났다


def shown(world, sid):
    with world.db() as db:
        return tuple(db.execute("SELECT quiz_shown_id, quiz_result_shown FROM class_sessions WHERE id = ?", (sid,)).fetchone())


def test_the_fixture_fills_all_three_tables(world):
    _prof, cid, _ = quizzed_classroom(world)
    assert {t: count(world, t, cid) for t in QUIZ_TABLES} == EXPECTED


def test_tables_are_purged_in_reference_order(world):
    # 가리키는 표를 가리켜지는 표보다 먼저 지운다(실제 외래 키에서 확인)
    assert QUIZ_TABLES == ["quiz_answers", "quiz_choices", "quizzes"]
    with world.db() as db:
        for i, table in enumerate(QUIZ_TABLES):
            targets = {r["table"] for r in db.execute(f"PRAGMA foreign_key_list({table})")}
            assert not targets & set(QUIZ_TABLES[:i]), table  # 앞에서 지운 표를 가리키지 않는다


@pytest.mark.constitution
def test_c11_purging_deletes_the_quizzes_of_that_classroom_only(world):
    prof, cid, _ = quizzed_classroom(world)
    _prof2, other, other_sid = quizzed_classroom(world, "앱 프로그래밍", owner="lee")
    archive(prof, cid)
    due(world)
    run(world)
    assert {t: count(world, t, cid) for t in QUIZ_TABLES} == dict.fromkeys(QUIZ_TABLES, 0)
    assert {t: count(world, t, other) for t in QUIZ_TABLES} == EXPECTED  # 보관하지 않은 강좌는 그대로
    assert shown(world, other_sid)[1] == 1


@pytest.mark.constitution
def test_c11_the_quiz_text_is_gone_after_the_purge(world):
    prof, cid, _ = quizzed_classroom(world)
    archive(prof, cid)
    due(world)
    run(world)
    db = world.db()
    try:
        dump = "\n".join(db.iterdump())
    finally:
        db.close()
    for text in (PROMPT, CHOICE_LABEL, ANSWER):
        assert text not in dump


@pytest.mark.constitution
def test_c6_the_deleted_quiz_counts_are_in_the_pii_purged_record(world):
    prof, cid, _ = quizzed_classroom(world)
    archive(prof, cid)
    due(world)
    (result,) = run(world)
    assert {t: result["counts"][t] for t in QUIZ_TABLES} == EXPECTED
    with world.db() as db:
        (payload,) = [json.loads(r["payload"]) for r in db.execute(
            "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (cid,)
        )]
    assert payload == result["counts"]
    for text in (PROMPT, CHOICE_LABEL, ANSWER):
        assert text not in json.dumps(payload, ensure_ascii=False)


def version(world, sid):
    with world.db() as db:
        return db.execute("SELECT version FROM class_sessions WHERE id = ?", (sid,)).fetchone()[0]


def test_the_shown_quiz_is_cleared_with_the_quizzes(world):
    # 보이는 퀴즈 번호에는 외래 키가 없다. 지운 퀴즈를 가리키지 않게 (없음, 0)으로 되돌리고 회차 판을 올린다
    prof, cid, sid = quizzed_classroom(world)
    assert shown(world, sid)[1] == 1
    archive(prof, cid)
    due(world)
    before = version(world, sid)
    run(world)
    assert shown(world, sid) == (None, 0)
    assert version(world, sid) == before + 1


def test_running_again_records_nothing_more(world):
    prof, cid, sid = quizzed_classroom(world)
    archive(prof, cid)
    due(world)
    assert len(run(world)) == 1
    after = version(world, sid)
    world.clock.advance(days=1)
    assert run(world) == []
    assert (shown(world, sid), version(world, sid)) == ((None, 0), after)  # 이미 비운 회차는 건드리지 않는다


def test_nothing_of_quizzes_is_purged_before_six_months(world):
    prof, cid, sid = quizzed_classroom(world)
    archive(prof, cid)
    world.clock.set(DUE - timedelta(days=1))
    assert run(world) == []
    assert {t: count(world, t, cid) for t in QUIZ_TABLES} == EXPECTED
    assert shown(world, sid)[1] == 1


def test_a_classroom_without_quizzes_records_zero_for_the_three_tables(world):
    prof, cid = make_classroom(world)
    archive(prof, cid)
    due(world)
    (result,) = run(world)
    assert {t: result["counts"][t] for t in QUIZ_TABLES} == dict.fromkeys(QUIZ_TABLES, 0)


def test_session_list_still_works_after_the_purge(world):
    prof, cid, sid = quizzed_classroom(world)
    archive(prof, cid)
    due(world)
    run(world)
    prof = world.client("kim")  # 6개월 뒤라 다시 로그인한다
    res = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes")
    assert (res.status_code, res.json()) == (200, {"quizzes": []})


def csv_rows(prof, cid):
    res = prof.get(f"/api/classrooms/{cid}/attendance.csv")
    assert res.status_code == 200
    text = res.content.decode("utf-8-sig")
    for leaked in (PROMPT, CHOICE_LABEL, ANSWER, SHORT["prompt"]):
        assert leaked not in text
    return list(csv.reader(io.StringIO(text)))


@pytest.mark.constitution
def test_c1_attendance_csv_has_no_quiz_prompt_choice_or_answer(world):
    # 응답이 있는 회차로 확인한다. 열은 학번·이름·회차·출석 횟수뿐이라 퀴즈 열이 끼어들 자리가 없다
    prof, cid, _ = quizzed_classroom(world)
    rows = csv_rows(prof, cid)
    assert rows[0] == ["학번", "이름", "1회차", "출석 횟수"]
    assert [r[:2] for r in rows[1:]] == [["1", "학생1"], ["2", "학생2"]]
    assert all(len(r) == 4 for r in rows)
    archive(prof, cid)  # 보관된 강좌에서 받아도 같다
    assert csv_rows(prof, cid) == rows


def test_a_shown_quiz_without_its_result_is_cleared_too(world):
    # 결과를 보이지 않고 퀴즈만 보이는 회차도 비운다(변이 검사: 조건의 OR)
    prof, cid, sid = quizzed_classroom(world)
    with world.db() as db:
        db.execute("UPDATE class_sessions SET quiz_result_shown = 0 WHERE id = ?", (sid,))
    assert shown(world, sid)[0] is not None
    archive(prof, cid)
    due(world)
    run(world)
    assert shown(world, sid) == (None, 0)
