"""008 T004: 오늘의 퀴즈 지정·해제 `PUT /api/classrooms/{강좌}/sessions/{회차}/quizzes/{퀴즈}/daily` (AC1, AC2, AC3, AC31, C6, C8).

- 권한은 기존 `quiz.manage`(교수 전용)다. 조교·학생·다른 교수는 거절되고 아무것도 바뀌지 않는다.
- 쓰기 잠금 안의 순서: 보관 거절 → 회차·퀴즈 찾기(404) → 열었으면 409 → 끝난 회차 409 → 같은 값이면 쓰지 않고 200(멱등)
  → 같은 회차에 다른 지정이 있으면 409 → UPDATE(… `opened_at IS NULL`) → `quiz_daily_changed` 기록 → 진행 중이면 커밋 뒤 `quiz.list`.
- 지정된 준비됨 퀴즈를 지우면 지정도 사라지고 `quiz_deleted`에 `daily: true`가 붙는다.
"""

import json
import threading

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_assistant_live import Room
from test_chat_post import recorder
from test_quiz_manage import SHORT, create, delete, listed, made, set_state

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
OPENED = "이미 연 퀴즈는 지정을 바꿀 수 없습니다."
ONE_PER_SESSION = "오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요."
ENDED = "이 회차는 수업이 끝났습니다. 퀴즈는 예정·진행 중 회차에서만 만들거나 고칠 수 있습니다."
ARCHIVED = "보관된 강좌의 퀴즈는 볼 수만 있습니다."
BAD_REQUEST = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."


@pytest.fixture
def room(world):
    r = Room(world)
    r.prof.headers.update(ORIGIN)
    for s in r.students:
        s.headers.update(ORIGIN)
    return r


def url(cid, sid, qid):
    return f"/api/classrooms/{cid}/sessions/{sid}/quizzes/{qid}/daily"


def put(client, cid, sid, qid, value, headers=None):
    return client.put(url(cid, sid, qid), json={"daily": value}, headers=headers)


def flags(world, sid):
    with world.db() as db:
        return [r[0] for r in db.execute("SELECT is_daily FROM quizzes WHERE session_id = ? ORDER BY id", (sid,))]


def daily_events(world, cid):
    with world.db() as db:
        return [
            (r["type"], r["actor_kind"], r["actor_ref"], json.loads(r["payload"]))
            for r in db.execute(
                "SELECT type, actor_kind, actor_ref, payload FROM events WHERE classroom_id = ? "
                "AND type = 'quiz_daily_changed' ORDER BY id",
                (cid,),
            )
        ]


def count_events(world, cid):
    with world.db() as db:
        return db.execute("SELECT COUNT(*) FROM events WHERE classroom_id = ?", (cid,)).fetchone()[0]


def two_quizzes(room, sid=None):
    sid = sid or room.sid
    return made(create(room.prof, room.cid, sid)), made(create(room.prof, room.cid, sid, SHORT))


# --- 지정과 해제 (AC1) ------------------------------------------------------------------------------------------


def test_designating_and_clearing_returns_the_quiz_and_records_who_and_from_to(world, room):
    a, _ = two_quizzes(room)
    res = put(room.prof, room.cid, room.sid, a["id"], True)
    assert res.status_code == 200, res.text
    assert res.json()["quiz"]["daily"] is True and res.json()["quiz"]["id"] == a["id"]
    assert flags(world, room.sid) == [1, 0]
    res = put(room.prof, room.cid, room.sid, a["id"], False)
    assert res.status_code == 200 and res.json()["quiz"]["daily"] is False
    assert flags(world, room.sid) == [0, 0]
    with world.db() as db:
        owner = db.execute("SELECT owner_github_id FROM classrooms WHERE id = ?", (room.cid,)).fetchone()[0]
    assert daily_events(world, room.cid) == [
        ("quiz_daily_changed", "professor", owner, {"session_id": room.sid, "quiz_id": a["id"], "from": False, "to": True}),
        ("quiz_daily_changed", "professor", owner, {"session_id": room.sid, "quiz_id": a["id"], "from": True, "to": False}),
    ]
    assert [q["daily"] for q in listed(room.prof, room.cid, room.sid)] == [False, False]


def test_it_works_in_a_scheduled_session_too_and_the_list_shows_it(world, room):
    a = made(create(room.prof, room.cid, room.scheduled))
    assert put(room.prof, room.cid, room.scheduled, a["id"], True).status_code == 200
    assert [q["daily"] for q in listed(room.prof, room.cid, room.scheduled)] == [True]


