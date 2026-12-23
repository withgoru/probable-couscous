"""007 T016: `resolve_actor`, 교차 사이트 검사, 라우트 가드 재배선, `actor_ref`, C9 HTTP 전수 회귀(AC23, AC25, AC26, AC28, AC29).

행위자는 요청이 스스로 밝힌 역할(`X-Actor: assistant`, WebSocket은 `?as=assistant`)로 정한다. 쿠키가 여럿이어도 그 역할의
쿠키만 본다. 조교 로그인은 T018 전이라 `assistant_world.seed_assistant`로 DB에 바로 심는다.
"""

import hashlib
import json
import re

import pytest
from assistant_world import ASSISTANT_HEADER, assistant_client, seed_assistant
from attendance_world import make_classroom, make_session
from conftest import ORIGIN
from starlette.testclient import WebSocketDenialResponse
from starlette.websockets import WebSocketDisconnect
from test_chat_post import live_class, post
from test_quiz_manage import create, made

from app import authz
from app.authz import Action
from app.main import BAD_ORIGIN

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
NOT_LOGGED_IN = "로그인이 필요합니다. 로그인한 뒤 다시 시도해 주세요."
WS_ORIGIN = {"origin": "http://localhost:8000"}


def attendance(cid, sid, what):
    return f"/api/classrooms/{cid}/sessions/{sid}/attendance/{what}"


def snapshot(world):
    """모든 표의 내용 전체(정렬한 행 목록의 해시)와 행 수. 거절된 요청이 아무것도 바꾸지 않았음을 본다(C9, AC28).
    행 수만 보면 UPDATE만 하는 교수 전용 경로(설정·보관·초대 다시 만들기 등)의 누출을 놓친다."""
    with world.db() as db:
        names = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")]
        shot = {}
        for name in names:
            rows = sorted(repr(tuple(r)) for r in db.execute(f'SELECT * FROM "{name}"'))
            shot[name] = (len(rows), hashlib.sha256("\n".join(rows).encode()).hexdigest())
        return shot


def test_snapshot_notices_an_update_that_adds_no_rows(room):
    # 이 도구가 UPDATE만 하는 변경도 알아본다(교수 전용 설정 변경으로 확인)
    before = snapshot(room.world)
    res = room.prof.put(f"/api/classrooms/{room.cid}/attendance-settings", json={"minutes": 15}, headers=ORIGIN)
    assert res.status_code == 200
    after = snapshot(room.world)
    changed = {name for name in before if before[name] != after[name]}
    assert "classrooms" in changed
    assert before["classrooms"][0] == after["classrooms"][0]  # 행 수는 같다. 내용 해시만 달라진다


def counts(world):
    with world.db() as db:
        return {
            "events": db.execute("SELECT COUNT(*) FROM events").fetchone()[0],
            "lookups": db.execute("SELECT COUNT(*) FROM identity_lookups").fetchone()[0],
        }


def events(world, cid, like):
    with world.db() as db:
        return [
            (r["type"], r["actor_kind"], r["actor_ref"])
            for r in db.execute(
                "SELECT type, actor_kind, actor_ref FROM events WHERE classroom_id = ? AND type LIKE ? ORDER BY id", (cid, like)
            )
        ]


class Room:
    """진행 중인 수업, 입장한 학생 한 명, 교수, 활성 조교."""

    def __init__(self, world):
        self.world = world
        self.prof, self.cid, self.sid, people = live_class(world)
        self.student = people[0]
        self.aid, self.token = seed_assistant(world, self.cid)
        self.ta = assistant_client(world, self.cid, self.token)


@pytest.fixture
def room(world):
    return Room(world)


# --- resolve_actor: 역할 판정 ------------------------------------------------------------------------


