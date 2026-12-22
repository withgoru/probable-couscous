"""007 T006~T009: 3단 채팅 모드, 승인제 글쓰기·대기 5개, 승인·복원 규칙, 공개 작업의 hold 제외.

AC1(서버)·AC2·AC3·AC4·AC5·AC7·AC8·AC9·AC10·AC12·AC27·AC30(발행 대상), C6·C7·C12·C13.
"""

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_chat_live import ids, live_chat
from test_chat_post import live_class, post, recorder
from test_class_ws import connect as ws_connect
from test_class_ws import drain

from app.chat_messages import chat_state, load_message
from app.realtime import PROFESSOR_ONLY, PUBLIC_ONLY, class_room

TOO_MANY = "승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요."
BAD_MODE = "채팅 시작 모드는 자유, 승인제, 읽기 전용 중에서 골라 주세요."
BAD_SETTINGS = "채팅 설정 값이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."
SETTINGS_BASE = "/api/classrooms/{}/sessions/{}/chat-settings"


# --- 도우미 ----------------------------------------------------------------------------------


def put_start_mode(client, cid, **body):
    return client.put(f"/api/classrooms/{cid}/chat-start-mode", json=body, headers=ORIGIN)


def put_settings(client, cid, sid, **body):
    return client.put(SETTINGS_BASE.format(cid, sid), json=body, headers=ORIGIN)


def set_mode(client, cid, sid, mode):
    res = put_settings(client, cid, sid, mode=mode)
    assert res.status_code == 200, res.text
    return res


def moderate(client, cid, sid, message_id, action):
    return client.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{message_id}/{action}", headers=ORIGIN)


def kinds(world, message_id):
    return [
        r["kind"]
        for r in world.db().execute("SELECT kind FROM chat_listing WHERE message_id = ? ORDER BY id", (message_id,))
    ]


def session_mode(world, sid):
    return world.db().execute("SELECT chat_mode FROM class_sessions WHERE id = ?", (sid,)).fetchone()[0]


def approval_class(world, students=1):
    prof, cid, sid, people = live_class(world, students)
    set_mode(prof, cid, sid, "approval")
    return prof, cid, sid, people


def types(rec, *wanted):
    return [(room, e) for room, e, _ in rec.published if e["type"] in wanted]


# --- T006: 강좌 시작 모드 ---------------------------------------------------------------------


@pytest.mark.parametrize("mode", ["free", "approval", "read_only"])
def test_start_mode_takes_the_three_modes(world, mode):
    prof, cid = make_classroom(world)
    res = put_start_mode(prof, cid, mode=mode)
    assert res.status_code == 200, res.text
    assert res.json() == {"chat_start_mode": mode, "chat_start_read_only": mode == "read_only"}
    assert world.db().execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (cid,)).fetchone()[0] == mode
    assert prof.get(f"/api/classrooms/{cid}").json()["chat_start_mode"] == mode


@pytest.mark.parametrize("bad", ["paused", "", None, 1, True, ["free"], "FREE"])
def test_start_mode_refuses_other_values(world, bad):
    prof, cid = make_classroom(world)
    res = put_start_mode(prof, cid, mode=bad)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_MODE)
    assert put_start_mode(prof, cid).status_code == 422


def test_start_mode_changes_are_recorded_once_with_from_and_to(world):
    prof, cid = make_classroom(world)
    for mode in ("approval", "approval", "read_only", "free"):
        put_start_mode(prof, cid, mode=mode)
    rows = world.db().execute(
        "SELECT payload FROM events WHERE classroom_id = ? AND type = 'chat_start_mode_changed' ORDER BY id", (cid,)
    ).fetchall()
    assert [json.loads(r["payload"]) for r in rows] == [
        {"from": "free", "to": "approval"},
        {"from": "approval", "to": "read_only"},
        {"from": "read_only", "to": "free"},
    ]


def test_old_read_only_request_still_works_and_keeps_approval(world):
    prof, cid = make_classroom(world)
    assert put_start_mode(prof, cid, read_only=True).json() == {"chat_start_mode": "read_only", "chat_start_read_only": True}
    assert put_start_mode(prof, cid, read_only=False).json() == {"chat_start_mode": "free", "chat_start_read_only": False}
    put_start_mode(prof, cid, mode="approval")
    res = put_start_mode(prof, cid, read_only=False)  # 승인제를 자유로 덮어쓰지 않는다(호환 기간)
    assert res.json() == {"chat_start_mode": "approval", "chat_start_read_only": False}
    assert put_start_mode(prof, cid, mode="free", read_only=True).status_code == 422  # 둘을 함께 보내지 않는다


