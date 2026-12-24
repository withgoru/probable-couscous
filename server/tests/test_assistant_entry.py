"""007 T018: 조교 입장 API `/api/assistant/{token}`(AC20, AC21, AC23, C5, C7, C11, C13).

토큰이 열쇠다. 틀린·폐기·삭제된 링크는 모두 같은 404이고 강좌가 있는지 알려 주지 않는다. 보관된 강좌는 막는다.
조교 입장은 학생 계정·멤버십·닉네임·출석 대상을 만들지 않고, 같은 이메일의 학생과 서로 영향이 없다(AC23).
"""

import dataclasses
from datetime import timedelta

import pytest
from assistant_world import (
    ASSISTANT_HEADER,
    assistant_link,
    enter_as_assistant,
    mailed_code,
    new_course,
    register,
)
from conftest import ORIGIN
from test_join_code import request_code, submit

from app import authz

REVOKED = "이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요."
NOT_REGISTERED = "이 강좌의 조교로 등록되지 않은 이메일입니다."
ARCHIVED = "이 강좌는 보관되었습니다. 교수님께 문의해 주세요."
BAD_ORIGIN = "허용되지 않은 출처의 요청입니다. 서비스 주소에서 다시 시도해 주세요."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
EMAIL = "ta@x.kr"


def url(token, tail=""):
    return f"/api/assistant/{token}{tail}"


def rows(world, sql, *params):
    with world.db() as db:
        return [tuple(r) for r in db.execute(sql, params)]


def count(world, table):
    return rows(world, f"SELECT COUNT(*) FROM {table}")[0][0]


@pytest.fixture
def course(world):
    """(교수, 강좌, 조교 입장 링크 토큰). 조교 한 명(EMAIL)이 등록돼 있다."""
    prof, cid = new_course(world)
    aid = register(prof, cid, "이조교", EMAIL)
    return prof, cid, assistant_link(prof, cid), aid


def visitor(world):
    client = world.client()
    client.headers.update(ORIGIN)
    return client


# --- 링크 단계 -----------------------------------------------------------------------------------------------------


def test_opening_the_link_shows_only_the_classroom_name_and_plants_a_device_cookie(world, course):
    _prof, _cid, token, _aid = course
    client = world.client()
    res = client.get(url(token))
    assert (res.status_code, res.json()) == (200, {"name": "웹"})
    assert "device" in res.cookies and "httponly" in res.headers["set-cookie"].lower()
    again = client.get(url(token))
    assert "set-cookie" not in again.headers  # 이미 기기가 있으면 새로 심지 않는다
    assert count(world, "devices") == 1


def test_opening_the_link_creates_no_login_or_challenge(world, course):
    _prof, _cid, token, _aid = course
    world.client().get(url(token))
    assert (count(world, "assistant_logins"), count(world, "assistant_challenges"), count(world, "mail_outbox")) == (0, 0, 0)


@pytest.mark.parametrize("send_role_header", [False, True])
def test_a_wrong_token_is_404_even_when_the_request_declares_the_assistant_role(world, course, send_role_header):
    """조교 화면은 모든 요청에 역할 헤더를 단다. 입장 화면도 그렇다(plan)."""
    client = visitor(world)
    if send_role_header:
        client.headers.update(ASSISTANT_HEADER)
    for method, tail, payload in (
        ("get", "", None), ("post", "/email", {"email": EMAIL}), ("post", "/resend", {"email": EMAIL}),
        ("post", "/notify-professor", {"email": EMAIL}), ("post", "/code", {"email": EMAIL, "code": "123456"}),
        ("get", "/me", None),
    ):
        res = getattr(client, method)(url("no-such-token", tail), **({"json": payload} if payload else {}))
        assert (res.status_code, res.json()["detail"]) == (404, REVOKED), (method, tail)
    assert count(world, "assistant_challenges") == 0


def test_a_regenerated_link_kills_the_old_one(world, course):
    prof, cid, old, _aid = course
    new = assistant_link(prof, cid)
    client = visitor(world)
    assert client.get(url(old)).status_code == 404
    assert client.post(url(old, "/email"), json={"email": EMAIL}).status_code == 404
    assert client.get(url(new)).status_code == 200


