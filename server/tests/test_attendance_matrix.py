"""008 T009: `attendance_state.attendance_book` 스냅숏 시험 (리팩터링 전 기준 고정).

`attendance_matrix`를 도입해 `attendance_book`을 그 위로 옮기기 전에, 현재 `attendance_book`의 반환값이
수기 출석·결석·수업 전·시작 취소·수업 중·종료·이어서 수업하기 시드에서 정확히 무엇인지 먼저 고정한다.
"""

from attendance_world import act, enroll, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_check_in import check_in, code_at
from test_attendance_open import roster_ids
from test_attendance_requests import ask, decide
from test_attendance_table import change

from app import attendance_state


def _fixed_seed(world):
    """고정 시드: 코드 출석, 수기 출석(직접/요청 승인), 결석(무기록/코드→결석), 빠진 학생, 모든 회차 상태."""
    prof, cid = make_classroom(world, name="자료구조", section="A반")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="20240001", name="김하나")
    s2 = entered_student(world, prof, cid, "s2@x.kr", no="20240002", name="이둘")
    s3 = entered_student(world, prof, cid, "s3@x.kr", no="20240003", name="박셋")
    dropped = entered_student(world, prof, cid, "drop@x.kr", no="20240099", name="최제외")
    ids = roster_ids(prof, cid)

    # 1주차: 종료 후 이어서 수업하기(live) — 코드 출석, 수기 보정 출석, 코드→결석
    w1 = make_session(prof, cid, "1주차")
    # 2주차: 시작 취소(scheduled) — 제외되어야 함
    cancelled = make_session(prof, cid, "취소회차")
    # 3주차: 수업 전(scheduled) — 제외되어야 함
    make_session(prof, cid, "예정회차")
    # 4주차: 종료(ended) — 수기 요청 승인(출석), 직접 수기 출석, 결석
    w4 = make_session(prof, cid, "4주차")

    # 4주차 진행·종료
    assert act(prof, cid, w4, "start").status_code == 200
    assert check_in(dropped, cid, w4, code_at(world, w4, world.clock.now())).status_code == 200
    req_id = ask(s2, cid, w4).json()["id"]
    assert decide(prof, cid, req_id, "approve").status_code == 200
    assert change(prof, cid, w4, ids["s3@x.kr"], "present").status_code == 200
    assert act(prof, cid, w4, "end").status_code == 200

    # 명단에서 뺀 학생
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['drop@x.kr']}", headers=ORIGIN).status_code == 200

    # 시작 취소 회차 (기록 없음)
    assert act(prof, cid, cancelled, "start").status_code == 200
    assert act(prof, cid, cancelled, "cancel-start").status_code == 200

    # 1주차 시작 → 종료 → 이어서 수업하기(live)
    assert act(prof, cid, w1, "start").status_code == 200
    assert check_in(s1, cid, w1, code_at(world, w1, world.clock.now())).status_code == 200
    assert check_in(s3, cid, w1, code_at(world, w1, world.clock.now())).status_code == 200
    assert change(prof, cid, w1, ids["s3@x.kr"], "absent").status_code == 200
    assert act(prof, cid, w1, "end").status_code == 200
    assert act(prof, cid, w1, "resume").status_code == 200

    # 다른 강좌(섞이면 안 됨)
    other_prof, other_cid = make_classroom(world, owner="lee", name="운영체제")
    enroll(other_prof, other_cid, "o@x.kr", no="99990001", name="남의학생")
    other_sid = make_session(other_prof, other_cid, "남의회차")
    assert act(other_prof, other_cid, other_sid, "start").status_code == 200

    return prof, cid, ids, {"w1": w1, "cancelled": cancelled, "w4": w4}


def test_attendance_book_snapshot_before_refactor(world):
    """리팩터링 전후 반환값 불변 스냅숏."""
    _prof, cid, _ids, _sessions = _fixed_seed(world)
    with world.db() as db:
        titles, students = attendance_state.attendance_book(db, cid)
    assert (titles, students) == (
        ["1주차", "4주차"],
        [
            ("20240001", "김하나", [True, False]),
            ("20240002", "이둘", [False, True]),
            ("20240003", "박셋", [False, True]),
        ],
    )