def test_starting_a_class_copies_the_start_mode_to_the_session(world):
    prof, cid = make_classroom(world)
    put_start_mode(prof, cid, mode="approval")
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    assert session_mode(world, sid) == "approval"
    put_start_mode(prof, cid, mode="read_only")
    assert session_mode(world, sid) == "approval"  # 이미 시작한 수업은 그대로
    live = prof.get(f"/api/class/{cid}/sessions/{sid}/live").json()["chat"]
    assert (live["mode"], live["read_only"]) == ("approval", False)


def test_clone_copies_the_three_mode_start_mode(world):
    prof, cid = make_classroom(world, section="월수반")
    put_start_mode(prof, cid, mode="approval")
    res = prof.post(f"/api/classrooms/{cid}/clone", json={"section_name": "화목반"}, headers=ORIGIN)
    assert res.status_code == 201, res.text
    assert res.json()["chat_start_mode"] == "approval"
    assert world.db().execute("SELECT chat_start_mode FROM classrooms WHERE id = ?", (res.json()["id"],)).fetchone()[0] == "approval"


# --- T006: 회차 모드 전환 ----------------------------------------------------------------------


def test_settings_take_mode_and_keep_the_old_read_only_request(world):
    prof, cid, sid, _ = live_class(world)
    res = put_settings(prof, cid, sid, mode="approval")
    assert res.status_code == 200, res.text
    body = res.json()
    assert (body["mode"], body["read_only"], body["on_projector"]) == ("approval", False, False)
    assert session_mode(world, sid) == "approval"
    assert put_settings(prof, cid, sid, read_only=True).json()["mode"] == "read_only"
    assert put_settings(prof, cid, sid, read_only=False).json()["mode"] == "free"
    set_mode(prof, cid, sid, "approval")
    assert put_settings(prof, cid, sid, read_only=False).json()["mode"] == "approval"  # 승인제를 덮어쓰지 않는다


@pytest.mark.parametrize(
    "body",
    [{"mode": "paused"}, {"mode": None}, {"mode": 1}, {"mode": "free", "read_only": True}, {"mode": "free", "read_only": 1}],
)
def test_settings_refuse_bad_modes(world, body):
    prof, cid, sid, _ = live_class(world)
    res = put_settings(prof, cid, sid, **body)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_SETTINGS)
    assert session_mode(world, sid) == "free"


def test_mode_change_is_recorded_with_from_and_to_and_same_mode_changes_nothing(world):
    prof, cid, sid, _ = live_class(world)
    rec = recorder(world)
    first = set_mode(prof, cid, sid, "approval").json()
    again = set_mode(prof, cid, sid, "approval").json()
    assert again["version"] == first["version"]
    rows = world.db().execute(
        "SELECT actor_kind, actor_ref, payload FROM events WHERE classroom_id = ? AND type = 'chat_mode_changed'", (cid,)
    ).fetchall()
    assert [(r["actor_kind"], r["actor_ref"], json.loads(r["payload"])) for r in rows] == [
        ("professor", 101, {"session_id": sid, "from": "free", "to": "approval"})
    ]
    [(_, settings)] = types(rec, "chat.settings")
    assert settings == {
        "type": "chat.settings", "session_id": sid, "mode": "approval", "read_only": False, "on_projector": False,
        "version": first["version"],
    }


