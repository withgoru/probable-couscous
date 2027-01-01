"""004 T007: `live`의 채팅 상태와 끝난 회차 목록. AC1·AC8·AC17의 서버 쪽, C2·C7·C12.

화면은 연결하거나 다시 연결할 때, `resync`를 받았을 때 `live`를 통째로 받는다(002). 채팅도 그 안에 있다.
- 학생: 공개되고 숨기지 않은 글(내 글은 `mine`), 아직 공개 전인 내 글(공개 시각), 숨겨진 내 글은 내용 없는 항목.
- 프로젝터(`?role=projector`, WebSocket과 같은 표시): 공개되고 숨기지 않은 글만. 프로젝터는 교수 로그인으로 열리므로 화면이 이 보기를 고른다.
- 교수: 모든 글. 학생 글에는 공개 시각과 숨김 여부, 숨긴 글의 원문까지.
"""

import json
import re

from attendance_world import act, make_classroom, make_session
from test_chat_post import live_class, post

FORBIDDEN = re.compile(r"(membership|email|student_no|github|@x\.kr)")


def live_chat(client, cid, sid, view=None):
    url = f"/api/class/{cid}/sessions/{sid}/live" + (f"?role={view}" if view else "")
    res = client.get(url)
    assert res.status_code == 200, res.text
    return res.json()["chat"]


def ended_chat(client, cid, sid):
    res = client.get(f"/api/class/{cid}/sessions/{sid}/chat")
    assert res.status_code == 200, res.text
    return res.json()


def moderate(world, cid, sid, message_id, action="hide"):
    # 숨김 경로는 T008. 여기서는 관리 기록을 직접 넣는다(숨김 상태 = 마지막 기록)
    db = world.db()
    db.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, 'professor', 101, ?)",
        (cid, sid, message_id, action, world.clock.now().isoformat()),
    )
    db.commit()


def ids(messages):
    return [m["id"] for m in messages]


def scene(world):
    """학생 둘(A, B)과 교수가 쓴 회차. A의 글 하나는 공개, 하나는 공개 전, B의 글 하나는 숨김."""
    prof, cid, sid, (a, b) = live_class(world, students=2)
    a_public = post(a, cid, sid, "A 공개", key="a1").json()["message"]
    b_hidden = post(b, cid, sid, "B 숨김", key="b1").json()["message"]
    p_msg = post(prof, cid, sid, "교수 글", key="p1").json()["message"]
    world.clock.advance(seconds=5)  # A·B의 첫 글은 공개 시각이 지났다
    moderate(world, cid, sid, b_hidden["id"])
    a_pending = post(a, cid, sid, "A 대기", key="a2").json()["message"]
    return prof, cid, sid, a, b, a_public, b_hidden, p_msg, a_pending


# --- 학생 ---------------------------------------------------------------------------------


def test_student_sees_public_messages_and_their_own_pending_one(world):
    _, cid, sid, a, _b, a_public, _b_hidden, p_msg, a_pending = scene(world)
    chat = live_chat(a, cid, sid)
    assert chat["mode"] == "free"
    assert "read_only" not in chat
    assert chat["on_projector"] is False
    assert chat["messages"] == [
        {  # 공개된 내 글: mine, 공개 시각은 없다
            "id": a_public["id"],
            "seq": a_public["seq"],
            "author": "student",
            "nickname": a_public["nickname"],
            "body": "A 공개",
            "at": a_public["at"],
            "mine": True,
        },
        {"id": p_msg["id"], "seq": p_msg["seq"], "author": "professor", "body": "교수 글", "at": p_msg["at"]},
        {  # 아직 공개 전인 내 글: 공개 시각이 있다("곧 모두에게 보입니다")
            "id": a_pending["id"],
            "seq": a_pending["seq"],
            "author": "student",
            "nickname": a_pending["nickname"],
            "body": "A 대기",
            "at": a_pending["at"],
            "mine": True,
            "pending_until": a_pending["pending_until"],
        },
    ]
    assert chat["server_now"] == world.clock.now().isoformat()


def test_other_students_do_not_see_pending_or_hidden_messages(world):
    _, cid, sid, _a, b, a_public, b_hidden, p_msg, _a_pending = scene(world)
    chat = live_chat(b, cid, sid)
    # A의 대기 글은 없다. B 자신의 숨긴 글은 내용 없는 항목이다(AC17)
    assert chat["messages"] == [
        {
            "id": a_public["id"],
            "seq": a_public["seq"],
            "author": "student",
            "nickname": a_public["nickname"],
            "body": "A 공개",
            "at": a_public["at"],
        },
        {"id": b_hidden["id"], "seq": b_hidden["seq"], "hidden": True, "mine": True},
        {"id": p_msg["id"], "seq": p_msg["seq"], "author": "professor", "body": "교수 글", "at": p_msg["at"]},
    ]


