"""004 T005: 글 보내기 서버(학생·교수). AC2·AC3·AC4·AC10·AC14의 서버 쪽, AC6, AC31.

- 학생 글: 저장하면서 공개 시각(보낸 시각 + 5초)을 함께 저장하고, 그 순간에는 교수 화면에만 알린다(`chat.created`).
  다른 학생·프로젝터에는 공개 작업(T006)이 5초 뒤 보낸다.
- 교수 글: 공개 시각이 보낸 시각이고 모두에게 바로 알린다(`chat.message`).
- 저장이 발행보다 먼저다(C13).
"""

import unicodedata
from datetime import timedelta

import pytest
from attendance_world import (
    act,
    enroll,
    entered_student,
    invite_token,
    make_classroom,
    make_session,
)
from conftest import ORIGIN

from app import chat as chat_module
from app.db import connect
from app.realtime import PROFESSOR_ONLY, class_room

BODY_ERROR = "글은 1~200자로 써 주세요."
SLOW_DOWN = "잠시 뒤에 보내 주세요."
READ_ONLY = "교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다."
NOT_LIVE = "진행 중인 수업에서만 쓸 수 있습니다."
BAD_KEY = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."
NOT_MEMBER = "이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


class Recorder:
    """발행을 받아 두고, 받는 순간 그 글이 DB에 있었는지도 적는다(저장 뒤 발행, C13)."""

    def __init__(self, database_path):
        self.database_path = database_path
        self.published = []

    def publish(self, room, event):
        message = event.get("message") or {}
        saved = None
        if "id" in message:
            with connect(self.database_path) as db:
                saved = db.execute("SELECT 1 FROM chat_messages WHERE id = ?", (message["id"],)).fetchone() is not None
        self.published.append((room, event, saved))

    def subscribe(self, room):  # pragma: no cover
        raise NotImplementedError


def recorder(world):
    rec = Recorder(world.settings.database_path)
    world.app.state.bus = rec
    return rec


def live_class(world, students=1):
    """진행 중인 수업과 입장한 학생들."""
    prof, cid = make_classroom(world)
    people = [entered_student(world, prof, cid, f"s{n}@x.kr", name=f"학생{n}") for n in range(1, students + 1)]
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    return prof, cid, sid, people


def post(client, cid, sid, body="질문 있어요", key="k1", headers=ORIGIN):
    return client.post(f"/api/class/{cid}/sessions/{sid}/chat", json={"body": body, "client_key": key}, headers=headers)


def rows(world, sid):
    db = world.db()
    return [
        dict(r)
        for r in db.execute(
            "SELECT id, author_kind, membership_id, github_id, body, client_key, created_at, visible_at "
            "FROM chat_messages WHERE session_id = ? ORDER BY id",
            (sid,),
        )
    ]


def nickname_of(world, membership_id):
    return world.db().execute("SELECT nickname FROM memberships WHERE id = ?", (membership_id,)).fetchone()[0]


# --- 학생 글 ------------------------------------------------------------------------------


def test_student_message_is_saved_with_a_five_second_bumper(world):
    _, cid, sid, (s1,) = live_class(world)
    now = world.clock.now()
    res = post(s1, cid, sid, "  질문 있어요  ")
    assert res.status_code == 201, res.text
    [row] = rows(world, sid)
    assert row["author_kind"] == "student"
    assert row["body"] == "질문 있어요"  # 정리한 글을 저장한다(T001 노트)
    assert row["created_at"] == now.isoformat()
    assert row["visible_at"] == (now + timedelta(seconds=5)).isoformat()
    assert res.json() == {
        "message": {
            "id": row["id"],
            "seq": res.json()["message"]["seq"],
            "author": "student",
            "nickname": nickname_of(world, row["membership_id"]),
            "body": "질문 있어요",
            "at": now.isoformat(),
            "mine": True,
            "pending_until": (now + timedelta(seconds=5)).isoformat(),
        }
    }


