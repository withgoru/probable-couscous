"""002 T040: 수업 시작 취소와 취소 가능 조회(AC4, AC8, AC55, AC56, AC57 서버).

- 기록이 하나도 없는 수업 중 회차만 '수업 전'으로 되돌린다. 슬라이드를 넘긴 것과 접속만 한 학생은 기록이 아니다.
- 막는 기록: 출석 표시(수기 포함), 출석 요청, 보낸 항목(거둔 것 포함), 열린 적 있는 퀴즈, 채팅 행(숨김 포함),
  그리고 이미 끝난 적이 있는 회차(이어서 하기로 다시 진행 중이 된 것).
- 판단과 쓰기는 한 SQL 문장이라 쓰기 직전에 기록이 끼어들면 취소되지 않는다.
- 취소는 지우지 않는다: `session_started`는 남고 `session_start_cancelled`가 쌓인다(C6).
"""

import json

import pytest
from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_open import NOW_TEXT, mark, request, roster_ids
from test_session_items import retract, send
from test_session_lifecycle import bus, row, session_events

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
BLOCKED = "출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요."
RESUMED = "이어서 시작한 수업은 취소할 수 없습니다. 수업을 끝내 주세요."
NOT_LIVE = "수업 중인 회차가 아닙니다."


def cancel(prof, cid, sid, headers=ORIGIN):
    return prof.post(f"/api/classrooms/{cid}/sessions/{sid}/cancel-start", headers=headers)


def check(prof, cid, sid):
    return prof.get(f"/api/classrooms/{cid}/sessions/{sid}/cancel-start")


def live_class(world, students=0):
    prof, cid = make_classroom(world)
    people = [entered_student(world, prof, cid, f"s{i}@x.kr") for i in range(1, students + 1)]
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    ids = roster_ids(prof, cid)
    return prof, cid, sid, people, [ids[f"s{i}@x.kr"] for i in range(1, students + 1)]


def windows(world, sid):
    with world.db() as db:
        return [dict(r) for r in db.execute("SELECT id, closed_at FROM attendance_windows WHERE session_id = ? ORDER BY id", (sid,))]


def insert(world, sql, params=()):
    with world.db() as db:
        return db.execute(sql, params).lastrowid


def add_chat(world, cid, sid, key="p1"):
    return insert(
        world,
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, github_id, body, client_key, created_at, "
        "visible_at) VALUES (?, ?, 'professor', 101, '안녕하세요', ?, ?, ?)",
        (cid, sid, key, NOW_TEXT, NOW_TEXT),
    )