def test_messages_are_in_the_order_they_were_written(world):
    # 공개 시각이 아니라 쓴 순서(번호 순). 복원된 글도 원래 자리(AC18)
    _, cid, sid, a, _b, a_public, b_hidden, p_msg, a_pending = scene(world)
    moderate(world, cid, sid, b_hidden["id"], "restore")
    world.clock.advance(seconds=5)
    assert ids(live_chat(a, cid, sid)["messages"]) == [a_public["id"], b_hidden["id"], p_msg["id"], a_pending["id"]]


def test_a_message_appears_for_others_exactly_at_its_public_time(world):
    _, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=4.9)
    assert mid not in ids(live_chat(b, cid, sid)["messages"])
    world.clock.advance(seconds=0.1)
    assert mid in ids(live_chat(b, cid, sid)["messages"])


def test_student_live_has_no_identity_of_others(world):
    _, cid, sid, a, *_ = scene(world)
    text = json.dumps(live_chat(a, cid, sid), ensure_ascii=False)
    assert not FORBIDDEN.search(text)


# --- 프로젝터 ------------------------------------------------------------------------------


def test_projector_sees_only_public_unhidden_messages(world):
    prof, cid, sid, _a, _b, a_public, _b_hidden, p_msg, _a_pending = scene(world)
    chat = live_chat(prof, cid, sid, view="projector")
    assert ids(chat["messages"]) == [a_public["id"], p_msg["id"]]
    assert "mine" not in chat["messages"][0]
    assert "pending_until" not in chat["messages"][0]
    assert not FORBIDDEN.search(json.dumps(chat, ensure_ascii=False))


# --- 교수 ---------------------------------------------------------------------------------


def test_professor_sees_everything_with_pending_and_hidden_marks(world):
    prof, cid, sid, _a, _b, a_public, b_hidden, p_msg, a_pending = scene(world)
    chat = live_chat(prof, cid, sid)
    by_id = {m["id"]: m for m in chat["messages"]}
    assert ids(chat["messages"]) == [a_public["id"], b_hidden["id"], p_msg["id"], a_pending["id"]]
    assert by_id[b_hidden["id"]] == {  # 숨긴 글: 원문과 숨김 표시
        "id": b_hidden["id"],
        "seq": b_hidden["seq"],
        "author": "student",
        "nickname": b_hidden["nickname"],
        "body": "B 숨김",
        "at": b_hidden["at"],
        "pending_until": b_hidden["pending_until"],
        "hidden": True,
    }
    assert by_id[a_pending["id"]]["pending_until"] == a_pending["pending_until"]
    assert by_id[a_pending["id"]]["hidden"] is False
    assert by_id[p_msg["id"]] == {"id": p_msg["id"], "seq": p_msg["seq"], "author": "professor", "body": "교수 글", "at": p_msg["at"]}
    assert "mine" not in by_id[a_public["id"]]
    assert not FORBIDDEN.search(json.dumps(chat, ensure_ascii=False))


def test_live_reports_the_session_chat_mode(world):
    prof, cid, sid, (a,) = live_class(world)
    db = world.db()
    db.execute("UPDATE class_sessions SET chat_mode = 'read_only', chat_on_projector = 1 WHERE id = ?", (sid,))
    db.commit()
    for client, view in ((a, None), (prof, None), (prof, "projector")):
        chat = live_chat(client, cid, sid, view)
        assert (chat["mode"], chat["on_projector"]) == ("read_only", True)


def test_unknown_view_is_the_callers_own_view(world):
    # 교수가 아닌 사람이 view를 붙여도 자기 보기다(학생이 교수 보기를 얻을 수 없다)
    _, cid, sid, _a, b, _a_public, _b_hidden, _p_msg, _a_pending = scene(world)
    assert live_chat(b, cid, sid, view="professor") == live_chat(b, cid, sid)
    assert live_chat(b, cid, sid, view="projector") == live_chat(b, cid, sid)


def test_hidden_state_is_read_in_one_query(world, monkeypatch):
    # 글마다 숨김을 따로 읽지 않는다(4,000개 측정, plan 위험 2)
    prof, cid, sid, (_a,) = live_class(world)
    for n in range(30):
        post(prof, cid, sid, f"글 {n}", key=f"p{n}")
    statements: list[str] = []
    from app import db as db_module

    real_connect = db_module.connect

    def tracing(*args, **kwargs):
        conn = real_connect(*args, **kwargs)
        conn.set_trace_callback(statements.append)
        return conn

    monkeypatch.setattr(db_module, "connect", tracing)
    world.app.state.db_pool.close()  # 쉬는 연결을 비워 다음 요청이 추적하는 연결을 새로 열게 한다(#518)
    live_chat(prof, cid, sid)
    assert sum("chat_moderation" in s for s in statements) == 1


# --- 끝난 회차 다시 보기 ----------------------------------------------------------------------


def test_ended_session_chat_has_public_unhidden_messages_only(world):
    prof, cid, sid, a, b, a_public, _b_hidden, p_msg, a_pending = scene(world)
    act(prof, cid, sid, "end")
    world.clock.advance(seconds=10)  # A의 마지막 글도 공개 시각이 지났다
    result = ended_chat(b, cid, sid)
    assert ids(result["messages"]) == [a_public["id"], p_msg["id"], a_pending["id"]]  # 숨긴 글은 없다(AC8)
    mine = ended_chat(a, cid, sid)["messages"]
    assert [m.get("mine", False) for m in mine] == [True, False, True]
    assert not FORBIDDEN.search(json.dumps(result, ensure_ascii=False))


