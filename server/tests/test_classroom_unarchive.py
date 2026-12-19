"""AC52, AC53(서버): 강좌 다시 열기(POST /api/classrooms/{id}/unarchive).

- 다시 열면 `active`가 되고 `archived_at`이 비며 `classroom_unarchived`가 남는다(C6).
- 로그인 유지는 되살리지 않는다: 이 강좌의 멤버십마다 `reverify_after`가 지금이 되어 이메일 인증부터 다시 한다. 닉네임은 같다.
- 보관 때 무효가 된 코드는 되살리지 않는다. 명단, 초대 링크, 기록은 그대로다.
- 6개월 경계는 정리 작업과 같은 코드(`purge.is_due`)다. 경계 시각에는 정리 대상이라 다시 열 수 없다.
- 강좌 항목의 `can_unarchive`가 같은 경계에서 바뀐다.
"""

import json
from datetime import UTC, datetime

import pytest
from conftest import ORIGIN
from fastapi.testclient import TestClient
from test_classroom_archive import archive, ask_code, classroom, enroll, entered_student, rows

from app import authz, events, purge

START = datetime(2026, 3, 1, 9, tzinfo=UTC)  # conftest의 시계 시작 시각
DUE = datetime(2026, 9, 1, 9, tzinfo=UTC)  # 보관(START)에서 정확히 6개월
ACTIVE = "이미 진행 중인 강좌입니다."
TOO_LATE = "보관 후 6개월이 지나 다시 열 수 없습니다."
DELETED = "삭제된 강좌입니다."


def unarchive(client, cid, headers=ORIGIN):
    return client.post(f"/api/classrooms/{cid}/unarchive", headers=headers)


def archived_classroom(world, name="웹"):
    prof, cid, token = classroom(world, name)
    archive(prof, cid)
    return prof, cid, token


def listed(prof, cid):
    return next(c for c in prof.get("/api/classrooms").json()["classrooms"] if c["id"] == cid)


def at(world, when):
    """시계를 옮기고 그 시각에 다시 로그인한 교수 클라이언트를 돌려준다(몇 달 뒤에는 로그인 세션이 끝난다)."""
    world.clock.set(when)
    return world.client("kim")


def run_purge(world):
    db = world.db()
    try:
        return purge.purge_due(db, world.clock.now())
    finally:
        db.close()


def me_state(student, token):
    return student.get(f"/api/join/{token}/me").json()["state"]


def verify_again(world, student, token, email="kim@x.kr"):
    import re

    ask_code(world, student, token, email)
    world.app.state.mail_worker.process_due()
    code = re.search(r"\b(\d{6})\b", world.app.state.mailer.sent[-1].text).group(1)
    return student.post(f"/api/join/{token}/code", json={"email": email, "code": code}, headers=ORIGIN)


# --- 다시 열기 (AC52) ------------------------------------------------------------------------------------------------


def test_unarchiving_makes_the_classroom_active_and_returns_it(world):
    prof, cid, _ = archived_classroom(world)
    enroll(prof, cid)
    world.clock.advance(days=3)
    res = unarchive(prof, cid)
    assert res.status_code == 200
    body = res.json()
    assert (body["id"], body["status"], body["student_count"], body["can_unarchive"]) == (cid, "active", 1, False)
    assert "archived_at" not in body
    (c,) = rows(world, "classrooms")
    assert (c["status"], c["archived_at"]) == ("active", None)
    assert prof.get("/api/classrooms").json()["counts"] == {"active": 1, "archived": 0}


def test_unarchiving_is_recorded_like_archiving_with_no_personal_data(world):
    prof, cid, _ = archived_classroom(world)
    world.clock.advance(days=1)
    unarchive(prof, cid)
    archived, reopened = rows(world, "events")
    assert (reopened["classroom_id"], reopened["type"], reopened["actor_kind"], reopened["actor_ref"]) == (
        cid, "classroom_unarchived", "professor", 101,
    )
    assert reopened["subject_roster_entry_id"] is None
    assert reopened["created_at"] == world.clock.now().isoformat()
    assert json.loads(reopened["payload"]) == json.loads(archived["payload"]) == {}


