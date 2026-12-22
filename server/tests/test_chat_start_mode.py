"""004 T004: 채팅 시작 모드 설정 서버(AC11, AC30).

강좌마다 자유·읽기 전용 중 하나(처음은 자유). 다음에 시작하는 수업부터 쓰이고, 분반·새 학기 복제가 가져간다.
"""

import json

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
from fastapi.testclient import TestClient

from app import events

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
BAD_MODE = "채팅 시작 모드는 자유, 승인제, 읽기 전용 중에서 골라 주세요."


def put_mode(client, classroom_id, read_only):
    mode = "read_only" if read_only is True else "free" if read_only is False else read_only
    return client.put(f"/api/classrooms/{classroom_id}/chat-start-mode", json={"mode": mode}, headers=ORIGIN)


def mode_in_db(world, classroom_id):
    return world.db().execute("SELECT chat_start_mode = 'read_only' FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()[0]


def session_read_only(world, session_id):
    return world.db().execute("SELECT chat_mode = 'read_only' FROM class_sessions WHERE id = ?", (session_id,)).fetchone()[0]


def mode_events(world, classroom_id):
    rows = world.db().execute(
        "SELECT actor_kind, actor_ref, subject_roster_entry_id, payload FROM events "
        "WHERE classroom_id = ? AND type = 'chat_start_mode_changed' ORDER BY id",
        (classroom_id,),
    ).fetchall()
    # 0·1이 아니라 참·거짓으로 남는지까지 본다(파이썬에서는 1 == True라 값 비교만으로는 못 가린다)
    return [(r["actor_kind"], r["actor_ref"], r["subject_roster_entry_id"], r["payload"]) for r in rows]


# --- 저장과 강좌 정보 ---------------------------------------------------------------------


def test_new_classroom_starts_free_and_reports_it(world):
    prof, cid = make_classroom(world)
    assert prof.get(f"/api/classrooms/{cid}").json()["chat_start_mode"] == "free"
    listed = prof.get("/api/classrooms").json()["classrooms"]
    assert [c["chat_start_mode"] for c in listed] == ["free"]
    assert all("chat_start_read_only" not in c for c in listed)


def test_lists_and_my_page_report_the_three_level_mode(world):
    # 목록과 마이페이지도 3단 모드 하나로 보낸다(옛 `chat_start_read_only`는 없다, 007 T010)
    prof, free = make_classroom(world)
    _, locked = make_classroom(world, name="자료구조")
    put_mode(prof, locked, True)
    listed = {c["id"]: c["chat_start_mode"] for c in prof.get("/api/classrooms").json()["classrooms"]}
    summary = {c["id"]: c["chat_start_mode"] for c in prof.get("/api/me/summary").json()["active_classrooms"]}
    for shown in (listed, summary):
        assert shown[free] == "free"
        assert shown[locked] == "read_only"


@pytest.mark.parametrize("read_only", [True, False])
def test_owner_saves_the_start_mode(world, read_only):
    prof, cid = make_classroom(world)
    res = put_mode(prof, cid, read_only)
    assert res.status_code == 200, res.text
    assert res.json() == {"chat_start_mode": "read_only" if read_only else "free"}
    assert mode_in_db(world, cid) == int(read_only)
    assert prof.get(f"/api/classrooms/{cid}").json()["chat_start_mode"] == ("read_only" if read_only else "free")


@pytest.mark.parametrize("bad", [1, 0, "true", "읽기 전용", None, [True], {"x": 1}])
def test_other_values_are_refused_with_a_korean_message(world, bad):
    prof, cid = make_classroom(world)
    res = put_mode(prof, cid, bad)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_MODE)
    assert mode_in_db(world, cid) == 0


def test_missing_body_field_is_refused(world):
    prof, cid = make_classroom(world)
    res = prof.put(f"/api/classrooms/{cid}/chat-start-mode", json={}, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_MODE)


def test_change_is_recorded_on_the_classroom_once_per_change(world):
    # plan: 강좌 설정이라 회차 번호 없이 새 값만, 대상은 강좌. 같은 값이면 기록하지 않는다(C6)
    prof, cid = make_classroom(world)
    put_mode(prof, cid, True)
    put_mode(prof, cid, True)
    put_mode(prof, cid, False)
    recorded = mode_events(world, cid)
    assert [(kind, ref, subject) for kind, ref, subject, _ in recorded] == [("professor", 101, None)] * 2
    assert [json.loads(payload) for *_, payload in recorded] == [
        {"from": "free", "to": "read_only"}, {"from": "read_only", "to": "free"},
    ]


