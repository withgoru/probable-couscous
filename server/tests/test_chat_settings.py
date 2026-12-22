"""004 T009: 읽기 전용과 프로젝터 표시 서버. AC9·AC20·AC22의 서버 쪽, AC10, AC30, C6, C12.

- `PUT …/chat-settings {mode?, on_projector?}`: 회차 상태를 바꾸고 회차 `version`을 올려 `chat.settings`를 보낸다.
  바꾼 값마다 `events`에 회차 번호와 값을 남긴다. 같은 값이면 기록·발행하지 않는다.
- 진행 중인 수업에서만 된다(예정 회차에 미리 켜 두지 않게, T004 노트).
- 읽기 전용은 새 글만 막는다. 그 전에 보낸 대기 글은 5초 뒤 그대로 공개된다(plan).
"""

import json

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_chat_live import ids, live_chat
from test_chat_post import READ_ONLY, live_class, post, recorder

from app.realtime import class_room

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
BAD_SETTINGS = "채팅 설정 값이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요."
NOT_LIVE = "진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다."


def put_settings(client, cid, sid, headers=ORIGIN, **values):
    return client.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json=values, headers=headers)


def state(world, sid):
    row = world.db().execute(
        "SELECT chat_mode = 'read_only' AS read_only, chat_on_projector, version FROM class_sessions WHERE id = ?", (sid,)
    ).fetchone()
    return row["read_only"], row["chat_on_projector"], row["version"]


def chat_events(world, cid):
    rows = world.db().execute(
        "SELECT type, actor_ref, subject_roster_entry_id, payload FROM events "
        "WHERE classroom_id = ? AND type IN ('chat_mode_changed', 'chat_projector_changed') ORDER BY id",
        (cid,),
    ).fetchall()
    return [(r["type"], r["actor_ref"], r["subject_roster_entry_id"], r["payload"]) for r in rows]


# --- 바꾸기 --------------------------------------------------------------------------------


def test_turning_on_read_only_bumps_the_version_and_tells_everyone(world):
    prof, cid, sid, (_a,) = live_class(world)
    _, _, before = state(world, sid)
    rec = recorder(world)
    res = put_settings(prof, cid, sid, mode="read_only")
    assert res.status_code == 200, res.text
    assert res.json() == {"mode": "read_only", "on_projector": False, "version": before + 1}
    assert state(world, sid) == (1, 0, before + 1)
    [(room, event, _)] = rec.published
    assert room == class_room(cid)
    assert "to" not in event  # 학생·프로젝터·교수 모두(AC9 1초 안)
    assert event == {
        "type": "chat.settings", "session_id": sid, "mode": "read_only", "on_projector": False,
        "version": before + 1,
    }
    [(kind, ref, subject, payload)] = chat_events(world, cid)
    assert (kind, ref, subject) == ("chat_mode_changed", 101, None)
    assert json.loads(payload) == {"session_id": sid, "from": "free", "to": "read_only"}  


def test_projector_display_is_recorded_separately(world):
    prof, cid, sid, _ = live_class(world)
    res = put_settings(prof, cid, sid, on_projector=True)
    assert res.json()["on_projector"] is True
    assert res.json()["mode"] == "free"
    [(kind, _, _, payload)] = chat_events(world, cid)
    assert kind == "chat_projector_changed"
    assert json.loads(payload) == {"session_id": sid, "on_projector": True}


def test_changing_both_at_once_records_both_and_bumps_once(world):
    prof, cid, sid, _ = live_class(world)
    _, _, before = state(world, sid)
    rec = recorder(world)
    res = put_settings(prof, cid, sid, mode="read_only", on_projector=True)
    assert res.json() == {"mode": "read_only", "on_projector": True, "version": before + 1}
    assert [k for k, *_ in chat_events(world, cid)] == ["chat_mode_changed", "chat_projector_changed"]
    assert len(rec.published) == 1


def test_same_values_change_nothing(world):
    # C6: 같은 값이면 기록하지 않고 version도 올리지 않으며 알리지 않는다
    prof, cid, sid, _ = live_class(world)
    put_settings(prof, cid, sid, mode="read_only")
    before = state(world, sid)
    rec = recorder(world)
    res = put_settings(prof, cid, sid, mode="read_only", on_projector=False)
    assert res.status_code == 200
    assert res.json() == {"mode": "read_only", "on_projector": False, "version": before[2]}
    assert state(world, sid) == before
    assert len(chat_events(world, cid)) == 1
    assert rec.published == []


