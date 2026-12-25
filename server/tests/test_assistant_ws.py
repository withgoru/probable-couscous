"""007 T021: 수업 WebSocket `/ws/class/{강좌}?as=assistant`(AC22, AC24, AC30, C8, C9, plan 위험 7).

- 조교는 `?as=assistant`와 그 강좌의 유효한 조교 쿠키가 있을 때만 `ready{role:"assistant"}`를 받는다. 출처가 다르면 연결 전에 1008로 닫는다.
- 조교 화면은 운영 화면이다: 교수 전용(`PROFESSOR_ONLY`)·화면 전용(`SCREENS_ONLY`) 발행과 받는 쪽 제한 없는 발행을 받고(교수와 동시에 반영),
  공개 모양(`PUBLIC_ONLY`)·학생 본인(`MEMBER_ONLY`)·슬라이드 위치·슬라이드 묶음 발행은 받지 않는다.
- `assistant_revoked`는 그 조교의 연결에만 `goodbye{reason, message}`를 보내고 4403으로 닫는다(해제·로그인 끊기·강좌 보관·강좌 삭제).
"""

import json
import re
from pathlib import Path

import pytest
from assistant_world import (
    assistant_client,
    assistant_link,
    enter_as_assistant,
    new_course,
    register,
    seed_assistant,
)
from conftest import ORIGIN
from starlette.testclient import WebSocketDenialResponse
from starlette.websockets import WebSocketDisconnect
from test_assistant_live import Room
from test_class_ws import hang_guard  # noqa: F401  (fixture)

from app.realtime import MEMBER_ONLY, PROFESSOR_ONLY, PUBLIC_ONLY, SCREENS_ONLY, class_room

WS_ORIGIN = {"origin": "http://localhost:8000"}
REMOVED = {
    "type": "goodbye",
    "reason": "assistant_removed",
    "message": "이 강좌의 조교 권한이 해제되었습니다.",
}
SIGNED_OUT = {
    "type": "goodbye",
    "reason": "assistant_signed_out",
    "message": "로그인이 끊겼습니다. 다시 입장해 주세요.",
}


@pytest.fixture
def room(world, hang_guard):  # noqa: F811
    r = Room(world)
    r.prof.headers.update(ORIGIN)
    for s in r.students:
        s.headers.update(ORIGIN)
    return r


def ws_assistant(client, cid, headers=None):
    return client.websocket_connect(
        f"ws://localhost:8000/ws/class/{cid}?as=assistant", headers=WS_ORIGIN if headers is None else headers
    )


def ws_professor(client, cid, role=None):
    return client.websocket_connect(f"ws://localhost:8000/ws/class/{cid}" + (f"?role={role}" if role else ""), headers=WS_ORIGIN)


def read_until(ws, marker):
    got = []
    while True:
        message = ws.receive_json()
        if message == marker:
            return got
        got.append(message)


class Screens:
    """교수·프로젝터·학생·조교 연결 넷. 같은 방을 구독한다."""

    def __init__(self, room, stack):
        self.room = room
        self.ws = {
            "professor": stack.enter_context(ws_professor(room.prof, room.cid)),
            "projector": stack.enter_context(ws_professor(room.prof, room.cid, "projector")),
            "student": stack.enter_context(room.student.websocket_connect(f"ws://localhost:8000/ws/class/{room.cid}", headers=WS_ORIGIN)),
            "assistant": stack.enter_context(ws_assistant(room.ta, room.cid)),
        }
        self.ready = {name: ws.receive_json() for name, ws in self.ws.items()}
        self.n = 0
        self.flush()

    def marker(self):
        self.n += 1
        return {"type": "marker", "n": self.n}

    def flush(self):
        mark = self.marker()
        self.room.world.app.state.bus.publish(class_room(self.room.cid), mark)
        for ws in self.ws.values():
            read_until(ws, mark)

    def collect(self):
        """지금까지 방에 쌓인 것을 연결마다 받는다."""
        mark = self.marker()
        self.room.world.app.state.bus.publish(class_room(self.room.cid), mark)
        return {name: read_until(ws, mark) for name, ws in self.ws.items()}


@pytest.fixture
def screens(room):
    import contextlib

    with contextlib.ExitStack() as stack:
        yield Screens(room, stack)


def types(messages):
    return [m["type"] for m in messages]


# --- 연결 (C8) ---------------------------------------------------------------------------------------------------


