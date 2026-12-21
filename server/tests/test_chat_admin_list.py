"""004 T010: 관리 페이지의 회차 글 목록 서버. AC24의 서버 쪽, AC30, C7, C8.

- `GET /api/classrooms/{id}/sessions/{s}/chat/messages`: 그 회차의 학생 글만(교수 글 없음), 쓴 순서.
  글마다 번호·닉네임·시각·내용·숨김 여부. 작성자 확인(T011)에서 글 하나를 고르는 목록이다.
- 끝난 회차와 보관된 강좌도 된다(`chat.manage`). 학번·이름·이메일·멤버십 번호는 싣지 않는다(C7).
"""

from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_chat_moderation import moderate
from test_chat_post import live_class, post

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def admin_list(client, cid, sid):
    return client.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages")


def test_lists_student_messages_with_the_hidden_mark(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    first = post(a, cid, sid, body="첫 질문", key="a1").json()["message"]
    post(prof, cid, sid, body="교수 공지", key="p1")
    second = post(b, cid, sid, body="둘째 질문", key="b1").json()["message"]
    world.clock.advance(seconds=5)
    moderate(prof, cid, sid, second["id"])
    res = admin_list(prof, cid, sid)
    assert res.status_code == 200, res.text
    assert res.json() == {
        "messages": [
            {"id": first["id"], "seq": first["seq"], "nickname": first["nickname"], "at": first["at"], "body": "첫 질문", "hidden": False},
            {"id": second["id"], "seq": second["seq"], "nickname": second["nickname"], "at": second["at"], "body": "둘째 질문", "hidden": True},
        ]
    }


def test_restored_message_is_not_marked_hidden(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    moderate(prof, cid, sid, mid)
    moderate(prof, cid, sid, mid, "restore")
    assert [m["hidden"] for m in admin_list(prof, cid, sid).json()["messages"]] == [False]


def test_waiting_message_is_listed_too(world):
    # 교수는 수업 화면에서도 대기 중인 글을 본다(AC13). 관리 목록도 같다
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    assert [m["id"] for m in admin_list(prof, cid, sid).json()["messages"]] == [mid]


def test_no_personal_details_are_sent(world):
    # C7: 닉네임만. 학번·이름·이메일·멤버십 번호는 없다(작성자 확인은 T011에서 따로, 기록을 남기고)
    prof, cid = make_classroom(world)
    student = entered_student(world, prof, cid, "secret@x.kr", no="20261234", name="홍길동")
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    post(student, cid, sid)
    res = admin_list(prof, cid, sid)
    [item] = res.json()["messages"]
    assert set(item) == {"id", "seq", "nickname", "at", "body", "hidden"}
    for secret in ("secret@x.kr", "20261234", "홍길동"):
        assert secret not in res.text


def test_ended_session_and_archived_classroom_still_list(world):
    prof, cid, sid, (a,) = live_class(world)
    mid = post(a, cid, sid).json()["message"]["id"]
    act(prof, cid, sid, "end")
    assert [m["id"] for m in admin_list(prof, cid, sid).json()["messages"]] == [mid]
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    res = admin_list(prof, cid, sid)
    assert res.status_code == 200
    assert [m["id"] for m in res.json()["messages"]] == [mid]


def test_session_without_student_messages_is_empty(world):
    # 화면은 "이 회차에는 학생이 쓴 글이 없습니다."를 보인다(AC24). 예정 회차, 교수 글만 있는 회차
    prof, cid = make_classroom(world)
    scheduled = make_session(prof, cid)
    assert admin_list(prof, cid, scheduled).json() == {"messages": []}
    prof2, cid2, sid2, _ = live_class(world)
    post(prof2, cid2, sid2, key="p")
    assert admin_list(prof2, cid2, sid2).json() == {"messages": []}


def test_messages_of_other_sessions_are_not_mixed_in(world):
    prof, cid, sid, (a,) = live_class(world)
    post(a, cid, sid)
    act(prof, cid, sid, "end")
    sid2 = make_session(prof, cid, title="2회차")
    act(prof, cid, sid2, "start")
    world.clock.advance(seconds=3)  # 같은 학생의 3초 제한
    mid2 = post(a, cid, sid2, key="k2").json()["message"]["id"]
    assert [m["id"] for m in admin_list(prof, cid, sid2).json()["messages"]] == [mid2]


def test_session_of_another_classroom_is_not_found(world):
    prof, cid, _, _ = live_class(world)
    _prof2, other, other_sid, (s,) = live_class(world)
    post(s, other, other_sid)
    assert admin_list(prof, cid, other_sid).status_code == 404


def test_others_are_refused(world):
    # AC30. 학생은 자기 강좌라도 관리 목록을 볼 수 없다
    _prof, cid, sid, (a,) = live_class(world)
    post(a, cid, sid)
    for client in (world.client("lee"), a):
        res = admin_list(client, cid, sid)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert admin_list(world.client(), cid, sid).status_code == 401


def test_message_of_a_removed_student_stays_listed(world):
    # 명단에서 빠진 학생의 글도 남는다. 작성자 확인(T011)이 그 글을 골라 "명단에서 빠진 학생"을 알린다(AC26)
    prof, cid, sid, (a,) = live_class(world)
    msg = post(a, cid, sid).json()["message"]
    ids = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['s1@x.kr']}", headers=ORIGIN).status_code == 200
    [item] = admin_list(prof, cid, sid).json()["messages"]
    assert (item["id"], item["nickname"]) == (msg["id"], msg["nickname"])


def test_others_are_refused_in_an_archived_classroom_too(world):
    prof, cid, sid, (a,) = live_class(world)
    post(a, cid, sid)
    act(prof, cid, sid, "end")
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    for client in (world.client("lee"), a):
        assert admin_list(client, cid, sid).status_code == 403