def add_quiz(world, cid, sid, opened):
    qid = insert(
        world,
        "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'short', '질문', ?)",
        (cid, sid, NOW_TEXT),
    )  # 퀴즈는 '준비됨'으로만 생기고 열기는 UPDATE로 채운다
    if opened:
        insert(world, "UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW_TEXT, qid))
    return qid


# --- 되는 경우 ---------------------------------------------------------------------------------


def test_cancel_returns_a_started_class_to_scheduled_and_clears_the_start_marks(world):
    prof, cid, sid, _, _ = live_class(world)
    world.clock.advance(minutes=2)
    version = row(world, sid)["version"]
    res = cancel(prof, cid, sid)
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == sid and body["status"] == "scheduled"
    assert body["can_delete"] is True  # AC4, AC55: 시작한 기록이 남지 않는다
    r = row(world, sid)
    assert r["status"] == "scheduled"
    assert r["first_started_at"] is None and r["started_at"] is None and r["ended_at"] is None
    assert (r["current_slide"], r["current_click"]) == (1, 0)
    assert r["version"] == body["version"] == version + 1  # 되돌려도 번호는 올라간다(화면의 순서 비교가 단조)


def test_cancel_resets_the_position_even_after_slides_were_turned(world):
    prof, cid, sid, _, _ = live_class(world)
    with world.db() as db:
        db.execute(
            "UPDATE class_sessions SET current_slide = 3, current_click = 1 WHERE id = ?",
            (sid,),
        )
    assert cancel(prof, cid, sid).status_code == 200
    r = row(world, sid)
    assert (r["current_slide"], r["current_click"]) == (1, 0)


def test_students_who_only_opened_the_screen_and_unopened_quizzes_do_not_block(world):
    prof, cid, sid, _, _ = live_class(world, students=2)  # 입장해 있을 뿐 출석·채팅이 없다
    add_quiz(world, cid, sid, opened=False)  # 만들어 두기만 한 퀴즈
    assert check(prof, cid, sid).json() == {"cancellable": True, "reason": None}
    assert cancel(prof, cid, sid).status_code == 200


def test_cancel_closes_the_attendance_window_and_keeps_its_rows(world):
    prof, cid, sid, _, _ = live_class(world)
    [window] = windows(world, sid)
    assert window["closed_at"] is None
    assert cancel(prof, cid, sid).status_code == 200
    [after] = windows(world, sid)
    assert after["id"] == window["id"] and after["closed_at"] is not None  # 지우지 않고 닫는다(C6)


def test_cancel_keeps_the_start_event_and_adds_a_cancel_event(world):
    prof, cid, sid, _, _ = live_class(world)
    assert cancel(prof, cid, sid).status_code == 200
    assert session_events(world, cid) == [
        ("session_started", "professor", 101, {"session_id": sid}),
        ("session_start_cancelled", "professor", 101, {"session_id": sid}),
    ]


@pytest.mark.constitution
def test_c7_the_cancel_event_holds_no_email_or_name(world):
    prof, cid, sid, _, _ = live_class(world, students=1)
    assert cancel(prof, cid, sid).status_code == 200
    with world.db() as db:
        (payload,) = db.execute(
            "SELECT payload FROM events WHERE classroom_id = ? AND type = 'session_start_cancelled'", (cid,)
        ).fetchone()
    assert json.loads(payload) == {"session_id": sid}
    assert "@" not in payload and "김철수" not in payload


def test_cancel_is_published_after_it_is_saved(world):
    prof, cid, sid, _, _ = live_class(world)
    recording = bus(world)
    assert cancel(prof, cid, sid).status_code == 200
    [(room, event, saved_status)] = recording.published
    assert room == f"class:{cid}"
    assert (event["type"], event["status"], event["session_id"]) == ("session.updated", "scheduled", sid)
    assert saved_status == "scheduled"  # 발행하는 순간 DB에는 이미 되돌려져 있다(C13)


def test_cancelling_a_scheduled_session_changes_nothing(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    before = row(world, sid)
    res = cancel(prof, cid, sid)
    assert res.status_code == 200 and res.json()["status"] == "scheduled"
    assert row(world, sid) == before
    assert session_events(world, cid) == []


def test_pressing_cancel_twice_cancels_once(world):
    prof, cid, sid, _, _ = live_class(world)
    assert cancel(prof, cid, sid).status_code == 200
    after_first = row(world, sid)
    assert cancel(prof, cid, sid).status_code == 200
    assert row(world, sid) == after_first
    assert [e[0] for e in session_events(world, cid)] == ["session_started", "session_start_cancelled"]


def test_an_ended_session_cannot_be_cancelled(world):
    prof, cid, sid, _, _ = live_class(world)
    act(prof, cid, sid, "end")
    res = cancel(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == NOT_LIVE
    assert row(world, sid)["status"] == "ended"


# --- 막는 기록: 하나씩 -------------------------------------------------------------------------


def blocked(world, prof, cid, sid):
    res = cancel(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == BLOCKED
    assert row(world, sid)["status"] == "live"  # 수업은 그대로 이어진다(AC57)
    assert session_events(world, cid)[-1][0] == "session_started"
    assert check(prof, cid, sid).json() == {"cancellable": False, "reason": BLOCKED}


@pytest.mark.parametrize("kind", ["code", "request_approved", "manual_present", "manual_absent"])
def test_an_attendance_mark_blocks_the_cancel(world, kind):
    prof, cid, sid, _, [entry] = live_class(world, students=1)
    rid = request(world, cid, sid, entry, "approved") if kind == "request_approved" else None
    mark(world, cid, sid, entry, kind, request_id=rid)
    blocked(world, prof, cid, sid)


def test_a_pending_attendance_request_blocks_the_cancel(world):
    prof, cid, sid, _, [entry] = live_class(world, students=1)
    request(world, cid, sid, entry)  # 아직 처리하지 않은 요청도 학생이 남긴 기록이다
    blocked(world, prof, cid, sid)


def test_a_sent_item_blocks_the_cancel(world):
    prof, cid, sid, _, _ = live_class(world)
    assert send(prof, cid, sid, body="참고 자료입니다").status_code == 201
    blocked(world, prof, cid, sid)


def test_a_retracted_item_still_blocks_the_cancel(world):
    prof, cid, sid, _, _ = live_class(world)
    sent = send(prof, cid, sid, body="잘못 보냄")
    assert sent.status_code == 201
    with world.db() as db:
        (item,) = db.execute("SELECT id FROM session_items WHERE session_id = ?", (sid,)).fetchone()
    assert retract(prof, cid, sid, item).status_code == 200
    blocked(world, prof, cid, sid)


def test_an_opened_quiz_blocks_the_cancel_even_if_it_is_closed(world):
    prof, cid, sid, _, _ = live_class(world)
    qid = add_quiz(world, cid, sid, opened=True)
    with world.db() as db:
        db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (NOW_TEXT, qid))
    blocked(world, prof, cid, sid)


def test_a_chat_message_blocks_the_cancel_even_when_hidden(world):
    prof, cid, sid, _, _ = live_class(world)
    add_chat(world, cid, sid)
    blocked(world, prof, cid, sid)


def test_a_session_that_was_ended_and_resumed_cannot_be_cancelled(world):
    prof, cid, sid, _, _ = live_class(world)
    act(prof, cid, sid, "end")
    assert act(prof, cid, sid, "resume").status_code == 200
    res = cancel(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == RESUMED
    assert row(world, sid)["status"] == "live" and row(world, sid)["first_started_at"] is not None
    assert check(prof, cid, sid).json() == {"cancellable": False, "reason": RESUMED}


def test_a_record_made_just_before_the_write_stops_the_cancel(world):
    # 확인 창을 열어 둔 사이 학생이 출석한다. GET은 되는 것으로 보였지만 POST는 같은 기록을 다시 본다
    prof, cid, sid, _, [entry] = live_class(world, students=1)
    assert check(prof, cid, sid).json()["cancellable"] is True
    mark(world, cid, sid, entry, "manual_present")
    res = cancel(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == BLOCKED
    assert row(world, sid)["status"] == "live"


# --- 취소 뒤의 값(AC4, AC8, AC56) -------------------------------------------------------------


def test_after_the_cancel_the_session_can_be_started_again_from_the_first_slide(world):
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    world.clock.advance(minutes=3)
    res = act(prof, cid, sid, "start")
    assert res.status_code == 200 and res.json()["status"] == "live"
    r = row(world, sid)
    assert (r["current_slide"], r["current_click"]) == (1, 0)
    assert r["first_started_at"] == world.clock.now().isoformat()
    win = windows(world, sid)
    assert len(win) == 2 and win[0]["closed_at"] is not None and win[1]["closed_at"] is None  # 새 출석 창
    assert cancel(prof, cid, sid).status_code == 200  # 몇 번이든 되풀이한다
    assert [e[0] for e in session_events(world, cid)].count("session_start_cancelled") == 2


def test_a_cancelled_session_leaves_the_started_count(world):
    prof, cid, sid, _, _ = live_class(world)

    def cards():
        return {c["id"]: c for c in prof.get("/api/classrooms").json()["classrooms"]}

    assert cards()[cid]["session_count"] == 1
    cancel(prof, cid, sid)
    assert cards()[cid]["session_count"] == 0  # AC8


def test_a_cancelled_session_in_the_list_can_be_deleted(world):
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    [listed] = prof.get(f"/api/classrooms/{cid}/sessions").json()["items"]
    assert listed["status"] == "scheduled" and listed["can_delete"] is True


# --- 조회 --------------------------------------------------------------------------------------


def test_check_says_whether_a_live_session_can_be_cancelled(world):
    prof, cid, sid, _, _ = live_class(world)
    assert check(prof, cid, sid).json() == {"cancellable": True, "reason": None}


def test_check_does_not_change_anything(world):
    prof, cid, sid, _, _ = live_class(world)
    before = row(world, sid)
    check(prof, cid, sid)
    assert row(world, sid) == before
    assert [e[0] for e in session_events(world, cid)] == ["session_started"]


def test_check_for_a_session_that_is_not_live(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    assert check(prof, cid, sid).json() == {"cancellable": False, "reason": NOT_LIVE}
    act(prof, cid, sid, "start")
    act(prof, cid, sid, "end")
    assert check(prof, cid, sid).json() == {"cancellable": False, "reason": NOT_LIVE}


# --- 권한과 경계 -------------------------------------------------------------------------------


@pytest.mark.constitution
def test_c8_only_the_owner_can_cancel_or_check(world):
    _, cid, sid, [student], _ = live_class(world, students=1)
    other, anonymous = world.client("lee"), world.client()
    res = cancel(other, cid, sid)  # 다른 교수
    assert res.status_code == 403 and res.json()["detail"] == NO_PERMISSION
    assert check(other, cid, sid).status_code == 403
    for who in (student, anonymous):  # 교수 로그인이 없다
        assert cancel(who, cid, sid).status_code == 401
        assert check(who, cid, sid).status_code == 401
    assert row(world, sid)["status"] == "live"


def test_a_session_of_another_classroom_is_not_found(world):
    prof, cid = make_classroom(world)
    _, other = make_classroom(world, name="다른 강좌")
    foreign = make_session(prof, other)
    act(prof, other, foreign, "start")
    assert cancel(prof, cid, foreign).status_code == 404
    assert check(prof, cid, foreign).status_code == 404
    assert row(world, foreign)["status"] == "live"


def test_an_archived_classroom_cannot_cancel(world):
    # 수업 중 보관은 막지만(AC46) 그 전에 생긴 상태를 만들어 본다
    prof, cid, sid, _, _ = live_class(world)
    with world.db() as db:
        db.execute("UPDATE classrooms SET status = 'archived', archived_at = ? WHERE id = ?", (NOW_TEXT, cid))
    res = cancel(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == "보관된 강좌는 수업을 시작할 수 없습니다."
    assert row(world, sid)["status"] == "live"


def test_requests_from_another_site_are_refused(world):
    prof, cid, sid, _, _ = live_class(world)
    assert cancel(prof, cid, sid, headers={"Origin": "https://evil.example"}).status_code == 403
    assert row(world, sid)["status"] == "live"
