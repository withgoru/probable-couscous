"""007 T017: 조교 등록·해제·로그인 끊기·초대 링크·대기 코드 API(AC18, AC19, AC21, AC22, AC29, C5~C8, C12, C13).

권한은 `assistant.manage`(소유 교수만). 쓰기는 보관된 강좌에서 409. 기록(events)에는 조교 번호만 남고 이메일이 없다(C7).
"""

import sqlite3

import pytest
from assistant_world import (
    assistant_client,
    assistant_link,
    new_course,
    register,
    seed_assistant,
    seed_challenge,
)
from conftest import ORIGIN

DUPLICATE = "이미 등록된 조교 이메일입니다."
FULL = "조교는 강좌당 최대 5명까지 등록할 수 있습니다."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def base(cid):
    return f"/api/classrooms/{cid}/assistants"


def events(world, cid, like="assistant_%"):
    with world.db() as db:
        return [dict(r) for r in db.execute("SELECT * FROM events WHERE classroom_id = ? AND type LIKE ? ORDER BY id", (cid, like))]


def one(world, sql, *params):
    with world.db() as db:
        return db.execute(sql, params).fetchone()


@pytest.fixture
def course(world):
    prof, cid = new_course(world)
    return prof, cid


@pytest.fixture
def published(world, monkeypatch):
    """발행을 가로챈다. 발행하는 순간 DB에 무엇이 커밋돼 있었는지도 함께 남긴다(커밋 뒤에 발행하는지 확인하려고)."""
    seen = []
    bus = world.app.state.bus
    original = bus.publish

    def spy(room, event):
        with world.db() as db:
            removed = {r["id"]: r["removed_at"] for r in db.execute("SELECT id, removed_at FROM classroom_assistants")}
            live_logins = db.execute("SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL").fetchone()[0]
        seen.append({"room": room, "event": dict(event), "removed": removed, "live_logins": live_logins})
        original(room, event)

    monkeypatch.setattr(bus, "publish", spy)
    return seen


# --- 등록과 목록 (AC18) ----------------------------------------------------------------------------------------


def test_register_trims_and_normalizes_and_lists(world, course):
    prof, cid = course
    res = prof.post(base(cid), json={"name": "  이조교 ", "email": "  TA@X.kr "})
    assert res.status_code == 201
    body = res.json()
    assert (body["name"], body["email"]) == ("이조교", "ta@x.kr")
    listed = prof.get(base(cid))
    assert listed.status_code == 200
    (item,) = listed.json()["items"]
    assert {k: item[k] for k in ("id", "name", "email", "signed_in")} == {
        "id": body["id"], "name": "이조교", "email": "ta@x.kr", "signed_in": False,
    }
    assert one(world, "SELECT email_norm FROM classroom_assistants WHERE id = ?", body["id"])[0] == "ta@x.kr"


@pytest.mark.parametrize("name", ["", "   ", None, 7, "가" * 51])
def test_the_name_must_be_one_to_fifty_characters(world, course, name):
    prof, cid = course
    res = prof.post(base(cid), json={"name": name, "email": "ta@x.kr"})
    assert res.status_code == 422 and res.json()["detail"]["field"] == "name"
    assert one(world, "SELECT COUNT(*) FROM classroom_assistants")[0] == 0


@pytest.mark.parametrize("name", ["가", "가" * 50])
def test_the_name_limits_are_inclusive(course, name):
    prof, cid = course
    assert prof.post(base(cid), json={"name": name, "email": "ta@x.kr"}).status_code == 201


@pytest.mark.parametrize("email", ["", "  ", None, 3, "no-at-sign", "a@b"])
def test_the_email_must_look_like_an_email(world, course, email):
    prof, cid = course
    res = prof.post(base(cid), json={"name": "이조교", "email": email})
    assert res.status_code == 422 and res.json()["detail"]["field"] == "email"


def test_an_active_duplicate_email_is_refused_ignoring_case_and_spaces(course):
    prof, cid = course
    register(prof, cid, email="ta@x.kr")
    res = prof.post(base(cid), json={"name": "다른 사람", "email": " TA@x.KR "})
    assert (res.status_code, res.json()["detail"]) == (409, {"field": "email", "message": DUPLICATE})


def test_the_same_email_may_be_an_assistant_of_two_classrooms(world, course):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    register(prof, cid)
    register(prof, other)  # 강좌마다 따로다(C5)


