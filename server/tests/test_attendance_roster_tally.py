"""003 수정: 수업 중에 명단이 바뀌면 교수 화면의 "출석 N / M"을 다시 알린다(AC6 "M은 명단 인원").

명단에 학생을 더하거나(한 명, CSV, 입장 요청 승인) 빼면, 진행 중인 회차가 있을 때 저장이 끝난 뒤
교수 화면에만 `attendance.tally`를 보낸다. 진행 중인 회차가 없거나 명단이 그대로면 보내지 않는다.
"""

from attendance_world import (
    act,
    enroll,
    entered_student,
    invite_token,
    make_classroom,
    make_session,
)
from conftest import ORIGIN
from test_attendance_check_in import check_in, code_at

from app.db import connect
from app.realtime import admin_room, class_room


class Recorder:
    """발행을 적는다. 출석 수 알림이면 그 순간 DB의 명단 인원도 함께 적는다(저장 뒤에 알렸는지)."""

    def __init__(self, database_path):
        self.database_path = database_path
        self.published = []

    def publish(self, room, event):
        roster = None
        if event.get("type") == "attendance.tally":
            with connect(self.database_path) as db:
                (roster,) = db.execute(
                    "SELECT COUNT(*) FROM roster_entries WHERE removed_at IS NULL AND classroom_id = "
                    "(SELECT classroom_id FROM class_sessions WHERE id = ?)",
                    (event["session_id"],),
                ).fetchone()
        self.published.append((room, event, roster))

    def subscribe(self, room):  # pragma: no cover
        raise NotImplementedError


def record(world):
    recording = Recorder(world.settings.database_path)
    world.app.state.bus = recording
    return recording


def tallies(recording, cid):
    return [(e, roster) for room, e, roster in recording.published if room == class_room(cid) and e["type"] == "attendance.tally"]


def live_class(world, students=1):
    prof, cid = make_classroom(world)
    clients = [entered_student(world, prof, cid, f"s{i}@x.kr") for i in range(1, students + 1)]
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    return prof, cid, sid, clients


def entry_of(prof, cid, email):
    (entry,) = [e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"] if e["email"] == email]
    return entry


def tally(sid, present, roster, pending=0):
    return {"type": "attendance.tally", "session_id": sid, "present": present, "roster": roster, "pending": pending,
            "to": "professor"}


def test_adding_a_student_during_class_sends_the_new_count_to_the_professor(world):
    prof, cid, sid, _ = live_class(world)
    recording = record(world)
    enroll(prof, cid, "new@x.kr", no="n1", name="박민수")
    assert tallies(recording, cid) == [(tally(sid, 0, 2), 2)]  # 저장이 끝난 뒤에 알렸다
    # 관리 화면 알림은 그대로다
    assert (admin_room(cid), {"type": "roster.updated"}, None) in recording.published


def test_removing_a_present_student_lowers_both_numbers(world):
    prof, cid, sid, (s1, _s2) = live_class(world, students=2)
    assert check_in(s1, cid, sid, code_at(world, sid, world.clock.now())).status_code == 200
    entry = entry_of(prof, cid, "s1@x.kr")
    recording = record(world)
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entry}", headers=ORIGIN).status_code == 200
    assert tallies(recording, cid) == [(tally(sid, 0, 1), 1)]


def test_importing_a_csv_during_class_sends_the_new_count(world):
    prof, cid, sid, _ = live_class(world)
    recording = record(world)
    res = prof.post(
        f"/api/classrooms/{cid}/roster/import",
        content="학번,이름,이메일\n9,최지은,choi@x.kr\n10,정하늘,jung@x.kr\n".encode(),
        headers={**ORIGIN, "Content-Type": "text/csv"},
    )
    assert res.status_code == 200, res.text
    assert tallies(recording, cid) == [(tally(sid, 0, 3), 3)]


def test_importing_nothing_new_sends_nothing(world):
    prof, cid, _sid, _ = live_class(world)
    recording = record(world)
    res = prof.post(
        f"/api/classrooms/{cid}/roster/import",
        content="학번,이름,이메일\ns1,김철수,s1@x.kr\n".encode(),  # 이미 있는 학생
        headers={**ORIGIN, "Content-Type": "text/csv"},
    )
    assert res.status_code == 200, res.text
    assert tallies(recording, cid) == []