def test_same_value_is_a_no_op_with_no_event_and_no_notice(world, room):
    a, _ = two_quizzes(room)
    assert put(room.prof, room.cid, room.sid, a["id"], False).status_code == 200  # 이미 지정 안 함
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 200
    rec = recorder(world)
    before = count_events(world, room.cid)
    res = put(room.prof, room.cid, room.sid, a["id"], True)
    assert (res.status_code, res.json()["quiz"]["daily"]) == (200, True)
    assert count_events(world, room.cid) == before and rec.published == []
    assert len(daily_events(world, room.cid)) == 1


# --- 회차마다 하나 (AC2) -----------------------------------------------------------------------------------------


def test_a_second_designation_in_the_same_session_is_refused_until_the_first_is_cleared(world, room):
    a, b = two_quizzes(room)
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 200
    res = put(room.prof, room.cid, room.sid, b["id"], True)
    assert (res.status_code, message(res)) == (409, ONE_PER_SESSION)
    assert flags(world, room.sid) == [1, 0] and len(daily_events(world, room.cid)) == 1
    assert put(room.prof, room.cid, room.sid, a["id"], False).status_code == 200
    assert put(room.prof, room.cid, room.sid, b["id"], True).status_code == 200  # 교체
    assert flags(world, room.sid) == [0, 1]


def test_each_session_has_its_own_designation(world, room):
    live_quiz = made(create(room.prof, room.cid, room.sid))
    next_quiz = made(create(room.prof, room.cid, room.scheduled))
    assert put(room.prof, room.cid, room.sid, live_quiz["id"], True).status_code == 200
    assert put(room.prof, room.cid, room.scheduled, next_quiz["id"], True).status_code == 200