def test_a_removed_email_can_be_registered_again_as_a_new_assistant(course):
    prof, cid = course
    first = register(prof, cid)
    assert prof.delete(f"{base(cid)}/{first}").status_code == 200
    second = register(prof, cid)
    assert second != first
    assert [i["id"] for i in prof.get(base(cid)).json()["items"]] == [second]  # 해제한 조교는 목록에 없다


def test_the_sixth_active_assistant_is_refused_and_a_removal_frees_a_slot(world, course):
    prof, cid = course
    ids = [register(prof, cid, name=f"조교{i}", email=f"ta{i}@x.kr") for i in range(5)]
    res = prof.post(base(cid), json={"name": "여섯째", "email": "ta5@x.kr"})
    assert (res.status_code, res.json()["detail"]) == (409, {"field": None, "message": FULL})
    assert one(world, "SELECT COUNT(*) FROM classroom_assistants WHERE removed_at IS NULL")[0] == 5
    assert prof.delete(f"{base(cid)}/{ids[0]}").status_code == 200
    assert prof.post(base(cid), json={"name": "여섯째", "email": "ta5@x.kr"}).status_code == 201


def test_the_duplicate_message_wins_over_the_cap_when_both_apply(course):
    prof, cid = course
    for i in range(5):
        register(prof, cid, name=f"조교{i}", email=f"ta{i}@x.kr")
    res = prof.post(base(cid), json={"name": "또", "email": "ta0@x.kr"})
    assert res.json()["detail"]["message"] == DUPLICATE


def test_the_database_enforces_the_cap_too(world, course):
    prof, cid = course
    for i in range(5):
        register(prof, cid, name=f"조교{i}", email=f"ta{i}@x.kr")
    with world.db() as db, pytest.raises(sqlite3.IntegrityError, match="최대 5명"):
        db.execute(
            "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at) VALUES (?, 'x', 'six@x.kr', '2026-03-01')",
            (cid,),
        )


def test_the_cap_is_counted_per_classroom(course):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    for i in range(5):
        register(prof, cid, name=f"조교{i}", email=f"ta{i}@x.kr")
    assert prof.post(base(other), json={"name": "조교", "email": "ta9@x.kr"}).status_code == 201


def test_registering_is_recorded_with_the_assistant_number_and_no_email(world, course):
    prof, cid = course
    aid = register(prof, cid, name="이조교", email="ta@x.kr")
    (event,) = events(world, cid, "assistant_added")
    assert (event["actor_kind"], event["actor_ref"], event["subject_roster_entry_id"]) == ("professor", 101, None)
    assert event["payload"] == f'{{"assistant_id": {aid}}}'
    assert "@" not in str(events(world, cid)) and "이조교" not in str(events(world, cid))  # C7


def test_the_list_says_who_is_signed_in(world, course):
    prof, cid = course
    a = register(prof, cid, email="a@x.kr")
    b = register(prof, cid, email="b@x.kr")
    with world.db() as db:
        seed_assistant(world, cid)  # 다른 조교(자기 로그인을 가진)는 이 두 조교와 무관하다
        device = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES ('d-list', '2026-03-01')").lastrowid
        db.execute(
            "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at) "
            "VALUES (?, ?, ?, 'h-list', 1, '2026-03-01')",
            (cid, a, device),
        )
        db.execute(
            "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at, revoked_at) "
            "VALUES (?, ?, ?, 'h-list2', 1, '2026-03-01', '2026-03-01')",
            (cid, b, device),
        )
    signed = {i["id"]: i["signed_in"] for i in prof.get(base(cid)).json()["items"]}
    assert (signed[a], signed[b]) == (True, False)


def test_an_expired_login_does_not_count_as_signed_in(world, course):
    prof, cid = course
    aid, _ = seed_assistant(world, cid, expires_at="2026-03-01T08:00:00+00:00")
    (item,) = [i for i in prof.get(base(cid)).json()["items"] if i["id"] == aid]
    assert item["signed_in"] is False


# --- 보관된 강좌: 읽기만 (AC18) ---------------------------------------------------------------------------------