@pytest.mark.constitution
def test_assistant_header_with_a_valid_cookie_acts_as_the_assistant_and_is_recorded(room):
    res = room.ta.post(attendance(room.cid, room.sid, "extend"), json={})
    assert res.status_code == 200, res.text
    assert room.ta.post(attendance(room.cid, room.sid, "close")).status_code == 200
    assert room.ta.post(attendance(room.cid, room.sid, "reopen")).status_code == 200
    got = events(room.world, room.cid, "attendance_%")
    mine = [e for e in got if e[1] == "assistant"]
    assert {e[0] for e in mine} == {"attendance_extended", "attendance_closed", "attendance_opened"}
    assert {e[2] for e in mine} == {room.aid}
    # 수업 시작이 연 첫 창만 교수 기록이다
    assert [e for e in got if e[1] == "professor"] == [("attendance_opened", "professor", 101)]


@pytest.mark.constitution
@pytest.mark.parametrize(
    "state",
    [
        {"removed": True},
        {"revoked": True},
        {"expires_at": "2026-03-01T08:00:00+00:00"},  # 만료(시계는 09:00)
    ],
    ids=["removed", "revoked", "expired"],
)
def test_an_assistant_who_is_removed_revoked_or_expired_is_anonymous(world, room, state):
    _, token = seed_assistant(world, room.cid, **state)
    ta = assistant_client(world, room.cid, token)
    before = snapshot(world)
    res = ta.post(attendance(room.cid, room.sid, "extend"), json={})
    assert (res.status_code, res.json()["detail"]) == (401, NOT_LOGGED_IN)
    assert snapshot(world) == before


@pytest.mark.constitution
def test_an_unknown_token_or_another_classrooms_cookie_is_anonymous(world, room):
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    _, other_token = seed_assistant(world, other_cid)
    for client in (
        assistant_client(world, room.cid, "no-such-token"),
        assistant_client(world, room.cid, other_token),  # 다른 강좌의 조교 토큰을 이 강좌 쿠키 이름에 넣었다
        assistant_client(world, other_cid, other_token, cookie_for=other_cid),  # 제 강좌 쿠키로 이 강좌를 요청
    ):
        assert client.post(attendance(room.cid, room.sid, "extend"), json={}).status_code == 401
    # 다른 강좌의 조교는 제 강좌에서는 조교다(이 강좌와 무관하게 분리되어 있을 뿐)
    assert other_prof.get(f"/api/classrooms/{other_cid}").status_code == 200


@pytest.mark.constitution
def test_an_assistant_request_never_falls_back_to_the_professor_or_student_cookie(world, room):
    # 교수 로그인과 학생 로그인이 있어도, 조교 헤더에 유효한 조교 쿠키가 없으면 익명이다(교수·학생 쿠키로 떨어지지 않는다)
    prof_with_bad_assistant = assistant_client(world, room.cid, "bad-token", base=world.client("kim"))
    res = prof_with_bad_assistant.post(attendance(room.cid, room.sid, "extend"), json={})
    assert (res.status_code, res.json()["detail"]) == (401, NOT_LOGGED_IN)
    # 교수 세션만 있고 조교 쿠키는 없다
    prof_header_only = world.client("kim")
    prof_header_only.headers.update(ASSISTANT_HEADER)
    assert prof_header_only.get(f"/api/classrooms/{room.cid}").status_code == 401
    # 입장한 학생에게 조교 헤더를 붙이면 학생 권한이 아니다
    room.student.headers.update(ASSISTANT_HEADER)
    res = room.student.get(f"/api/class/{room.cid}/sessions")
    assert (res.status_code, res.json()["detail"]) == (401, NOT_LOGGED_IN)


@pytest.mark.constitution
def test_the_assistant_cookie_alone_gives_no_assistant_rights(world, room):
    # 헤더가 없으면 조교로 판정하지 않는다. 같은 문구로 거절한다(권한은 그대로 거부)
    ta = assistant_client(world, room.cid, room.token, role=False, base=world.client())
    before = snapshot(world)
    res = ta.post(attendance(room.cid, room.sid, "extend"), json={})
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert snapshot(world) == before
    # HTTP는 `?as=assistant`를 읽지 않는다(교차 사이트 GET도 질의 값은 붙일 수 있다)
    table = f"/api/classrooms/{room.cid}/sessions/{room.sid}/attendance"
    assert room.ta.get(table).status_code == 200
    res = ta.get(table + "?as=assistant")
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    # 조교 쿠키가 없고 로그인도 없으면 그대로 401이다
    assert world.client().post(attendance(room.cid, room.sid, "extend"), json={}, headers=ORIGIN).status_code == 401


