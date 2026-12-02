"""004 T011: 작성자 확인과 조회 기록 서버. AC26·AC27·AC28의 서버 쪽, AC29, AC30. 필수 회귀 C9.

- `POST /api/classrooms/{id}/identity-lookups {message_id, reason}` → 201 `{student_no, name, removed}`.
  한 트랜잭션에서 조회 기록을 먼저 쓰고 명단의 학번·이름을 읽는다. 커밋되지 않으면 결과를 돌려주지 않는다.
- `GET /api/classrooms/{id}/identity-lookups` → 조회 기록(최근 것부터). 학번·이름은 없다.
- 소유 교수만(`identity.lookup`). 보관된 강좌도 된다. 학생·프로젝터에는 아무것도 알리지 않는다.
"""

import contextlib

import pytest
from attendance_world import act, enroll, entered_student, make_classroom, make_session
from conftest import ORIGIN
from fastapi.testclient import TestClient
from test_chat_moderation import moderate
from test_chat_post import post, recorder
from test_class_ws import connect

from app import identity_lookups

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
NOT_FOUND = "찾을 수 없는 글입니다."
NO_REASON = "사유를 목록에서 골라 주세요."
NO_MESSAGE = "확인할 글을 골라 주세요."
REASONS = ["threat", "harassment", "self_harm", "illegal", "cheating"]


def lookup(client, cid, message_id, reason="threat", headers=ORIGIN):
    body = {"message_id": message_id}
    if reason is not None:
        body["reason"] = reason
    return client.post(f"/api/classrooms/{cid}/identity-lookups", json=body, headers=headers)


def history(client, cid):
    return client.get(f"/api/classrooms/{cid}/identity-lookups")


def lookup_rows(world, cid=None):
    sql = "SELECT classroom_id, session_id, message_id, reason, github_id FROM identity_lookups"
    rows = world.db().execute(sql + (" WHERE classroom_id = ?" if cid else "") + " ORDER BY id", (cid,) if cid else ())
    return [tuple(r) for r in rows.fetchall()]


def class_with_student(world, no="20261234", name="홍길동", email="hong@x.kr"):
    prof, cid = make_classroom(world)
    student = entered_student(world, prof, cid, email, no=no, name=name)
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    return prof, cid, sid, student


def safe_client(world, client):
    safe = TestClient(world.app, base_url="http://localhost:8000", raise_server_exceptions=False)
    for cookie in client.cookies.jar:
        safe.cookies.set(cookie.name, cookie.value, domain=cookie.domain, path=cookie.path)
    return safe


# --- 결과 ---------------------------------------------------------------------------------