def test_two_simultaneous_designations_let_only_one_win(world, room):
    a, b = two_quizzes(room)
    statuses, start = [], threading.Barrier(2)

    def press(qid):
        start.wait()
        statuses.append(put(room.prof, room.cid, room.sid, qid, True).status_code)

    threads = [threading.Thread(target=press, args=(q["id"],)) for q in (a, b)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(statuses) == [200, 409]
    assert sum(flags(world, room.sid)) == 1 and len(daily_events(world, room.cid)) == 1


# --- 연 퀴즈 · 끝난 회차 · 보관 (AC3) ----------------------------------------------------------------------------


def test_an_opened_quiz_cannot_change_its_designation_either_way(world, room):
    a, b = two_quizzes(room)
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 200
    set_state(world, a["id"], opened=True)
    set_state(world, b["id"], opened=False)
    before = count_events(world, room.cid)
    for value in (False, True):  # 같은 값(True)도 연 퀴즈는 먼저 이 거절이다
        res = put(room.prof, room.cid, room.sid, a["id"], value)
        assert (res.status_code, message(res)) == (409, OPENED)
    assert flags(world, room.sid) == [1, 0] and count_events(world, room.cid) == before
    set_state(world, a["id"], closed=True)  # 마감해도 같다
    assert message(put(room.prof, room.cid, room.sid, a["id"], False)) == OPENED


def test_an_unopened_quiz_cannot_take_the_slot_when_another_opened_quiz_holds_it(world, room):
    # 열린 지정 퀴즈가 슬롯을 쥐고 있으면 다른 퀴즈의 지정은 '회차마다 하나' 거절이다(연 퀴즈의 지정은 바꿀 수 없으므로)
    a, b = two_quizzes(room)
    put(room.prof, room.cid, room.sid, a["id"], True)
    set_state(world, a["id"], opened=True)
    res = put(room.prof, room.cid, room.sid, b["id"], True)
    assert (res.status_code, message(res)) == (409, ONE_PER_SESSION)


def test_an_opened_quiz_cannot_be_newly_designated(world, room):
    a, _ = two_quizzes(room)
    set_state(world, a["id"], opened=True)
    res = put(room.prof, room.cid, room.sid, a["id"], True)
    assert (res.status_code, message(res)) == (409, OPENED)
    assert flags(world, room.sid) == [0, 0]


def test_an_ended_session_refuses_any_change_even_to_the_same_value(world, room):
    a, b = two_quizzes(room)
    assert put(room.prof, room.cid, room.sid, a["id"], True).status_code == 200
    assert act(room.prof, room.cid, room.sid, "end").status_code == 200  # 안 연 퀴즈는 준비됨으로 남는다
    before = count_events(world, room.cid)
    for qid, value in ((a["id"], False), (a["id"], True), (b["id"], True), (b["id"], False)):
        res = put(room.prof, room.cid, room.sid, qid, value)  # 오류 순서: 끝난 회차가 '같은 값 200'보다 먼저다
        assert (res.status_code, message(res)) == (409, ENDED)
    assert flags(world, room.sid) == [1, 0] and count_events(world, room.cid) == before


def test_an_archived_classroom_refuses_designation(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    a = made(create(prof, cid, sid))
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    res = put(prof, cid, sid, a["id"], True, headers=ORIGIN)
    assert (res.status_code, message(res)) == (409, ARCHIVED)
    assert flags(world, sid) == [0]


def test_deleting_a_designated_ready_quiz_frees_the_slot_and_records_it(world, room):
    a, b = two_quizzes(room)
    put(room.prof, room.cid, room.sid, a["id"], True)
    assert delete(room.prof, room.cid, room.sid, a["id"]).status_code == 204
    assert flags(world, room.sid) == [0]
    assert put(room.prof, room.cid, room.sid, b["id"], True).status_code == 200
    with world.db() as db:
        deleted = [json.loads(r[0]) for r in db.execute("SELECT payload FROM events WHERE type = 'quiz_deleted'")]
    assert deleted == [{"session_id": room.sid, "quiz_id": a["id"], "daily": True}]
    # 지정 없는 퀴즈를 지울 때는 기존 모양 그대로다(daily 키가 없다)
    plain = made(create(room.prof, room.cid, room.sid))
    assert delete(room.prof, room.cid, room.sid, plain["id"]).status_code == 204
    with world.db() as db:
        last = json.loads(db.execute("SELECT payload FROM events WHERE type = 'quiz_deleted' ORDER BY id DESC").fetchone()[0])
    assert last == {"session_id": room.sid, "quiz_id": plain["id"]}


# --- 요청 검사 · 없는 대상 ---------------------------------------------------------------------------------------


@pytest.mark.parametrize("body", [{"daily": 1}, {"daily": 0}, {"daily": "true"}, {"daily": None}, {}, {"x": True}, [True], "true"])
def test_the_body_must_be_exactly_a_boolean(world, room, body):
    a, _ = two_quizzes(room)
    before = count_events(world, room.cid)
    res = room.prof.put(url(room.cid, room.sid, a["id"]), json=body)
    assert res.status_code == 422, res.text
    assert flags(world, room.sid) == [0, 0] and count_events(world, room.cid) == before


def test_unknown_quiz_session_or_other_classrooms_ids_are_404(world, room):
    a, _ = two_quizzes(room)
    assert put(room.prof, room.cid, room.sid, 99999, True).status_code == 404
    assert put(room.prof, room.cid, 99999, a["id"], True).status_code == 404
    assert put(room.prof, room.cid, room.scheduled, a["id"], True).status_code == 404  # 다른 회차의 퀴즈
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    other_session = make_session(other_prof, other_cid)
    other_quiz = made(create(other_prof, other_cid, other_session))
    assert put(room.prof, room.cid, other_session, other_quiz["id"], True).status_code == 404
    assert put(room.prof, room.cid, room.sid, other_quiz["id"], True).status_code == 404
    assert flags(world, other_session) == [0] and flags(world, room.sid) == [0, 0]


# --- 권한 (C8) ---------------------------------------------------------------------------------------------------


def test_assistants_students_other_professors_and_anonymous_are_refused_and_nothing_changes(world, room):
    a, _ = two_quizzes(room)
    other_prof = world.client("lee")
    other_prof.headers.update(ORIGIN)
    before = count_events(world, room.cid)
    refused = {
        "assistant": put(room.ta, room.cid, room.sid, a["id"], True),
        "student": put(room.student, room.cid, room.sid, a["id"], True),
        "other professor": put(other_prof, room.cid, room.sid, a["id"], True),
        "anonymous": put(world.client(), room.cid, room.sid, a["id"], True, headers=ORIGIN),
    }
    for who, res in refused.items():
        assert res.status_code in (401, 403), (who, res.text)
    assert [message(refused[w]) for w in ("assistant", "student", "other professor")] == [NO_PERMISSION] * 3
    assert refused["anonymous"].status_code == 401
    assert flags(world, room.sid) == [0, 0] and count_events(world, room.cid) == before
    # 지정이 있어도 조교·학생이 해제할 수 없다
    put(room.prof, room.cid, room.sid, a["id"], True)
    assert put(room.ta, room.cid, room.sid, a["id"], False).status_code == 403
    assert flags(world, room.sid) == [1, 0]


def message(res):
    detail = res.json()["detail"]
    return detail["message"] if isinstance(detail, dict) else detail