def test_failure_while_recording_leaves_the_mode_unchanged(world, monkeypatch):
    prof, cid = make_classroom(world)

    def boom(*_a, **_k):
        raise RuntimeError("디스크 오류")

    monkeypatch.setattr(events, "record_event", boom)
    safe = TestClient(world.app, base_url="http://localhost:8000", raise_server_exceptions=False)
    for cookie in prof.cookies.jar:
        safe.cookies.set(cookie.name, cookie.value, domain=cookie.domain, path=cookie.path)
    assert put_mode(safe, cid, True).status_code == 500
    assert mode_in_db(world, cid) == 0


# --- 권한 ---------------------------------------------------------------------------------


def test_archived_classroom_can_still_be_set(world):
    # chat.manage는 보관된 강좌도 된다(새 학기 복제가 가져간다)
    prof, cid = make_classroom(world)
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    assert put_mode(prof, cid, True).status_code == 200
    assert mode_in_db(world, cid) == 1


def test_other_professor_and_students_are_refused_with_the_spec_message(world):
    # AC30
    prof, cid = make_classroom(world)
    student = entered_student(world, prof, cid, "s1@x.kr")
    other_class_student = entered_student(world, *make_classroom(world, name="다른 강좌"), "s3@x.kr")
    for client in (world.client("lee"), student, other_class_student):
        res = put_mode(client, cid, True)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert mode_in_db(world, cid) == 0


def test_anonymous_and_half_entered_are_asked_to_log_in(world):
    prof, cid = make_classroom(world)
    enroll(prof, cid, "s2@x.kr", no="2")
    half = world.client()
    half.post(f"/api/join/{invite_token(prof, cid)}/email", json={"email": "s2@x.kr"}, headers=ORIGIN)
    for client in (world.client(), half):
        assert put_mode(client, cid, True).status_code == 401
    assert mode_in_db(world, cid) == 0


def test_unknown_classroom_is_not_found_and_other_sites_are_refused(world):
    prof, cid = make_classroom(world)
    assert put_mode(prof, 9999, True).status_code == 404
    res = prof.put(
        f"/api/classrooms/{cid}/chat-start-mode", json={"read_only": True}, headers={"Origin": "https://evil.example"}
    )
    assert res.status_code == 403
    assert mode_in_db(world, cid) == 0


# --- 수업 시작과 복제 ----------------------------------------------------------------------


def test_starting_a_class_uses_the_classroom_start_mode(world):
    prof, cid = make_classroom(world)
    free, locked = make_session(prof, cid, "1회차"), make_session(prof, cid, "2회차")
    assert act(prof, cid, free, "start").status_code == 200
    assert session_read_only(world, free) == 0
    put_mode(prof, cid, True)
    assert session_read_only(world, free) == 0  # 이미 시작한 수업은 그대로(다음 수업부터)
    act(prof, cid, free, "end")
    assert act(prof, cid, locked, "start").status_code == 200
    assert session_read_only(world, locked) == 1


def test_resuming_keeps_the_session_mode(world):
    # 이어서 하기는 그 회차의 모드를 그대로 둔다(시작 모드를 다시 적용하지 않는다)
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    act(prof, cid, sid, "end")
    put_mode(prof, cid, True)
    assert act(prof, cid, sid, "resume").status_code == 200
    assert session_read_only(world, sid) == 0


def test_clone_keeps_the_start_mode(world):
    # AC11: 분반 만들기·새 학기 복제는 원래 강좌의 값을 가져간다
    prof, cid = make_classroom(world, section="월수반")
    put_mode(prof, cid, True)
    res = prof.post(f"/api/classrooms/{cid}/clone", json={"section_name": "화목반"}, headers=ORIGIN)
    assert res.status_code == 201, res.text
    assert res.json()["chat_start_mode"] == "read_only"
    assert mode_in_db(world, res.json()["id"]) == 1


def test_new_classroom_does_not_inherit_from_another(world):
    prof, cid = make_classroom(world)
    put_mode(prof, cid, True)
    _, other = make_classroom(world, name="자료구조")
    assert mode_in_db(world, other) == 0