def test_scheduled_session_has_no_chat(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    assert ended_chat(prof, cid, sid) == {"messages": []}


def test_ended_session_chat_follows_class_view_rules(world):
    prof, cid, sid, a, *_ = scene(world)
    act(prof, cid, sid, "end")
    assert world.client().get(f"/api/class/{cid}/sessions/{sid}/chat").status_code == 401
    assert world.client("lee").get(f"/api/class/{cid}/sessions/{sid}/chat").status_code == 403
    _, other = make_classroom(world, name="다른 강좌")
    other_sid = make_session(prof, other)
    assert a.get(f"/api/class/{cid}/sessions/{other_sid}/chat").status_code == 404


def test_reconnecting_student_recovers_messages_published_meanwhile(world):
    # C12: 끊긴 동안 공개된 글·숨김·복원이 다시 받은 live에 모두 있다(놓친 글 0)
    prof, cid, sid, (a, b) = live_class(world, students=2)
    before = ids(live_chat(b, cid, sid)["messages"])
    m1 = post(a, cid, sid, "하나", key="1").json()["message"]["id"]
    world.clock.advance(seconds=3)
    m2 = post(a, cid, sid, "둘", key="2").json()["message"]["id"]
    p = post(prof, cid, sid, "교수", key="p").json()["message"]["id"]
    moderate(world, cid, sid, m2)
    world.clock.advance(seconds=6)
    after = live_chat(b, cid, sid)
    assert before == []
    assert ids(after["messages"]) == [m1, p]  # 숨긴 둘째 글은 없다
    moderate(world, cid, sid, m2, "restore")
    assert ids(live_chat(b, cid, sid)["messages"]) == [m1, m2, p]  # 복원은 원래 자리


def test_read_only_and_projector_flags_are_not_mixed_up(world):
    prof, cid, sid, (a,) = live_class(world)
    db = world.db()
    for read_only, on_projector in ((1, 0), (0, 1)):
        db.execute(
            "UPDATE class_sessions SET chat_mode = ?, chat_on_projector = ? WHERE id = ?",
            ("read_only" if read_only else "free", on_projector, sid),
        )
        db.commit()
        for client, view in ((a, None), (prof, None), (prof, "projector")):
            chat = live_chat(client, cid, sid, view)
            assert (chat["mode"], chat["on_projector"]) == ("read_only" if read_only else "free", bool(on_projector))


def test_replay_right_after_the_end_leaves_out_messages_still_waiting(world):
    # 끝나기 직전에 쓴 글은 공개 시각 전까지 다시 보기에도 없다(5초 범퍼는 다시 보기에서도 지켜진다)
    prof, cid, sid, (a, b) = live_class(world, students=2)
    waiting = post(a, cid, sid, "막 쓴 글", key="w").json()["message"]["id"]
    act(prof, cid, sid, "end")
    for client in (a, b):
        assert waiting not in ids(ended_chat(client, cid, sid)["messages"])
    world.clock.advance(seconds=5)
    for client in (a, b):
        assert waiting in ids(ended_chat(client, cid, sid)["messages"])


def test_chat_is_in_live_for_an_ended_session_too(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    act(prof, cid, sid, "end")
    world.clock.advance(seconds=5)
    assert ids(live_chat(b, cid, sid)["messages"]) == [mid]


def test_replay_leaves_out_the_students_own_hidden_and_pending_messages(world):
    prof, cid, sid, (a,) = live_class(world)
    hidden_one = post(a, cid, sid, "숨김", key="h").json()["message"]["id"]
    moderate(world, cid, sid, hidden_one)
    world.clock.advance(seconds=3)
    waiting = post(a, cid, sid, "대기", key="w").json()["message"]["id"]
    act(prof, cid, sid, "end")
    world.clock.advance(seconds=2)
    shown = ids(ended_chat(a, cid, sid)["messages"])
    assert hidden_one not in shown
    assert waiting not in shown  # 아직 공개 시각 전


def test_replay_on_a_live_session_follows_the_same_rule(world):
    _, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    assert ended_chat(b, cid, sid) == {"messages": []}
    world.clock.advance(seconds=5)
    assert ids(ended_chat(b, cid, sid)["messages"]) == [mid]


def test_hidden_state_uses_the_shared_rule(world, monkeypatch):
    # 숨김 상태는 chat_core.is_hidden 규칙 하나로 정한다(모르는 기록이면 오류, 몰래 보이게 하지 않는다)
    from app import chat_messages

    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    moderate(world, cid, sid, mid)
    seen: list[list[str]] = []
    real = chat_messages.is_hidden

    def spy(actions):
        seen.append(list(actions))
        return real(seen[-1])

    monkeypatch.setattr(chat_messages, "is_hidden", spy)
    live_chat(prof, cid, sid)
    assert ["hide"] in seen
