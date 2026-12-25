"""007 T020: 조교 글쓰기, 수업 상태·회차 목록·`live`의 조교 응답, 지난 회차 차단, 응답 격리, 행위자 기록 전수(AC5, AC17, AC24~AC29, C5~C9).

- 조교 글: `author_kind='assistant'`. 3초 제한·금칙어·공개 대기가 없고 모드와 상관없이 쓴다. 공개 모양은 `author: "assistant"`
  (조교 번호·닉네임 없음)이고 모두에게 바로(`chat.message`) 간다. 숨길 수 없고 작성자 확인 목록에 나오지 않는다.
- 조교 `live`: 진행 중인 회차만(예정·종료 409). 슬라이드 묶음·현재 위치·출석코드가 없다. 채팅은 교수와 같은 운영 보기, 퀴즈는 교수와 같다.
- 지난 회차의 채팅 기록·슬라이드 파일은 구조로 막힌다(`class.view`).
"""

import json

import pytest
from assistant_world import assistant_client, seed_assistant
from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_chat_post import post, recorder
from test_quiz_manage import create, made

from app.realtime import class_room

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
BODY_ERROR = "글은 1~200자로 써 주세요."
NOT_LIVE = "진행 중인 수업에서만 쓸 수 있습니다."
LIVE_ONLY = "진행 중인 수업만 열 수 있습니다."
MESSAGE_NOT_FOUND = "찾을 수 없는 글입니다."


class Room:
    """진행 중인 1회차, 끝난 2회차, 예정인 3회차, 입장한 학생 둘, 활성 조교 둘."""

    def __init__(self, world):
        self.world = world
        self.prof, self.cid = make_classroom(world)
        self.students = [entered_student(world, self.prof, self.cid, f"s{n}@x.kr", name=f"학생{n}") for n in (1, 2)]
        self.student = self.students[0]
        self.ended = make_session(self.prof, self.cid, "지난 회차")
        assert act(self.prof, self.cid, self.ended, "start").status_code == 200
        assert act(self.prof, self.cid, self.ended, "end").status_code == 200
        self.sid = make_session(self.prof, self.cid, "오늘 회차")
        assert act(self.prof, self.cid, self.sid, "start").status_code == 200
        self.scheduled = make_session(self.prof, self.cid, "다음 회차")
        self.aid, token = seed_assistant(world, self.cid, name="조교A")
        self.ta = assistant_client(world, self.cid, token)
        self.aid2, token2 = seed_assistant(world, self.cid, name="조교B")
        self.ta2 = assistant_client(world, self.cid, token2)

    def chat(self, client, body="안녕하세요", key="k1", sid=None):
        return post(client, self.cid, sid or self.sid, body=body, key=key, headers={})

    def base(self, sid=None):
        return f"/api/classrooms/{self.cid}/sessions/{sid or self.sid}"

    def class_url(self, tail="", sid=None):
        """`/api/class/{강좌}/sessions/{회차}{tail}`. 회차를 안 주면 진행 중인 회차."""
        return f"/api/class/{self.cid}/sessions/{sid or self.sid}{tail}"


@pytest.fixture
def room(world):
    r = Room(world)
    r.prof.headers.update(ORIGIN)
    for s in r.students:
        s.headers.update(ORIGIN)
    return r


def db_rows(world, sql, *params):
    with world.db() as db:
        return [dict(r) for r in db.execute(sql, params)]


def flat_keys(value, found=None):
    """응답 안의 모든 키 이름."""
    found = set() if found is None else found
    if isinstance(value, dict):
        for k, v in value.items():
            found.add(k)
            flat_keys(v, found)
    elif isinstance(value, list):
        for v in value:
            flat_keys(v, found)
    return found


# --- 글쓰기 (AC25, AC27, AC17) ----------------------------------------------------------------------------------


