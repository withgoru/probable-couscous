"""008 T018: 참여 읽기 비용(plan 위험 8, C13). 쿼리 수는 시작한 회차 수에 따라 늘지만 학생 수에는 따르지 않는다.

학생 200명 × 시작한 회차 30개를 SQL로 직접 시드하고(출석 절반, 오늘의 퀴즈 열 개에 응답), `GET participation`이 한 번 읽을 때
실행하는 SELECT 수를 센다. 학생 5명과 200명이 같고, 회차가 3개에서 30개로 늘 때 늘어나는 수가 회차 수 차이 이하다.
실제 소요 시간은 `-s`로 돌리면 출력한다(기록은 `notes/T018.md`).
"""

import time

from attendance_world import make_classroom
from conftest import ORIGIN

from app import participation as participation_module

NOW = "2026-03-01T09:00:00+00:00"
DAILY_QUIZZES = 10


def bulk(world, cid, students, sessions):
    """학생 `students`명, 시작해 끝낸 회차 `sessions`개, 오늘의 퀴즈 `DAILY_QUIZZES`개. 출석은 학생·회차마다 번갈아 절반."""
    with world.db() as db:
        sids = [
            db.execute(
                "INSERT INTO class_sessions(classroom_id, title, sort_order, status, created_at, first_started_at, started_at, "
                "ended_at) VALUES (?, ?, ?, 'ended', ?, ?, ?, ?)",
                (cid, f"{n}회차", n, NOW, NOW, NOW, NOW),
            ).lastrowid
            for n in range(1, sessions + 1)
        ]
        members = []
        for n in range(students):
            email = f"bulk{cid}-{n}@x.kr"
            account = db.execute("INSERT INTO accounts(email_norm, created_at) VALUES (?, ?)", (email, NOW)).lastrowid
            entry = db.execute(
                "INSERT INTO roster_entries(classroom_id, student_no, name, email_norm, created_at) VALUES (?, ?, ?, ?, ?)",
                (cid, f"{20240000 + n}", f"학생{n}", email, NOW),
            ).lastrowid
            member = db.execute(
                "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)", (cid, f"닉{n}", NOW)
            ).lastrowid
            db.execute(
                "INSERT INTO member_identities(membership_id, classroom_id, account_id, roster_entry_id) VALUES (?, ?, ?, ?)",
                (member, cid, account, entry),
            )
            members.append((member, entry))
            db.executemany(
                "INSERT INTO attendance_marks(classroom_id, session_id, roster_entry_id, kind, actor_kind, actor_ref, created_at) "
                "VALUES (?, ?, ?, 'manual_present', 'professor', 7, ?)",
                [(cid, sid, entry, NOW) for i, sid in enumerate(sids) if (i + n) % 2 == 0],
            )
        for sid in sids[:DAILY_QUIZZES]:
            quiz = db.execute(
                "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at, is_daily) VALUES (?, ?, 'short', 'q', ?, 1)",
                (cid, sid, NOW),
            ).lastrowid
            db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, quiz))
            db.executemany(
                "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, text, client_key, created_at) "
                "VALUES (?, ?, ?, ?, '답', 'k', ?)",
                [(cid, sid, quiz, member, NOW) for i, (member, _) in enumerate(members) if i % 3 != 0],
            )
            db.execute("UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (NOW, quiz))
        db.commit()


def statements(world, cid):
    """`GET participation`의 계산이 실행하는 SELECT 수(읽기 트랜잭션 하나 안)."""
    seen = []
    db = world.db()
    db.set_trace_callback(lambda sql: seen.append(sql) if sql.lstrip().upper().startswith("SELECT") else None)
    try:
        db.execute("BEGIN DEFERRED")
        body = participation_module._snapshot(db, cid, world.clock.now())
        db.execute("COMMIT")
    finally:
        db.close()
    return len(seen), body


def classroom(world, name, owner):
    prof, cid = make_classroom(world, owner=owner, name=name)
    prof.headers.update(ORIGIN)
    return prof, cid


def test_query_count_follows_the_started_sessions_and_not_the_students(world):
    _p1, small30 = classroom(world, "소규모 30", "kim")
    _p2, big30 = classroom(world, "대규모 30", "kim")
    _p3, big3 = classroom(world, "대규모 3", "kim")
    bulk(world, small30, 5, 30)
    bulk(world, big30, 200, 30)
    bulk(world, big3, 200, 3)

    n_small30, body_small = statements(world, small30)
    n_big30, body_big = statements(world, big30)
    n_big3, body_big3 = statements(world, big3)
    assert (body_small["started"], len(body_small["students"])) == (30, 5)
    assert (body_big["started"], len(body_big["students"])) == (30, 200)
    assert (body_big3["started"], len(body_big3["students"])) == (3, 200)
    assert body_big["daily_opened"] == DAILY_QUIZZES
    assert body_big["students"][1]["daily_answered"] == DAILY_QUIZZES  # 시드가 헛돌지 않는다(학생 번호 1은 응답한다)
    # 학생 수에는 따르지 않는다
    assert n_small30 == n_big30
    # 회차에는 따른다: 회차 하나당 한 번(`latest_marks`)씩만 늘어난다
    assert 0 < n_big3 < n_big30
    assert n_big30 - n_big3 == 30 - 3
    assert n_big30 <= 30 + 12  # 상한: 시작한 회차 수 + 고정 몇 개


def test_the_http_read_of_200_students_by_30_sessions_is_quick_and_prints_the_time(world, capsys):
    prof, cid = classroom(world, "대규모", "kim")
    bulk(world, cid, 200, 30)
    timings = []
    for _ in range(5):
        start = time.perf_counter()
        res = prof.get(f"/api/classrooms/{cid}/participation")
        timings.append(time.perf_counter() - start)
        assert res.status_code == 200
    body = res.json()
    assert len(body["students"]) == 200
    start = time.perf_counter()
    csv = prof.get(f"/api/classrooms/{cid}/participation.csv")
    csv_time = time.perf_counter() - start
    assert csv.status_code == 200 and csv.content.count(b"\r\n") == 201
    with capsys.disabled():
        print(f"\n[T018] 200명×30회차 GET participation: 최소 {min(timings) * 1000:.0f}ms, "
              f"최대 {max(timings) * 1000:.0f}ms, 평균 {sum(timings) / len(timings) * 1000:.0f}ms; CSV {csv_time * 1000:.0f}ms")
    assert max(timings) < 5.0  # 느려졌음을 알아챌 정도의 거친 상한(10초마다 부르는 화면이 감당해야 하는 수준의 안전선)