@pytest.mark.constitution
def test_role_header_decides_between_professor_and_assistant_in_one_browser(world, room):
    both = assistant_client(world, room.cid, room.token, role=False, base=world.client("kim"))
    path = f"/api/classrooms/{room.cid}/attendance-settings"
    # 역할을 밝히지 않으면 교수(소유자)다
    assert both.put(path, json={"minutes": 10}).status_code == 200
    # 조교로 밝히면 같은 쿠키 통에서도 조교다. 교수 전용 설정은 거절되고 바뀌지 않는다
    before = snapshot(room.world)
    res = both.put(path, json={"minutes": 15}, headers=ASSISTANT_HEADER)
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert snapshot(room.world) == before
    # 같은 이메일의 학생·조교가 한 브라우저에 있어도 학생 요청은 학생이고 조교 요청은 조교다
    room.student.cookies.set(authz.assistant_cookie(room.cid), room.token)
    assert room.student.get(f"/api/class/{room.cid}/sessions").status_code == 200
    room.student.headers.update(ASSISTANT_HEADER)
    assert room.student.get(f"/api/class/{room.cid}/sessions").status_code == 403  # 조교는 지금은 이 응답을 못 받는다(T020)


def test_assistant_role_is_only_read_from_the_exact_header_value(world, room):
    ta = assistant_client(world, room.cid, room.token, role=False, base=world.client())
    for value in ("Assistant", "professor", "assistant,professor", ""):
        res = ta.post(attendance(room.cid, room.sid, "extend"), json={}, headers={"X-Actor": value})
        assert res.status_code in (401, 403), value
        assert res.status_code != 200


# --- 교차 사이트 요청(plan 위험 3) ----------------------------------------------------------------------


@pytest.mark.constitution
@pytest.mark.parametrize("origin", [None, "https://evil.example", "null", "http://localhost:8000.evil.example", "http://localhost"])
def test_a_cross_site_mutation_with_the_assistant_cookie_never_passes(world, room, origin):
    ta = assistant_client(world, room.cid, room.token, origin=False, base=world.client())
    headers = {} if origin is None else {"Origin": origin}
    before = snapshot(world)
    for send, path in (
        (ta.post, attendance(room.cid, room.sid, "close")),
        (ta.post, f"/api/classrooms/{room.cid}/sessions/{room.sid}/items"),
        (ta.put, f"/api/classrooms/{room.cid}/sessions/{room.sid}/chat-settings"),
    ):
        res = send(path, json={}, headers=headers)
        assert (res.status_code, res.json()["detail"]) == (403, BAD_ORIGIN), path
    assert snapshot(world) == before
    # 대조: 올바른 출처이면 같은 요청이 통과한다(출처 검사만이 막고 있었다)
    assert ta.post(attendance(room.cid, room.sid, "close"), headers=ORIGIN).status_code == 200


@pytest.mark.constitution
def test_a_cross_site_websocket_with_the_assistant_cookie_is_closed_before_anything(world, room):
    ta = assistant_client(world, room.cid, room.token, origin=False, base=world.client())
    before = snapshot(world)
    for headers in ({}, {"origin": "https://evil.example"}):
        # 지금은 조교 WebSocket 자체를 거절한다(403, T021 전). T021 뒤에도 출처가 다르면 1008로 끝나야 한다
        with pytest.raises((WebSocketDenialResponse, WebSocketDisconnect)) as err, ta.websocket_connect(
            f"ws://localhost:8000/ws/class/{room.cid}?as=assistant", headers=headers
        ):
            pass
        assert getattr(err.value, "status_code", None) == 403 or getattr(err.value, "code", None) == 1008
    assert snapshot(world) == before


# --- guard(): 강좌가 없을 때 -------------------------------------------------------------------------------


