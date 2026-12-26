"""008 T010: 오늘의 퀴즈 열린 수(Q)와 학생별 응답 횟수(R) 집계 시험 (AC6, C4, C5, C6)."""

import inspect

from attendance_world import act, entered_student, make_classroom, make_session
from test_quiz_answer import answer
from test_quiz_manage import SHORT, create, made
from test_quiz_run import run

from app import identity, quiz_results


def _mark_daily(world, qid):
    with world.db() as db:
        db.execute("UPDATE quizzes SET is_daily = 1 WHERE id = ?", (qid,))


def _choices_of(prof, cid, sid, qid):
    quiz = next(q for q in prof.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes").json()["quizzes"] if q["id"] == qid)
    return [c["id"] for c in quiz["choices"]]


def test_counts_only_opened_daily_quizzes_in_started_sessions(world):
    prof, cid = make_classroom(world, name="자료구조")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="1", name="김일")
    s2 = entered_student(world, prof, cid, "s2@x.kr", no="2", name="이이")

    # 1주차(종료): 일반 퀴즈(마감) + 오늘의 퀴즈(마감)
    sid1 = make_session(prof, cid, "1주차")
    regular = made(create(prof, cid, sid1))["id"]
    daily1 = made(create(prof, cid, sid1))["id"]
    _mark_daily(world, daily1)
    assert act(prof, cid, sid1, "start").status_code == 200
    assert run(prof, cid, sid1, regular, "open").status_code == 200
    assert answer(s1, cid, sid1, regular, choice_id=_choices_of(prof, cid, sid1, regular)[0]).status_code == 201
    assert run(prof, cid, sid1, regular, "close").status_code == 200
    assert run(prof, cid, sid1, daily1, "open").status_code == 200
    c0, c1 = _choices_of(prof, cid, sid1, daily1)[:2]
    # s1은 답을 바꿔도 R=1 (오답으로 바꿔도 1)
    assert answer(s1, cid, sid1, daily1, key="k1", choice_id=c0).status_code == 201
    assert answer(s1, cid, sid1, daily1, key="k2", choice_id=c1).status_code == 201
    assert run(prof, cid, sid1, daily1, "close").status_code == 200
    assert act(prof, cid, sid1, "end").status_code == 200

    # 2주차(종료): 지정만 하고 열지 않은 퀴즈 (Q 제외)
    sid_unopened = make_session(prof, cid, "2주차")
    unopened = made(create(prof, cid, sid_unopened))["id"]
    _mark_daily(world, unopened)
    assert act(prof, cid, sid_unopened, "start").status_code == 200
    assert act(prof, cid, sid_unopened, "end").status_code == 200

    # 3주차(수업 중): 단답 오늘의 퀴즈(열림 — Q에 포함)
    sid2 = make_session(prof, cid, "3주차")
    daily2 = made(create(prof, cid, sid2, SHORT))["id"]
    _mark_daily(world, daily2)
    assert act(prof, cid, sid2, "start").status_code == 200
    assert run(prof, cid, sid2, daily2, "open").status_code == 200
    assert answer(s1, cid, sid2, daily2, text="모르겠습니다").status_code == 201
    assert answer(s2, cid, sid2, daily2, text="재귀").status_code == 201

    # 4주차(수업 전): 지정만 된 퀴즈 (Q 제외)
    sid4_sched = make_session(prof, cid, "4주차")
    sched_daily = made(create(prof, cid, sid4_sched))["id"]
    _mark_daily(world, sched_daily)

    with world.db() as db:
        m1 = identity.membership_of_entry(
            db, cid, db.execute("SELECT id FROM roster_entries WHERE student_no = '1'").fetchone()[0]
        )
        m2 = identity.membership_of_entry(
            db, cid, db.execute("SELECT id FROM roster_entries WHERE student_no = '2'").fetchone()[0]
        )
        assert quiz_results.daily_opened_count(db, cid) == 2
        assert quiz_results.daily_answer_counts(db, cid) == {m1: 2, m2: 1}


def test_counts_do_not_mix_other_classrooms(world):
    prof_a, cid_a = make_classroom(world, owner="kim", name="강좌A")
    prof_b, cid_b = make_classroom(world, owner="lee", name="강좌B")
    sa = entered_student(world, prof_a, cid_a, "same@x.kr", no="1", name="김일")
    sb = entered_student(world, prof_b, cid_b, "same@x.kr", no="1", name="김일")

    sid_a = make_session(prof_a, cid_a, "A1")
    qa = made(create(prof_a, cid_a, sid_a))["id"]
    _mark_daily(world, qa)
    assert act(prof_a, cid_a, sid_a, "start").status_code == 200
    assert run(prof_a, cid_a, sid_a, qa, "open").status_code == 200
    assert answer(sa, cid_a, sid_a, qa, choice_id=_choices_of(prof_a, cid_a, sid_a, qa)[0]).status_code == 201

    sid_b = make_session(prof_b, cid_b, "B1")
    qb1 = made(create(prof_b, cid_b, sid_b))["id"]
    _mark_daily(world, qb1)
    assert act(prof_b, cid_b, sid_b, "start").status_code == 200
    assert run(prof_b, cid_b, sid_b, qb1, "open").status_code == 200
    assert run(prof_b, cid_b, sid_b, qb1, "close").status_code == 200
    assert act(prof_b, cid_b, sid_b, "end").status_code == 200
    sid_b2 = make_session(prof_b, cid_b, "B2")
    qb2 = made(create(prof_b, cid_b, sid_b2))["id"]
    _mark_daily(world, qb2)
    assert act(prof_b, cid_b, sid_b2, "start").status_code == 200
    assert run(prof_b, cid_b, sid_b2, qb2, "open").status_code == 200
    assert answer(sb, cid_b, sid_b2, qb2, choice_id=_choices_of(prof_b, cid_b, sid_b2, qb2)[0]).status_code == 201

    with world.db() as db:
        ma = db.execute("SELECT id FROM memberships WHERE classroom_id = ?", (cid_a,)).fetchone()[0]
        mb = db.execute("SELECT id FROM memberships WHERE classroom_id = ?", (cid_b,)).fetchone()[0]
        assert quiz_results.daily_opened_count(db, cid_a) == 1
        assert quiz_results.daily_answer_counts(db, cid_a) == {ma: 1}
        assert quiz_results.daily_opened_count(db, cid_b) == 2
        assert quiz_results.daily_answer_counts(db, cid_b) == {mb: 1}


def test_c4_daily_count_functions_do_not_read_answer_content_or_timestamp():
    for fn in (quiz_results.daily_opened_count, quiz_results.daily_answer_counts):
        source = inspect.getsource(fn)
        for forbidden in ("choice_id", "text", "created_at"):
            assert forbidden not in source, (fn.__name__, forbidden)