def test_student_message_is_announced_only_to_the_professor_at_first(world):
    _, cid, sid, (s1,) = live_class(world)
    rec = recorder(world)
    res = post(s1, cid, sid)
    message = res.json()["message"]
    [(room, event, saved)] = rec.published
    assert room == class_room(cid)
    assert event["type"] == "chat.created"
    assert event["to"] == PROFESSOR_ONLY  # 다른 학생과 프로젝터에는 5초 뒤(T006)
    assert event["session_id"] == sid
    assert event["message"] == {
        "id": message["id"],
        "seq": message["seq"],
        "author": "student",
        "nickname": message["nickname"],
        "body": "질문 있어요",
        "at": message["at"],
        "pending_until": message["pending_until"],
    }
    assert saved is True  # 저장한 뒤에 알렸다(C13)


def test_message_text_is_cleaned_as_nfc(world):
    _, cid, sid, (s1,) = live_class(world)
    post(s1, cid, sid, unicodedata.normalize("NFD", "안녕하세요"))
    assert rows(world, sid)[0]["body"] == "안녕하세요"


@pytest.mark.parametrize("bad", ["", "   ", "가" * 201, None, 3])
def test_bad_length_is_refused_and_nothing_is_saved(world, bad):
    _, cid, sid, (s1,) = live_class(world)
    rec = recorder(world)
    res = post(s1, cid, sid, bad)
    assert (res.status_code, res.json()["detail"]) == (422, BODY_ERROR)
    assert rows(world, sid) == []
    assert rec.published == []


def test_lone_surrogate_from_raw_json_is_refused_not_a_server_error(world):
    # JSON의 "\ud800"은 짝 없는 서로게이트가 된다. 저장하다 500이 나지 않고 형식 오류다(T003)
    _, cid, sid, (s1,) = live_class(world)
    res = s1.post(
        f"/api/class/{cid}/sessions/{sid}/chat",
        content=b'{"body": "\\ud800\\uac00", "client_key": "k1"}',
        headers={**ORIGIN, "Content-Type": "application/json"},
    )
    assert (res.status_code, res.json()["detail"]) == (422, BODY_ERROR)
    assert rows(world, sid) == []


@pytest.mark.parametrize("key", ["", "k" * 65, None, 3, "\x00ab", "a\x00"])
def test_bad_client_key_is_refused(world, key):
    _, cid, sid, (s1,) = live_class(world)
    res = post(s1, cid, sid, key=key)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_KEY)
    assert rows(world, sid) == []


def test_lone_surrogate_client_key_from_raw_json_is_refused_not_a_server_error(world):
    # SQLite에 저장할 수 없는 키는 저장하다 500이 나지 않고 BAD_KEY다
    _, cid, sid, (s1,) = live_class(world)
    res = s1.post(
        f"/api/class/{cid}/sessions/{sid}/chat",
        content=b'{"body": "hi", "client_key": "k\\udc00"}',
        headers={**ORIGIN, "Content-Type": "application/json"},
    )
    assert (res.status_code, res.json()["detail"]) == (422, BAD_KEY)
    assert rows(world, sid) == []


def test_client_key_up_to_64_chars_is_accepted(world):
    _, cid, sid, (s1,) = live_class(world)
    assert post(s1, cid, sid, key="k" * 64).status_code == 201
    assert rows(world, sid)[0]["client_key"] == "k" * 64


# --- 속도 제한과 다시 누름 -------------------------------------------------------------------


def test_same_student_can_send_once_every_three_seconds(world):
    _, cid, sid, (s1, s2) = live_class(world, students=2)
    assert post(s1, cid, sid, key="a").status_code == 201
    world.clock.advance(seconds=1)
    res = post(s1, cid, sid, "다시", key="b")
    assert res.status_code == 429
    assert res.json() == {"detail": SLOW_DOWN, "retry_after": 2}
    assert res.headers["Retry-After"] == "2"
    assert post(s2, cid, sid, key="a").status_code == 201  # 다른 학생은 따로 센다
    world.clock.advance(seconds=2)
    assert post(s1, cid, sid, "다시", key="b").status_code == 201
    assert len(rows(world, sid)) == 3