def test_guard_answers_404_for_a_missing_assistant_link_instead_of_401():
    from typing import Annotated

    from fastapi import Depends, FastAPI
    from fastapi.testclient import TestClient

    from app.authz import Granted, get_actor, guard
    from app.db import get_db

    app = FastAPI()
    app.dependency_overrides[get_actor] = lambda: authz.Actor.anonymous()
    app.dependency_overrides[get_db] = lambda: None  # 강좌가 없으면 DB를 읽지 않는다
    enter = Annotated[Granted, Depends(guard(Action.ASSISTANT_ENTER, lambda: None))]
    other = Annotated[Granted, Depends(guard(Action.CHAT_MODERATE, lambda: None))]

    @app.get("/enter")
    def enter_route(granted: enter):
        return {}

    @app.get("/other")
    def other_route(granted: other):
        return {}

    client = TestClient(app)
    assert client.get("/enter").status_code == 404  # 없는·폐기된 링크는 로그인 요구가 아니다
    assert client.get("/other").status_code == 401  # 다른 행동은 강좌 존재를 알리지 않는다


# --- 라우트 가드 재배선 ------------------------------------------------------------------------------------


def route_actions(app):
    """(메서드, 경로) → 라우트에 건 행동. 라우트를 훑어 만든다."""
    found: dict[tuple[str, str], Action] = {}

    def walk(dependant):
        for dep in dependant.dependencies:
            action = getattr(dep.call, "__authz_action__", None)
            if action is not None:
                yield action
            yield from walk(dep)

    for route in authz._flatten(app.routes):
        path, dependant = authz._path_and_dependant(route)
        if dependant is None:
            continue
        actions = set(walk(dependant))
        for method in authz._methods_of(route):
            if actions:
                (found[(method, path)],) = actions
    return found


CLASS = "/api/classrooms/{classroom_id}"
SESSION = CLASS + "/sessions/{session_id}"
REWIRED = {
    # 출석: 제어(연장·마감·다시 받기)와 운영(현황·수기 보정·요청 처리)은 조교에게도, 설정·CSV·출석코드는 교수만
    ("POST", SESSION + "/attendance/extend"): Action.ATTENDANCE_CONTROL,
    ("POST", SESSION + "/attendance/close"): Action.ATTENDANCE_CONTROL,
    ("POST", SESSION + "/attendance/reopen"): Action.ATTENDANCE_CONTROL,
    ("GET", SESSION + "/attendance"): Action.ATTENDANCE_OPERATE,
    ("PUT", SESSION + "/attendance/{roster_entry_id}"): Action.ATTENDANCE_OPERATE,
    ("POST", CLASS + "/attendance-requests/{request_id}/approve"): Action.ATTENDANCE_OPERATE,
    ("POST", CLASS + "/attendance-requests/{request_id}/reject"): Action.ATTENDANCE_OPERATE,
    ("PUT", CLASS + "/attendance-settings"): Action.ATTENDANCE_MANAGE,
    ("GET", SESSION + "/attendance/code"): Action.ATTENDANCE_MANAGE,
    ("GET", CLASS + "/attendance.csv"): Action.ATTENDANCE_MANAGE,
    # 자료
    ("POST", SESSION + "/items"): Action.ITEMS_SEND,
    ("POST", SESSION + "/items/{item_id}/retract"): Action.ITEMS_SEND,
    # 회차 진행은 교수 전용으로 남는다
    ("POST", SESSION + "/start"): Action.SESSION_PRESENT,
    ("POST", SESSION + "/resume"): Action.SESSION_PRESENT,
    ("POST", SESSION + "/cancel-start"): Action.SESSION_PRESENT,
    # 퀴즈
    ("GET", SESSION + "/quizzes"): Action.QUIZ_READ,
    ("POST", SESSION + "/quizzes"): Action.QUIZ_MANAGE,
    ("PUT", SESSION + "/quizzes/{quiz_id}"): Action.QUIZ_MANAGE,
    ("DELETE", SESSION + "/quizzes/{quiz_id}"): Action.QUIZ_MANAGE,
    ("POST", SESSION + "/quizzes/{quiz_id}/open"): Action.QUIZ_RUN,
    # 수업 화면: 상태·회차 목록·WebSocket은 class.live, 이전 글·다시 보기·슬라이드 파일은 class.view
    ("GET", "/api/class/{classroom_id}/sessions"): Action.CLASS_LIVE,
    ("GET", "/api/class/{classroom_id}/sessions/{session_id}/live"): Action.CLASS_LIVE,
    ("WEBSOCKET", "/ws/class/{classroom_id}"): Action.CLASS_LIVE,
    ("GET", "/api/class/{classroom_id}/sessions/{session_id}/chat"): Action.CLASS_VIEW,
    ("GET", "/api/class/{classroom_id}/sessions/{session_id}/chat/older"): Action.CLASS_VIEW,
    ("GET", "/decks/{deck_id}/{path:path}"): Action.CLASS_VIEW,
    # 채팅
    ("POST", "/api/class/{classroom_id}/sessions/{session_id}/chat"): Action.CHAT_POST,
    ("POST", SESSION + "/chat/{message_id}/hide"): Action.CHAT_MODERATE,
    ("PUT", SESSION + "/chat-settings"): Action.CHAT_MODERATE,
    ("GET", SESSION + "/chat/messages"): Action.CHAT_MANAGE,
    ("GET", CLASS + "/chat-words"): Action.CHAT_WORDS,
    ("POST", CLASS + "/identity-lookups"): Action.IDENTITY_LOOKUP,
}