def test_an_assistant_connects_with_the_role_and_gets_no_presence(room):
    with ws_assistant(room.ta, room.cid) as ws:
        assert ws.receive_json() == {"type": "ready", "role": "assistant"}


def test_an_assistant_can_connect_without_a_live_session_the_waiting_screen(world, hang_guard):  # noqa: F811
    prof, cid = new_course(world)
    register(prof, cid, "조교", "ta@x.kr")
    ta, _ = enter_as_assistant(world, assistant_link(prof, cid))
    with ws_assistant(ta, cid) as ws:
        assert ws.receive_json() == {"type": "ready", "role": "assistant"}


def test_the_assistant_connection_does_not_change_the_students_presence(room):
    with ws_professor(room.prof, room.cid) as prof_ws:
        assert prof_ws.receive_json()["type"] == "ready"
        first = prof_ws.receive_json()
        with ws_assistant(room.ta, room.cid) as ws:
            ws.receive_json()
            mark = {"type": "marker", "n": 1}
            room.world.app.state.bus.publish(class_room(room.cid), mark)
            assert all(m["type"] != "presence" for m in read_until(prof_ws, mark))
    assert first["type"] == "presence"


def test_the_cookie_alone_without_the_role_query_is_refused(world, room):
    bare = assistant_client(world, room.cid, "bogus", role=False, base=world.client())
    with pytest.raises(WebSocketDenialResponse) as err, bare.websocket_connect(f"ws://localhost:8000/ws/class/{room.cid}", headers=WS_ORIGIN):
        pass
    assert err.value.status_code in (401, 403)
    # 학생 쿠키를 가진 사람이 조교로 밝혀도(조교 쿠키 없음) 학생으로 떨어지지 않는다
    with pytest.raises(WebSocketDenialResponse) as err, room.student.websocket_connect(
        f"ws://localhost:8000/ws/class/{room.cid}?as=assistant", headers=WS_ORIGIN
    ):
        pass
    assert err.value.status_code == 401


def test_another_classrooms_assistant_and_a_removed_one_are_refused(world, room):
    _other_prof, other = new_course(world, "lee", "다른 강좌")
    _aid, token = seed_assistant(world, other)
    foreign = assistant_client(world, other, token)
    with pytest.raises(WebSocketDenialResponse), foreign.websocket_connect(f"ws://localhost:8000/ws/class/{room.cid}?as=assistant", headers=WS_ORIGIN):
        pass
    assert room.prof.delete(f"/api/classrooms/{room.cid}/assistants/{room.aid}").status_code == 200
    with pytest.raises(WebSocketDenialResponse) as err, ws_assistant(room.ta, room.cid):
        pass
    assert err.value.status_code == 401


@pytest.mark.constitution
@pytest.mark.parametrize("origin", [None, "https://evil.example", "http://localhost:8000.evil.example"])
def test_a_cross_site_assistant_connection_is_closed_before_anything(world, room, origin):
    ta = assistant_client(world, room.cid, "x", origin=False, base=world.client())
    ta.cookies.clear()
    _aid, token = seed_assistant(world, room.cid)
    ta = assistant_client(world, room.cid, token, origin=False, base=world.client())
    headers = {} if origin is None else {"origin": origin}
    with pytest.raises(WebSocketDisconnect) as err, ta.websocket_connect(f"ws://localhost:8000/ws/class/{room.cid}?as=assistant", headers=headers):
        pass
    assert err.value.code == 1008  # 임시 거절(403)이 아니라 출처 검사가 실제로 돈다


def test_an_assistant_cannot_move_the_slides_or_set_a_mode(room):
    with ws_assistant(room.ta, room.cid) as ws:
        ws.receive_json()
        ws.send_json({"type": "goto", "session_id": room.sid, "slide": 1, "click": 0, "req": "g"})
        refused = ws.receive_json()
        assert (refused["type"], refused["req"], refused["reason"]) == ("error", "g", "not_allowed")
        ws.send_json({"type": "mode", "mode": "browse", "req": "m"})
        assert ws.receive_json()["reason"] == "bad_message"


# --- 이벤트 종류 × 역할 (plan 위험 7) ---------------------------------------------------------------------------


