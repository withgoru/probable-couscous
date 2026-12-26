"""008 T011: `GET /api/classrooms/{id}/participation` 통합 시험 (AC7~AC12, AC16, AC18, AC19, C1, C4, C5, C7, C9)."""

from pathlib import Path

from attendance_world import act, enroll, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_check_in import check_in, code_at
from test_attendance_open import roster_ids
from test_attendance_table import change
from test_identity_roster_map import _reenter
from test_quiz_answer import answer
from test_quiz_manage import create, made
from test_quiz_run import run

EXPECTED_TOP_KEYS = {"started", "exemption_limit", "daily_opened", "live", "students", "server_now"}
EXPECTED_STUDENT_KEYS = {
    "roster_entry_id",
    "student_no",
    "name",
    "attended",
    "absent",
    "exempted",
    "score",
    "daily_answered",
    "daily_rate",
}


def _get(client, cid):
    return client.get(f"/api/classrooms/{cid}/participation")


def _mark_daily(world, qid):
    with world.db() as db:
        db.execute("UPDATE quizzes SET is_daily = 1 WHERE id = ?", (qid,))


def test_exact_keys_and_spec_examples(world):
    """스펙 예: S=10·결석 3·E=2 → 90점, S=7·결석 2·E=2 → 100점."""
    prof, cid = make_classroom(world, name="알고리즘")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="20240010", name="김십")
    entered_student(world, prof, cid, "s2@x.kr", no="20240002", name="이이")
    ids = roster_ids(prof, cid)

    # 10개 회차 시작·종료, s1 7회 출석(결석 3 → 유효 1 → 90), s2 10회 출석(결석 0 → 100)
    daily_qid = None
    daily_sid = None
    for i in range(10):
        sid = make_session(prof, cid, f"{i + 1}주차")
        if i == 0:
            daily_quiz = made(create(prof, cid, sid))
            daily_qid = daily_quiz["id"]
            _mark_daily(world, daily_qid)
            daily_sid = sid
        assert act(prof, cid, sid, "start").status_code == 200
        if i < 7:
            assert check_in(s1, cid, sid, code_at(world, sid, world.clock.now())).status_code == 200
        assert change(prof, cid, sid, ids["s2@x.kr"], "present").status_code == 200
        if i == 0:
            assert run(prof, cid, sid, daily_qid, "open").status_code == 200
            cid0 = daily_quiz["choices"][0]["id"]
            assert answer(s1, cid, sid, daily_qid, choice_id=cid0).status_code == 201
            assert run(prof, cid, sid, daily_qid, "close").status_code == 200
        assert act(prof, cid, sid, "end").status_code == 200

    res = _get(prof, cid)
    assert res.status_code == 200, res.text
    assert res.headers["cache-control"] == "no-store"
    data = res.json()
    assert set(data.keys()) == EXPECTED_TOP_KEYS
    assert data["started"] == 10
    assert data["exemption_limit"] == 2
    assert data["daily_opened"] == 1
    assert data["live"] is False
    assert data["server_now"] == world.clock.now().isoformat()
    assert [set(s.keys()) for s in data["students"]] == [EXPECTED_STUDENT_KEYS, EXPECTED_STUDENT_KEYS]
    # 학번 사전순: 20240002 -> 20240010
    assert [s["student_no"] for s in data["students"]] == ["20240002", "20240010"]
    assert data["students"][0] == {
        "roster_entry_id": ids["s2@x.kr"],
        "student_no": "20240002",
        "name": "이이",
        "attended": 10,
        "absent": 0,
        "exempted": 0,
        "score": "100",
        "daily_answered": 0,
        "daily_rate": "0",
    }
    assert data["students"][1] == {
        "roster_entry_id": ids["s1@x.kr"],
        "student_no": "20240010",
        "name": "김십",
        "attended": 7,
        "absent": 3,
        "exempted": 2,
        "score": "90",
        "daily_answered": 1,
        "daily_rate": "100",
    }
    assert daily_sid is not None


