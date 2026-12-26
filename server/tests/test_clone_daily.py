"""008 T003: 분반 만들기·새 학기 복제 때 결석 자동 면제 횟수와 오늘의 퀴즈 지정 복사(AC27, C5).

- 면제 횟수는 강좌 설정이라 가져간다. 회차의 퀴즈는 상태와 관계없이 '준비됨'으로 복사되고 지정도 그대로 따라간다.
- 응답, 출석, 점수, 열기·마감 시각은 복사하지 않는다. 원본은 바뀌지 않는다. 복제가 실패하면 모두 되돌려진다.
"""

from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_clone_quizzes import new_sessions
from test_clone_sessions import clone
from test_quiz_manage import CHOICE, SHORT, answer_rows, create, listed, made, set_state


def set_daily(world, quiz_id, value=1):
    with world.db() as db:
        db.execute("UPDATE quizzes SET is_daily = ? WHERE id = ?", (value, quiz_id))


def set_limit(world, cid, value):
    with world.db() as db:
        db.execute("UPDATE classrooms SET absence_exemption_limit = ? WHERE id = ?", (value, cid))


def limit_of(world, cid):
    with world.db() as db:
        return db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (cid,)).fetchone()[0]


def daily_rows(world, cid):
    """(회차 제목, 문제, 지정, 열기·마감 시각 유무) — 만든 순서."""
    with world.db() as db:
        return [
            tuple(r)
            for r in db.execute(
                "SELECT s.title, q.prompt, q.is_daily, q.opened_at IS NOT NULL, q.closed_at IS NOT NULL "
                "FROM quizzes q JOIN class_sessions s ON s.id = q.session_id AND s.classroom_id = q.classroom_id "
                "WHERE q.classroom_id = ? ORDER BY s.sort_order, q.id",
                (cid,),
            )
        ]


def source(world):
    """1회차: 마감한 지정 객관식(응답 있음) + 지정 없는 단답, 2회차: 준비됨 지정 객관식, 3회차: 퀴즈 없음."""
    prof, cid = make_classroom(world)
    entered_student(world, prof, cid, "s1@x.kr")
    first, second, third = (make_session(prof, cid, t) for t in ("1회차", "2회차", "3회차"))
    act(prof, cid, first, "start")
    closed = made(create(prof, cid, first, {**CHOICE, "prompt": "마감한 지정"}))
    plain = made(create(prof, cid, first, {**SHORT, "prompt": "지정 없음"}))
    set_daily(world, closed["id"])  # 준비됨일 때 지정한다
    set_state(world, closed["id"], opened=True)
    answer_rows(world, cid, first, closed["id"], [closed["choices"][1]["id"]])
    set_state(world, closed["id"], closed=True)
    act(prof, cid, first, "end")
    ready = made(create(prof, cid, second, {**CHOICE, "prompt": "준비된 지정"}))
    set_daily(world, ready["id"])
    return prof, cid, (first, second, third), (closed, plain, ready)


def test_exemption_limit_is_copied_to_a_new_section_and_a_new_term(world):
    prof, cid = make_classroom(world)
    set_limit(world, cid, 5)
    new = clone(prof, cid, name="웹", section_name="화목반").json()["id"]
    again = clone(prof, cid).json()["id"]
    assert (limit_of(world, new), limit_of(world, again)) == (5, 5)
    assert limit_of(world, cid) == 5


def test_default_limit_is_two_for_a_fresh_classroom_and_its_clone(world):
    prof, cid = make_classroom(world)
    new = clone(prof, cid).json()["id"]
    assert (limit_of(world, cid), limit_of(world, new)) == (2, 2)


def test_zero_limit_is_copied_as_zero_not_replaced_by_the_default(world):
    prof, cid = make_classroom(world)
    set_limit(world, cid, 0)
    assert limit_of(world, clone(prof, cid).json()["id"]) == 0