def test_an_archived_classroom_can_be_read_but_not_written(world, course):
    prof, cid = course
    aid = register(prof, cid)
    token = assistant_link(prof, cid)
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
    assert prof.get(base(cid)).status_code == 200
    assert prof.get(base(cid) + "/invite").status_code == 200
    assert prof.get(base(cid) + "/pending-codes").status_code == 200
    before = events(world, cid)
    for res in (
        prof.post(base(cid), json={"name": "새", "email": "new@x.kr"}),
        prof.delete(f"{base(cid)}/{aid}"),
        prof.post(f"{base(cid)}/{aid}/logout"),
        prof.post(base(cid) + "/invite/regenerate"),
    ):
        assert res.status_code == 409, res.text
        assert "보관" in res.json()["detail"]
    assert events(world, cid) == before
    assert one(world, "SELECT removed_at FROM classroom_assistants WHERE id = ?", aid)[0] is None
    assert one(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid)[0] == token


# --- 해제 (AC22) -----------------------------------------------------------------------------------------------


def test_removing_ends_sessions_and_codes_records_and_announces_after_the_commit(world, course, published):
    prof, cid = course
    aid, _token = seed_assistant(world, cid)
    challenge, _ = seed_challenge(world, cid, aid)
    res = prof.delete(f"{base(cid)}/{aid}")
    assert (res.status_code, res.json()) == (200, {"id": aid, "removed": True})
    assert one(world, "SELECT removed_at FROM classroom_assistants WHERE id = ?", aid)[0] is not None
    assert one(world, "SELECT revoked_at FROM assistant_logins WHERE assistant_id = ?", aid)[0] is not None
    assert one(world, "SELECT status FROM assistant_challenges WHERE id = ?", challenge)[0] == "superseded"
    (event,) = events(world, cid, "assistant_removed")
    assert (event["actor_kind"], event["actor_ref"], event["payload"]) == ("professor", 101, f'{{"assistant_id": {aid}}}')
    (hit,) = [p for p in published if p["event"]["type"] == "assistant_revoked"]
    assert hit["room"] == f"class:{cid}"
    assert hit["event"] == {"type": "assistant_revoked", "assistant_id": aid, "reason": "assistant_removed"}
    assert hit["removed"][aid] is not None and hit["live_logins"] == 0  # 발행할 때 이미 커밋돼 있었다


def test_a_removed_assistants_cookie_stops_working_at_once(world, course):
    prof, cid = course
    aid, token = seed_assistant(world, cid)
    ta = assistant_client(world, cid, token)
    assert ta.get(f"/api/classrooms/{cid}/sessions/1/attendance").status_code != 401  # 로그인은 인정된다(404 등)
    assert prof.delete(f"{base(cid)}/{aid}").status_code == 200
    assert ta.get(f"/api/classrooms/{cid}/sessions/1/attendance").status_code == 401


def test_removing_tells_the_professor_screen_when_a_notified_code_goes_away(world, course, published):
    prof, cid = course
    aid, _ = seed_assistant(world, cid)
    challenge, _ = seed_challenge(world, cid, aid, notified=True)
    prof.delete(f"{base(cid)}/{aid}")
    updated = [p for p in published if p["event"]["type"] == "assistant_pending.updated"]
    assert [(u["room"], u["event"]["id"]) for u in updated] == [(f"admin:{cid}", challenge)]


@pytest.mark.parametrize("method", ["delete", "logout"])
def test_an_unknown_removed_or_other_classrooms_assistant_is_404_and_untouched(world, course, method):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    foreign, _token = seed_assistant(world, other)
    gone = register(prof, cid, email="gone@x.kr")
    assert prof.delete(f"{base(cid)}/{gone}").status_code == 200

    def call(aid):
        if method == "delete":
            return prof.delete(f"{base(cid)}/{aid}")
        return prof.post(f"{base(cid)}/{aid}/logout")

    before = events(world, other)
    for aid in (99999, gone, foreign):  # 없는 번호, 이미 해제한 조교, 다른 강좌의 조교(C5)
        assert call(aid).status_code == 404
    assert one(world, "SELECT removed_at, (SELECT revoked_at FROM assistant_logins WHERE assistant_id = ?) FROM classroom_assistants WHERE id = ?", foreign, foreign)[:] == (None, None)
    assert events(world, other) == before
    assert not [e for e in events(world, cid) if e["type"] == "assistant_logout"]


# --- 로그인 끊기 (AC22) ----------------------------------------------------------------------------------------