def test_roster_invite_link_and_records_stay_as_they_were(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    student = entered_student(world, token)
    before = {t: rows(world, t) for t in ("roster_entries", "memberships", "member_identities", "class_sessions")}
    invite = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    archive(prof, cid)
    world.clock.advance(days=2)
    unarchive(prof, cid)
    assert prof.get(f"/api/classrooms/{cid}/invite").json()["token"] == invite == token
    after = {t: rows(world, t) for t in before}
    for m in after["memberships"]:
        assert m.pop("reverify_after") == world.clock.now().isoformat()
    for m in before["memberships"]:
        m.pop("reverify_after")
    assert after == before
    assert student.get(f"/api/join/{token}").status_code == 200


def test_a_student_with_a_remembered_login_must_verify_by_email_again_and_keeps_the_nickname(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    student = entered_student(world, token)
    nickname = student.get(f"/api/join/{token}/me").json()["nickname"]
    archive(prof, cid)
    world.clock.advance(days=1)
    unarchive(prof, cid)
    assert me_state(student, token) == "login"  # 로그인 유지는 되살아나지 않는다
    assert student.post(f"/api/join/{token}/enter", headers=ORIGIN).status_code == 401
    world.clock.advance(minutes=1)
    assert verify_again(world, student, token).status_code == 200
    assert student.get(f"/api/join/{token}/me").json()["nickname"] == nickname
    assert student.post(f"/api/join/{token}/enter", headers=ORIGIN).json()["nickname"] == nickname
    assert me_state(student, token) == "entered"


def test_a_login_kept_in_another_classroom_is_not_cut(world):
    prof, cid, token = classroom(world, "웹")
    _, cid2, token2 = classroom(world, "앱")
    enroll(prof, cid)
    enroll(prof, cid2)
    student = entered_student(world, token)
    assert student.post(f"/api/join/{token2}/enter", headers=ORIGIN).status_code == 200
    archive(prof, cid)
    world.clock.advance(days=1)
    unarchive(prof, cid)
    assert me_state(student, token2) == "entered"
    assert me_state(student, token) == "login"
    cuts = {r["classroom_id"]: r["reverify_after"] for r in rows(world, "memberships")}
    assert cuts[cid] == world.clock.now().isoformat() and cuts[cid2] is None


def test_every_membership_of_the_classroom_is_cut(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid, "1", "김철수", "kim@x.kr")
    enroll(prof, cid, "2", "이영희", "lee@x.kr")
    entered_student(world, token, "kim@x.kr")
    entered_student(world, token, "lee@x.kr")
    archive(prof, cid)
    world.clock.advance(days=1)
    unarchive(prof, cid)
    cuts = [r["reverify_after"] for r in rows(world, "memberships")]
    assert cuts == [world.clock.now().isoformat()] * 2


def test_codes_dropped_at_archiving_stay_dead(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    ask_code(world, world.client(), token)  # 메일이 아직 나가지 않았다
    archive(prof, cid)
    before = (rows(world, "login_challenges"), rows(world, "mail_outbox"))
    assert unarchive(prof, cid).status_code == 200
    assert (rows(world, "login_challenges"), rows(world, "mail_outbox")) == before
    world.app.state.mail_worker.process_due()
    assert world.app.state.mailer.sent == []
    assert {r["status"] for r in rows(world, "login_challenges")} == {"superseded"}


def test_a_new_code_can_be_asked_for_after_reopening(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    archive(prof, cid)
    unarchive(prof, cid)
    visitor = world.client()
    assert visitor.get(f"/api/join/{token}").status_code == 200
    assert verify_again(world, visitor, token).status_code == 200


# --- 거절 ------------------------------------------------------------------------------------------------------------


def test_an_active_classroom_is_refused_and_nothing_is_recorded(world):
    prof, cid, _ = classroom(world)
    res = unarchive(prof, cid)
    assert res.status_code == 409 and res.json() == {"detail": ACTIVE}
    assert rows(world, "events") == []


def test_unarchiving_twice_is_refused_and_recorded_once(world):
    prof, cid, _ = archived_classroom(world)
    assert unarchive(prof, cid).status_code == 200
    res = unarchive(prof, cid)
    assert res.status_code == 409 and res.json() == {"detail": ACTIVE}
    assert [e["type"] for e in rows(world, "events")] == ["classroom_archived", "classroom_unarchived"]


def test_a_classroom_that_passed_six_months_is_refused_and_unchanged(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    entered_student(world, token)
    archive(prof, cid)
    prof = at(world, DUE.replace(day=2))  # 정리 작업이 아직 돌지 않았다
    before = {t: rows(world, t) for t in ("classrooms", "events", "memberships", "roster_entries")}
    res = unarchive(prof, cid)
    assert res.status_code == 409 and res.json() == {"detail": TOO_LATE}
    assert {t: rows(world, t) for t in before} == before
    assert [r["classroom_id"] for r in run_purge(world)] == [cid]  # 정리는 이 강좌를 대상으로 삼는다


def test_the_boundary_is_the_purges_boundary(world):
    """경계 시각에는 정리가 대상으로 삼고 다시 열 수 없다. 1초 전에는 정리하지 않고 다시 열 수 있다."""
    prof, cid, _ = archived_classroom(world)
    prof = at(world, datetime(2026, 9, 1, 8, 59, 59, tzinfo=UTC))
    assert run_purge(world) == []
    assert listed(prof, cid)["can_unarchive"] is True
    prof = at(world, DUE)
    assert listed(prof, cid)["can_unarchive"] is False
    res = unarchive(prof, cid)
    assert res.status_code == 409 and res.json() == {"detail": TOO_LATE}
    assert [r["classroom_id"] for r in run_purge(world)] == [cid]


def test_one_second_before_the_boundary_it_reopens_and_the_purge_does_not_take_it(world):
    prof, cid, _ = archived_classroom(world)
    prof = at(world, datetime(2026, 9, 1, 8, 59, 59, tzinfo=UTC))
    assert unarchive(prof, cid).status_code == 200
    world.clock.set(DUE)
    assert run_purge(world) == []
    assert rows(world, "classrooms")[0]["status"] == "active"


def test_unarchive_and_the_purge_use_the_same_helper(world):
    prof = world.client("kim")
    for archived_at in ("2026-03-01T09:00:00+00:00", "2026-03-01T09:00:01+00:00", "2026-02-28T09:00:00+00:00"):
        for now in (DUE, datetime(2026, 9, 1, 8, 59, 59, tzinfo=UTC), datetime(2026, 9, 1, 9, 0, 1, tzinfo=UTC)):
            world.clock.set(START)
            cid = prof.post("/api/classrooms", json={"name": "경계"}, headers=ORIGIN).json()["id"]
            db = world.db()
            db.execute("UPDATE classrooms SET status = 'archived', archived_at = ? WHERE id = ?", (archived_at, cid))
            db.close()
            prof = at(world, now)
            due = cid in [r["classroom_id"] for r in run_purge(world)]
            assert purge.is_due(archived_at, now) is due, (archived_at, now)
            assert listed(prof, cid)["can_unarchive"] is (not due)


def test_reopening_and_archiving_again_restarts_the_six_months(world):
    prof, cid, _ = archived_classroom(world)
    prof = at(world, datetime(2026, 8, 1, 9, tzinfo=UTC))
    assert unarchive(prof, cid).status_code == 200
    assert archive(prof, cid).status_code == 200
    second = world.clock.now()
    assert rows(world, "classrooms")[0]["archived_at"] == second.isoformat()
    prof = at(world, DUE)  # 첫 보관에서는 6개월이지만 두 번째 보관에서는 한 달
    assert run_purge(world) == []
    assert listed(prof, cid)["can_unarchive"] is True
    prof = at(world, datetime(2027, 2, 1, 9, tzinfo=UTC))  # 두 번째 보관에서 정확히 6개월
    assert listed(prof, cid)["can_unarchive"] is False
    assert [r["classroom_id"] for r in run_purge(world)] == [cid]


# --- can_unarchive ---------------------------------------------------------------------------------------------------


def test_can_unarchive_is_true_only_for_an_archived_classroom_within_six_months(world):
    prof, cid, _ = archived_classroom(world, "보관")
    _, active, _ = classroom(world, "진행")
    items = {c["id"]: c for c in prof.get("/api/classrooms").json()["classrooms"]}
    assert (items[cid]["can_unarchive"], items[active]["can_unarchive"]) == (True, False)
    assert all("archived_at" not in c for c in items.values())
    prof = at(world, DUE)
    items = {c["id"]: c for c in prof.get("/api/classrooms").json()["classrooms"]}
    assert (items[cid]["can_unarchive"], items[active]["can_unarchive"]) == (False, False)


def test_can_unarchive_is_in_every_place_an_item_is_returned(world):
    prof, cid, _ = classroom(world)
    assert prof.get(f"/api/classrooms/{cid}").json()["can_unarchive"] is False
    assert prof.post("/api/classrooms", json={"name": "새"}, headers=ORIGIN).json()["can_unarchive"] is False
    assert prof.post(f"/api/classrooms/{cid}/clone", json={}, headers=ORIGIN).json()["can_unarchive"] is False
    assert [c["can_unarchive"] for c in prof.get("/api/me/summary").json()["active_classrooms"]] == [False] * 3
    assert archive(prof, cid).json()["can_unarchive"] is True
    assert prof.get(f"/api/classrooms/{cid}").json()["can_unarchive"] is True
    prof = at(world, DUE)
    assert prof.get(f"/api/classrooms/{cid}").json()["can_unarchive"] is False


# --- 실패, 권한 (C8, C13) ---------------------------------------------------------------------------------------------


def test_a_failure_while_recording_leaves_the_classroom_archived(world, monkeypatch):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    entered_student(world, token)
    archive(prof, cid)

    def boom(*_a, **_k):
        raise RuntimeError("디스크 오류")

    monkeypatch.setattr(events, "record_event", boom)
    safe = TestClient(world.app, base_url="http://localhost:8000", raise_server_exceptions=False)
    for cookie in prof.cookies.jar:
        safe.cookies.set(cookie.name, cookie.value, domain=cookie.domain, path=cookie.path)
    before = rows(world, "memberships")
    assert unarchive(safe, cid).status_code == 500
    (c,) = rows(world, "classrooms")
    assert (c["status"], c["archived_at"] is not None) == ("archived", True)
    assert rows(world, "memberships") == before


def test_only_the_owner_can_unarchive(world):
    prof, cid, _ = archived_classroom(world)
    assert unarchive(world.client("lee"), cid).status_code == 403
    assert unarchive(world.client(), cid).status_code == 401
    assert unarchive(prof, 9999).status_code == 404
    assert unarchive(prof, cid, headers={"Origin": "https://evil.example"}).status_code == 403
    assert rows(world, "classrooms")[0]["status"] == "archived"
    assert [e["type"] for e in rows(world, "events")] == ["classroom_archived"]


def test_a_deleted_classroom_cannot_be_reopened(world):
    prof, cid, _ = archived_classroom(world)
    db = world.db()
    db.execute("UPDATE classrooms SET deleted_at = ? WHERE id = ?", (world.clock.now().isoformat(), cid))
    db.close()
    res = unarchive(prof, cid)
    assert (res.status_code, res.json()["detail"]) == (404, DELETED)
    assert rows(world, "classrooms")[0]["status"] == "archived"


def test_unarchiving_is_judged_as_classroom_manage(world, monkeypatch):
    prof, cid, _ = archived_classroom(world)
    calls = []
    real = authz.decide
    monkeypatch.setattr(authz, "decide", lambda a, action, c: (calls.append(action), real(a, action, c))[1])
    unarchive(prof, cid)
    assert calls == [authz.Action.CLASSROOM_MANAGE]


@pytest.mark.parametrize("body", [None, {"anything": 1}])
def test_the_body_is_ignored(world, body):
    prof, cid, _ = archived_classroom(world)
    assert prof.post(f"/api/classrooms/{cid}/unarchive", json=body, headers=ORIGIN).status_code == 200