def test_zero_started_and_exempt_covers_all(world):
    prof, cid = make_classroom(world, name="웹")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="1", name="김일")

    # S=0, Q=0
    data = _get(prof, cid).json()
    assert (data["started"], data["daily_opened"], data["live"]) == (0, 0, False)
    assert data["students"][0]["attended"] == 0
    assert data["students"][0]["absent"] == 0
    assert data["students"][0]["exempted"] == 0
    assert data["students"][0]["score"] is None
    assert data["students"][0]["daily_answered"] == 0
    assert data["students"][0]["daily_rate"] is None

    # S=2 <= E=2 -> 결석 2여도 100점, live=True(수업 중)
    sid1 = make_session(prof, cid, "1회차")
    assert act(prof, cid, sid1, "start").status_code == 200
    assert act(prof, cid, sid1, "end").status_code == 200
    sid2 = make_session(prof, cid, "2회차")
    assert act(prof, cid, sid2, "start").status_code == 200
    data2 = _get(prof, cid).json()
    assert data2["live"] is True
    assert data2["started"] == 2
    assert data2["students"][0]["absent"] == 2
    assert data2["students"][0]["exempted"] == 2
    assert data2["students"][0]["score"] == "100"
    assert s1 is not None


def test_removed_late_and_readded_students_follow_current_behavior(world):
    """AC12, plan 위험 3: 제외 학생 없음, 중도 합류는 이전 회차 결석, 재등록은 출석 새 항목·응답 재입장 후 복원."""
    prof, cid = make_classroom(world, name="DB")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="1", name="김일")
    dropped = entered_student(world, prof, cid, "drop@x.kr", no="2", name="이빠짐")
    ids = roster_ids(prof, cid)

    sid1 = make_session(prof, cid, "1회차")
    q1_quiz = made(create(prof, cid, sid1))
    q1 = q1_quiz["id"]
    _mark_daily(world, q1)
    assert act(prof, cid, sid1, "start").status_code == 200
    assert check_in(s1, cid, sid1, code_at(world, sid1, world.clock.now())).status_code == 200
    assert check_in(dropped, cid, sid1, code_at(world, sid1, world.clock.now())).status_code == 200
    assert run(prof, cid, sid1, q1, "open").status_code == 200
    cid0 = q1_quiz["choices"][0]["id"]
    assert answer(s1, cid, sid1, q1, choice_id=cid0).status_code == 201
    assert run(prof, cid, sid1, q1, "close").status_code == 200
    assert act(prof, cid, sid1, "end").status_code == 200

    # s1을 빼고 다시 넣음(재입장 전), dropped는 뺀 채 둠, late는 2회차 전 중도 합류
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['drop@x.kr']}", headers=ORIGIN).status_code == 200
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['s1@x.kr']}", headers=ORIGIN).status_code == 200
    new_s1_entry = enroll(prof, cid, "s1@x.kr", no="1", name="김일")
    late_entry = enroll(prof, cid, "late@x.kr", no="3", name="박중도")

    before_reentry = _get(prof, cid).json()["students"]
    assert [s["roster_entry_id"] for s in before_reentry] == [new_s1_entry, late_entry]
    assert before_reentry[0]["attended"] == 0
    assert before_reentry[0]["daily_answered"] == 0  # 재입장 전: 새 항목에 멤버십 없음
    assert before_reentry[1]["attended"] == 0
    assert before_reentry[1]["daily_answered"] == 0

    # s1 재입장 -> 출석은 새 항목(0), 응답은 같은 멤버십에서 되살아남(1)
    world.clock.advance(seconds=61)
    _reenter(world, prof, cid, "s1@x.kr")
    after_reentry = _get(prof, cid).json()["students"]
    assert after_reentry[0]["attended"] == 0
    assert after_reentry[0]["daily_answered"] == 1
    assert after_reentry[0]["daily_rate"] == "100"


def test_archived_classroom_is_readable_and_isolated_in_snapshot(world, monkeypatch):
    from app import attendance_state

    prof, cid = make_classroom(world, owner="kim", name="강좌A")
    enroll(prof, cid, "a@x.kr", no="1", name="김에이")
    other_prof, other_cid = make_classroom(world, owner="lee", name="강좌B")
    enroll(other_prof, other_cid, "b@x.kr", no="1", name="이비")
    sid = make_session(prof, cid, "1회차")
    assert act(prof, cid, sid, "start").status_code == 200
    assert act(prof, cid, sid, "end").status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200

    seen = []
    real = attendance_state.attendance_matrix

    def spy(db, classroom_id):
        seen.append(db.in_transaction)
        return real(db, classroom_id)

    monkeypatch.setattr(attendance_state, "attendance_matrix", spy)
    res = _get(prof, cid)
    assert res.status_code == 200
    assert seen == [True]
    assert [s["name"] for s in res.json()["students"]] == ["김에이"]


def test_c1_c9_participation_module_has_no_forbidden_references():
    source = Path(__file__).resolve().parents[1].joinpath("app/participation.py").read_text(encoding="utf-8")
    for forbidden in ("chat_", "member_identities", "memberships", "nicknames", "identity_lookups"):
        assert forbidden not in source, forbidden