def test_logout_revokes_every_device_but_keeps_the_assistant_registered(world, course, published):
    prof, cid = course
    aid, _token = seed_assistant(world, cid)
    second = seed_assistant(world, cid)[0]  # 다른 조교의 세션은 그대로여야 한다
    other_login = one(world, "SELECT revoked_at FROM assistant_logins WHERE assistant_id = ?", second)
    assert other_login[0] is None
    challenge, _ = seed_challenge(world, cid, aid)
    res = prof.post(f"{base(cid)}/{aid}/logout")
    assert (res.status_code, res.json()) == (200, {"id": aid, "revoked": True})
    assert one(world, "SELECT removed_at FROM classroom_assistants WHERE id = ?", aid)[0] is None
    assert one(world, "SELECT COUNT(*) FROM assistant_logins WHERE assistant_id = ? AND revoked_at IS NULL", aid)[0] == 0
    assert one(world, "SELECT revoked_at FROM assistant_logins WHERE assistant_id = ?", second)[0] is None
    assert one(world, "SELECT status FROM assistant_challenges WHERE id = ?", challenge)[0] == "superseded"
    (event,) = events(world, cid, "assistant_logout")
    assert (event["actor_kind"], event["actor_ref"], event["payload"]) == ("professor", 101, f'{{"assistant_id": {aid}}}')
    (hit,) = [p for p in published if p["event"]["type"] == "assistant_revoked"]
    assert hit["event"] == {"type": "assistant_revoked", "assistant_id": aid, "reason": "assistant_signed_out"}
    assert hit["live_logins"] == 1  # 다른 조교의 로그인만 남아 있다. 발행은 커밋 뒤


def test_logout_without_a_live_login_is_a_409_and_records_nothing(world, course):
    prof, cid = course
    aid = register(prof, cid)
    res = prof.post(f"{base(cid)}/{aid}/logout")
    assert res.status_code == 409 and "로그인" in res.json()["detail"]
    assert events(world, cid, "assistant_logout") == []


# --- 권한 (C8) ------------------------------------------------------------------------------------------------


ROUTES = [
    ("get", ""), ("post", ""), ("get", "/invite"), ("post", "/invite/regenerate"), ("get", "/pending-codes"),
    ("delete", "/{a}"), ("post", "/{a}/logout"),
]


@pytest.mark.parametrize(("method", "tail"), ROUTES)
def test_only_the_owning_professor_may_manage_assistants(world, course, method, tail):
    _prof, cid = course
    aid, token = seed_assistant(world, cid)
    url = base(cid) + tail.replace("{a}", str(aid))
    payload = {"json": {"name": "새", "email": "new@x.kr"}} if (method, tail) == ("post", "") else {}
    anonymous = getattr(world.client(), method)(url, headers=ORIGIN, **payload)
    assert anonymous.status_code == 401
    other_prof = world.client("lee")
    stranger = getattr(other_prof, method)(url, headers=ORIGIN, **payload)
    assert stranger.status_code == 403
    ta = assistant_client(world, cid, token)  # 조교 본인도 조교를 관리하지 못한다(AC28)
    res = getattr(ta, method)(url, **payload)
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)


# --- 입장 링크 (AC19) ------------------------------------------------------------------------------------------


def test_the_invite_link_is_null_until_made_and_separate_from_the_student_link(world, course):
    prof, cid = course
    assert prof.get(base(cid) + "/invite").json() == {"token": None, "url": None}
    made = prof.post(base(cid) + "/invite/regenerate").json()
    assert made["url"] == f"http://localhost:8000/assistant/join/{made['token']}"
    assert prof.get(base(cid) + "/invite").json() == made
    student_token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    assert made["token"] != student_token
    # 두 열쇠는 서로를 풀지 못한다
    assert one(world, "SELECT id FROM classrooms WHERE invite_token = ?", made["token"]) is None
    assert one(world, "SELECT id FROM classrooms WHERE assistant_invite_token = ?", student_token) is None


def test_regenerating_replaces_the_token_and_leaves_the_student_link_alone(world, course):
    prof, cid = course
    first = assistant_link(prof, cid)
    student_token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    second = assistant_link(prof, cid)
    assert second != first
    assert one(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid)[0] == second
    assert prof.get(f"/api/classrooms/{cid}/invite").json()["token"] == student_token
    assert prof.post(f"/api/classrooms/{cid}/invite/regenerate").status_code == 200  # 학생 링크 재발급도 조교 링크를 건드리지 않는다
    assert one(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid)[0] == second


def test_the_link_is_per_classroom_and_never_collides(course):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    assert assistant_link(prof, cid) != assistant_link(prof, other)


def test_the_link_response_is_not_cached(course):
    prof, cid = course
    assistant_link(prof, cid)
    assert prof.get(base(cid) + "/invite").headers["cache-control"] == "no-store"