def test_attendance_matrix_matches_book_and_reflects_manual_changes(world):
    """AC11: `attendance_matrix`는 명단 항목 번호와 회차 번호를 포함하고 수기 보정·요청 승인을 즉시 반영한다."""
    prof, cid, ids, sessions = _fixed_seed(world)
    with world.db() as db:
        matrix_sessions, matrix_students = attendance_state.attendance_matrix(db, cid)
        book_titles, book_students = attendance_state.attendance_book(db, cid)

    assert matrix_sessions == [(sessions["w1"], "1주차"), (sessions["w4"], "4주차")]
    assert matrix_students == [
        (ids["s1@x.kr"], "20240001", "김하나", [True, False]),
        (ids["s2@x.kr"], "20240002", "이둘", [False, True]),
        (ids["s3@x.kr"], "20240003", "박셋", [False, True]),
    ]
    assert [t for _, t in matrix_sessions] == book_titles
    assert [(no, name, att) for _, no, name, att in matrix_students] == book_students

    # 수기 보정(결석→출석, 출석→결석) 즉시 반영
    assert change(prof, cid, sessions["w4"], ids["s1@x.kr"], "present").status_code == 200
    assert change(prof, cid, sessions["w4"], ids["s2@x.kr"], "absent").status_code == 200
    with world.db() as db:
        _, updated = attendance_state.attendance_matrix(db, cid)
    assert updated == [
        (ids["s1@x.kr"], "20240001", "김하나", [True, True]),
        (ids["s2@x.kr"], "20240002", "이둘", [False, False]),
        (ids["s3@x.kr"], "20240003", "박셋", [False, True]),
    ]


def test_session_lifecycle_and_first_started_equivalence(world):
    """AC10, plan 위험 7: 만들기·시작·시작 취소·다시 시작·종료·이어서 하기 전 과정에서 동치가 성립한다."""
    prof, cid = make_classroom(world, name="알고리즘")
    enroll(prof, cid, "s1@x.kr", no="1", name="김일")
    sid = make_session(prof, cid, "1회차")

    def check_state(expected_started: bool):
        with world.db() as db:
            row = db.execute("SELECT status, first_started_at FROM class_sessions WHERE id = ?", (sid,)).fetchone()
            sessions, students = attendance_state.attendance_matrix(db, cid)
        by_first_started = row["first_started_at"] is not None
        by_status = row["status"] in ("live", "ended")
        assert by_first_started is by_status
        assert by_first_started is expected_started
        assert [s_id for s_id, _ in sessions] == ([sid] if expected_started else [])
        assert len(students[0][3]) == (1 if expected_started else 0)

    check_state(False)  # 만들기(scheduled)
    assert act(prof, cid, sid, "start").status_code == 200
    check_state(True)  # 시작(live)
    assert act(prof, cid, sid, "cancel-start").status_code == 200
    check_state(False)  # 시작 취소(scheduled)
    assert act(prof, cid, sid, "start").status_code == 200
    check_state(True)  # 다시 시작(live)
    assert act(prof, cid, sid, "end").status_code == 200
    check_state(True)  # 종료(ended)
    assert act(prof, cid, sid, "resume").status_code == 200
    check_state(True)  # 이어서 수업하기(live) — 한 회차로 유지


def test_attendance_matrix_query_count_is_independent_of_student_count(world):
    """쿼리 수가 학생 수에 비례하지 않고 회차 수 기준 상수 상한(S + 2) 안에 든다."""
    def count_queries(num_students: int, num_sessions: int) -> int:
        prof, cid = make_classroom(world, owner="kim", name=f"강좌{num_students}")
        for i in range(num_students):
            enroll(prof, cid, f"s{i}@x.kr", no=f"{i:04d}", name=f"학생{i}")
        for j in range(num_sessions):
            sid = make_session(prof, cid, f"{j + 1}주차")
            assert act(prof, cid, sid, "start").status_code == 200
            assert act(prof, cid, sid, "end").status_code == 200
        seen: list[str] = []
        with world.db() as db:
            db.set_trace_callback(seen.append)
            try:
                sessions, students = attendance_state.attendance_matrix(db, cid)
            finally:
                db.set_trace_callback(None)
        assert len(sessions) == num_sessions
        assert len(students) == num_students
        return len(seen)

    small = count_queries(5, 3)
    large = count_queries(50, 3)
    assert 0 < small <= 5  # S(3) + 2(sessions, roster)
    assert 0 < large <= 5
    assert small == large