ALL = {"professor", "projector", "student", "assistant"}
OPERATING = {"professor", "assistant"}
# 서버가 수업 방에 발행하는 모든 종류: (받는 쪽 제한, 받는 화면). 새 종류를 더하면 이 표에도 더해야 시험이 통과한다
EVENT_TABLE = {
    "position": (None, {"professor", "projector", "student"}),  # 슬라이드 위치: 조교 화면에 슬라이드가 없다
    "deck.updated": (None, {"professor", "projector", "student"}),
    "session.updated": (None, ALL),  # 수업 시작·종료: 조교 대기 화면이 따라간다(AC24)
    "item.created": (None, ALL),
    "item.retracted": (None, ALL),
    "attendance.updated": (None, ALL),
    "attendance.tally": (PROFESSOR_ONLY, OPERATING),
    "quiz.shown": (None, ALL),
    "quiz.list": (PROFESSOR_ONLY, OPERATING),
    "quiz.tally": (PROFESSOR_ONLY, OPERATING),
    "quiz.count": (SCREENS_ONLY, {"professor", "projector", "assistant"}),
    "chat.message": (None, ALL),
    "chat.hidden": (None, ALL),
    "chat.settings": (None, ALL),
    "chat.held": (None, ALL),
    "chat.created": (PROFESSOR_ONLY, OPERATING),
    "presence": (PROFESSOR_ONLY, OPERATING),
    "attendance.mine": (MEMBER_ONLY, {"student"}),  # 학생 본인에게만(번호는 떼고 보낸다). 아래 시험이 번호까지 본다
}


def test_every_event_kind_reaches_exactly_the_screens_the_table_says(room, screens):
    cases = {kind: spec for kind, spec in EVENT_TABLE.items() if spec[0] != MEMBER_ONLY}
    cases["chat.message#public"] = (PUBLIC_ONLY, {"student", "projector"})  # 같은 종류의 공개 모양 발행
    for i, (name, (to, expected)) in enumerate(sorted(cases.items())):
        kind = name.split("#")[0]
        event = {"type": kind, "tag": name, "n": i} | ({} if to is None else {"to": to})
        room.world.app.state.bus.publish(class_room(room.cid), event)
    received = screens.collect()
    for role in ALL:
        got = {m["tag"] for m in received[role] if "tag" in m}
        want = {name for name, (_to, roles) in cases.items() if role in roles}
        assert got == want, (role, sorted(got ^ want))
    # 받는 쪽 이름(to)은 화면으로 가지 않는다
    assert all("to" not in m for msgs in received.values() for m in msgs)


def test_member_only_events_go_to_that_student_alone_and_member_revoked_never_to_an_assistant(room, screens):
    membership = room.world.db().execute("SELECT id FROM memberships ORDER BY id").fetchone()[0]
    bus = room.world.app.state.bus
    bus.publish(class_room(room.cid), {"type": "quiz.mine", "to": MEMBER_ONLY, "membership_id": membership, "tag": "mine"})
    bus.publish(class_room(room.cid), {"type": "member_revoked", "membership_id": 99999, "reason": "removed"})
    received = screens.collect()
    assert [m["tag"] for m in received["student"] if "tag" in m] == ["mine"]  # 번호가 맞는 학생(첫째 학생)만
    for role in ("professor", "projector", "assistant"):
        assert [m for m in received[role] if "tag" in m or m["type"] == "member_revoked"] == []


def test_the_table_lists_every_kind_the_server_publishes():
    """수업 방에 발행하는 종류를 소스에서 읽어 표에 모두 있는지 본다(새 종류가 분류 없이 생기지 않게)."""
    app_dir = Path(__file__).resolve().parent.parent / "app"
    found = set()
    for source in app_dir.glob("*.py"):
        text = source.read_text()
        found |= set(re.findall(r'publish_class\(\s*request,\s*[\w.]+,\s*"([\w.]+)"', text))
        if "bus.publish" in text or "_publish" in text:
            found |= set(re.findall(r'"type":\s*"([\w.]+)"', text))
    found -= {"ready", "heartbeat", "goodbye", "ack", "error", "resync", "marker", "sentinel"}  # 한 연결에만 가는 메시지
    found -= {"member_revoked", "assistant_revoked", "assistant_pending.created", "assistant_pending.updated"}  # 따로 시험한다(교수 관리 화면은 다른 방)
    found -= {"join_request.created", "pending_auth.created", "pending_auth.updated", "roster.updated", "join_request.updated"}
    missing = {kind for kind in found if kind not in EVENT_TABLE}
    assert not missing, f"표에 없는 발행 종류: {sorted(missing)}"