def test_lookup_shows_one_students_number_and_name_and_records_it(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    res = lookup(prof, cid, mid, "harassment")
    assert res.status_code == 201, res.text
    assert res.json() == {"student_no": "20261234", "name": "홍길동", "removed": False}
    assert "hong@x.kr" not in res.text  # 이메일은 없다(AC26)
    assert lookup_rows(world) == [(cid, sid, mid, "harassment", 101)]


@pytest.mark.parametrize("reason", REASONS)
def test_every_reason_on_the_list_is_accepted(world, reason):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    assert lookup(prof, cid, mid, reason).status_code == 201
    assert [r[3] for r in lookup_rows(world)] == [reason]


def test_removed_student_is_marked(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    entry = prof.get(f"/api/classrooms/{cid}/roster").json()["entries"][0]["id"]
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entry}", headers=ORIGIN).status_code == 200
    assert lookup(prof, cid, mid).json() == {"student_no": "20261234", "name": "홍길동", "removed": True}


def test_hidden_and_waiting_messages_and_ended_or_archived_classes_can_be_looked_up(world):
    # 대상은 모든 회차의 학생 글(숨긴 글 포함, spec 결정). 끝난 회차와 보관된 강좌도 된다
    prof, cid, sid, student = class_with_student(world)
    waiting = post(student, cid, sid, key="a").json()["message"]["id"]
    assert lookup(prof, cid, waiting).status_code == 201
    world.clock.advance(seconds=5)
    hidden = post(student, cid, sid, key="b").json()["message"]["id"]
    moderate(prof, cid, sid, hidden)
    assert lookup(prof, cid, hidden).status_code == 201
    act(prof, cid, sid, "end")
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    assert lookup(prof, cid, hidden).json()["name"] == "홍길동"
    assert len(lookup_rows(world)) == 3


def test_looking_up_again_records_again(world):
    # AC27: 다시 보려면 다시 확인해야 하고, 다시 기록된다
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    lookup(prof, cid, mid, "threat")
    lookup(prof, cid, mid, "threat")
    assert len(lookup_rows(world)) == 2


def test_each_message_gives_its_own_writer(world):
    # 한 번에 글 하나의 작성자 한 명(C9)
    prof, cid = make_classroom(world)
    a = entered_student(world, prof, cid, "a@x.kr", no="1001", name="가학생")
    b = entered_student(world, prof, cid, "b@x.kr", no="1002", name="나학생")
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    ma = post(a, cid, sid).json()["message"]["id"]
    mb = post(b, cid, sid).json()["message"]["id"]
    assert lookup(prof, cid, ma).json()["name"] == "가학생"
    res = lookup(prof, cid, mb)
    assert res.json() == {"student_no": "1002", "name": "나학생", "removed": False}
    assert "가학생" not in res.text


# --- C9 필수 회귀: 사유 없이 실행되지 않는다 ------------------------------------------------------


@pytest.mark.constitution
@pytest.mark.parametrize("reason", [None, "", "rude", "THREAT", " threat", 1, ["threat"]])
def test_c9_no_reason_or_off_list_reason_gives_nothing_and_records_nothing(world, reason):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    body = {"message_id": mid} if reason is None else {"message_id": mid, "reason": reason}
    res = prof.post(f"/api/classrooms/{cid}/identity-lookups", json=body, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, NO_REASON)
    assert "홍길동" not in res.text and "20261234" not in res.text
    assert lookup_rows(world) == []


@pytest.mark.parametrize("message_id", [None, "1", True, 1.5])
def test_message_must_be_chosen(world, message_id):
    prof, cid, sid, student = class_with_student(world)
    post(student, cid, sid)
    body = {"reason": "threat"} if message_id is None else {"message_id": message_id, "reason": "threat"}
    res = prof.post(f"/api/classrooms/{cid}/identity-lookups", json=body, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, NO_MESSAGE)
    assert lookup_rows(world) == []


# --- C9 필수 회귀: 실행되면 기록이 남는다(기록 없이 결과 없음) ---------------------------------------


@pytest.mark.constitution
def test_c9_failing_to_write_the_record_gives_no_result(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    db = world.db()
    db.execute(
        "CREATE TRIGGER fail_lookup BEFORE INSERT ON identity_lookups BEGIN SELECT RAISE(ABORT, '디스크 오류'); END"
    )
    db.commit()
    res = lookup(safe_client(world, prof), cid, mid)
    assert res.status_code == 500
    assert "홍길동" not in res.text and "20261234" not in res.text
    assert lookup_rows(world) == []


@pytest.mark.constitution
def test_c9_failing_to_commit_gives_no_result(world, monkeypatch):
    # 기록을 쓰고 학번·이름을 읽은 뒤 커밋이 실패해도 결과는 나가지 않는다
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]

    @contextlib.contextmanager
    def commit_fails(conn):
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.execute("ROLLBACK")
        raise RuntimeError("커밋 실패")

    monkeypatch.setattr(identity_lookups, "transaction", commit_fails)
    res = lookup(safe_client(world, prof), cid, mid)
    assert res.status_code == 500
    assert "홍길동" not in res.text and "20261234" not in res.text
    assert lookup_rows(world) == []


@pytest.mark.constitution
def test_c9_the_record_is_written_before_the_identity_is_read(world, monkeypatch):
    # 같은 트랜잭션 안에서 기록이 먼저다(plan): 학번·이름을 읽는 순간 기록이 이미 있다
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    seen = []
    real = identity_lookups.identity.author_of

    def spy(db, classroom_id, membership_id):
        seen.append(db.execute("SELECT count(*) FROM identity_lookups").fetchone()[0])
        return real(db, classroom_id, membership_id)

    monkeypatch.setattr(identity_lookups.identity, "author_of", spy)
    assert lookup(prof, cid, mid).status_code == 201
    assert seen == [1]


def test_records_cannot_be_changed_or_deleted_through_the_api(world):
    # AC28: 고치거나 지우는 경로가 없다
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    lookup(prof, cid, mid)
    lid = history(prof, cid).json()["lookups"][0]["id"]
    for method in ("put", "patch", "delete"):
        res = getattr(prof, method)(f"/api/classrooms/{cid}/identity-lookups/{lid}", headers=ORIGIN)
        assert res.status_code in (404, 405)
        res = getattr(prof, method)(f"/api/classrooms/{cid}/identity-lookups", headers=ORIGIN)
        assert res.status_code == 405
    assert len(lookup_rows(world)) == 1


# --- C9 필수 회귀: 교수 외에는 접근할 수 없다 ------------------------------------------------------


@pytest.mark.constitution
def test_c9_others_cannot_look_up_or_read_the_history(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    lookup(prof, cid, mid)
    other_class_student = entered_student(world, *make_classroom(world, owner="lee", name="남의 강좌"), "z@x.kr")
    for client in (world.client("lee"), student, other_class_student):
        res = lookup(client, cid, mid)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
        assert "홍길동" not in res.text
        res = history(client, cid)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert lookup(world.client(), cid, mid).status_code == 401
    assert history(world.client(), cid).status_code == 401
    assert lookup(prof, cid, mid, headers={"Origin": "https://evil.example"}).status_code == 403
    assert len(lookup_rows(world)) == 1


@pytest.mark.constitution
def test_c9_others_are_refused_in_an_archived_classroom_too(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    act(prof, cid, sid, "end")
    prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN)
    for client in (world.client("lee"), student):
        assert lookup(client, cid, mid).status_code == 403
        assert history(client, cid).status_code == 403
    assert lookup_rows(world) == []


@pytest.mark.constitution
def test_c9_the_projector_connection_cannot_ask_for_a_lookup(world):
    # 프로젝터 화면은 교수 로그인으로 열린 WebSocket이다. 그 연결로는 작성자 확인을 요청할 수 없다
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    with connect(prof, cid, role="projector") as ws:
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"type": "identity.lookup", "message_id": mid, "reason": "threat", "req": "r1"})
        while (reply := ws.receive_json())["type"] != "error":
            pass
        assert reply["req"] == "r1"
    assert lookup_rows(world) == []