def test_routes_are_wired_to_the_split_actions(world):
    actual = route_actions(world.app)
    wrong = {key: (actual.get(key), want) for key, want in REWIRED.items() if actual.get(key) != want}
    assert not wrong


def test_the_split_from_actions_are_no_longer_used_where_they_were_split(world):
    actual = route_actions(world.app)
    used = {a for a in actual.values()}
    assert {Action.ATTENDANCE_CONTROL, Action.ATTENDANCE_OPERATE, Action.ITEMS_SEND, Action.QUIZ_READ, Action.CLASS_LIVE} <= used
    # session.present는 이제 회차 시작·이어서·시작 취소뿐이다
    assert sorted(path for (m, path), a in actual.items() if a is Action.SESSION_PRESENT) == sorted(
        [SESSION + "/start", SESSION + "/resume", SESSION + "/cancel-start", SESSION + "/cancel-start"]
    )


# --- 조교가 쓸 수 있는 운영 행동은 모두 (assistant, 조교 번호)로 남는다(AC29) --------------------------------


@pytest.mark.constitution
def test_assistant_items_and_quiz_actions_are_recorded_with_the_assistant_number(room):
    cid, sid, aid, ta = room.cid, room.sid, room.aid, room.ta
    base = f"/api/classrooms/{cid}/sessions/{sid}"
    sent = ta.post(base + "/items", json={"body": "자료", "url": None, "client_key": "k1"})
    assert sent.status_code == 201, sent.text
    item_id = sent.json()["item"]["id"] if "item" in sent.json() else sent.json()["id"]
    assert ta.post(f"{base}/items/{item_id}/retract").status_code == 200
    quiz = made(create(room.prof, cid, sid))
    assert ta.get(base + "/quizzes").status_code == 200  # 준비된 목록(quiz.read)
    assert ta.post(f"{base}/quizzes/{quiz['id']}/open").status_code == 200
    assert ta.post(f"{base}/quizzes/{quiz['id']}/close").status_code == 200
    assert ta.post(f"{base}/quizzes/{quiz['id']}/show").status_code == 200
    assert ta.post(f"{base}/quizzes/{quiz['id']}/dismiss").status_code == 200
    got = events(room.world, cid, "item_%") + events(room.world, cid, "quiz_%")
    ours = [e for e in got if e[1] == "assistant"]
    assert {e[0] for e in ours} >= {"item_sent", "item_retracted", "quiz_opened", "quiz_closed"}
    assert {e[2] for e in ours} == {aid}
    assert not [e for e in got if e[0].startswith(("item_", "quiz_")) and e[1] == "professor" and e[0] != "quiz_created"]