def test_approving_a_join_request_during_class_sends_the_new_count(world):
    prof, cid, sid, _ = live_class(world)
    token = invite_token(prof, cid)
    world.client().post(
        f"/api/join/{token}/request-access",
        json={"email": "late@x.kr", "name": "늦은학생", "student_no": "20249999"},
        headers=ORIGIN,
    )
    (req,) = prof.get(f"/api/classrooms/{cid}/join-requests").json()["requests"]
    recording = record(world)
    assert prof.post(f"/api/classrooms/{cid}/join-requests/{req['id']}/approve", headers=ORIGIN).status_code == 200
    assert tallies(recording, cid) == [(tally(sid, 0, 2), 2)]


def test_a_rejected_change_sends_nothing(world):
    prof, cid, _sid, _ = live_class(world)
    recording = record(world)
    res = prof.post(
        f"/api/classrooms/{cid}/roster",
        json={"student_no": "s1", "name": "김철수", "email": "s1@x.kr"},  # 이미 있다
        headers=ORIGIN,
    )
    assert res.status_code == 422
    assert tallies(recording, cid) == []


def test_without_a_class_in_progress_nothing_is_sent_to_the_class_room(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    act(prof, cid, sid, "end")
    recording = record(world)
    enroll(prof, cid, "new@x.kr", no="n1")
    assert [e for room, e, _ in recording.published if room == class_room(cid)] == []


def test_the_count_keeps_attendance_and_requests_of_the_live_session(world):
    # 명단이 바뀌어도 지금 회차의 출석(N)과 대기 요청 수는 그대로 센다. 요청한 학생을 빼면 대기 요청에서도 빠진다
    from test_attendance_requests import ask

    prof, cid, sid, (s1, s2, _s3) = live_class(world, students=3)
    assert check_in(s1, cid, sid, code_at(world, sid, world.clock.now())).status_code == 200
    assert ask(s2, cid, sid).status_code == 201
    recording = record(world)
    enroll(prof, cid, "new@x.kr", no="n1", name="박민수")
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entry_of(prof, cid, 's2@x.kr')}", headers=ORIGIN).status_code == 200
    assert tallies(recording, cid) == [(tally(sid, 1, 4, pending=1), 4), (tally(sid, 1, 3, pending=0), 3)]


def test_a_count_for_an_older_session_is_never_sent(world):
    # 지난 회차의 출석이 아니라 진행 중인 회차의 수다
    prof, cid = make_classroom(world)
    s1 = entered_student(world, prof, cid, "s1@x.kr")
    old = make_session(prof, cid, "1회차")
    act(prof, cid, old, "start")
    assert check_in(s1, cid, old, code_at(world, old, world.clock.now())).status_code == 200
    act(prof, cid, old, "end")
    sid = make_session(prof, cid, "2회차")
    act(prof, cid, sid, "start")
    recording = record(world)
    enroll(prof, cid, "new@x.kr", no="n1")
    assert tallies(recording, cid) == [(tally(sid, 0, 2), 2)]


def test_refused_removal_and_approval_send_nothing(world):
    prof, cid, _sid, _ = live_class(world)
    token = invite_token(prof, cid)
    world.client().post(
        f"/api/join/{token}/request-access",
        json={"email": "late@x.kr", "name": "늦은학생", "student_no": "20249999"},
        headers=ORIGIN,
    )
    requests = prof.get(f"/api/classrooms/{cid}/join-requests").json()["requests"]
    assert len(requests) == 1
    enroll(prof, cid, "late@x.kr", no="late")  # 그사이 교수가 직접 넣었다. 승인은 같은 이메일 규칙에 걸린다
    recording = record(world)
    assert prof.delete(f"/api/classrooms/{cid}/roster/99999", headers=ORIGIN).status_code == 404
    for req in requests:
        assert prof.post(f"/api/classrooms/{cid}/join-requests/{req['id']}/approve", headers=ORIGIN).status_code == 409
    assert tallies(recording, cid) == []


def test_a_failure_while_counting_keeps_the_saved_change_and_answers_ok(world, monkeypatch, caplog):
    from app import attendance_state

    prof, cid, _sid, _ = live_class(world)
    recording = record(world)

    def boom(*_a, **_k):
        raise RuntimeError("database is locked")

    monkeypatch.setattr(attendance_state, "professor_tally", boom)
    res = prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": "n1", "name": "박민수", "email": "n@x.kr"}, headers=ORIGIN)
    assert res.status_code == 201
    assert tallies(recording, cid) == []
    assert "출석 수를 알리지 못했습니다" in caplog.text
    monkeypatch.undo()
    assert len(prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]) == 2


def test_other_classrooms_are_not_told(world):
    _prof, cid, _sid, _ = live_class(world)
    other_prof, other = make_classroom(world, name="앱")
    recording = record(world)
    enroll(other_prof, other, "x@x.kr", no="x1")
    assert tallies(recording, cid) == []
    assert tallies(recording, other) == []