def test_a_token_collision_is_retried(world, course, monkeypatch):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    taken = assistant_link(prof, other)
    import secrets as real

    values = iter([taken, "fresh-token-ok"])
    monkeypatch.setattr(real, "token_urlsafe", lambda n=16: next(values))
    assert prof.post(base(cid) + "/invite/regenerate").json()["token"] == "fresh-token-ok"


def test_cloning_copies_neither_assistants_nor_the_assistant_link(world, course):
    prof, cid = course
    register(prof, cid)
    assistant_link(prof, cid)
    clone = prof.post(f"/api/classrooms/{cid}/clone", json={"name": "복제"})
    assert clone.status_code == 201
    new_id = clone.json()["id"]
    assert prof.get(base(new_id)).json()["items"] == []
    assert prof.get(base(new_id) + "/invite").json() == {"token": None, "url": None}
    assert one(world, "SELECT COUNT(*) FROM classroom_assistants WHERE classroom_id = ?", new_id)[0] == 0


# --- 대기 코드 (AC21, C12) -------------------------------------------------------------------------------------


def test_pending_codes_show_computed_codes_and_record_every_viewing(world, course):
    prof, cid = course
    a, _ = seed_assistant(world, cid, name="이조교")
    b, _ = seed_assistant(world, cid, name="박조교")
    ca, code_a = seed_challenge(world, cid, a)
    cb, code_b = seed_challenge(world, cid, b)
    res = prof.get(base(cid) + "/pending-codes")
    assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
    items = {i["id"]: i for i in res.json()["items"]}
    assert {i: (v["name"], v["code"], v["status"]) for i, v in items.items()} == {
        ca: ("이조교", code_a, "waiting"), cb: ("박조교", code_b, "waiting"),
    }
    assert all(v["expires_at"] and v["notified_at"] for v in items.values())
    viewed = events(world, cid, "assistant_code_viewed")
    assert sorted(e["payload"] for e in viewed) == sorted([f'{{"assistant_id": {a}}}', f'{{"assistant_id": {b}}}'])
    assert all((e["actor_kind"], e["actor_ref"], e["subject_roster_entry_id"]) == ("professor", 101, None) for e in viewed)
    prof.get(base(cid) + "/pending-codes")  # 볼 때마다 기록된다
    assert len(events(world, cid, "assistant_code_viewed")) == 4
    assert "@" not in res.text


def test_pending_codes_hide_unnotified_superseded_removed_and_other_classrooms(world, course):
    prof, cid = course
    other = prof.post("/api/classrooms", json={"name": "알고리즘"}).json()["id"]
    a, _ = seed_assistant(world, cid)
    seed_challenge(world, cid, a, notified=False)
    seed_challenge(world, cid, a, status="superseded")
    gone, _ = seed_assistant(world, cid, removed=True)
    seed_challenge(world, cid, gone)
    foreign, _ = seed_assistant(world, other)
    seed_challenge(world, other, foreign)
    assert prof.get(base(cid) + "/pending-codes").json() == {"items": []}
    assert events(world, cid, "assistant_code_viewed") == []


def test_used_and_expired_codes_show_their_state_without_the_code_or_a_record(world, course):
    prof, cid = course
    a, _ = seed_assistant(world, cid)
    used, _ = seed_challenge(world, cid, a, status="used")
    world.clock.advance(seconds=1)
    old, _ = seed_challenge(world, cid, a, minutes=1)
    world.clock.advance(seconds=120)
    items = {i["id"]: i for i in prof.get(base(cid) + "/pending-codes").json()["items"]}
    assert items[used]["status"] == "used" and "code" not in items[used]
    assert items[old]["status"] == "expired" and "code" not in items[old]
    assert events(world, cid, "assistant_code_viewed") == []


def test_the_code_is_not_shown_when_the_record_cannot_be_written(world, course, monkeypatch):
    prof, cid = course
    a, _ = seed_assistant(world, cid)
    seed_challenge(world, cid, a)
    from app import events as events_module

    def boom(*_a, **_k):
        raise RuntimeError("기록 실패")

    monkeypatch.setattr(events_module, "record_event", boom)
    with pytest.raises(RuntimeError):
        prof.get(base(cid) + "/pending-codes")  # 기록하지 못하면 코드를 보여 주지 않는다(C6)