def test_an_assistant_post_is_saved_as_the_assistants_and_answered_in_the_public_shape(room):
    res = room.chat(room.ta)
    assert res.status_code == 201, res.text
    message = res.json()["message"]
    assert set(message) == {"id", "seq", "author", "body", "at"}
    assert (message["author"], message["body"]) == ("assistant", "안녕하세요")
    (row,) = db_rows(room.world, "SELECT * FROM chat_messages WHERE id = ?", message["id"])
    assert (row["author_kind"], row["assistant_id"], row["membership_id"], row["github_id"]) == ("assistant", room.aid, None, None)
    assert row["visible_at"] == row["created_at"]  # 공개 대기가 없다
    (listing,) = db_rows(room.world, "SELECT kind, actor_kind, actor_ref FROM chat_listing WHERE message_id = ?", message["id"])
    assert (listing["kind"], listing["actor_kind"], listing["actor_ref"]) == ("post", "assistant", room.aid)
    assert "assistant_id" not in message  # 조교 번호 열이 없다


def test_it_goes_to_everyone_at_once_after_it_is_saved(world):
    rec_room = Room(world)
    rec = recorder(world)
    res = post(rec_room.ta, rec_room.cid, rec_room.sid, body="공지", key="a", headers={})
    assert res.status_code == 201
    (room_name, event, saved) = rec.published[-1]
    assert (room_name, event["type"], saved) == (class_room(rec_room.cid), "chat.message", True)  # 저장된 뒤에, 받는 쪽 제한 없이
    assert "to" not in event and event["session_id"] == rec_room.sid
    assert event["message"]["author"] == "assistant" and "nickname" not in event["message"]
    assert set(event["message"]) == {"id", "seq", "author", "body", "at"}  # 조교 번호 열이 없다


def test_there_is_no_three_second_limit_no_filter_and_no_mode_blocks_it(room):
    assert room.prof.post(f"/api/classrooms/{room.cid}/chat-words", json={"word": "금칙어"}).status_code == 201
    first = room.chat(room.ta, "금칙어가 들어 있어도 됩니다", "a")
    second = room.chat(room.ta, "바로 이어서", "b")
    assert (first.status_code, second.status_code) == (201, 201)
    assert room.chat(room.student, "금칙어", "s").status_code == 422  # 학생은 걸린다
    for mode in ("approval", "read_only", "free"):
        assert room.ta.put(room.base() + "/chat-settings", json={"mode": mode, "on_projector": False}).status_code == 200
        assert room.chat(room.ta, f"{mode}에서 씀", f"m-{mode}").status_code == 201


@pytest.mark.parametrize(("body", "ok"), [("", False), ("   ", False), ("가" * 201, False), ("가" * 200, True), ("가", True)])
def test_the_length_rule_is_the_same_as_everyone_elses(room, body, ok):
    res = room.chat(room.ta, body, "len")
    assert (res.status_code == 201) is ok
    if not ok:
        assert res.json()["detail"] == BODY_ERROR


@pytest.mark.parametrize("which", ["ended", "scheduled"])
def test_only_a_live_session_takes_posts(room, which):
    sid = room.ended if which == "ended" else room.scheduled
    res = room.chat(room.ta, "안 돼요", "x", sid=sid)
    assert (res.status_code, res.json()["detail"]) == (409, NOT_LIVE)
    assert db_rows(room.world, "SELECT id FROM chat_messages WHERE author_kind = 'assistant'") == []


def test_the_same_press_returns_the_first_message_and_each_assistant_has_their_own_keys(room):
    first = room.chat(room.ta, "하나", "dup").json()["message"]
    again = room.chat(room.ta, "하나", "dup")
    assert (again.status_code, again.json()["message"]["id"]) == (201, first["id"])
    other = room.chat(room.ta2, "둘", "dup").json()["message"]  # 다른 조교의 같은 키는 다른 글
    prof = room.chat(room.prof, "교수", "dup").json()["message"]
    assert len({first["id"], other["id"], prof["id"]}) == 3
    assert [r["assistant_id"] for r in db_rows(room.world, "SELECT assistant_id FROM chat_messages WHERE author_kind = 'assistant' ORDER BY id")] == [room.aid, room.aid2]