@pytest.mark.constitution
def test_c9_lookup_routes_go_through_authz():
    from app.authz import Action

    assert identity_lookups.LookupGuard.__metadata__[0].dependency.__authz_action__ is Action.IDENTITY_LOOKUP


# --- 대상 ---------------------------------------------------------------------------------


def test_professor_messages_and_other_classrooms_messages_are_not_found(world):
    prof, cid, sid, _student = class_with_student(world)
    own = post(prof, cid, sid, key="p").json()["message"]["id"]
    prof2, other = make_classroom(world, owner="lee", name="남의 강좌")
    s2 = entered_student(world, prof2, other, "o@x.kr", no="9999", name="남학생")
    other_sid = make_session(prof2, other)
    act(prof2, other, other_sid, "start")
    foreign = post(s2, other, other_sid).json()["message"]["id"]
    for mid in (own, foreign, 99999):
        res = lookup(prof, cid, mid)
        assert (res.status_code, res.json()["detail"]) == (404, NOT_FOUND)
        assert "남학생" not in res.text
    assert lookup_rows(world) == []


# --- 알리지 않는다(AC29) --------------------------------------------------------------------


def test_lookup_tells_no_screen(world):
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    assert lookup(prof, cid, mid).status_code == 201
    assert rec.published == []


# --- 조회 기록 ------------------------------------------------------------------------------


def test_history_is_newest_first_without_number_or_name(world):
    prof, cid, sid, student = class_with_student(world)
    first = post(student, cid, sid, body="첫 글", key="a").json()["message"]
    world.clock.advance(seconds=3)
    long_body = "가" * 60
    second = post(student, cid, sid, body=long_body, key="b").json()["message"]
    lookup(prof, cid, first["id"], "threat")
    world.clock.advance(seconds=1)
    lookup(prof, cid, second["id"], "cheating")
    res = history(prof, cid)
    assert res.status_code == 200
    items = res.json()["lookups"]
    assert [i["reason"] for i in items] == ["cheating", "threat"]
    newest = items[0]
    assert set(newest) == {"id", "at", "reason", "session_id", "session_title", "message_id", "nickname", "excerpt", "viewer"}
    assert newest["message_id"] == second["id"]
    assert (newest["session_id"], newest["session_title"]) == (sid, "1회차")
    assert newest["nickname"] == second["nickname"]
    assert newest["excerpt"] == "가" * 40 + "…"  # 내용 앞부분
    assert items[1]["excerpt"] == "첫 글"
    assert newest["viewer"] == "kim"  # 조회자(교수 계정)
    assert items[0]["at"] > items[1]["at"]
    for secret in ("홍길동", "20261234", "hong@x.kr"):
        assert secret not in res.text