def test_waiting_counts_notified_assistant_codes_without_a_record(world, course):
    prof, cid = course
    a, _ = seed_assistant(world, cid)
    assert prof.get(f"/api/classrooms/{cid}/waiting").json()["assistant_codes"] == 0
    seed_challenge(world, cid, a)
    seed_challenge(world, cid, a, notified=False)
    world.clock.advance(seconds=1)
    seed_challenge(world, cid, a, status="superseded")
    res = prof.get(f"/api/classrooms/{cid}/waiting")
    assert res.json() == {"join_requests": 0, "pending_auth": 0, "assistant_codes": 1}
    assert events(world, cid, "assistant_code_viewed") == []
    world.clock.advance(seconds=3600)
    assert prof.get(f"/api/classrooms/{cid}/waiting").json()["assistant_codes"] == 0  # 만료되면 세지 않는다


# --- 수업 방 발행이 다른 화면으로 새지 않는다 (C9) ----------------------------------------------------------------


def received_until_marker(ws, marker):
    """이 연결이 마커를 받을 때까지 받은 메시지. 마커는 방에 한 번만 발행해 모든 연결이 같은 지점을 읽는다."""
    got = []
    while True:
        message = ws.receive_json()
        if message == marker:
            return got
        got.append(message)


@pytest.mark.constitution
@pytest.mark.parametrize("how", ["remove", "logout"])
def test_assistant_revoked_never_reaches_professor_projector_or_student_screens(world, how):
    """조교를 닫는 발행은 그 조교 연결에만 뜻이 있다(T021이 닫는다). 그 전에도 다른 화면에는 어떤 모양으로도 가지 않는다."""
    from test_class_ws import connect, live_class

    from app.realtime import class_room

    prof, cid, _sid, _token, student = live_class(world)
    prof.headers.update(ORIGIN)
    aid, _ = seed_assistant(world, cid)
    start_marker, end_marker = {"type": "marker", "n": 1}, {"type": "marker", "n": 2}
    with connect(prof, cid) as p, connect(prof, cid, role="projector") as pj, connect(student, cid) as s:
        for ws in (p, pj, s):
            ws.receive_json()  # ready
        world.app.state.bus.publish(class_room(cid), start_marker)
        for ws in (p, pj, s):
            received_until_marker(ws, start_marker)  # 시작 때의 현황을 비운다
        res = prof.delete(f"{base(cid)}/{aid}") if how == "remove" else prof.post(f"{base(cid)}/{aid}/logout")
        assert res.status_code == 200, res.text
        world.app.state.bus.publish(class_room(cid), end_marker)
        for ws in (p, pj, s):
            got = received_until_marker(ws, end_marker)
            assert all("assistant" not in str(m) for m in got), got


def test_the_database_layers_are_mapped_to_the_same_messages_when_the_checks_are_skipped(world, course):
    """처리기의 사전 검사(중복·개수 질의)가 비껴가도(동시 요청 흉내) 트리거와 고유 색인이 같은 409 문구로 닫는다."""
    from app.db import get_db

    prof, cid = course
    for i in range(5):
        register(prof, cid, name=f"조교{i}", email=f"ta{i}@x.kr")

    class NoChecks:
        """사전 검사 질의를 빈 결과로 돌려주고 나머지는 그대로 실행하는 연결."""

        def __init__(self, db):
            self._db = db

        def execute(self, sql, params=()):
            if "SELECT 1 FROM classroom_assistants" in sql:
                return self._db.execute("SELECT 1 WHERE 0")
            if "SELECT COUNT(*) FROM classroom_assistants" in sql:
                return self._db.execute("SELECT 0")
            return self._db.execute(sql, params)

    db = world.db()
    world.app.dependency_overrides[get_db] = lambda: NoChecks(db)
    try:
        sixth = prof.post(base(cid), json={"name": "새", "email": "ta9@x.kr"})  # 개수 검사를 비껴가면 상한 트리거가 막는다
        assert (sixth.status_code, sixth.json()["detail"]["message"]) == (409, FULL)
        prof.delete(f"{base(cid)}/{one(world, 'SELECT id FROM classroom_assistants ORDER BY id LIMIT 1')[0]}")
        duplicate = prof.post(base(cid), json={"name": "새", "email": "ta1@x.kr"})  # 중복 검사를 비껴가면 고유 색인이 막는다
        assert (duplicate.status_code, duplicate.json()["detail"]["message"]) == (409, DUPLICATE)
    finally:
        world.app.dependency_overrides.clear()
        db.close()
    assert one(world, "SELECT COUNT(*) FROM classroom_assistants WHERE removed_at IS NULL")[0] == 4
