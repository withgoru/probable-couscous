"""004 T008: 숨김·복원 서버. AC15·AC16·AC17·AC18의 서버 쪽, AC30, C6, C13.

- 숨김: 관리 기록을 남기고 모두에게 `chat.hidden{message_id}`(내용 없음). 이미 숨긴 글을 다시 숨기면 기록하지 않는다.
- 복원: 공개 시각이 지난 글이면 모두에게 `chat.message`(공개 모양). 공개 전이면 공개 작업이 그 시각에 처음 보낸다.
  다른 교수 화면이 따라오도록 교수 화면에는 `chat.created`(교수 모양, 숨김 아님)를 보낸다.
- 공개 작업과 겨뤄도: 공개 전에 커밋된 숨김은 나가지 않고, 공개가 먼저면 숨김 알림이 그 뒤에 온다.
"""

import threading
import time

from attendance_world import entered_student, make_classroom
from conftest import ORIGIN
from test_chat_live import ids, live_chat
from test_chat_post import live_class, post, recorder

from app import chat
from app.realtime import PROFESSOR_ONLY, PUBLIC_ONLY, class_room

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
NOT_FOUND = "찾을 수 없는 글입니다."


def moderate(client, cid, sid, mid, action="hide", headers=ORIGIN):
    return client.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{mid}/{action}", headers=headers)


def records(world, mid):
    rows = world.db().execute(
        "SELECT action, actor_ref FROM chat_moderation WHERE message_id = ? ORDER BY id", (mid,)
    ).fetchall()
    return [(r["action"], r["actor_ref"]) for r in rows]


def types(rec):
    return [(e["type"], e.get("to")) for _, e, _ in rec.published]


# --- 숨김 ---------------------------------------------------------------------------------