def test_history_is_empty_and_only_this_classroom(world):
    prof, cid, _sid, _student = class_with_student(world)
    assert history(prof, cid).json() == {"lookups": []}
    prof2, other = make_classroom(world, owner="lee", name="남의 강좌")
    s2 = entered_student(world, prof2, other, "o@x.kr")
    other_sid = make_session(prof2, other)
    act(prof2, other, other_sid, "start")
    lookup(prof2, other, post(s2, other, other_sid).json()["message"]["id"])
    assert history(prof, cid).json() == {"lookups": []}


def test_history_works_for_an_archived_classroom(world):
    prof, cid, sid, student = class_with_student(world)
    lookup(prof, cid, post(student, cid, sid).json()["message"]["id"])
    act(prof, cid, sid, "end")
    prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN)
    assert len(history(prof, cid).json()["lookups"]) == 1


# --- 검증 보강(변형 검사·리뷰) ------------------------------------------------------------------


@pytest.mark.constitution
@pytest.mark.parametrize(
    "body", [{}, {"reason": "rude", "message_id": "x"}, {"reason": "rude", "message_id": True}, {"message_id": None}]
)
def test_c9_reason_is_checked_first(world, body):
    # 사유가 틀리면 글 번호가 무엇이든 사유 안내다(C9: 사유 없이 실행되지 않는다)
    prof, cid, sid, student = class_with_student(world)
    post(student, cid, sid)
    res = prof.post(f"/api/classrooms/{cid}/identity-lookups", json=body, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, NO_REASON)
    assert lookup_rows(world) == []


def test_missing_body_gets_the_reason_message(world):
    prof, cid, *_ = class_with_student(world)
    res = prof.post(f"/api/classrooms/{cid}/identity-lookups", headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, NO_REASON)


@pytest.mark.parametrize("message_id", [0, -1, 2**63, 2**70])
def test_message_number_out_of_range_is_not_found(world, message_id):
    prof, cid, sid, student = class_with_student(world)
    post(student, cid, sid)
    res = lookup(prof, cid, message_id)
    assert (res.status_code, res.json()["detail"]) == (404, NOT_FOUND)
    assert lookup_rows(world) == []


@pytest.mark.constitution
def test_c9_after_the_people_are_purged_there_is_nothing_to_show_and_nothing_recorded(world):
    # 보관 6개월 뒤 명단을 정리한 강좌: 작성자를 알 수 없다. 기록도 남기지 않는다(기록 없는 결과도, 결과 없는 기록도 없다)
    from app import purge

    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    act(prof, cid, sid, "end")
    prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN)
    world.clock.advance(days=200)
    db = world.db()
    try:
        assert purge.purge_due(db, world.clock.now())
    finally:
        db.close()
    prof = world.client("kim")  # 200일 뒤라 다시 로그인한다
    res = lookup(prof, cid, mid)
    assert (res.status_code, res.json()["detail"]) == (404, NOT_FOUND)
    assert lookup_rows(world) == []


def test_student_removed_and_added_back_is_not_marked_removed(world):
    # 실수로 뺐다가 다시 넣었으면, 다시 입장하기 전이어도 지금 명단의 학생이다(리뷰)
    prof, cid, sid, student = class_with_student(world)
    mid = post(student, cid, sid).json()["message"]["id"]
    entry = prof.get(f"/api/classrooms/{cid}/roster").json()["entries"][0]["id"]
    prof.delete(f"/api/classrooms/{cid}/roster/{entry}", headers=ORIGIN)
    enroll(prof, cid, "hong@x.kr", no="20269999", name="홍길동")
    assert lookup(prof, cid, mid).json() == {"student_no": "20269999", "name": "홍길동", "removed": False}


def test_excerpt_of_exactly_the_limit_has_no_ellipsis(world):
    prof, cid, sid, student = class_with_student(world)
    lookup(prof, cid, post(student, cid, sid, body="가" * 40).json()["message"]["id"])
    assert history(prof, cid).json()["lookups"][0]["excerpt"] == "가" * 40


def test_viewer_is_the_professor_who_looked_up(world):
    # 소유 교수가 번호가 작은 다른 교수(kim)가 아닐 때도 조회자는 그 교수다
    make_classroom(world)  # kim도 교수로 있다
    prof, cid = make_classroom(world, owner="lee", name="리 강좌")
    student = entered_student(world, prof, cid, "l@x.kr")
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    lookup(prof, cid, post(student, cid, sid).json()["message"]["id"])
    assert history(prof, cid).json()["lookups"][0]["viewer"] == "lee"