def test_free_to_approval_holds_the_waiting_messages_in_one_transaction(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    public = post(a, cid, sid, "공개될 글", key="a1").json()["message"]
    world.clock.advance(seconds=5)  # 공개 시각 정각: 이미 공개 상태(visible_at <= now)다
    waiting = post(b, cid, sid, "대기 중", key="b1").json()["message"]
    boundary = post(a, cid, sid, "경계", key="a2").json()["message"]
    world.clock.advance(seconds=4.999999)  # 대기 글들은 아직 5초가 안 됐다
    rec = recorder(world)
    set_mode(prof, cid, sid, "approval")
    assert kinds(world, public["id"]) == ["post"]
    assert kinds(world, waiting["id"]) == ["post", "hold"]
    assert kinds(world, boundary["id"]) == ["post", "hold"]
    [(room, settings), (_, held)] = types(rec, "chat.settings", "chat.held")
    assert room == class_room(cid)
    assert held == {"type": "chat.held", "session_id": sid, "message_ids": [waiting["id"], boundary["id"]]}
    assert "to" not in held and "to" not in settings  # 내용 없는 번호만, 모두에게
    # 5초가 지나도 공개 작업은 이미 공개 상태인 글만 낸다(대기 글은 내지 않는다)
    world.clock.advance(seconds=10)
    assert world.app.state.chat_releaser.release_due() == [public["id"]]
    assert waiting["id"] not in ids(live_chat(prof, cid, sid, "projector")["messages"])
    assert waiting["id"] not in ids(live_chat(a, cid, sid)["messages"])
    assert {m["id"]: m.get("review") for m in live_chat(prof, cid, sid)["messages"]}[waiting["id"]] == "pending"


def test_a_message_exactly_at_its_visible_time_is_not_held(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    world.clock.advance(seconds=5)
    set_mode(prof, cid, sid, "approval")
    assert kinds(world, msg["id"]) == ["post"]
    assert msg["id"] in ids(live_chat(prof, cid, sid, "projector")["messages"])


def test_hidden_waiting_message_is_held_too_so_restoring_it_keeps_waiting(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    assert moderate(prof, cid, sid, msg["id"], "hide").status_code == 200
    set_mode(prof, cid, sid, "approval")
    assert kinds(world, msg["id"]) == ["post", "hold"]


def test_no_held_event_when_nothing_was_waiting(world):
    prof, cid, sid, _ = live_class(world)
    rec = recorder(world)
    set_mode(prof, cid, sid, "approval")
    assert types(rec, "chat.held") == []


def test_approval_to_free_keeps_the_hold_and_new_messages_follow_the_bumper(world):
    prof, cid, sid, (a,) = approval_class(world)
    held = post(a, cid, sid, "대기", key="a1").json()["message"]
    set_mode(prof, cid, sid, "free")
    world.clock.advance(seconds=3)
    fresh = post(a, cid, sid, "자유 글", key="a2").json()["message"]
    assert kinds(world, held["id"]) == ["hold"] and kinds(world, fresh["id"]) == ["post"]
    world.clock.advance(seconds=10)
    assert world.app.state.chat_releaser.release_due() == [fresh["id"]]
    assert ids(live_chat(prof, cid, sid, "projector")["messages"]) == [fresh["id"]]
    assert held["id"] in ids(live_chat(a, cid, sid)["messages"])  # 본인에게는 계속 "승인 대기 중"


def test_approval_to_read_only_blocks_new_messages_and_keeps_waiting_ones(world):
    prof, cid, sid, (a,) = approval_class(world)
    held = post(a, cid, sid, key="a1").json()["message"]
    set_mode(prof, cid, sid, "read_only")
    world.clock.advance(seconds=3)
    assert post(a, cid, sid, key="a2").status_code == 409
    assert kinds(world, held["id"]) == ["hold"]
    assert moderate(prof, cid, sid, held["id"], "approve").status_code == 200  # 읽기 전용에서도 승인할 수 있다
    assert kinds(world, held["id"]) == ["hold", "approve"]


def test_read_only_to_approval_makes_new_messages_wait(world):
    prof, cid, sid, (a,) = live_class(world)
    set_mode(prof, cid, sid, "read_only")
    set_mode(prof, cid, sid, "approval")
    msg = post(a, cid, sid, key="a1").json()["message"]
    assert kinds(world, msg["id"]) == ["hold"]


def test_settings_are_only_for_a_live_session_and_the_moderator(world):
    prof, cid, sid, (a,) = live_class(world)
    assert put_settings(a, cid, sid, mode="approval").status_code == 403
    assert act(prof, cid, sid, "end").status_code == 200
    assert put_settings(prof, cid, sid, mode="approval").status_code == 409


# --- T007: 승인제 글쓰기 ---------------------------------------------------------------------


def test_approval_message_is_saved_waiting_and_only_the_operator_screen_is_told(world):
    prof, cid, sid, (a, b) = approval_class(world, students=2)
    rec = recorder(world)
    now = world.clock.now()
    res = post(a, cid, sid, "승인해 주세요")
    assert res.status_code == 201, res.text
    mine = res.json()["message"]
    assert mine["review"] == "pending" and mine["mine"] is True and "pending_until" not in mine
    row = world.db().execute("SELECT created_at, visible_at FROM chat_messages WHERE id = ?", (mine["id"],)).fetchone()
    assert row["visible_at"] == row["created_at"] == now.isoformat()
    assert kinds(world, mine["id"]) == ["hold"]
    [(room, created)] = types(rec, "chat.created", "chat.message")
    assert (room, created["type"], created["to"]) == (class_room(cid), "chat.created", PROFESSOR_ONLY)
    assert created["message"]["review"] == "pending" and created["message"]["hidden"] is False
    assert "pending_until" not in created["message"]
    # 시간이 지나도 공개 작업이 낼 것이 없고, 다른 학생·프로젝터는 보지 못한다
    world.clock.advance(seconds=30)
    assert world.app.state.chat_releaser.release_due() == []
    assert live_chat(b, cid, sid)["messages"] == []
    assert live_chat(prof, cid, sid, "projector")["messages"] == []
    own = live_chat(a, cid, sid)["messages"]
    assert [(m["id"], m["review"], m["mine"]) for m in own] == [(mine["id"], "pending", True)]
    assert [m["review"] for m in live_chat(prof, cid, sid)["messages"]] == ["pending"]


def test_a_resent_press_returns_the_current_waiting_state(world):
    _, cid, sid, (a,) = approval_class(world)
    first = post(a, cid, sid, key="same").json()["message"]
    again = post(a, cid, sid, key="same")
    assert again.status_code == 201 and again.json()["message"] == first


def test_professor_messages_are_never_held(world):
    prof, cid, sid, _ = approval_class(world)
    msg = post(prof, cid, sid, "공지", key="p1").json()["message"]
    assert kinds(world, msg["id"]) == ["post"]
    assert msg["id"] in ids(live_chat(prof, cid, sid, "projector")["messages"])


def test_sixth_waiting_message_is_refused_without_using_the_three_second_limit(world):
    prof, cid, sid, (a,) = approval_class(world)
    first = []
    for n in range(5):
        res = post(a, cid, sid, f"글{n}", key=f"k{n}")
        assert res.status_code == 201, res.text
        first.append(res.json()["message"]["id"])
        world.clock.advance(seconds=3)
    res = post(a, cid, sid, "여섯째", key="k5")
    assert res.status_code == 429
    assert res.json() == {"detail": TOO_MANY}
    assert "retry-after" not in {k.lower() for k in res.headers}
    assert world.db().execute("SELECT count(*) FROM chat_messages WHERE session_id = ?", (sid,)).fetchone()[0] == 5
    # 3초 제한을 쓰지 않았다: 숨기면(숨긴 글 제외) 같은 순간에 보낼 수 있다
    assert moderate(prof, cid, sid, first[0], "hide").status_code == 200
    assert post(a, cid, sid, "여섯째", key="k5").status_code == 201
    # 한 학생의 상한이 다른 학생을 막지 않는다
    assert kinds(world, first[1]) == ["hold"]


def test_approved_messages_leave_the_waiting_count(world):
    prof, cid, sid, (a,) = approval_class(world)
    ids_ = []
    for n in range(5):
        ids_.append(post(a, cid, sid, key=f"k{n}").json()["message"]["id"])
        world.clock.advance(seconds=3)
    assert post(a, cid, sid, key="x").status_code == 429
    assert moderate(prof, cid, sid, ids_[0], "approve").status_code == 200
    assert post(a, cid, sid, key="x").status_code == 201


def test_hold_left_after_switching_to_free_counts_when_approval_returns(world):
    prof, cid, sid, (a,) = approval_class(world)
    for n in range(5):
        assert post(a, cid, sid, key=f"k{n}").status_code == 201
        world.clock.advance(seconds=3)
    set_mode(prof, cid, sid, "free")
    set_mode(prof, cid, sid, "approval")
    assert post(a, cid, sid, key="more").status_code == 429


def test_waiting_cap_is_per_student_and_per_session(world):
    prof, cid, sid, (a, b) = approval_class(world, students=2)
    for n in range(5):
        assert post(a, cid, sid, key=f"k{n}").status_code == 201
        world.clock.advance(seconds=3)
    assert post(b, cid, sid, key="b1").status_code == 201
    assert act(prof, cid, sid, "end").status_code == 200
    sid2 = make_session(prof, cid, "2회차")
    assert act(prof, cid, sid2, "start").status_code == 200
    set_mode(prof, cid, sid2, "approval")
    assert post(a, cid, sid2, key="n1").status_code == 201  # 지난 회차의 대기 글은 세지 않는다


def test_six_simultaneous_sends_leave_exactly_five_waiting(world, monkeypatch):
    _prof, cid, sid, (a,) = approval_class(world)
    monkeypatch.setattr(world.app.state.chat_limiter, "try_send", lambda *_a, **_k: 0)  # 3초 제한은 이 시험의 대상이 아니다
    gate = threading.Barrier(8)

    def send(n):
        gate.wait()
        return post(a, cid, sid, f"글{n}", key=f"k{n}").status_code

    with ThreadPoolExecutor(8) as pool:
        codes = list(pool.map(send, range(8)))
    assert sorted(codes) == [201] * 5 + [429] * 3
    assert world.db().execute("SELECT count(*) FROM chat_listing WHERE kind = 'hold' AND session_id = ?", (sid,)).fetchone()[0] == 5


def test_read_only_still_wins_over_the_cap(world):
    prof, cid, sid, (a,) = approval_class(world)
    set_mode(prof, cid, sid, "read_only")
    assert post(a, cid, sid, key="k").status_code == 409


# --- T007: PUBLIC_ONLY ---------------------------------------------------------------------------


def test_public_only_reaches_students_and_projector_but_not_the_operator_screen(world):
    from test_class_ws import live_class as ws_live_class

    prof, cid, _sid, _, student = ws_live_class(world)
    with ws_connect(prof, cid) as teacher, ws_connect(prof, cid, "projector") as projector, \
            ws_connect(student, cid) as pupil:
        for ws in (teacher, projector, pupil):
            assert ws.receive_json()["type"] == "ready"
        world.app.state.bus.publish(class_room(cid), {"type": "probe", "to": PUBLIC_ONLY, "n": 1})

        def probes(ws):
            return [m for m in drain(world, ws, cid) if m["type"] == "probe"]

        assert probes(teacher) == []
        assert probes(projector) == [{"type": "probe", "n": 1}]
        assert probes(pupil) == [{"type": "probe", "n": 1}]


def test_release_and_professor_messages_use_the_right_audience(world):
    prof, cid, sid, (a,) = live_class(world)
    rec = recorder(world)
    post(prof, cid, sid, "교수", key="p1")
    msg = post(a, cid, sid, "학생", key="a1").json()["message"]
    world.clock.advance(seconds=5)
    assert world.app.state.chat_releaser.release_due() == [msg["id"]]
    out = [(e["message"]["author"], e.get("to")) for _, e, _ in rec.published if e["type"] == "chat.message"]
    assert out == [("professor", None), ("student", PUBLIC_ONLY)]


def test_no_public_event_carries_the_waiting_text(world):
    prof, cid, sid, (a,) = approval_class(world)
    rec = recorder(world)
    post(a, cid, sid, "비밀 대기 글", key="a1")
    set_mode(prof, cid, sid, "free")
    for _, event, _ in rec.published:
        if event.get("to") != PROFESSOR_ONLY:
            assert "비밀 대기 글" not in json.dumps(event, ensure_ascii=False)


# --- T008: 승인 ------------------------------------------------------------------------------------


def test_approve_puts_the_message_last_and_tells_everyone_in_the_right_shape(world):
    prof, cid, sid, (a, b) = approval_class(world, students=2)
    first = post(a, cid, sid, "먼저 쓴 글", key="a1").json()["message"]
    world.clock.advance(seconds=3)
    second = post(b, cid, sid, "나중에 쓴 글", key="b1").json()["message"]
    assert moderate(prof, cid, sid, second["id"], "approve").status_code == 200
    rec = recorder(world)
    res = moderate(prof, cid, sid, first["id"], "approve")
    assert res.status_code == 200, res.text
    shaped = res.json()["message"]
    assert (shaped["id"], shaped["review"], shaped["hidden"]) == (first["id"], "approved", False)
    assert kinds(world, first["id"]) == ["hold", "approve"]
    [(_, pub), (_, ops)] = sorted(types(rec, "chat.message", "chat.created"), key=lambda p: p[1]["type"] != "chat.message")
    assert pub["to"] == PUBLIC_ONLY and ops["to"] == PROFESSOR_ONLY
    assert pub["message"] == {
        "id": first["id"], "seq": shaped["seq"], "author": "student", "nickname": pub["message"]["nickname"],
        "body": "먼저 쓴 글", "at": pub["message"]["at"],
    }
    assert ops["message"]["review"] == "approved" and ops["message"]["seq"] == shaped["seq"]
    order = [m["id"] for m in live_chat(prof, cid, sid, "projector")["messages"]]
    assert order == [second["id"], first["id"]]  # 승인한 순서(맨 뒤)
    assert [m["id"] for m in live_chat(b, cid, sid)["messages"]] == [second["id"], first["id"]]
    assert [m["id"] for m in live_chat(a, cid, sid)["messages"]] == [second["id"], first["id"]]
    assert "review" not in {m["id"]: m for m in live_chat(a, cid, sid)["messages"]}[first["id"]]
    assert "pending_until" not in pub["message"]


def test_approving_again_or_a_hidden_message_changes_nothing(world):
    prof, cid, sid, (a,) = approval_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    assert moderate(prof, cid, sid, msg["id"], "approve").status_code == 200
    rec = recorder(world)
    again = moderate(prof, cid, sid, msg["id"], "approve")
    assert again.status_code == 200 and again.json()["message"]["review"] == "approved"
    assert kinds(world, msg["id"]) == ["hold", "approve"] and rec.published == []
    world.clock.advance(seconds=3)
    other = post(a, cid, sid, key="a2").json()["message"]
    assert moderate(prof, cid, sid, other["id"], "hide").status_code == 200
    rec = recorder(world)
    res = moderate(prof, cid, sid, other["id"], "approve")
    assert res.status_code == 200 and res.json()["message"]["hidden"] is True
    assert kinds(world, other["id"]) == ["hold"] and rec.published == []


def test_a_free_mode_message_cannot_be_approved(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    res = moderate(prof, cid, sid, msg["id"], "approve")
    assert res.status_code == 200 and kinds(world, msg["id"]) == ["post"]
    assert res.json()["message"].get("review") is None


def test_an_ended_session_refuses_approval_and_keeps_the_text_for_the_professor(world):
    prof, cid, sid, (a,) = approval_class(world)
    msg = post(a, cid, sid, "끝까지 미승인", key="a1").json()["message"]
    assert act(prof, cid, sid, "end").status_code == 200
    res = moderate(prof, cid, sid, msg["id"], "approve")
    assert res.status_code == 409
    assert kinds(world, msg["id"]) == ["hold"]
    listed = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages").json()["messages"]
    assert [(m["body"], m["review"]) for m in listed] == [("끝까지 미승인", "pending")]
    assert a.get(f"/api/class/{cid}/sessions/{sid}/chat").json()["messages"] == []  # 다시 보기에는 없다


def test_only_students_can_approve_target_and_others_are_not_found(world):
    prof, cid, sid, (a,) = approval_class(world)
    mine = post(prof, cid, sid, "교수 글", key="p1").json()["message"]
    for action in ("approve", "hide", "restore"):
        assert moderate(prof, cid, sid, mine["id"], action).status_code == 404
    msg = post(a, cid, sid, key="a1").json()["message"]
    assert moderate(a, cid, sid, msg["id"], "approve").status_code == 403
    assert moderate(prof, cid, sid, 99999, "approve").status_code == 404


def test_approve_and_hide_race_leaves_one_consistent_state(world):
    prof, cid, sid, (a,) = approval_class(world)
    for n in range(5):
        msg = post(a, cid, sid, key=f"k{n}").json()["message"]
        world.clock.advance(seconds=3)
        gate = threading.Barrier(2)

        def run(action, m=msg, g=gate):
            g.wait()
            return moderate(prof, cid, sid, m["id"], action).status_code

        with ThreadPoolExecutor(2) as pool:
            codes = list(pool.map(run, ("approve", "hide")))
        assert codes == [200, 200]
        listing = kinds(world, msg["id"])
        hidden = world.db().execute(
            "SELECT action FROM chat_moderation WHERE message_id = ? ORDER BY id DESC LIMIT 1", (msg["id"],)
        ).fetchone()
        assert hidden["action"] == "hide" and listing in (["hold"], ["hold", "approve"])
        shown = msg["id"] in ids(live_chat(prof, cid, sid, "projector")["messages"])
        assert shown is False  # 어느 쪽이 먼저든 숨김이 남으면 공개 보기에 없다


# --- T008: 복원 ------------------------------------------------------------------------------------


def test_restoring_a_hidden_waiting_message_after_going_free_stays_waiting(world):
    prof, cid, sid, (a,) = approval_class(world)
    msg = post(a, cid, sid, "대기", key="a1").json()["message"]
    assert moderate(prof, cid, sid, msg["id"], "hide").status_code == 200
    set_mode(prof, cid, sid, "free")
    world.clock.advance(seconds=30)  # visible_at은 한참 지났다
    rec = recorder(world)
    res = moderate(prof, cid, sid, msg["id"], "restore")
    assert res.status_code == 200 and res.json()["message"]["review"] == "pending"
    assert [e["type"] for _, e, _ in rec.published] == ["chat.created"]
    assert rec.published[0][1]["to"] == PROFESSOR_ONLY
    assert live_chat(prof, cid, sid, "projector")["messages"] == []
    assert moderate(prof, cid, sid, msg["id"], "approve").status_code == 200  # 다시 승인해야 공개된다
    assert ids(live_chat(prof, cid, sid, "projector")["messages"]) == [msg["id"]]


def test_restoring_public_or_free_waiting_messages_works_as_before(world):
    prof, cid, sid, (a,) = live_class(world)
    waiting = post(a, cid, sid, "대기", key="a1").json()["message"]
    assert moderate(prof, cid, sid, waiting["id"], "hide").status_code == 200
    rec = recorder(world)
    assert moderate(prof, cid, sid, waiting["id"], "restore").status_code == 200
    assert [(e["type"], e.get("to")) for _, e, _ in rec.published] == [("chat.created", PROFESSOR_ONLY)]
    world.clock.advance(seconds=5)
    assert world.app.state.chat_releaser.release_due() == [waiting["id"]]
    # 공개된 글: 숨겼다 복원하면 모두(공개 보기)에게 다시 나가고 운영 화면은 교체 이벤트를 받는다
    assert moderate(prof, cid, sid, waiting["id"], "hide").status_code == 200
    rec = recorder(world)
    assert moderate(prof, cid, sid, waiting["id"], "restore").status_code == 200
    got = sorted((e["type"], e["to"]) for _, e, _ in rec.published)
    assert got == [("chat.created", PROFESSOR_ONLY), ("chat.message", PUBLIC_ONLY)]
    assert ids(live_chat(prof, cid, sid, "projector")["messages"]) == [waiting["id"]]


def test_restoring_an_approved_message_puts_it_back_in_its_approved_place(world):
    prof, cid, sid, (a, b) = approval_class(world, students=2)
    first = post(a, cid, sid, key="a1").json()["message"]
    world.clock.advance(seconds=3)
    second = post(b, cid, sid, key="b1").json()["message"]
    moderate(prof, cid, sid, first["id"], "approve")
    moderate(prof, cid, sid, second["id"], "approve")
    moderate(prof, cid, sid, first["id"], "hide")
    moderate(prof, cid, sid, first["id"], "restore")
    assert ids(live_chat(prof, cid, sid, "projector")["messages"]) == [first["id"], second["id"]]


# --- T008: 학생의 live와 관리 목록 -------------------------------------------------------------------


def test_student_live_keeps_own_waiting_and_hidden_messages_beyond_the_thirty(world):
    prof, cid, sid, (a, b) = approval_class(world, students=2)
    mine_wait = post(a, cid, sid, "내 대기", key="w").json()["message"]
    world.clock.advance(seconds=3)
    mine_hidden = post(a, cid, sid, "내 숨김", key="h").json()["message"]
    moderate(prof, cid, sid, mine_hidden["id"], "hide")
    many = []
    for n in range(35):
        msg = post(b, cid, sid, f"b{n}", key=f"b{n}").json()["message"]
        world.clock.advance(seconds=3)
        moderate(prof, cid, sid, msg["id"], "approve")
        many.append(msg["id"])
        if n % 4 == 3:
            world.clock.advance(seconds=3)
    chat = live_chat(a, cid, sid)
    got = {m["id"]: m for m in chat["messages"]}
    assert chat["has_more"] is True
    assert got[mine_wait["id"]]["review"] == "pending"
    assert got[mine_hidden["id"]] == {"id": mine_hidden["id"], "seq": got[mine_hidden["id"]]["seq"], "hidden": True, "mine": True}
    regular = [m["id"] for m in chat["messages"] if m["id"] in many]
    assert regular == many[-30:]
    assert chat["window_seq"] == min(m["seq"] for m in chat["messages"] if m["id"] in many)
    assert chat["messages"][0]["id"] == mine_wait["id"]  # seq 순서
    # 다른 학생과 프로젝터는 예외가 없다
    assert mine_wait["id"] not in ids(live_chat(b, cid, sid)["messages"])
    assert mine_wait["id"] not in ids(live_chat(prof, cid, sid, "projector")["messages"])


def test_admin_list_marks_waiting_messages_and_leaves_out_professor_messages(world):
    prof, cid, sid, (a,) = approval_class(world)
    post(prof, cid, sid, "교수 글", key="p1")
    waiting = post(a, cid, sid, "대기 글", key="a1").json()["message"]
    world.clock.advance(seconds=3)
    approved = post(a, cid, sid, "승인 글", key="a2").json()["message"]
    moderate(prof, cid, sid, approved["id"], "approve")
    res = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages")
    assert res.status_code == 200
    got = {m["id"]: m for m in res.json()["messages"]}
    assert set(got) == {waiting["id"], approved["id"]}
    assert got[waiting["id"]]["review"] == "pending" and got[approved["id"]]["review"] == "approved"
    assert "membership_id" not in got[waiting["id"]]


# --- T009: 공개 작업 ---------------------------------------------------------------------------


def test_load_pending_skips_messages_whose_last_listing_row_is_hold(world):
    _prof, cid, sid, (a,) = live_class(world)
    waiting = post(a, cid, sid, "자유 대기", key="a1").json()["message"]
    world.clock.advance(seconds=3)
    held = post(a, cid, sid, "곧 대기", key="a2").json()["message"]
    world.clock.advance(seconds=0.5)
    db = world.db()
    db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, 'hold', 'professor', 101, ?)", (cid, sid, held["id"], world.clock.now().isoformat()),
    )
    db.commit()
    fresh = type(world.app.state.chat_releaser)(world.db, lambda: world.app.state.bus, world.clock)
    assert fresh.load_pending() == 1
    world.clock.advance(seconds=10)
    assert fresh.release_due() == [waiting["id"]]


def test_release_rechecks_hold_inside_the_write_lock(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    world.clock.advance(seconds=4)
    # 대기열에는 남아 있는데 전환이 먼저 커밋됐다: 공개 시각이 와도 내보내지 않는다
    set_mode(prof, cid, sid, "approval")
    world.clock.advance(seconds=2)
    rec = recorder(world)
    assert world.app.state.chat_releaser.release_due() == []
    assert rec.published == []
    assert kinds(world, msg["id"]) == ["post", "hold"]


def test_transition_first_beats_release_and_release_first_beats_transition(world):
    prof, cid, sid, (a,) = live_class(world)
    early = post(a, cid, sid, "먼저", key="a1").json()["message"]
    world.clock.advance(seconds=3)
    late = post(a, cid, sid, "나중", key="a2").json()["message"]
    # 공개 작업이 먼저: early만 공개된 뒤 전환하면 late만 대기가 된다
    world.clock.advance(seconds=2)
    assert world.app.state.chat_releaser.release_due() == [early["id"]]
    set_mode(prof, cid, sid, "approval")
    assert kinds(world, early["id"]) == ["post"] and kinds(world, late["id"]) == ["post", "hold"]
    # 전환이 먼저: late는 시간이 지나도 공개되지 않는다
    world.clock.advance(seconds=10)
    assert world.app.state.chat_releaser.release_due() == []


def test_releaser_does_not_publish_a_message_held_after_it_was_queued(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    assert world.app.state.chat_releaser.pending() == 1
    set_mode(prof, cid, sid, "approval")  # 대기열에는 남아 있다
    assert kinds(world, msg["id"]) == ["post", "hold"]
    world.clock.advance(seconds=6)
    rec = recorder(world)
    assert world.app.state.chat_releaser.release_due() == []
    assert rec.published == []


def test_release_event_carries_the_seq(world):
    _, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    world.clock.advance(seconds=5)
    rec = recorder(world)
    world.app.state.chat_releaser.release_due()
    [(_, event, _)] = rec.published
    assert event["message"]["seq"] == msg["seq"] and event["to"] == PUBLIC_ONLY


def test_chat_state_of_a_loaded_row_matches_what_post_returned(world):
    _, cid, sid, (a,) = approval_class(world)
    msg = post(a, cid, sid, key="a1").json()["message"]
    row = load_message(world.db(), msg["id"])
    assert chat_state(row, "student", False, world.clock.now() + timedelta(seconds=1), row["membership_id"]) == msg