# --- 교수·조교 동시 반영 (AC30) --------------------------------------------------------------------------------------


def test_an_assistants_moderation_reaches_the_professor_screen_and_the_reverse(room, screens):
    held = None
    assert room.ta.put(room.base() + "/chat-settings", json={"mode": "approval", "on_projector": True}).status_code == 200
    received = screens.collect()
    assert "chat.settings" in types(received["professor"]) and "chat.settings" in types(received["assistant"])
    held = room.chat(room.student, "대기 글", "w").json()["message"]
    got = screens.collect()
    for role in ("professor", "assistant"):  # 두 운영 화면 모두 승인 대기를 본다
        (created,) = [m for m in got[role] if m["type"] == "chat.created"]
        assert created["message"]["review"] == "pending"
    assert [m for m in got["student"] + got["projector"] if m["type"].startswith("chat.")] == []
    assert room.ta.post(f"{room.base()}/chat/{held['id']}/approve").status_code == 200
    got = screens.collect()
    assert any(m["type"] == "chat.created" and m["message"]["review"] == "approved" for m in got["professor"])  # 교수 화면에 바로 반영
    assert any(m["type"] == "chat.message" for m in got["student"]) and any(m["type"] == "chat.message" for m in got["projector"])
    assert not any(m["type"] == "chat.message" for m in got["assistant"] + got["professor"])  # 운영 화면은 공개 모양을 따로 받지 않는다
    # 반대로 교수가 숨기면 조교 화면에 반영된다
    assert room.prof.post(f"{room.base()}/chat/{held['id']}/hide").status_code == 200
    got = screens.collect()
    assert [m["message_id"] for m in got["assistant"] if m["type"] == "chat.hidden"] == [held["id"]]  # 숨김은 모든 화면에 `chat.hidden`


def test_an_assistant_post_reaches_every_screen_as_the_assistant(room, screens):
    assert room.chat(room.ta, "조교 공지", "a").status_code == 201
    got = screens.collect()
    for role in ALL:
        (message,) = [m for m in got[role] if m["type"] == "chat.message"]
        assert message["message"]["author"] == "assistant" and "nickname" not in message["message"], role


def test_session_start_and_end_reach_the_assistant_screen(world, hang_guard):  # noqa: F811
    from attendance_world import act, make_session

    prof, cid = new_course(world)
    prof.headers.update(ORIGIN)
    register(prof, cid, "조교", "ta@x.kr")
    ta, _ = enter_as_assistant(world, assistant_link(prof, cid))
    sid = make_session(prof, cid)
    with ws_assistant(ta, cid) as ws:
        ws.receive_json()
        assert act(prof, cid, sid, "start").status_code == 200
        started = next(m for m in iter(ws.receive_json, None) if m["type"] == "session.updated")
        assert (started["session_id"], started["status"]) == (sid, "live")
        assert act(prof, cid, sid, "end").status_code == 200
        ended = next(m for m in iter(ws.receive_json, None) if m["type"] == "session.updated")
        assert ended["status"] == "ended"


# --- assistant_revoked: 그 조교의 연결만 닫는다 (AC22) ---------------------------------------------------------------------


def goodbye_and_close(ws, expected):
    seen = []
    while True:
        message = ws.receive_json()
        seen.append(message)
        if message["type"] == "goodbye":
            assert message == expected
            break
    with pytest.raises(WebSocketDisconnect) as err:
        ws.receive_json()
    assert err.value.code == 4403
    return seen