@pytest.mark.constitution
def test_assistant_attendance_changes_and_decisions_are_recorded_with_the_assistant_number(world, room):
    cid, sid, aid, ta = room.cid, room.sid, room.aid, room.ta
    table = ta.get(f"/api/classrooms/{cid}/sessions/{sid}/attendance")
    assert table.status_code == 200
    student = table.json()["students"][0]
    # 요청 처리·수기 보정
    sent = room.student.post(
        f"/api/class/{cid}/sessions/{sid}/attendance-requests", json={"reason": "코드를 못 봤어요", "client_key": "r1"},
        headers=ORIGIN,
    )
    assert sent.status_code == 201, sent.text
    request_id = ta.get(f"/api/classrooms/{cid}/sessions/{sid}/attendance").json()["requests"][0]["id"]
    done = ta.post(f"/api/classrooms/{cid}/attendance-requests/{request_id}/approve")
    assert done.status_code == 200, done.text
    changed = ta.put(f"/api/classrooms/{cid}/sessions/{sid}/attendance/{student['roster_entry_id']}", json={"status": "absent"})
    assert changed.status_code == 200, changed.text
    with world.db() as db:
        decisions = [tuple(r) for r in db.execute("SELECT actor_kind, actor_ref FROM attendance_decisions")]
        marks = [tuple(r) for r in db.execute("SELECT actor_kind, actor_ref FROM attendance_marks WHERE kind LIKE 'manual%'")]
    assert decisions == [("assistant", aid)]
    assert marks and set(marks) == {("assistant", aid)}
    # 조교가 본 현황에는 닉네임·멤버십 번호가 없다(명단 번호·학번·이름·상태뿐, C9)
    flat = json.dumps(ta.get(f"/api/classrooms/{cid}/sessions/{sid}/attendance").json())
    assert "nickname" not in flat and "membership" not in flat


@pytest.mark.constitution
def test_assistant_chat_moderation_is_recorded_with_the_assistant_number(world, room):
    cid, sid, aid, ta = room.cid, room.sid, room.aid, room.ta
    base = f"/api/classrooms/{cid}/sessions/{sid}"
    message = post(room.student, cid, sid).json()["message"]
    assert ta.post(f"{base}/chat/{message['id']}/hide").status_code == 200
    assert ta.post(f"{base}/chat/{message['id']}/restore").status_code == 200
    assert ta.put(base + "/chat-settings", json={"mode": "approval", "on_projector": True}).status_code == 200
    room.world.clock.advance(seconds=10)  # 3초 제한
    held = post(room.student, cid, sid, key="k2", body="승인 대기 글").json()["message"]
    approved = ta.post(f"{base}/chat/{held['id']}/approve")
    assert approved.status_code == 200, approved.text
    with world.db() as db:
        mods = {tuple(r) for r in db.execute("SELECT actor_kind, actor_ref FROM chat_moderation")}
        listing = {tuple(r) for r in db.execute("SELECT actor_kind, actor_ref FROM chat_listing WHERE kind IN ('approve')")}
    assert mods == {("assistant", aid)}
    assert listing == {("assistant", aid)}
    assert {e[1:] for e in events(world, cid, "chat_%")} == {("assistant", aid)}
    # 교수가 같은 일을 하면 (professor, github_id)로 남는다(기존 동작 그대로)
    assert room.prof.post(f"{base}/chat/{message['id']}/hide", headers=ORIGIN).status_code == 200
    with world.db() as db:
        assert db.execute("SELECT actor_kind, actor_ref FROM chat_moderation ORDER BY id DESC LIMIT 1").fetchone()[:] == (
            "professor",
            101,
        )


# --- 조교 응답 모양은 T020~T021에서 만든다. 그때까지 조교를 학생·교수 모양 응답에 들이지 않는다 -----------------