def test_live_state_follows_the_settings(world):
    prof, cid, sid, (a,) = live_class(world)
    put_settings(prof, cid, sid, mode="read_only", on_projector=True)
    for client, view in ((a, None), (prof, None), (prof, "projector")):
        chat = live_chat(client, cid, sid, view)
        assert (chat["mode"], chat["on_projector"]) == ("read_only", True)
    assert prof.get(f"/api/class/{cid}/sessions/{sid}/live").json()["session"]["version"] == state(world, sid)[2]


@pytest.mark.parametrize(
    "body",
    [{}, {"mode": 1}, {"on_projector": "true"}, {"mode": None}, {"on_projector": 0},
     {"mode": None, "on_projector": True}],
)
def test_bad_values_are_refused(world, body):
    prof, cid, sid, _ = live_class(world)
    before = state(world, sid)
    res = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json=body, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_SETTINGS)
    assert state(world, sid) == before


# --- 읽기 전용과 글 ------------------------------------------------------------------------


def test_read_only_stops_new_student_messages_but_waiting_ones_still_go_out(world):
    # plan: 읽기 전용은 새 글만 막는다. 그 전에 보낸 대기 글은 5초 뒤 그대로 공개된다(AC9 "이미 보낸 글은 그대로")
    prof, cid, sid, (a, b) = live_class(world, students=2)
    waiting = post(a, cid, sid, key="before").json()["message"]["id"]
    put_settings(prof, cid, sid, mode="read_only")
    world.clock.advance(seconds=3)
    res = post(a, cid, sid, key="after")
    assert (res.status_code, res.json()["detail"]) == (409, READ_ONLY)
    assert post(prof, cid, sid, key="p").status_code == 201  # 교수는 쓴다(AC10)
    world.clock.advance(seconds=2)
    assert world.app.state.chat_releaser.release_due() == [waiting]
    assert waiting in ids(live_chat(b, cid, sid)["messages"])
    put_settings(prof, cid, sid, mode="free")
    assert post(a, cid, sid, key="again").status_code == 201


# --- 진행 중인 수업만 ------------------------------------------------------------------------


@pytest.mark.parametrize("phase", ["scheduled", "ended"])
def test_only_a_live_session_can_be_changed(world, phase):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    if phase == "ended":
        act(prof, cid, sid, "start")
        act(prof, cid, sid, "end")
    before = state(world, sid)
    res = put_settings(prof, cid, sid, on_projector=True)
    assert (res.status_code, res.json()["detail"]) == (409, NOT_LIVE)
    assert state(world, sid) == before


def test_session_of_another_classroom_is_not_found(world):
    prof, cid, _, _ = live_class(world)
    prof2, other = make_classroom(world, owner="lee", name="남의 강좌")
    other_sid = make_session(prof2, other)
    act(prof2, other, other_sid, "start")
    assert put_settings(prof, cid, other_sid, mode="read_only").status_code == 404


# --- 권한 ---------------------------------------------------------------------------------


def test_others_cannot_change_the_settings(world):
    # AC30
    prof, cid, sid, (a,) = live_class(world)
    before = state(world, sid)
    for client in (world.client("lee"), a):
        res = put_settings(client, cid, sid, mode="read_only")
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert put_settings(world.client(), cid, sid, mode="read_only").status_code == 401
    assert put_settings(prof, cid, sid, headers={"Origin": "https://evil.example"}, mode="read_only").status_code == 403
    assert state(world, sid) == before


def test_record_is_saved_before_screens_are_told(world):
    prof, cid, sid, _ = live_class(world)
    seen: list[tuple] = []

    class Probe:
        def publish(self, room, event):
            seen.append(state(world, sid))

    world.app.state.bus = Probe()
    put_settings(prof, cid, sid, mode="read_only")
    assert seen and seen[0][0] == 1  # 알리는 순간 DB에 이미 바뀌어 있다(C13)


def test_the_old_read_only_request_is_refused_now(world):
    # 007 T010: 호환 기간이 끝났다. 3단 `mode`만 받고, 옛 `{read_only}`는 값을 바꾸지 않고 422다(C18)
    prof, cid, sid, _ = live_class(world)
    before = state(world, sid)
    for body in ({"read_only": True}, {"read_only": False}):
        res = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json=body, headers=ORIGIN)
        assert (res.status_code, res.json()["detail"]) == (422, BAD_SETTINGS)
    assert state(world, sid) == before
    assert "read_only" not in put_settings(prof, cid, sid, mode="approval").json()
    assert "read_only" not in live_chat(prof, cid, sid)