def test_student_and_assistant_tokens_do_not_open_each_others_doors(world, course):
    prof, cid, token, _aid = course
    student_token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    client = visitor(world)
    assert client.get(url(student_token)).status_code == 404
    assert client.get(f"/api/join/{token}").status_code == 404


def test_an_archived_classroom_blocks_the_link_and_a_reopened_one_works_again(world, course):
    prof, cid, token, _aid = course
    prof.post(f"/api/classrooms/{cid}/archive")
    client = visitor(world)
    for res in (client.get(url(token)), client.post(url(token, "/email"), json={"email": EMAIL})):
        assert (res.status_code, res.json()["detail"]) == (403, ARCHIVED)
    assert count(world, "assistant_challenges") == 0
    prof.post(f"/api/classrooms/{cid}/unarchive")
    assert client.get(url(token)).status_code == 200


def test_a_deleted_classrooms_link_is_a_plain_404(world, course):
    prof, cid, token, _aid = course
    assert prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹"}).status_code == 200
    res = visitor(world).get(url(token))
    assert (res.status_code, res.json()["detail"]) == (404, REVOKED)


def test_the_deleted_link_is_404_even_before_the_purge_cleared_the_token(world, course):
    """정리(T019)가 토큰을 비우기 전에도 삭제된 강좌의 링크는 열리지 않는다."""
    _prof, cid, token, _aid = course
    with world.db() as db:
        db.execute("UPDATE classrooms SET deleted_at = '2026-03-01T09:00:00+00:00' WHERE id = ?", (cid,))
    res = visitor(world).get(url(token))
    assert (res.status_code, res.json()["detail"]) == (404, REVOKED)


# --- 이메일과 코드 메일 (AC20) -------------------------------------------------------------------------------------


def test_a_registered_email_gets_a_challenge_and_a_mail_together(world, course):
    _prof, cid, token, aid = course
    client = visitor(world)
    res = client.post(url(token, "/email"), json={"email": " TA@X.kr "})
    assert res.status_code == 200
    assert res.json() == {"next": "code", "wait_seconds": 60, "maskedEmail": "t***@x.kr"}
    (challenge,) = rows(world, "SELECT assistant_id, classroom_id, status FROM assistant_challenges")
    assert challenge == (aid, cid, "active")
    (mail,) = rows(world, "SELECT kind, to_email, body_ref, status FROM mail_outbox")
    assert mail == ("assistant_code", EMAIL, 1, "pending")
    assert count(world, "login_challenges") == 0  # 학생 표는 건드리지 않는다
    code = mailed_code(world)
    assert len(code) == 6 and world.app.state.mailer.sent[-1].to == EMAIL
    assert code not in res.text  # 코드는 응답에 싣지 않는다


@pytest.mark.parametrize("how", ["unregistered", "removed", "other_classroom"])
def test_an_unregistered_or_removed_email_gets_422_and_no_mail(world, course, how):
    prof, cid, token, aid = course
    email = EMAIL
    if how == "unregistered":
        email = "nobody@x.kr"
    elif how == "removed":
        assert prof.delete(f"/api/classrooms/{cid}/assistants/{aid}").status_code == 200
    else:  # 다른 강좌의 조교 이메일(C5)
        other, ocid = new_course(world, "lee", "다른 강좌")
        register(other, ocid, "박조교", "other-ta@x.kr")
        email = "other-ta@x.kr"
    for tail in ("/email", "/resend"):
        res = visitor(world).post(url(token, tail), json={"email": email})
        assert (res.status_code, res.json()["detail"]) == (422, {"field": "email", "message": NOT_REGISTERED}), tail
    assert (count(world, "assistant_challenges"), count(world, "mail_outbox")) == (0, 0)


@pytest.mark.parametrize(("email", "message"), [("", "이메일을 입력해 주세요."), ("  ", "이메일을 입력해 주세요."), (None, "이메일을 입력해 주세요."), ("no-at", "이메일 형식을 확인해 주세요.")])
def test_a_blank_or_malformed_email_is_explained(world, course, email, message):
    _prof, _cid, token, _aid = course
    res = visitor(world).post(url(token, "/email"), json={"email": email})
    assert (res.status_code, res.json()["detail"]) == (422, {"field": "email", "message": message})