def test_pressing_again_returns_the_first_message_and_saves_once(world):
    # 오류 표: 다시 누른 글은 두 번 기록되지 않는다. 3초 안이어도 같은 누름이면 429가 아니다
    _, cid, sid, (s1,) = live_class(world)
    first = post(s1, cid, sid, "질문", key="same")
    world.clock.advance(seconds=1)
    again = post(s1, cid, sid, "질문", key="same")
    assert again.status_code == 201
    assert again.json() == first.json()
    assert len(rows(world, sid)) == 1


def test_pressing_again_is_not_announced_twice(world):
    _, cid, sid, (s1,) = live_class(world)
    rec = recorder(world)
    post(s1, cid, sid, key="same")
    post(s1, cid, sid, key="same")
    assert [e["type"] for _, e, _ in rec.published] == ["chat.created"]


def test_refused_sends_do_not_use_up_the_three_seconds(world):
    # 길이·읽기 전용으로 거절된 시도는 3초를 쓰지 않는다(T003 노트: 제한은 저장 바로 앞)
    _, cid, sid, (s1,) = live_class(world)
    assert post(s1, cid, sid, "", key="a").status_code == 422
    assert post(s1, cid, sid, "글", key="b").status_code == 201
    world.clock.advance(seconds=3)
    db = world.db()
    db.execute("UPDATE class_sessions SET chat_mode = 'read_only' WHERE id = ?", (sid,))
    db.commit()
    assert post(s1, cid, sid, "글", key="c").status_code == 409
    db.execute("UPDATE class_sessions SET chat_mode = 'free' WHERE id = ?", (sid,))
    db.commit()
    assert post(s1, cid, sid, "글", key="d").status_code == 201


def test_failed_save_gives_the_three_seconds_back(world, monkeypatch):
    _, cid, sid, (s1,) = live_class(world)
    real = chat_module.insert_message

    def boom(*_a, **_k):
        raise RuntimeError("디스크 오류")

    monkeypatch.setattr(chat_module, "insert_message", boom)
    from fastapi.testclient import TestClient

    safe = TestClient(world.app, base_url="http://localhost:8000", raise_server_exceptions=False)
    for cookie in s1.cookies.jar:
        safe.cookies.set(cookie.name, cookie.value, domain=cookie.domain, path=cookie.path)
    assert post(safe, cid, sid, key="a").status_code == 500
    monkeypatch.setattr(chat_module, "insert_message", real)
    assert post(s1, cid, sid, key="b").status_code == 201  # 저장하지 못한 보내기는 세지 않는다


# --- 교수 글 ------------------------------------------------------------------------------


def test_professor_message_is_public_at_once_and_has_no_rate_limit(world):
    prof, cid, sid, _ = live_class(world)
    rec = recorder(world)
    now = world.clock.now()
    res = post(prof, cid, sid, "좋은 질문입니다", key="p1")
    assert res.status_code == 201, res.text
    [row] = rows(world, sid)
    assert (row["author_kind"], row["github_id"], row["membership_id"]) == ("professor", 101, None)
    assert row["visible_at"] == row["created_at"] == now.isoformat()
    assert res.json() == {
        "message": {
            "id": row["id"],
            "seq": res.json()["message"]["seq"],
            "author": "professor",
            "body": "좋은 질문입니다",
            "at": now.isoformat(),
        }
    }
    [(room, event, saved)] = rec.published
    assert (room, event["type"], "to" in event, saved) == (class_room(cid), "chat.message", False, True)
    assert event["message"] == res.json()["message"]
    assert post(prof, cid, sid, "하나 더", key="p2").status_code == 201  # 속도 제한이 없다
    assert len(rows(world, sid)) == 2