def test_an_assistant_of_another_classroom_or_a_cookie_without_the_role_cannot_post(world, room):
    other_prof, other = make_classroom(world, owner="lee", name="다른 강좌")
    _aid, token = seed_assistant(world, other)
    foreign = assistant_client(world, other, token)
    res = room.chat(foreign, "남의 강좌")
    assert res.status_code in (401, 403) and db_rows(world, "SELECT id FROM chat_messages") == []
    bare = assistant_client(world, room.cid, "bogus", role=False, base=world.client())
    assert room.chat(bare).status_code in (401, 403)
    assert other_prof


def test_an_archived_classroom_takes_no_assistant_post(world):
    r = Room(world)
    assert act(r.prof, r.cid, r.sid, "end").status_code == 200
    assert r.prof.post(f"/api/classrooms/{r.cid}/archive", headers=ORIGIN).status_code == 200
    # 보관할 때 조교 로그인이 끝나 조교로 알아볼 수 없다
    assert r.chat(r.ta).status_code in (401, 403)


# --- 숨김·작성자 확인에서 제외 (AC5, AC27, C9) --------------------------------------------------------------------


def test_an_assistant_message_cannot_be_hidden_restored_or_approved_and_is_not_on_the_lookup_list(room):
    mid = room.chat(room.ta).json()["message"]["id"]
    before = db_rows(room.world, "SELECT COUNT(*) AS n FROM chat_moderation") + db_rows(room.world, "SELECT COUNT(*) AS n FROM chat_listing")
    for who in (room.prof, room.ta, room.ta2):
        for action in ("hide", "restore", "approve"):
            res = who.post(f"{room.base()}/chat/{mid}/{action}")
            assert (res.status_code, res.json()["detail"]) == (404, MESSAGE_NOT_FOUND), (who, action)
    assert before == db_rows(room.world, "SELECT COUNT(*) AS n FROM chat_moderation") + db_rows(room.world, "SELECT COUNT(*) AS n FROM chat_listing")
    listed = room.prof.get(room.base() + "/chat/messages").json()["messages"]
    assert listed == []  # 작성자 확인 목록에 조교 글이 없다
    lookup = room.prof.post(f"/api/classrooms/{room.cid}/identity-lookups", json={"message_id": mid, "reason": "harassment"})
    assert lookup.status_code == 404
    assert db_rows(room.world, "SELECT id FROM identity_lookups") == []


# --- 보는 화면마다 모양 (AC27) -----------------------------------------------------------------------------------


def test_every_screen_sees_the_assistants_message_as_the_assistant_without_a_number(room):
    mid = room.chat(room.ta, "조교가 씀").json()["message"]["id"]
    room.chat(room.student, "학생이 씀", "s1")
    room.world.clock.advance(seconds=10)
    views = {
        "교수": room.prof.get(room.class_url("/live")).json()["chat"]["messages"],
        "조교": room.ta2.get(room.class_url("/live")).json()["chat"]["messages"],
        "학생": room.students[1].get(room.class_url("/live")).json()["chat"]["messages"],
        "프로젝터": room.prof.get(room.class_url("/live"), params={"role": "projector"}).json()["chat"]["messages"],
    }
    for name, messages in views.items():
        mine = [m for m in messages if m["id"] == mid]
        assert len(mine) == 1, name
        assert (mine[0]["author"], mine[0]["body"]) == ("assistant", "조교가 씀"), name
        assert not {"nickname", "membership_id", "assistant_id", "mine", "hidden", "review"} & set(mine[0]), name
    # 이전 글 더 보기·다시 보기도 같은 모양이다(학생 화면)
    older = room.students[1].get(room.class_url("/chat/older"), params={"before": 10**6}).json()["messages"]
    assert next(m for m in older if m["id"] == mid)["author"] == "assistant"


