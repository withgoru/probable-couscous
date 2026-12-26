"""008 T005: 운영 모양의 `daily`, 실시간 반영, 학생·프로젝터 미노출(AC4, AC5, C4, C13).

- `GET …/quizzes`, `quiz.list`, `live`의 교수·조교 `quiz.quizzes[*]`에 `daily`가 있다.
- 진행 중 회차에서 지정·해제하면 커밋 뒤 교수 화면과 조교 화면이 `quiz.list`(`seq`, `daily` 반영)를 받고, 학생·프로젝터는 받지 않는다.
  예정·끝난 회차는 발행하지 않는다.
- 학생·프로젝터의 `live`·`quiz.shown`에는 `daily` 키가 없고 `shown`의 키 집합이 005와 정확히 같다.
"""

import contextlib
import json

import pytest
from attendance_world import act
from conftest import ORIGIN
from test_assistant_live import Room
from test_assistant_ws import Screens, types
from test_chat_post import recorder
from test_class_ws import hang_guard  # noqa: F401  (fixture)
from test_quiz_daily import put
from test_quiz_manage import CHOICE, SHORT, create, listed, made, set_state
from test_quiz_run import run

from app.realtime import PROFESSOR_ONLY, class_room

SHOWN_KEYS = {"id", "kind", "prompt", "choices", "state", "result_shown"}


@pytest.fixture
def room(world, hang_guard):  # noqa: F811
    r = Room(world)
    r.prof.headers.update(ORIGIN)
    for s in r.students:
        s.headers.update(ORIGIN)
    return r


@pytest.fixture
def screens(room):
    with contextlib.ExitStack() as stack:
        yield Screens(room, stack)


def live(client, cid, sid, role=None):
    suffix = "?role=projector" if role == "projector" else ""
    res = client.get(f"/api/class/{cid}/sessions/{sid}/live{suffix}")
    assert res.status_code == 200, res.text
    return res.json()


def quiz_lists(rec):
    return [p for p in rec.published if p[1]["type"] == "quiz.list"]


def two(room):
    return made(create(room.prof, room.cid, room.sid, CHOICE)), made(create(room.prof, room.cid, room.sid, SHORT))


# --- 운영 모양 ---------------------------------------------------------------------------------------------------


def test_the_operator_shapes_carry_daily_for_the_professor_and_the_assistant(room):
    a, b = two(room)
    assert [q["daily"] for q in listed(room.prof, room.cid, room.sid)] == [False, False]
    put(room.prof, room.cid, room.sid, b["id"], True)
    for client in (room.prof, room.ta):
        assert [q["daily"] for q in listed(client, room.cid, room.sid)] == [False, True]
        quizzes = live(client, room.cid, room.sid)["quiz"]["quizzes"]
        assert [(q["id"], q["daily"]) for q in quizzes] == [(a["id"], False), (b["id"], True)]


def test_the_shape_of_other_quiz_fields_is_unchanged(room):
    a, _ = two(room)
    assert set(a) == {"id", "kind", "prompt", "state", "choices", "result", "daily"}


# --- 실시간 ------------------------------------------------------------------------------------------------------


def test_designating_in_a_live_session_publishes_quiz_list_to_the_operator_screens_only(world, room):
    a, b = two(room)
    rec = recorder(world)
    put(room.prof, room.cid, room.sid, a["id"], True)
    (published,) = quiz_lists(rec)
    target, event, _ = published
    assert target == class_room(room.cid) and event["to"] == PROFESSOR_ONLY
    assert event["session_id"] == room.sid and isinstance(event["seq"], int)
    assert [(q["id"], q["daily"]) for q in event["quizzes"]] == [(a["id"], True), (b["id"], False)]
    put(room.prof, room.cid, room.sid, a["id"], False)
    assert [q["daily"] for q in quiz_lists(rec)[-1][1]["quizzes"]] == [False, False]
    assert quiz_lists(rec)[-1][1]["seq"] > event["seq"]  # 커밋 순서대로 늘어 낡은 알림을 버릴 수 있다
    assert [p for p in rec.published if p[1]["type"] != "quiz.list"] == []


def test_a_scheduled_session_publishes_nothing_and_a_refused_change_publishes_nothing(world, room):
    scheduled = made(create(room.prof, room.cid, room.scheduled))
    rec = recorder(world)
    assert put(room.prof, room.cid, room.scheduled, scheduled["id"], True).status_code == 200
    a, _ = two(room)
    rec.published.clear()
    set_state(world, a["id"], opened=True)
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 409
    assert act(room.prof, room.cid, room.sid, "end").status_code == 200
    rec.published.clear()
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 409
    assert rec.published == []


def test_the_professor_and_the_assistant_receive_it_and_the_student_and_projector_do_not(room, screens):
    a, _ = two(room)
    screens.flush()
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 200
    got = screens.collect()  # 응답이 돌아온 시점에 이미 발행되어 있다(커밋 뒤 발행)
    for operator in ("professor", "assistant"):
        first = next(m for m in got[operator] if m["type"] == "quiz.list")
        assert [q["daily"] for q in first["quizzes"]] == [True, False], operator
    for public in ("student", "projector"):
        assert "quiz.list" not in types(got[public])
        assert "daily" not in json.dumps(got[public])
    put(room.prof, room.cid, room.sid, a["id"], False)
    got = screens.collect()
    assert [q["daily"] for q in next(m for m in got["assistant"] if m["type"] == "quiz.list")["quizzes"]] == [False, False]


# --- 학생·프로젝터 미노출 (AC5, C4) ------------------------------------------------------------------------------


def test_students_and_the_projector_never_see_daily_in_live_or_quiz_shown(room, screens):
    a, _ = two(room)
    put(room.prof, room.cid, room.sid, a["id"], True)
    screens.flush()
    assert run(room.prof, room.cid, room.sid, a["id"], "open").status_code == 200
    got = screens.collect()
    for public in ("student", "projector"):
        shown = [m for m in got[public] if m["type"] == "quiz.shown"]
        assert len(shown) == 1
        assert set(shown[0]["shown"]) == SHOWN_KEYS, public
        assert "daily" not in json.dumps(got[public])
    # 닫고 결과를 보여도 같다
    run(room.prof, room.cid, room.sid, a["id"], "close")
    run(room.prof, room.cid, room.sid, a["id"], "show")
    got = screens.collect()
    for public in ("student", "projector"):
        shown = [m for m in got[public] if m["type"] == "quiz.shown"][-1]["shown"]
        assert set(shown) == SHOWN_KEYS | {"result"} and "daily" not in json.dumps(got[public])
    # 재접속·새로 고침의 live
    student = live(room.student, room.cid, room.sid)["quiz"]
    projector = live(room.prof, room.cid, room.sid, "projector")["quiz"]
    assert set(student["shown"]) == SHOWN_KEYS | {"result", "mine"}
    assert set(projector["shown"]) == SHOWN_KEYS | {"result", "count"}
    assert "daily" not in json.dumps([student, projector])
    # 운영 화면의 열린 퀴즈 모양에는 있다
    assert live(room.prof, room.cid, room.sid)["quiz"]["quizzes"][0]["daily"] is True