def test_designation_is_copied_with_the_quiz_including_a_closed_one(world):
    prof, cid, _, _ = source(world)
    res = clone(prof, cid)
    assert res.status_code == 201, res.text
    new = res.json()["id"]
    # 마감한 지정 퀴즈와 준비됨 지정 퀴즈 모두 지정이 따라가고, 둘 다 준비됨이다(열기·마감 시각 없음)
    assert daily_rows(world, new) == [
        ("1회차", "마감한 지정", 1, 0, 0),
        ("1회차", "지정 없음", 0, 0, 0),
        ("2회차", "준비된 지정", 1, 0, 0),
    ]
    first, second, _ = new_sessions(world, new)
    for session_id in (first["id"], second["id"]):
        assert {q["state"] for q in listed(prof, new, session_id)} == {"ready"}
    # 원본은 그대로다
    assert daily_rows(world, cid) == [
        ("1회차", "마감한 지정", 1, 1, 1),
        ("1회차", "지정 없음", 0, 0, 0),
        ("2회차", "준비된 지정", 1, 0, 0),
    ]


def test_each_new_session_has_at_most_one_designation(world):
    prof, cid, _, _ = source(world)
    new = clone(prof, cid).json()["id"]
    with world.db() as db:
        per_session = db.execute(
            "SELECT session_id, COUNT(*) FROM quizzes WHERE classroom_id = ? AND is_daily = 1 GROUP BY session_id",
            (new,),
        ).fetchall()
    assert [n for _, n in per_session] == [1, 1]


def test_answers_attendance_and_shown_quiz_are_not_copied(world):
    prof, cid, _, _ = source(world)
    new = clone(prof, cid).json()["id"]
    with world.db() as db:
        for table in ("quiz_answers", "attendance_marks", "attendance_windows", "attendance_requests"):
            assert db.execute(f"SELECT COUNT(*) FROM {table} WHERE classroom_id = ?", (new,)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM roster_entries WHERE classroom_id = ?", (new,)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM quiz_answers WHERE classroom_id = ?", (cid,)).fetchone()[0] == 1
    assert all((s["quiz_shown_id"], s["quiz_result_shown"]) == (None, 0) for s in new_sessions(world, new))


def test_designations_of_different_classrooms_do_not_mix(world):
    prof, cid, _, _ = source(world)
    other_cid = prof.post("/api/classrooms", json={"name": "다른 강좌"}, headers=ORIGIN).json()["id"]
    other_session = make_session(prof, other_cid, "1회차")
    plain = made(create(prof, other_cid, other_session))
    new = clone(prof, cid).json()["id"]
    assert limit_of(world, other_cid) == 2
    with world.db() as db:
        assert db.execute("SELECT is_daily FROM quizzes WHERE id = ?", (plain["id"],)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM quizzes WHERE classroom_id = ?", (other_cid,)).fetchone()[0] == 1
        assert db.execute("SELECT COUNT(*) FROM quizzes WHERE classroom_id = ? AND is_daily = 1", (new,)).fetchone()[0] == 2


def test_a_failure_while_copying_leaves_no_classroom_or_designation_behind(world, monkeypatch):
    prof, cid, _, _ = source(world)
    set_limit(world, cid, 7)
    with world.db() as db:
        before = [db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("classrooms", "quizzes")]

    from app import session_clone

    real = session_clone._copy_quizzes
    calls = []

    def fails_second_time(*args):
        calls.append(args)
        if len(calls) == 2:
            raise RuntimeError("디스크가 가득 찼다")
        return real(*args)

    monkeypatch.setattr(session_clone, "_copy_quizzes", fails_second_time)
    assert clone(prof, cid).status_code == 500
    with world.db() as db:
        after = [db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("classrooms", "quizzes")]
        assert db.execute("SELECT COUNT(*) FROM classrooms WHERE absence_exemption_limit = 7").fetchone()[0] == 1
    assert after == before
