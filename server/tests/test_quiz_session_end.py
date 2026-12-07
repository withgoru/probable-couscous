"""005 T012: 수업 종료·이어서 하기(AC11, C12).

- 수업을 끝내면 열린 퀴즈가 `closed_by='session_end'`로 마감되고(`quiz_closed` 기록, `by`), 보이는 퀴즈가 비워진다.
  결과는 보이지 않는다(`quiz_result_shown` 0).
- 이어서 하기 뒤 마감한 퀴즈는 그대로(다시 열 수 없음)이고, 준비됨 퀴즈는 열 수 있다.
"""

from attendance_world import act, make_session
from test_chat_post import recorder
from test_quiz_manage import answer_rows
from test_quiz_run import CLOSED_ALREADY, live, quiz_class, quiz_row, run, run_events, session_row


def test_ending_the_class_closes_the_open_quiz_and_clears_the_card(world):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    answer_rows(world, cid, sid, choice["id"], [choice["choices"][1]["id"]])
    before = session_row(world, sid)["version"]
    world.clock.advance(minutes=3)
    rec = recorder(world)
    assert act(prof, cid, sid, "end").status_code == 200
    # 알림은 종료의 `session.updated` 하나다. 화면은 이것을 받고 `live`를 다시 받는다(퀴즈 알림을 더하지 않는다)
    assert [e["type"] for _, e, _ in rec.published] == ["session.updated"]
    assert quiz_row(world, choice["id"]) | {"opened_at": None} == {
        "opened_at": None, "closed_at": world.clock.now().isoformat(), "closed_by": "session_end",
    }
    # 회차 판은 종료와 같은 한 번의 version 올림이다(카드 비우기도 같은 트랜잭션)
    assert session_row(world, sid) == {"quiz_shown_id": None, "quiz_result_shown": 0, "version": before + 1}
    opened, ended = run_events(world, cid)
    assert ended == ("quiz_closed", opened[1], {"session_id": sid, "quiz_id": choice["id"], "by": "session_end"})
    # 결과는 학생·프로젝터에 보이지 않는다(AC11)
    assert live(student, cid, sid)["quiz"] == {"shown": None}
    assert live(prof, cid, sid, "projector")["quiz"] == {"shown": None}


def test_ending_clears_a_shown_result_card_too(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    run(prof, cid, sid, choice["id"], "close")
    run(prof, cid, sid, choice["id"], "show")
    closed_at = quiz_row(world, choice["id"])
    act(prof, cid, sid, "end")
    row = session_row(world, sid)
    assert (row["quiz_shown_id"], row["quiz_result_shown"]) == (None, 0)
    assert quiz_row(world, choice["id"]) == closed_at  # 이미 마감한 퀴즈는 그대로(professor)
    assert [e[2].get("by") for e in run_events(world, cid) if e[0] == "quiz_closed"] == ["professor"]


def test_ending_without_quizzes_records_no_quiz_change(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    rec = recorder(world)
    assert act(prof, cid, sid, "end").status_code == 200
    assert run_events(world, cid) == []
    assert quiz_row(world, choice["id"])["closed_at"] is None  # 준비됨 퀴즈는 그대로
    assert [e["type"] for _, e, _ in rec.published] == ["session.updated"]


def test_after_resuming_closed_stays_closed_and_ready_can_open(world):
    prof, cid, sid, _, choice, short = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    act(prof, cid, sid, "end")
    assert act(prof, cid, sid, "resume").status_code == 200
    assert quiz_row(world, choice["id"])["closed_by"] == "session_end"
    res = run(prof, cid, sid, choice["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED_ALREADY)
    res = run(prof, cid, sid, short["id"], "open")
    assert res.status_code == 200, res.text
    assert session_row(world, sid)["quiz_shown_id"] == short["id"]
    # 종료로 마감한 퀴즈도 결과를 보일 수 있다(마감한 퀴즈)
    run(prof, cid, sid, short["id"], "close")
    assert run(prof, cid, sid, choice["id"], "show").status_code == 200


def test_a_result_shown_after_ending_stays_when_resuming(world):
    # T011 사용자 결정: 끝난 회차에서도 결과 보이기는 된다. 이어서 하면 그 카드가 그대로 보인다
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    act(prof, cid, sid, "end")
    assert run(prof, cid, sid, choice["id"], "show").status_code == 200
    act(prof, cid, sid, "resume")
    seen = live(student, cid, sid)["quiz"]["shown"]
    assert (seen["id"], seen["result_shown"]) == (choice["id"], True)


def test_ending_twice_changes_nothing_more(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    act(prof, cid, sid, "end")
    first = (quiz_row(world, choice["id"]), session_row(world, sid), run_events(world, cid))
    act(prof, cid, sid, "end")
    assert (quiz_row(world, choice["id"]), session_row(world, sid), run_events(world, cid)) == first



# --- 변이 검사에서 더한 것 ---------------------------------------------------------------------------


def test_ending_another_session_keeps_a_result_card_of_an_ended_session(world):
    # 끝난 회차에서 보인 결과 카드(T011 사용자 결정)는 다른 회차를 끝내도 그대로다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    act(prof, cid, sid, "end")
    run(prof, cid, sid, choice["id"], "show")
    other = make_session(prof, cid, "2회차")
    assert act(prof, cid, other, "start").status_code == 200
    assert act(prof, cid, other, "end").status_code == 200
    row = session_row(world, sid)
    assert (row["quiz_shown_id"], row["quiz_result_shown"]) == (choice["id"], 1)


def test_the_session_end_close_is_recorded_at_that_time_without_a_student(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    world.clock.advance(minutes=5)
    act(prof, cid, sid, "end")
    row = world.db().execute(
        "SELECT created_at, subject_roster_entry_id FROM events WHERE type = 'quiz_closed' AND classroom_id = ?", (cid,)
    ).fetchone()
    assert tuple(row) == (world.clock.now().isoformat(), None)