def test_hiding_a_public_message_records_it_and_tells_everyone(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    msg = post(a, cid, sid).json()["message"]
    world.clock.advance(seconds=5)
    rec = recorder(world)
    res = moderate(prof, cid, sid, msg["id"])
    assert res.status_code == 200, res.text
    assert res.json()["message"]["hidden"] is True
    assert res.json()["message"]["body"] == msg["body"]  # 교수에게는 원문이 남는다(AC15)
    assert records(world, msg["id"]) == [("hide", 101)]
    [(room, event, _)] = rec.published
    assert room == class_room(cid)
    assert event == {"type": "chat.hidden", "session_id": sid, "message_id": msg["id"]}  # 내용 없음, 모두에게
    # 다시 받기: 다른 학생·프로젝터에서 빠지고, 본인에게는 내용 없는 항목(AC16, AC17)
    assert msg["id"] not in ids(live_chat(b, cid, sid)["messages"])
    assert msg["id"] not in ids(live_chat(prof, cid, sid, "projector")["messages"])
    assert {"id": msg["id"], "seq": msg["seq"], "hidden": True, "mine": True} in live_chat(a, cid, sid)["messages"]
    by_id = {m["id"]: m for m in live_chat(prof, cid, sid)["messages"]}
    assert by_id[msg["id"]]["hidden"] is True


def test_hiding_twice_records_once_and_tells_once(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    assert moderate(prof, cid, sid, mid).status_code == 200
    again = moderate(prof, cid, sid, mid)
    assert again.status_code == 200
    assert again.json()["message"]["hidden"] is True
    assert records(world, mid) == [("hide", 101)]
    assert types(rec) == [("chat.hidden", None)]


def test_message_hidden_while_waiting_never_reaches_others(world):
    # AC16: 공개 대기 중에 숨긴 글은 다른 학생과 프로젝터에 한 번도 나타나지 않는다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=2)
    assert moderate(prof, cid, sid, mid).status_code == 200
    rec = recorder(world)
    world.clock.advance(seconds=3)
    assert world.app.state.chat_releaser.release_due() == []
    assert rec.published == []
    assert mid not in ids(live_chat(b, cid, sid)["messages"])


# --- 복원 ---------------------------------------------------------------------------------


def test_restoring_a_public_message_puts_it_back_for_everyone(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    msg = post(a, cid, sid).json()["message"]
    world.clock.advance(seconds=5)
    moderate(prof, cid, sid, msg["id"])
    rec = recorder(world)
    res = moderate(prof, cid, sid, msg["id"], "restore")
    assert res.status_code == 200
    assert res.json()["message"]["hidden"] is False
    assert records(world, msg["id"]) == [("hide", 101), ("restore", 101)]
    # 007: 학생·프로젝터에는 공개 모양(`PUBLIC_ONLY`), 운영 화면에는 같은 번호를 바꾸는 `chat.created`
    [(room, event, _), (_, ops, _)] = rec.published
    assert (room, event["type"], event["to"]) == (class_room(cid), "chat.message", PUBLIC_ONLY)
    assert (ops["type"], ops["to"], ops["message"]["id"], ops["message"]["hidden"]) == (
        "chat.created", PROFESSOR_ONLY, msg["id"], False,
    )
    assert event["message"] == {  # 공개 모양(쓴 학생의 화면은 가지고 있던 mine을 지킨다, T007 노트)
        "id": msg["id"],
        "seq": msg["seq"],
        "author": "student",
        "nickname": msg["nickname"],
        "body": msg["body"],
        "at": msg["at"],
    }
    assert msg["id"] in ids(live_chat(b, cid, sid)["messages"])  # 원래 자리(AC18)


def test_restoring_a_waiting_message_lets_it_go_out_at_its_time(world):
    # 대기 중 숨겼다가 복원한 글은 그때 처음 공개된다(AC18). 복원 순간에는 교수 화면에만 알린다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    msg = post(a, cid, sid).json()["message"]
    moderate(prof, cid, sid, msg["id"])
    world.clock.advance(seconds=2)
    rec = recorder(world)
    assert moderate(prof, cid, sid, msg["id"], "restore").status_code == 200
    [(_, event, _)] = rec.published
    assert (event["type"], event["to"]) == ("chat.created", PROFESSOR_ONLY)
    assert event["message"]["hidden"] is False
    assert event["message"]["pending_until"] == msg["pending_until"]
    assert msg["id"] not in ids(live_chat(b, cid, sid)["messages"])
    world.clock.advance(seconds=3)
    assert world.app.state.chat_releaser.release_due() == [msg["id"]]
    assert msg["id"] in ids(live_chat(b, cid, sid)["messages"])


def test_restoring_a_message_that_is_not_hidden_does_nothing(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    res = moderate(prof, cid, sid, mid, "restore")
    assert (res.status_code, res.json()["message"]["hidden"]) == (200, False)
    assert records(world, mid) == []
    assert rec.published == []


# --- 공개 작업과 겨루기 ----------------------------------------------------------------------


def test_release_first_then_hide_tells_screens_in_that_order(world):
    # 공개가 먼저 끝났으면 숨김 알림이 그 뒤에 온다(화면은 받은 순서로 빼낸다)
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    world.clock.advance(seconds=5)
    assert world.app.state.chat_releaser.release_due() == [mid]
    moderate(prof, cid, sid, mid)
    assert [e["type"] for _, e, _ in rec.published] == ["chat.message", "chat.hidden"]


def test_hide_waiting_for_the_lock_is_seen_by_the_release(world, monkeypatch):
    # 실제 숨김 요청이 쓰기 잠금을 잡은 채 멈춘 사이 공개 작업이 돌면, 공개 작업은 잠금을 기다리고 숨김을 본다
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    world.clock.advance(seconds=5)
    locked, go = threading.Event(), threading.Event()
    original = chat.load_message

    def paused(db, message_id):
        locked.set()  # 숨김 요청이 트랜잭션 안(잠금을 잡은 뒤)에 있다
        go.wait(10)
        return original(db, message_id)

    monkeypatch.setattr(chat, "load_message", paused)
    hide = threading.Thread(target=lambda: moderate(prof, cid, sid, mid))
    hide.start()
    assert locked.wait(10)
    done: list = []
    release = threading.Thread(target=lambda: done.append(world.app.state.chat_releaser.release_due()))
    release.start()
    time.sleep(0.2)
    assert done == []  # 공개 작업은 잠금을 기다린다
    go.set()
    hide.join(10)
    release.join(10)
    assert done == [[]]  # 숨김이 먼저 커밋됐으니 나가지 않는다
    assert [e["type"] for _, e, _ in rec.published] == ["chat.hidden"]
    assert records(world, mid) == [("hide", 101)]


def test_hide_and_restore_at_once_tell_screens_in_commit_order(world):
    # 교수 화면 둘(노트북·태블릿)이 거의 같이 누르면, 알림이 커밋 순서대로 나간다(리뷰). 다음 요청은 앞 요청의 알림이 끝난 뒤에 커밋한다
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=5)
    seen: list[tuple[str, int]] = []
    second: list[threading.Thread] = []

    class Probe:
        def publish(self, room, event):
            if event["type"] == "chat.hidden" and not second:
                t = threading.Thread(target=lambda: moderate(prof, cid, sid, mid, "restore"))
                second.append(t)
                t.start()
                time.sleep(0.2)
            seen.append((event["type"], len(records(world, mid))))

    world.app.state.bus = Probe()
    moderate(prof, cid, sid, mid)
    second[0].join(10)
    # 복원은 숨김 알림이 나간 뒤에야 커밋된다. 복원은 학생·프로젝터에 `chat.message`, 운영 화면에 `chat.created`(007)
    assert seen == [("chat.hidden", 1), ("chat.message", 2), ("chat.created", 2)]


def test_restoring_after_the_release_skipped_it_goes_out_at_once(world):
    # 대기 중 숨겨서 공개 작업이 건너뛴 글(대기열에서 빠짐)을 공개 시각 뒤에 복원하면 그 자리에서 모두에게 나간다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    moderate(prof, cid, sid, mid)
    world.clock.advance(seconds=5)
    assert world.app.state.chat_releaser.release_due() == []
    rec = recorder(world)
    moderate(prof, cid, sid, mid, "restore")
    assert types(rec) == [("chat.message", PUBLIC_ONLY), ("chat.created", PROFESSOR_ONLY)]
    world.clock.advance(seconds=5)
    assert world.app.state.chat_releaser.release_due() == []  # 다시 내지 않는다
    assert mid in ids(live_chat(b, cid, sid)["messages"])


# --- 대상과 권한 ---------------------------------------------------------------------------


def test_professor_messages_and_other_classrooms_messages_are_not_found(world):
    prof, cid, sid, (a,) = live_class(world)
    own = post(prof, cid, sid, key="p").json()["message"]["id"]
    for action in ("hide", "restore"):
        res = moderate(prof, cid, sid, own, action)
        assert (res.status_code, res.json()["detail"]) == (404, NOT_FOUND)
    prof2, other = make_classroom(world, owner="lee", name="남의 강좌")
    other_sid = live_class_of(world, prof2, other)
    s2 = entered_student(world, prof2, other, "o@x.kr")
    foreign = post(s2, other, other_sid).json()["message"]["id"]
    assert moderate(prof, cid, sid, foreign).status_code == 404  # 내 강좌 경로로 남의 글
    assert moderate(prof, cid, sid, 99999).status_code == 404
    mid = post(a, cid, sid).json()["message"]["id"]
    assert moderate(prof, cid, other_sid, mid).status_code == 404  # 남의 회차 번호로


def live_class_of(world, prof, cid):
    from attendance_world import act, make_session

    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    return sid


def test_message_of_another_session_in_the_same_classroom_is_not_found(world):
    from attendance_world import act, make_session

    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    act(prof, cid, sid, "end")
    other = make_session(prof, cid, "2회차")
    act(prof, cid, other, "start")
    assert moderate(prof, cid, other, mid).status_code == 404


def test_others_cannot_hide_or_restore(world):
    # AC30: 숨김·복원은 그 강좌의 교수만
    _prof, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    for client in (world.client("lee"), a, b):
        for action in ("hide", "restore"):
            res = moderate(client, cid, sid, mid, action)
            assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert moderate(world.client(), cid, sid, mid).status_code == 401
    assert records(world, mid) == []


def test_archived_classroom_refuses_moderation(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    from attendance_world import act

    act(prof, cid, sid, "end")
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    assert moderate(prof, cid, sid, mid).status_code == 409


def test_hiding_after_the_class_ended_still_works(world):
    # 수업이 끝나도(보관 전) 숨길 수 있다: 다시 보기에서 빠진다(AC8)
    from attendance_world import act

    prof, cid, sid, (a, b) = live_class(world, students=2)
    mid = post(a, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=5)
    act(prof, cid, sid, "end")
    assert moderate(prof, cid, sid, mid).status_code == 200
    replay = b.get(f"/api/class/{cid}/sessions/{sid}/chat").json()["messages"]
    assert mid not in ids(replay)


def test_request_from_another_site_is_refused(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    assert moderate(prof, cid, sid, mid, headers={"Origin": "https://evil.example"}).status_code == 403
    assert records(world, mid) == []


def test_record_is_saved_before_screens_are_told(world):
    # C13: 숨김 기록이 커밋된 뒤에 알린다
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    saved_when_told: list[bool] = []

    class Probe:
        def publish(self, room, event):
            row = world.db().execute("SELECT 1 FROM chat_moderation WHERE message_id = ?", (mid,)).fetchone()
            saved_when_told.append(row is not None)

    world.app.state.bus = Probe()
    moderate(prof, cid, sid, mid)
    assert saved_when_told == [True]