def test_two_assistants_look_the_same_to_students(room):
    a = room.chat(room.ta, "하나", "a").json()["message"]
    b = room.chat(room.ta2, "둘", "b").json()["message"]
    shown = {m["id"]: m for m in room.students[1].get(room.class_url("/live")).json()["chat"]["messages"]}
    assert shown[a["id"]]["author"] == shown[b["id"]]["author"] == "assistant"
    assert set(shown[a["id"]]) == set(shown[b["id"]])


def test_the_assistant_sees_waiting_and_hidden_student_messages_like_the_professor(room):
    assert room.ta.put(room.base() + "/chat-settings", json={"mode": "approval", "on_projector": True}).status_code == 200
    held = room.chat(room.student, "대기 글", "w").json()["message"]
    shown = room.ta.get(room.class_url("/live")).json()["chat"]
    assert shown["mode"] == "approval" and shown["on_projector"] is True
    (item,) = [m for m in shown["messages"] if m["id"] == held["id"]]
    assert item["review"] == "pending" and item["nickname"]
    assert shown == room.prof.get(room.class_url("/live")).json()["chat"]  # 시계가 멈춰 있어 교수 보기와 같다


# --- 회차 목록 (AC24, AC26) --------------------------------------------------------------------------------------


def test_the_session_list_for_an_assistant_has_live_and_ended_without_decks(room):
    res = room.ta.get(f"/api/class/{room.cid}/sessions")
    assert res.status_code == 200
    body = res.json()
    assert body["live_session_id"] == room.sid
    assert {i["id"]: i["status"] for i in body["items"]} == {room.ended: "ended", room.sid: "live"}  # 예정 회차는 없다
    assert all("deck" not in i for i in body["items"])
    assert set(body["items"][0]) == {"id", "title", "status", "started_at", "ended_at"}
    assert res.headers["cache-control"] == "no-store"


def test_the_professor_and_student_lists_are_unchanged(room):
    prof_items = room.prof.get(f"/api/class/{room.cid}/sessions").json()["items"]
    assert {i["id"] for i in prof_items} == {room.ended, room.sid, room.scheduled} and all("deck" in i for i in prof_items)
    student_items = room.student.get(f"/api/class/{room.cid}/sessions").json()["items"]
    assert all("deck" in i for i in student_items)


# --- live (AC24, AC25, C16) ------------------------------------------------------------------------------------


def test_the_live_state_for_an_assistant_has_no_deck_position_or_attendance_code(room):
    res = room.ta.get(room.class_url("/live"))
    assert res.status_code == 200, res.text
    body = res.json()
    assert set(body) == {"session", "items", "attendance", "chat", "quiz"}
    assert "deck" not in body and "current" not in body
    assert body["session"]["id"] == room.sid and body["session"]["status"] == "live"
    assert not {"code", "deck", "current", "slide"} & flat_keys(body)
    assert res.headers["cache-control"] == "no-store"


@pytest.mark.parametrize("which", ["ended", "scheduled"])
def test_the_assistant_live_is_only_for_the_live_session(room, which):
    sid = room.ended if which == "ended" else room.scheduled
    res = room.ta.get(room.class_url("/live", sid=sid))
    assert (res.status_code, res.json()["detail"]) == (409, LIVE_ONLY)


def test_an_unknown_or_other_classrooms_session_is_404_for_an_assistant(world, room):
    other_prof, other = make_classroom(world, owner="lee", name="다른 강좌")
    foreign = make_session(other_prof, other)
    assert room.ta.get(f"/api/class/{room.cid}/sessions/{foreign}/live").status_code == 404
    assert room.ta.get(f"/api/class/{room.cid}/sessions/99999/live").status_code == 404


def test_the_projector_query_gives_an_assistant_nothing_extra(room):
    plain = room.ta.get(room.class_url("/live")).json()
    projector = room.ta.get(room.class_url("/live"), params={"role": "projector"}).json()
    plain["chat"].pop("server_now"), projector["chat"].pop("server_now")
    plain["attendance"].pop("server_now"), projector["attendance"].pop("server_now")
    assert plain == projector  # 프로젝터 보기는 교수 로그인만 고른다