def test_professor_can_write_in_read_only_mode_but_students_cannot(world):
    # AC9, AC10
    prof, cid, sid, (s1,) = live_class(world)
    db = world.db()
    db.execute("UPDATE class_sessions SET chat_mode = 'read_only' WHERE id = ?", (sid,))
    db.commit()
    res = post(s1, cid, sid)
    assert (res.status_code, res.json()["detail"]) == (409, READ_ONLY)
    assert post(prof, cid, sid, key="p").status_code == 201
    assert [r["author_kind"] for r in rows(world, sid)] == ["professor"]


@pytest.mark.parametrize("state", ["scheduled", "ended"])
def test_only_a_live_session_takes_messages(world, state):
    prof, cid = make_classroom(world)
    s1 = entered_student(world, prof, cid, "s1@x.kr")
    sid = make_session(prof, cid)
    if state == "ended":
        act(prof, cid, sid, "start")
        act(prof, cid, sid, "end")
    for client in (s1, prof):
        res = post(client, cid, sid)
        assert (res.status_code, res.json()["detail"]) == (409, NOT_LIVE)
    assert rows(world, sid) == []


# --- 권한 ---------------------------------------------------------------------------------


def test_removed_or_signed_out_students_cannot_write(world):
    # AC31: 명단에서 빠졌거나 로그인이 끊긴 학생(001)은 쓸 수 없다
    prof, cid, sid, (s1, s2) = live_class(world, students=2)
    ids = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['s1@x.kr']}", headers=ORIGIN).status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/roster/{ids['s2@x.kr']}/revoke-login", headers=ORIGIN).status_code == 200
    for s in (s1, s2):
        res = post(s, cid, sid)
        assert (res.status_code, res.json()["detail"]) == (403, NOT_MEMBER)
    assert rows(world, sid) == []


def test_strangers_are_refused(world):
    prof, cid, sid, _ = live_class(world)
    _, other = make_classroom(world, name="다른 강좌")
    outsider = entered_student(world, prof, other, "x@x.kr")
    res = post(outsider, cid, sid)
    assert (res.status_code, res.json()["detail"]) == (403, NOT_MEMBER)
    res = post(world.client("lee"), cid, sid)
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert post(world.client(), cid, sid).status_code == 401
    enroll(prof, cid, "half@x.kr", no="half")
    half = world.client()
    half.post(f"/api/join/{invite_token(prof, cid)}/email", json={"email": "half@x.kr"}, headers=ORIGIN)
    assert post(half, cid, sid).status_code == 401
    assert rows(world, sid) == []


def test_session_of_another_classroom_is_not_found(world):
    _, cid, _, (s1,) = live_class(world)
    prof2, other = make_classroom(world, owner="lee", name="남의 강좌")
    other_sid = make_session(prof2, other)
    act(prof2, other, other_sid, "start")
    assert post(s1, cid, other_sid).status_code == 404


def test_request_from_another_site_is_refused(world):
    _, cid, sid, (s1,) = live_class(world)
    assert post(s1, cid, sid, headers={"Origin": "https://evil.example"}).status_code == 403
    assert rows(world, sid) == []


def test_messages_cannot_be_edited_or_deleted(world):
    # AC6: 글을 고치거나 지우는 경로가 없다
    import re

    from app.authz import registered_routes

    message_path = re.compile(r"/chat(/|$)")  # 글과 글 하나(…/chat/{번호}…). 설정(chat-settings)은 글이 아니다
    chat_paths = {(method, path) for method, path in registered_routes(world.app) if message_path.search(path)}
    assert not [p for p in chat_paths if p[0] in {"PUT", "PATCH", "DELETE"}]
    # 글을 바꾸는 POST(…/edit 등)도 없다. 허용: 글쓰기, 숨김·복원(T008), 승인(007 T008, 공개 순서 행만 더한다)
    allowed_posts = {
        "/api/class/{classroom_id}/sessions/{session_id}/chat",
        "/api/classrooms/{classroom_id}/sessions/{session_id}/chat/{message_id}/hide",
        "/api/classrooms/{classroom_id}/sessions/{session_id}/chat/{message_id}/restore",
        "/api/classrooms/{classroom_id}/sessions/{session_id}/chat/{message_id}/approve",
    }
    assert {p for m, p in chat_paths if m == "POST"} <= allowed_posts
    assert ("POST", "/api/class/{classroom_id}/sessions/{session_id}/chat") in chat_paths