def test_asking_again_within_sixty_seconds_is_429_and_after_that_replaces_the_code(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    first = mailed_code(world)
    world.clock.advance(seconds=30)
    res = client.post(url(token, "/resend"), json={"email": EMAIL})
    assert res.status_code == 429
    assert res.json()["detail"]["wait_seconds"] == 30 and res.json()["detail"]["maskedEmail"] == "t***@x.kr"
    assert count(world, "assistant_challenges") == 1 and count(world, "mail_outbox") == 1  # 메일 없는 챌린지가 남지 않는다
    world.clock.advance(seconds=30)
    assert client.post(url(token, "/resend"), json={"email": EMAIL}).status_code == 200
    second = mailed_code(world, since=1)
    assert [r[0] for r in rows(world, "SELECT status FROM assistant_challenges ORDER BY id")] == ["superseded", "active"]
    old = client.post(url(token, "/code"), json={"email": EMAIL, "code": first})
    assert old.json()["detail"]["outcome"] == "superseded"  # 이전 코드는 이유를 알려 준다
    assert client.post(url(token, "/code"), json={"email": EMAIL, "code": second}).status_code == 200


def test_a_mail_that_is_still_queued_is_dropped_when_a_newer_code_replaces_it(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    world.clock.advance(seconds=60)
    client.post(url(token, "/resend"), json={"email": EMAIL})
    world.app.state.mail_worker.process_due()
    assert len(world.app.state.mailer.sent) == 1  # 낡은 코드는 보내지 않는다
    assert [r[0] for r in rows(world, "SELECT to_email FROM mail_outbox ORDER BY id")] == [None, None]


# --- 교수님께 알리기 (AC21) ----------------------------------------------------------------------------------------


@pytest.fixture
def published(world, monkeypatch):
    seen = []
    bus = world.app.state.bus
    original = bus.publish

    def spy(room, event):
        seen.append((room, dict(event)))
        original(room, event)

    monkeypatch.setattr(bus, "publish", spy)
    return seen


def test_notifying_puts_the_code_on_the_professors_list_and_announces_it_once(world, course, published):
    prof, cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    res = client.post(url(token, "/notify-professor"), json={"email": EMAIL})
    assert res.status_code == 200 and res.json()["next"] == "notified"
    assert [e for e in published if e[1]["type"].startswith("assistant_pending")] == [(f"admin:{cid}", {"type": "assistant_pending.created", "id": 1})]
    client.post(url(token, "/notify-professor"), json={"email": EMAIL})  # 반복해도 다시 알리지 않는다
    assert len([e for e in published if e[1]["type"].startswith("assistant_pending")]) == 1
    (item,) = prof.get(f"/api/classrooms/{cid}/assistants/pending-codes").json()["items"]
    assert (item["code"], item["name"], item["status"]) == (code, "이조교", "waiting")  # 메일과 같은 코드
    assert prof.get(f"/api/classrooms/{cid}/waiting").json()["assistant_codes"] == 1


def test_using_a_notified_code_updates_the_professors_screen(world, course, published):
    prof, cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    client.post(url(token, "/notify-professor"), json={"email": EMAIL})
    assert client.post(url(token, "/code"), json={"email": EMAIL, "code": code}).status_code == 200
    assert (f"admin:{cid}", {"type": "assistant_pending.updated", "id": 1}) in published
    (item,) = prof.get(f"/api/classrooms/{cid}/assistants/pending-codes").json()["items"]
    assert item["status"] == "used" and "code" not in item


def test_a_new_code_replaces_a_notified_one_and_tells_the_professor_screen(world, course, published):
    _prof, cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    client.post(url(token, "/notify-professor"), json={"email": EMAIL})
    world.clock.advance(seconds=60)
    client.post(url(token, "/resend"), json={"email": EMAIL})
    assert (f"admin:{cid}", {"type": "assistant_pending.updated", "id": 1}) in published


@pytest.mark.parametrize("how", ["never_asked", "other_device", "used", "expired"])
def test_notifying_without_a_usable_code_is_refused(world, course, published, how):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    if how != "never_asked":
        client.post(url(token, "/email"), json={"email": EMAIL})
    caller = visitor(world) if how == "other_device" else client
    if how == "other_device":
        caller.get(url(token))  # 다른 기기
    if how == "used":
        client.post(url(token, "/code"), json={"email": EMAIL, "code": mailed_code(world)})
    if how == "expired":
        world.clock.advance(seconds=601)
    res = caller.post(url(token, "/notify-professor"), json={"email": EMAIL})
    assert res.status_code == 422 and res.json()["detail"]["message"]
    assert not [e for e in published if e[1]["type"] == "assistant_pending.created"]
    assert rows(world, "SELECT professor_notified_at FROM assistant_challenges") in ([], [(None,)])


# --- 코드 확인과 로그인 (AC20) -------------------------------------------------------------------------------------


def test_the_right_code_logs_the_assistant_in_with_a_per_classroom_cookie(world, course):
    _prof, cid, token, aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    res = client.post(url(token, "/code"), json={"email": " Ta@X.kr ", "code": mailed_code(world)})
    assert (res.status_code, res.json()) == (200, {"classroom_id": cid})
    header = res.headers["set-cookie"]
    assert header.startswith(f"{authz.assistant_cookie(cid)}=") and "HttpOnly" in header and "SameSite=lax" in header
    assert "Max-Age=31536000" in header and "Path=/" in header  # 로그인 유지(기본 켜짐)
    ((login_aid, login_cid, persistent, expires, revoked, token_hash),) = rows(
        world, "SELECT assistant_id, classroom_id, persistent, expires_at, revoked_at, token_hash FROM assistant_logins"
    )
    assert (login_aid, login_cid, persistent, expires, revoked) == (aid, cid, 1, None, None)
    cookie_value = client.cookies.get(authz.assistant_cookie(cid))
    assert cookie_value and token_hash != cookie_value and cookie_value not in str(rows(world, "SELECT * FROM assistant_logins"))
    assert rows(world, "SELECT status FROM assistant_challenges") == [("used",)]


def test_without_keep_login_the_cookie_is_a_session_cookie_and_the_login_lasts_a_day(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    res = client.post(url(token, "/code"), json={"email": EMAIL, "code": mailed_code(world), "keep_login": False})
    assert res.status_code == 200 and "Max-Age" not in res.headers["set-cookie"] and "expires" not in res.headers["set-cookie"].lower()
    ((persistent, expires),) = rows(world, "SELECT persistent, expires_at FROM assistant_logins")
    assert persistent == 0 and expires == (world.clock.now() + timedelta(hours=24)).isoformat()


def test_the_cookies_are_secure_over_https_and_not_over_plain_http(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    assert "secure" not in client.get(url(token)).headers["set-cookie"].lower()  # 개발 주소(http)
    client.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    world.app.state.settings = dataclasses.replace(world.settings, base_url="https://localhost:8000")
    assert "secure" in visitor(world).get(url(token)).headers["set-cookie"].lower()  # 새 기기 쿠키
    res = client.post(url(token, "/code"), json={"email": EMAIL, "code": code})  # http로 받은 기기 쿠키는 그대로 쓴다
    assert res.status_code == 200 and "secure" in res.headers["set-cookie"].lower()


def test_a_wrong_code_counts_down_and_five_lock_it(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    right = mailed_code(world)
    wrong = "000000" if right != "000000" else "111111"
    for left in (4, 3, 2, 1):
        res = client.post(url(token, "/code"), json={"email": EMAIL, "code": wrong})
        detail = res.json()["detail"]
        assert (res.status_code, detail["field"], detail["outcome"], detail["remaining"]) == (422, "code", "wrong", left)
        assert f"{left}번 더" in detail["message"]
    assert client.post(url(token, "/code"), json={"email": EMAIL, "code": wrong}).json()["detail"]["outcome"] == "locked"
    assert client.post(url(token, "/code"), json={"email": EMAIL, "code": right}).status_code == 422
    assert count(world, "assistant_logins") == 0


def test_a_code_typed_on_another_device_is_refused_without_using_a_try(world, course):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    stranger = visitor(world)  # 기기 쿠키 없음
    res = stranger.post(url(token, "/code"), json={"email": EMAIL, "code": code})
    assert (res.status_code, res.json()["detail"]["outcome"]) == (422, "other_device")
    other_device = visitor(world)
    other_device.get(url(token))  # 다른 기기 쿠키
    assert other_device.post(url(token, "/code"), json={"email": EMAIL, "code": code}).json()["detail"]["outcome"] == "other_device"
    assert rows(world, "SELECT attempts, status FROM assistant_challenges") == [(0, "active")]
    assert count(world, "assistant_logins") == 0
    assert client.post(url(token, "/code"), json={"email": EMAIL, "code": code}).status_code == 200


@pytest.mark.parametrize("code", [None, 123456, "12ab56", "12345"])
def test_a_malformed_code_is_explained_and_costs_nothing(world, course, code):
    _prof, _cid, token, _aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    res = client.post(url(token, "/code"), json={"email": EMAIL, "code": code})
    assert res.status_code == 422 and res.json()["detail"]["outcome"] == "bad_format"
    assert rows(world, "SELECT attempts FROM assistant_challenges") == [(0,)]


def test_an_assistant_removed_after_asking_for_a_code_cannot_use_it(world, course):
    prof, cid, token, aid = course
    client = visitor(world)
    client.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    prof.delete(f"/api/classrooms/{cid}/assistants/{aid}")
    res = client.post(url(token, "/code"), json={"email": EMAIL, "code": code})
    assert (res.status_code, res.json()["detail"]) == (422, {"field": "email", "message": NOT_REGISTERED})
    assert count(world, "assistant_logins") == 0


def test_the_code_must_belong_to_the_same_assistant_not_just_the_same_classroom(world, course):
    prof, cid, token, _aid = course
    register(prof, cid, "박조교", "second@x.kr")
    first = visitor(world)
    first.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    second = visitor(world)
    second.post(url(token, "/email"), json={"email": "second@x.kr"})
    res = second.post(url(token, "/code"), json={"email": "second@x.kr", "code": code})  # 다른 조교의 코드
    assert res.status_code == 422 and res.json()["detail"]["outcome"] == "wrong"


# --- 내 상태 ------------------------------------------------------------------------------------------------------


def test_me_tells_whether_this_device_is_already_in(world, course):
    prof, cid, token, aid = course
    client = visitor(world)
    assert client.get(url(token, "/me")).json() == {"state": "login"}
    client.post(url(token, "/email"), json={"email": EMAIL})
    client.post(url(token, "/code"), json={"email": EMAIL, "code": mailed_code(world)})
    assert client.get(url(token, "/me")).json() == {"state": "entered", "classroom_id": cid}
    assert visitor(world).get(url(token, "/me")).json() == {"state": "login"}  # 다른 기기
    prof.post(f"/api/classrooms/{cid}/assistants/{aid}/logout")
    assert client.get(url(token, "/me")).json() == {"state": "login"}


def test_me_does_not_accept_the_cookie_of_another_classroom(world, course):
    prof, _cid, token, _aid = course
    other_cid = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    register(prof, other_cid, "이조교", EMAIL)
    other_token = assistant_link(prof, other_cid)
    client, _ = enter_as_assistant(world, token)
    assert client.get(url(other_token, "/me")).json() == {"state": "login"}  # 이 강좌의 쿠키는 다른 강좌에서 쓰이지 않는다
    assert client.get(url(token, "/me")).json()["state"] == "entered"


def test_a_removed_assistants_me_is_login(world, course):
    prof, cid, token, aid = course
    client, _ = enter_as_assistant(world, token)
    prof.delete(f"/api/classrooms/{cid}/assistants/{aid}")
    assert client.get(url(token, "/me")).json() == {"state": "login"}


# --- 끝에서 끝까지: 입장 API가 심은 쿠키를 T016의 권한 판단이 읽는다 --------------------------------------------------


def test_the_cookie_made_by_entry_is_the_one_the_authz_reads(world, course):
    prof, cid, token, _aid = course
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    ta, entered_cid = enter_as_assistant(world, token)
    assert entered_cid == cid
    allowed = ta.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes")  # quiz.read: 조교에게 열려 있다
    assert allowed.status_code == 200
    denied = ta.get(f"/api/classrooms/{cid}/roster")  # 교수 전용: 같은 요청자가 조교로 판정돼 거절된다
    assert (denied.status_code, denied.json()["detail"]) == (403, NO_PERMISSION)
    ta.cookies.clear()
    assert ta.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes").status_code == 401


def test_the_assistant_cookie_never_works_in_another_classroom(world, course):
    prof, _cid, token, _aid = course
    other_cid = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    other_sid = prof.post(f"/api/classrooms/{other_cid}/sessions", json={"title": "1회차"}).json()["id"]
    ta, _ = enter_as_assistant(world, token)
    assert ta.get(f"/api/classrooms/{other_cid}/sessions/{other_sid}/quizzes").status_code == 401


# --- 이중 신분 (AC23, plan 위험 3) ------------------------------------------------------------------------------------

STUDENT_TABLES = (
    "accounts", "memberships", "member_identities", "classroom_verifications", "device_logins", "roster_entries",
    "login_challenges", "join_requests", "attendance_marks", "attendance_requests", "attendance_decisions",
    "chat_messages",
)


def tallies(world):
    return {t: count(world, t) for t in STUDENT_TABLES}


def test_entering_as_an_assistant_creates_nothing_on_the_student_side(world, course):
    prof, cid, token, _aid = course
    prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": "1", "name": "김철수", "email": EMAIL})  # 같은 이메일의 수강생
    before = tallies(world)
    client, _ = enter_as_assistant(world, token)
    client.get(url(token, "/me"))
    assert tallies(world) == before  # 학생 계정·멤버십·닉네임·출석 대상이 생기지 않는다


def both(world, prof, cid, token):
    """같은 이메일의 수강생이면서 조교인 사람. (학생 입장 링크, 학생 기기, 조교 기기)."""
    prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": "1", "name": "김철수", "email": EMAIL})
    student_token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    student = world.client()
    submit(student, student_token, request_code(world, student, student_token, EMAIL), EMAIL)
    assert student.post(f"/api/join/{student_token}/enter", headers=ORIGIN).status_code == 200
    world.clock.advance(seconds=1)
    assistant, _ = enter_as_assistant(world, token)
    return student_token, student, assistant


def student_still_in(student, student_token):
    return student.get(f"/api/join/{student_token}/me").json()["state"] == "entered"


def assistant_still_in(assistant, cid, sid):
    return assistant.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes").status_code == 200


@pytest.fixture
def dual(world, course):
    prof, cid, token, aid = course
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    student_token, student, assistant = both(world, prof, cid, token)
    assert student_still_in(student, student_token) and assistant_still_in(assistant, cid, sid)
    return prof, cid, sid, token, aid, student_token, student, assistant


def test_challenges_of_the_same_email_do_not_disturb_each_other(world, course):
    prof, cid, token, _aid = course
    prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": "1", "name": "김철수", "email": EMAIL})
    student_token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    student, assistant = world.client(), visitor(world)
    assert student.post(f"/api/join/{student_token}/email", json={"email": EMAIL}, headers=ORIGIN).status_code == 200
    # 같은 순간에 조교도 코드를 받을 수 있다(60초 대기는 따로 센다)
    assert assistant.post(url(token, "/email"), json={"email": EMAIL}).status_code == 200
    assert (count(world, "login_challenges"), count(world, "assistant_challenges")) == (1, 1)
    world.app.state.mail_worker.process_due()
    codes = {m.subject.startswith("조교"): m for m in world.app.state.mailer.sent}
    assert set(codes) == {True, False}
    assert rows(world, "SELECT status FROM login_challenges") == [("active",)]
    assert rows(world, "SELECT status FROM assistant_challenges") == [("active",)]


def test_logging_the_assistant_out_leaves_the_student_alone(world, dual):
    prof, cid, sid, _token, aid, student_token, student, assistant = dual
    before = tallies(world)
    assert prof.post(f"/api/classrooms/{cid}/assistants/{aid}/logout").status_code == 200
    assert not assistant_still_in(assistant, cid, sid)
    assert student_still_in(student, student_token) and tallies(world) == before
    assert rows(world, "SELECT COUNT(*) FROM device_logins WHERE revoked_at IS NOT NULL") == [(0,)]


def test_removing_the_assistant_leaves_the_student_and_the_roster_alone(world, dual):
    prof, cid, sid, _token, aid, student_token, student, assistant = dual
    before = tallies(world)
    assert prof.delete(f"/api/classrooms/{cid}/assistants/{aid}").status_code == 200
    assert not assistant_still_in(assistant, cid, sid)
    assert student_still_in(student, student_token) and tallies(world) == before
    assert rows(world, "SELECT COUNT(*) FROM roster_entries WHERE removed_at IS NULL") == [(1,)]


def test_removing_or_logging_out_the_student_leaves_the_assistant_alone(world, dual):
    prof, cid, sid, token, _aid, student_token, student, assistant = dual
    entry = rows(world, "SELECT id FROM roster_entries")[0][0]
    assert prof.post(f"/api/classrooms/{cid}/roster/{entry}/revoke-login").status_code == 200
    assert not student_still_in(student, student_token)
    assert assistant_still_in(assistant, cid, sid)
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entry}").status_code == 200
    assert student.post(f"/api/join/{student_token}/email", json={"email": EMAIL}, headers=ORIGIN).json()["next"] != "code"
    assert assistant_still_in(assistant, cid, sid)
    assert assistant.get(url(token, "/me")).json()["state"] == "entered"


def test_one_browser_with_both_cookies_acts_by_the_role_it_declares(world, dual):
    _prof, cid, sid, token, _aid, student_token, student, _assistant_browser = dual
    # 학생 쿠키를 가진 같은 브라우저에 조교 쿠키를 얹는다
    cookie = authz.assistant_cookie(cid)
    browser = student
    world.clock.advance(seconds=61)  # 같은 조교의 다시 받기 대기(60초)가 지나야 새 기기에서 받을 수 있다
    ta, _ = enter_as_assistant(world, token, client=world.client())  # 별도 기기에서 받은 조교 쿠키
    browser.cookies.set(cookie, ta.cookies.get(cookie))
    browser.headers.update(ORIGIN)
    assert browser.get(f"/api/join/{student_token}/me").json()["state"] == "entered"  # 헤더가 없으면 학생 화면이다
    quizzes = f"/api/classrooms/{cid}/sessions/{sid}/quizzes"
    assert browser.get(quizzes).status_code in (401, 403)  # 학생은 퀴즈 관리 목록을 못 본다(조교 쿠키만으로는 조교가 아니다)
    assert browser.get(quizzes, headers=ASSISTANT_HEADER).status_code == 200  # 조교로 밝히면 조교다
    ta.cookies.clear()
    browser.cookies.set(cookie, "bogus")
    assert browser.get(quizzes, headers=ASSISTANT_HEADER).status_code == 401  # 조교로 밝혔는데 쿠키가 틀리면 학생으로 떨어지지 않는다


# --- 교차 사이트 입장 요청 (plan 위험 3) --------------------------------------------------------------------------


@pytest.mark.parametrize("origin", [None, "https://evil.example", "null", "http://localhost:8000.evil.example"])
def test_a_cross_site_entry_request_is_refused_and_changes_nothing(world, course, origin):
    _prof, _cid, token, _aid = course
    inside = visitor(world)
    inside.post(url(token, "/email"), json={"email": EMAIL})
    code = mailed_code(world)
    before = (count(world, "assistant_challenges"), count(world, "mail_outbox"), count(world, "assistant_logins"), rows(world, "SELECT attempts, professor_notified_at FROM assistant_challenges"))
    headers = {} if origin is None else {"Origin": origin}
    attacker = world.client()
    for tail, payload in (
        ("/email", {"email": EMAIL}), ("/resend", {"email": EMAIL}), ("/notify-professor", {"email": EMAIL}),
        ("/code", {"email": EMAIL, "code": code}),
    ):
        res = attacker.post(url(token, tail), json=payload, headers=headers)
        assert (res.status_code, res.json()["detail"]) == (403, BAD_ORIGIN), tail
    after = (count(world, "assistant_challenges"), count(world, "mail_outbox"), count(world, "assistant_logins"), rows(world, "SELECT attempts, professor_notified_at FROM assistant_challenges"))
    assert after == before