def test_the_assistant_quiz_state_is_the_professors_with_real_numbers(room):
    quiz = made(create(room.prof, room.cid, room.sid))
    assert room.ta.post(f"{room.base()}/quizzes/{quiz['id']}/open").status_code == 200
    answered = room.student.post(
        f"/api/class/{room.cid}/sessions/{room.sid}/quizzes/{quiz['id']}/answers",
        json={"choice_id": quiz["choices"][1]["id"], "client_key": "q1"},
    )
    assert answered.status_code == 201, answered.text
    mine = room.ta.get(room.class_url("/live")).json()["quiz"]
    theirs = room.prof.get(room.class_url("/live")).json()["quiz"]
    assert mine == theirs and mine["quizzes"][0]["id"] == quiz["id"]
    assert mine["shown"] == {"id": quiz["id"], "result_shown": False}
    assert mine["quizzes"][0]["state"] == "open" and mine["quizzes"][0]["result"] is not None  # 열린 퀴즈의 실제 숫자도 교수와 같이 실린다
    assert any("correct" in c and c["correct"] for c in mine["quizzes"][0]["choices"])  # 정답도 교수와 같다


def test_the_students_live_is_still_hidden_from_numbers(room):
    quiz = made(create(room.prof, room.cid, room.sid))
    room.ta.post(f"{room.base()}/quizzes/{quiz['id']}/open")
    shown = room.student.get(room.class_url("/live")).json()["quiz"]
    assert "quizzes" not in shown and "correct" not in json.dumps(shown)


def test_the_assistant_live_lists_items_with_retracted_ones_like_the_professor(room):
    sent = room.ta.post(room.base() + "/items", json={"body": "자료 하나", "url": None, "client_key": "i1"})
    assert sent.status_code == 201, sent.text
    item_id = sent.json()["item"]["id"] if "item" in sent.json() else sent.json()["id"]
    assert room.ta.post(f"{room.base()}/items/{item_id}/retract").status_code == 200
    items = room.ta.get(room.class_url("/live")).json()["items"]
    assert [i["id"] for i in items] == [item_id] and items[0]["retracted_at"]


# --- 지난 회차 차단 (AC26) -------------------------------------------------------------------------------------


def test_an_assistant_cannot_reach_the_chat_or_slides_of_a_past_session(room):
    from test_deck_serving import FIXTURE, ZIP

    uploaded = room.prof.put(f"{room.base(room.ended)}/deck", params={"filename": "a.zip"}, content=FIXTURE.read_bytes(), headers=ZIP)
    assert uploaded.status_code == 200, uploaded.text  # 끝난 회차에도 묶음이 있어야 슬라이드 파일 차단을 실제로 본다
    deck_id = uploaded.json()["deck"]["id"]
    assert room.prof.get(f"/decks/{deck_id}/index.html").status_code == 200  # 교수는 열 수 있다(대조)
    blocked = [
        ("get", room.class_url("/live", sid=room.ended), 409, LIVE_ONLY),
        ("get", room.class_url("/chat", sid=room.ended), 403, NO_PERMISSION),
        ("get", room.class_url("/chat/older", sid=room.ended) + "?before=999", 403, NO_PERMISSION),
        ("get", f"{room.base(room.ended)}/chat/messages", 403, NO_PERMISSION),
        ("get", room.class_url("/chat"), 403, NO_PERMISSION),  # 진행 중인 회차의 다시 보기 목록도 조교에게는 없다
    ]
    blocked.append(("get", f"/decks/{deck_id}/index.html", 403, NO_PERMISSION))
    for method, url, status, detail in blocked:
        res = getattr(room.ta, method)(url)
        assert (res.status_code, res.json()["detail"]) == (status, detail), url


# --- 응답 격리: 닉네임과 실명을 잇는 열쇠가 없다 (C9, plan 위험 5) -------------------------------------------------------------