@pytest.mark.constitution
def test_until_the_assistant_screens_exist_responses_shaped_for_others_refuse_assistants(world, room):
    cid, sid, ta = room.cid, room.sid, room.ta
    before = snapshot(world)
    for send, path, body in (
        (ta.post, f"/api/class/{cid}/sessions/{sid}/chat", {"body": "조교 글", "client_key": "t1"}),  # 조교 글쓰기는 T020
        (ta.get, f"/api/class/{cid}/sessions/{sid}/live", None),  # 조교 응답은 T020
        (ta.get, f"/api/class/{cid}/sessions", None),
    ):
        res = send(path, json=body) if body is not None else send(path)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION), path
    with pytest.raises(WebSocketDenialResponse) as err, ta.websocket_connect(  # 조교 WebSocket은 T021
        f"ws://localhost:8000/ws/class/{cid}?as=assistant", headers=WS_ORIGIN
    ):
        pass
    assert err.value.status_code == 403
    assert snapshot(world) == before


# --- C9 필수 회귀: 실제 HTTP 라우트 전수 ----------------------------------------------------------------------

ALLOWED_FOR_ASSISTANT = {
    Action.ATTENDANCE_CONTROL, Action.ATTENDANCE_OPERATE, Action.ITEMS_SEND, Action.CHAT_MODERATE, Action.CHAT_POST,
    Action.QUIZ_RUN, Action.QUIZ_READ, Action.CLASS_LIVE,
}  # 조교에게 열린 행동. 위 시험들이 따로 확인한다


def upload_deck(room):
    """조교가 슬라이드 묶음 파일을 열 수 있는지 보려면 실제 묶음이 있어야 한다(없으면 404가 먼저 나온다)."""
    from test_deck_serving import FIXTURE, ZIP

    other = make_session(room.prof, room.cid, "2회차")  # 진행 중인 회차에는 올릴 수 없다
    res = room.prof.put(
        f"/api/classrooms/{room.cid}/sessions/{other}/deck", params={"filename": "a.zip"}, content=FIXTURE.read_bytes(),
        headers=ZIP,
    )
    assert res.status_code == 200, res.text
    return res.json()["deck"]["id"]


def fill(path, ids):
    def one(match):
        name = match.group(1).split(":")[0]
        if name == "classroom_id":
            return str(ids["cid"])
        if name == "session_id":
            return str(ids["sid"])
        if name == "deck_id":
            return str(ids["deck"])
        if name in ("token", "path"):
            return "index.html" if name == "path" else "x"
        if name.endswith("_id") or name == "entry_id":
            return "1"
        raise AssertionError(f"모르는 경로 변수 {name}: {path}")  # 열린 채로 두지 않고 시험을 고치게 한다(fail closed)

    return re.sub(r"\{([^}]+)\}", one, path)


@pytest.mark.constitution
def test_c9_every_route_outside_the_allow_list_refuses_the_assistant_and_changes_nothing(world, room):
    ids = {"cid": room.cid, "sid": room.sid, "deck": upload_deck(room)}
    # 작성자 확인 기록과 조회 기록이 있는 강좌에서 시험한다(조교가 읽거나 늘리지 못한다)
    made_lookup = room.prof.post(
        f"/api/classrooms/{room.cid}/identity-lookups",
        json={"message_id": post(room.student, room.cid, room.sid).json()["message"]["id"], "reason": "harassment"},
        headers=ORIGIN,
    )
    assert made_lookup.status_code in (200, 201), made_lookup.text
    actions = route_actions(world.app)
    swept = 0
    swept_keys = set()
    for (method, path), action in sorted(actions.items(), key=lambda kv: (kv[0][1], kv[0][0])):
        if action in ALLOWED_FOR_ASSISTANT or action in (Action.STUDENT_ENTER, Action.ASSISTANT_ENTER):
            continue
        url = fill(path, ids)
        before = snapshot(world)
        if method == "WEBSOCKET":
            with pytest.raises((WebSocketDenialResponse, WebSocketDisconnect)), room.ta.websocket_connect(
                "ws://localhost:8000" + url + "?as=assistant", headers=WS_ORIGIN
            ):
                pass
        else:
            # 강좌 번호를 질의로 받는 경로(공개 설치 시작)도 있다. 모든 요청에 붙여 보낸다
            res = room.ta.request(
                method, url, params={"classroom_id": room.cid}, json={} if method != "GET" else None,
                headers={**ORIGIN, **ASSISTANT_HEADER},
            )
            if action in (Action.ME_READ, Action.CLASSROOM_CREATE, Action.CLASSROOM_LIST):
                # 강좌가 없는 계정 단계 행동은 조교를 알아볼 강좌가 없어 로그인 요구(401)로 끝난다. 어느 쪽이든 거절이다
                assert res.status_code in (401, 403), (method, path, res.status_code)
            else:
                assert (res.status_code, res.json().get("detail")) == (403, NO_PERMISSION), (method, path, res.status_code, res.text)
        assert snapshot(world) == before, (method, path)
        swept += 1
        swept_keys.add((method, path))
    assert swept >= 60  # 라우트를 훑지 못하고 빈 표로 통과하는 일을 막는다
    # 조교 관리 라우트(007 T017)는 조교에게 열리지 않은 행동이라 이 전수 검사에 빠짐없이 들어온다
    managing = {key for key, action in actions.items() if action is Action.ASSISTANT_MANAGE}
    assert len(managing) == 7 and managing <= swept_keys