@pytest.mark.constitution
@pytest.mark.parametrize(("how", "expected"), [("remove", REMOVED), ("logout", SIGNED_OUT)])
def test_removing_or_signing_out_closes_only_that_assistants_connection(room, how, expected):
    ta2_other_device = room.ta2
    with ws_assistant(room.ta, room.cid) as mine, ws_assistant(room.ta, room.cid) as mine_again, ws_assistant(
        ta2_other_device, room.cid
    ) as theirs, ws_professor(room.prof, room.cid) as prof_ws, room.student.websocket_connect(
        f"ws://localhost:8000/ws/class/{room.cid}", headers=WS_ORIGIN
    ) as student_ws, ws_professor(room.prof, room.cid, "projector") as projector_ws:
        for ws in (mine, mine_again, theirs, prof_ws, student_ws, projector_ws):
            ws.receive_json()  # ready
        url = f"/api/classrooms/{room.cid}/assistants/{room.aid}"
        res = room.prof.delete(url) if how == "remove" else room.prof.post(url + "/logout")
        assert res.status_code == 200, res.text
        for ws in (mine, mine_again):  # 같은 조교의 모든 연결(대기 화면 포함)
            goodbye_and_close(ws, expected)
        end = {"type": "marker", "n": 1}
        room.world.app.state.bus.publish(class_room(room.cid), end)
        for ws in (theirs, prof_ws, student_ws, projector_ws):  # 다른 화면은 아무것도 받지 않는다
            got = read_until(ws, end)
            assert [m for m in got if m["type"] in ("goodbye", "assistant_revoked")] == []
            assert "assistant" not in str(got).replace("assistant_pending", "")
    # 다시 연결하면 거절된다
    with pytest.raises(WebSocketDenialResponse) as err, ws_assistant(room.ta, room.cid):
        pass
    assert err.value.status_code == 401


@pytest.mark.constitution
def test_archiving_closes_every_assistant_connection(world, hang_guard):  # noqa: F811
    prof, cid = new_course(world)
    register(prof, cid, "조교A", "a@x.kr")
    register(prof, cid, "조교B", "b@x.kr")
    token = assistant_link(prof, cid)
    first, _ = enter_as_assistant(world, token, "a@x.kr")
    world.clock.advance(seconds=1)
    second, _ = enter_as_assistant(world, token, "b@x.kr")
    with ws_assistant(first, cid) as a, ws_assistant(second, cid) as b:
        a.receive_json(), b.receive_json()
        assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
        goodbye_and_close(a, SIGNED_OUT)
        goodbye_and_close(b, SIGNED_OUT)


def test_deleting_a_never_started_classroom_closes_the_open_assistant_connection(world, hang_guard):  # noqa: F811
    prof, cid = new_course(world)
    register(prof, cid, "조교", "ta@x.kr")
    ta, _ = enter_as_assistant(world, assistant_link(prof, cid))
    with ws_assistant(ta, cid) as ws:
        ws.receive_json()
        res = prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹"})
        assert res.status_code == 200, res.text
        goodbye_and_close(ws, SIGNED_OUT)


# --- 조교 연결로 가는 프레임에도 닉네임과 실명을 잇는 열쇠가 없다 (C9, plan 위험 5) ---------------------------------------


def test_nothing_the_assistant_socket_receives_joins_a_nickname_to_a_real_name(room, screens):
    from test_quiz_manage import create, made

    room.chat(room.student, "학생이 보낸 글", "s1")
    asked = room.student.post(f"/api/class/{room.cid}/sessions/{room.sid}/attendance-requests", json={"reason": "코드를 놓쳤어요", "client_key": "r1"})
    assert asked.status_code == 201
    quiz = made(create(room.prof, room.cid, room.sid))
    assert room.prof.post(f"{room.base()}/quizzes/{quiz['id']}/open").status_code == 200
    answered = room.students[1].post(
        f"/api/class/{room.cid}/sessions/{room.sid}/quizzes/{quiz['id']}/answers", json={"choice_id": quiz["choices"][0]["id"], "client_key": "q"}
    )
    assert answered.status_code == 201
    room.world.clock.advance(seconds=10)
    assert room.ta.post(f"{room.base()}/chat/{room.chat(room.students[1], '둘째 글', 's2').json()['message']['id']}/hide").status_code == 200
    frames = screens.collect()["assistant"]
    assert {"chat.created", "attendance.tally"} <= {m["type"] for m in frames}  # 운영 이벤트를 실제로 받았다
    keys = set()

    def walk(value):
        if isinstance(value, dict):
            for key, inner in value.items():
                keys.add(key)
                walk(inner)
        elif isinstance(value, list):
            for inner in value:
                walk(inner)

    walk(frames)
    assert not {"membership_id", "roster_entry_id", "assistant_id", "student_no", "name", "email", "account_id"} & keys
    text = json.dumps(frames, ensure_ascii=False)
    for secret in ("학생1", "학생2", "s1@x.kr", "s2@x.kr"):
        assert secret not in text
    assert re.search(r"\bs[12]\b", text) is None
    nicknames = [r[0] for r in room.world.db().execute("SELECT nickname FROM memberships")]
    assert any(n in text for n in nicknames)  # 닉네임은 채팅 글에만 있다