CHAT_ONLY_BAD_KEYS = {"membership_id", "membership", "roster_entry_id", "student_no", "account_id", "email", "name", "assistant_id"}
ATTENDANCE_BAD_KEYS = {"nickname", "membership_id", "membership", "account_id", "email", "assistant_id"}


def test_no_assistant_response_joins_a_nickname_to_a_real_name(world, room):
    room.chat(room.student, "학생 글", "s1")
    room.chat(room.ta, "조교 글", "t1")
    room.world.clock.advance(seconds=10)
    sent = room.student.post(f"/api/class/{room.cid}/sessions/{room.sid}/attendance-requests", json={"reason": "사유입니다", "client_key": "r1"})
    assert sent.status_code == 201, sent.text
    quiz = made(create(room.prof, room.cid, room.sid))
    room.ta.post(f"{room.base()}/quizzes/{quiz['id']}/open")
    room.ta.post(room.base() + "/items", json={"body": "자료", "url": None, "client_key": "i1"})
    nicknames = {r["nickname"] for r in db_rows(world, "SELECT nickname FROM memberships")}
    people = db_rows(world, "SELECT id, student_no, name FROM roster_entries")
    names = {p["name"] for p in people} | {p["student_no"] for p in people}
    responses = {
        "live": room.ta.get(room.class_url("/live")),
        "sessions": room.ta.get(f"/api/class/{room.cid}/sessions"),
        "attendance": room.ta.get(room.base() + "/attendance"),
        "quizzes": room.ta.get(room.base() + "/quizzes"),
        "post": room.chat(room.ta, "또 씀", "t2"),
    }
    for name, res in responses.items():
        assert res.status_code in (200, 201), (name, res.text)
        text = json.dumps(res.json(), ensure_ascii=False)
        keys = flat_keys(res.json())
        # 닉네임과 실명·학번이 같은 응답에 함께 실리는 곳이 없다
        assert not (any(n in text for n in nicknames) and any(n in text for n in names)), name
        if name in ("live", "post"):
            chat = res.json().get("chat", res.json())
            assert not CHAT_ONLY_BAD_KEYS & flat_keys(chat), name
        if name == "attendance":
            assert not ATTENDANCE_BAD_KEYS & keys and not any(n in text for n in nicknames), name
            assert {"student_no", "name"} <= keys  # 출석 현황의 실명 열람은 허용(스펙 결정)
        if name in ("live", "sessions", "quizzes"):
            assert not {"membership_id", "account_id", "email", "student_no"} & keys, name
    # 출석 쪽 열쇠(명단 번호)가 채팅 응답에 없고, 채팅 쪽 열쇠(닉네임·멤버십 번호)가 출석 응답에 없다
    live_chat = room.ta.get(room.class_url("/live")).json()["chat"]
    assert "roster_entry_id" not in flat_keys(live_chat)
    table = room.ta.get(room.base() + "/attendance").json()
    assert not nicknames & {str(v) for v in flatten_values(table)}


def flatten_values(value):
    if isinstance(value, dict):
        for v in value.values():
            yield from flatten_values(v)
    elif isinstance(value, list):
        for v in value:
            yield from flatten_values(v)
    else:
        yield value


# --- 행위자 기록 전수 (AC29) ---------------------------------------------------------------------------------------