@pytest.mark.constitution
def test_c9_an_assistant_asking_for_the_author_or_the_lookup_log_leaves_no_trace(world, room):
    msg = post(room.student, room.cid, room.sid).json()["message"]
    before = counts(world)
    url = f"/api/classrooms/{room.cid}/identity-lookups"
    for res in (
        room.ta.post(url, json={"message_id": msg["id"], "reason": "확인"}),
        room.ta.get(url),
        room.ta.get(url + f"?message_id={msg['id']}"),
    ):
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert counts(world) == before
    # 역할을 밝히지 않은 조교 쿠키 요청도 같은 문구로 거절되고 기록이 늘지 않는다
    bare = assistant_client(world, room.cid, room.token, role=False, base=world.client())
    res = bare.post(url, json={"message_id": msg["id"], "reason": "확인"}, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert counts(world) == before


@pytest.mark.constitution
def test_c9_assistant_websocket_to_the_admin_screen_is_refused(world, room):
    with pytest.raises((WebSocketDenialResponse, WebSocketDisconnect)), room.ta.websocket_connect(
        f"ws://localhost:8000/ws/admin/{room.cid}?as=assistant", headers=WS_ORIGIN
    ):
        pass


ASSISTANT_ROUTES = {
    ("GET", CLASS + "/assistants"): Action.ASSISTANT_MANAGE,
    ("POST", CLASS + "/assistants"): Action.ASSISTANT_MANAGE,
    ("DELETE", CLASS + "/assistants/{assistant_id}"): Action.ASSISTANT_MANAGE,
    ("POST", CLASS + "/assistants/{assistant_id}/logout"): Action.ASSISTANT_MANAGE,
    ("GET", CLASS + "/assistants/invite"): Action.ASSISTANT_MANAGE,
    ("POST", CLASS + "/assistants/invite/regenerate"): Action.ASSISTANT_MANAGE,
    ("GET", CLASS + "/assistants/pending-codes"): Action.ASSISTANT_MANAGE,
    **{
        (method, "/api/assistant/{token}" + tail): Action.ASSISTANT_ENTER
        for method, tail in (
            ("GET", ""), ("POST", "/email"), ("POST", "/resend"), ("POST", "/notify-professor"), ("POST", "/code"), ("GET", "/me"),
        )
    },
}


def test_assistant_management_and_entry_routes_carry_exactly_one_matching_action(world):
    actual = route_actions(world.app)
    wrong = {key: (actual.get(key), want) for key, want in ASSISTANT_ROUTES.items() if actual.get(key) != want}
    assert not wrong, wrong
    # 이름에 assistants가 들어간 라우트가 이 표 밖에 없다(새 조교 라우트가 행동 없이 생기지 않는다)
    named = {key for key in actual if "assistant" in key[1]}
    assert named == set(ASSISTANT_ROUTES)