# --- 검증에서 더한 경우 ---------------------------------------------------------------------


@pytest.mark.parametrize("change", ["end", "read_only"])
def test_pressing_again_after_the_class_ends_or_goes_read_only_returns_the_first_message(world, change):
    # 같은 누름의 재전송은 그사이 무엇이 바뀌었든 처음 글을 돌려준다(오류 표, 003 check_in과 같음)
    prof, cid, sid, (s1,) = live_class(world)
    first = post(s1, cid, sid, key="k")
    if change == "end":
        act(prof, cid, sid, "end")
    else:
        db = world.db()
        db.execute("UPDATE class_sessions SET chat_mode = 'read_only' WHERE id = ?", (sid,))
        db.commit()
    again = post(s1, cid, sid, key="k")
    assert (again.status_code, again.json()) == (201, first.json())
    assert len(rows(world, sid)) == 1


def test_professor_pressing_again_saves_once(world):
    prof, cid, sid, _ = live_class(world)
    first = post(prof, cid, sid, key="p")
    assert post(prof, cid, sid, key="p").json() == first.json()
    assert len(rows(world, sid)) == 1


def test_different_students_may_use_the_same_key(world):
    _, cid, sid, (s1, s2) = live_class(world, students=2)
    assert post(s1, cid, sid, key="same").status_code == 201
    assert post(s2, cid, sid, key="same").status_code == 201
    assert len(rows(world, sid)) == 2


def test_refusals_inside_the_three_seconds_say_what_is_wrong(world):
    # 3초 안이어도 글이 비었으면 422, 읽기 전용이면 409(429가 먼저 나오지 않는다. 제한은 저장 바로 앞)
    _, cid, sid, (s1,) = live_class(world)
    assert post(s1, cid, sid, key="a").status_code == 201
    world.clock.advance(seconds=1)
    assert post(s1, cid, sid, "", key="b").status_code == 422
    db = world.db()
    db.execute("UPDATE class_sessions SET chat_mode = 'read_only' WHERE id = ?", (sid,))
    db.commit()
    assert post(s1, cid, sid, key="c").status_code == 409


def test_filter_refusal_is_shown_and_does_not_use_up_the_three_seconds(world, monkeypatch):
    # 필터 자리(C15, 005): 거절하면 그 이유로 422, 저장하지 않고 3초도 쓰지 않는다
    _, cid, sid, (s1,) = live_class(world)
    monkeypatch.setattr(chat_module, "screen_message", lambda db, classroom_id, body: "이 글은 보낼 수 없습니다.")
    res = post(s1, cid, sid, key="a")
    assert (res.status_code, res.json()["detail"]) == (422, "이 글은 보낼 수 없습니다.")
    assert rows(world, sid) == []
    monkeypatch.setattr(chat_module, "screen_message", lambda db, classroom_id, body: None)
    assert post(s1, cid, sid, key="b").status_code == 201


def test_student_removed_after_the_permission_check_cannot_write(world, monkeypatch):
    # 권한 판단과 쓰기 사이에 명단에서 빠진 경우: 쓰기 잠금 안에서 다시 본다(003과 같음, AC31)
    from app import identity

    _, cid, sid, (s1,) = live_class(world)
    monkeypatch.setattr(identity, "roster_entry_of", lambda *_a: None)
    res = post(s1, cid, sid)
    assert (res.status_code, res.json()["detail"]) == (403, NOT_MEMBER)
    assert rows(world, sid) == []