@pytest.mark.constitution
def test_every_operating_action_an_assistant_takes_is_recorded_with_the_assistant_number(world, room):
    """조교가 하는 운영 행동 전부를 한 번씩 하고, 그 뒤에 쌓인 모든 기록의 행위자가 조교인지 본다."""
    cid, sid, ta, aid = room.cid, room.sid, room.ta, room.aid
    quiz = made(create(room.prof, cid, sid))
    student_post = room.chat(room.student, "학생 글", "s1").json()["message"]
    asked = room.student.post(f"/api/class/{cid}/sessions/{sid}/attendance-requests", json={"reason": "코드를 못 봤어요", "client_key": "r1"})
    assert asked.status_code == 201, asked.text
    entry = db_rows(world, "SELECT id FROM roster_entries ORDER BY id")[0]["id"]
    baseline = {
        "events": db_rows(world, "SELECT MAX(id) AS m FROM events")[0]["m"] or 0,
        "marks": db_rows(world, "SELECT MAX(id) AS m FROM attendance_marks")[0]["m"] or 0,
        "listing": db_rows(world, "SELECT MAX(id) AS m FROM chat_listing")[0]["m"] or 0,
        "moderation": db_rows(world, "SELECT MAX(id) AS m FROM chat_moderation")[0]["m"] or 0,
    }
    base = room.base()
    steps = [
        ta.post(f"{base}/chat/{student_post['id']}/hide"),
        ta.post(f"{base}/chat/{student_post['id']}/restore"),
        ta.put(base + "/chat-settings", json={"mode": "approval", "on_projector": True}),
        room.chat(ta, "조교 글", "t1"),
        ta.post(f"{base}/attendance/extend", json={}),
        ta.post(f"{base}/attendance/close"),
        ta.post(f"{base}/attendance/reopen"),
        ta.post(f"{base}/items", json={"body": "자료", "url": None, "client_key": "i1"}),
        ta.post(f"{base}/quizzes/{quiz['id']}/open"),
        ta.post(f"{base}/quizzes/{quiz['id']}/close"),
        ta.post(f"{base}/quizzes/{quiz['id']}/show"),
        ta.post(f"{base}/quizzes/{quiz['id']}/dismiss"),
    ]
    pending = ta.get(base + "/attendance").json()["requests"]
    assert pending, "처리할 수기 요청이 있어야 한다"
    steps.append(ta.post(f"/api/classrooms/{cid}/attendance-requests/{pending[0]['id']}/approve"))
    steps.append(ta.put(f"{base}/attendance/{entry}", json={"status": "absent"}))  # 승인된 출석을 결석으로 보정
    room.world.clock.advance(seconds=10)
    held = room.chat(room.student, "대기 글", "s2").json()["message"]
    steps.append(ta.post(f"{base}/chat/{held['id']}/approve"))
    for res in steps:
        assert res.status_code in (200, 201), (res.request.method, res.request.url, res.text)
    new_events = db_rows(world, "SELECT type, actor_kind, actor_ref FROM events WHERE id > ?", baseline["events"])
    assert new_events, "기록이 하나도 없다"
    bad = [e for e in new_events if (e["actor_kind"], e["actor_ref"]) != ("assistant", aid)]
    # 학생이 만든 기록은 학생 행위자다. 조교가 한 일에는 교수·시스템 행위자가 섞이지 않는다
    assert [e for e in bad if e["actor_kind"] in ("professor", "system")] == [], bad
    ours = {e["type"] for e in new_events if e["actor_kind"] == "assistant"}
    assert {"item_sent", "quiz_opened", "quiz_closed"} <= ours
    for table, column, key in (("attendance_marks", "id", "marks"), ("chat_moderation", "id", "moderation")):
        rows = db_rows(world, f"SELECT actor_kind, actor_ref FROM {table} WHERE {column} > ?", baseline[key])
        assert rows and all((r["actor_kind"], r["actor_ref"]) == ("assistant", aid) for r in rows if r["actor_kind"] != "student"), table
    listing = db_rows(world, "SELECT kind, actor_kind, actor_ref FROM chat_listing WHERE id > ?", baseline["listing"])
    assert {(r["kind"], r["actor_kind"]) for r in listing} >= {("approve", "assistant"), ("post", "assistant")}
    assert all(r["actor_ref"] == aid for r in listing if r["actor_kind"] == "assistant")
    assert db_rows(world, "SELECT COUNT(*) AS n FROM attendance_decisions WHERE actor_kind = 'assistant' AND actor_ref = ?", aid)[0]["n"] == 1
