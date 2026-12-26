"""008 T006: 오늘의 퀴즈의 열기·마감·결과 보이기·내리기와 응답은 005와 같다(AC5, AC29, C4, C8).

- 지정된 퀴즈를 교수와 조교가 열고 닫고 결과를 보이고 내리면, 지정되지 않은 같은 모양의 퀴즈와 응답 모양·`quiz.shown` 모양이 같다.
- 조교가 열고 마감한 퀴즈의 응답도 똑같이 기록되고, 출석하지 않은 학생도 답하며, 단답은 채점하지 않고 객관식 정답 여부는 저장에 영향이 없다.
"""

import json

import pytest
from conftest import ORIGIN
from test_assistant_live import Room
from test_chat_post import recorder
from test_quiz_daily import put
from test_quiz_manage import CHOICE, SHORT, create, made
from test_quiz_run import run

STEPS = ("open", "close", "show", "dismiss")


@pytest.fixture
def room(world):
    r = Room(world)
    r.prof.headers.update(ORIGIN)
    for s in r.students:
        s.headers.update(ORIGIN)
    return r


def skeleton(value):
    """값은 종류만, 구조는 그대로. 번호·문제 글이 달라도 같은 모양인지 본다."""
    if isinstance(value, dict):
        return {k: skeleton(v) for k, v in value.items()}
    if isinstance(value, list):
        return [skeleton(v) for v in value]
    return type(value).__name__


def answer(client, cid, sid, qid, key, **value):
    return client.post(f"/api/class/{cid}/sessions/{sid}/quizzes/{qid}/answers", json={"client_key": key, **value}, headers=ORIGIN)


def cycle(world, client, room, quiz):
    """열기 → (학생 답) → 마감 → 결과 보이기 → 내리기. (단계, 상태 코드, 응답 모양, quiz.shown 모양)을 모은다."""
    out = []
    for step in STEPS:
        rec = recorder(world)
        if step == "close":
            for student, pick in zip(room.students, quiz["choices"][:2], strict=True):
                assert answer(student, room.cid, room.sid, quiz["id"], f"k-{quiz['id']}", choice_id=pick["id"]).status_code == 201
            rec.published.clear()
        res = run(client, room.cid, room.sid, quiz["id"], step, headers={} if client is room.ta else ORIGIN)
        shown = [e for _, e, _ in rec.published if e["type"] == "quiz.shown"]
        out.append((step, res.status_code, skeleton(res.json()), [skeleton(e) for e in shown]))
        assert "daily" not in json.dumps([res.json(), shown])
    return out


@pytest.mark.parametrize("who", ["professor", "assistant"])
def test_a_daily_quiz_runs_exactly_like_a_plain_quiz(world, room, who):
    plain = made(create(room.prof, room.cid, room.sid, {**CHOICE, "prompt": "일반"}))
    daily = made(create(room.prof, room.cid, room.sid, {**CHOICE, "prompt": "오늘의"}))
    assert put(room.prof, room.cid, room.sid, daily["id"], True).status_code == 200
    client = room.prof if who == "professor" else room.ta
    plain_run = cycle(world, client, room, plain)
    daily_run = cycle(world, client, room, daily)
    assert [s[:2] for s in daily_run] == [(step, 200) for step in STEPS]
    assert daily_run == plain_run  # 상태 코드, 응답 모양, quiz.shown 모양이 같다
    # 지정은 열고 닫아도 그대로다
    with world.db() as db:
        assert db.execute("SELECT is_daily FROM quizzes WHERE id = ?", (daily["id"],)).fetchone()[0] == 1


def test_an_assistant_opens_and_closes_the_daily_quiz_and_the_answers_are_recorded(world, room):
    daily = made(create(room.prof, room.cid, room.sid, CHOICE))
    assert put(room.prof, room.cid, room.sid, daily["id"], True).status_code == 200
    assert run(room.ta, room.cid, room.sid, daily["id"], "open", headers={}).status_code == 200
    first, second = room.students
    assert answer(first, room.cid, room.sid, daily["id"], "a1", choice_id=daily["choices"][1]["id"]).status_code == 201
    assert answer(second, room.cid, room.sid, daily["id"], "b1", choice_id=daily["choices"][0]["id"]).status_code == 201
    assert answer(first, room.cid, room.sid, daily["id"], "a2", choice_id=daily["choices"][0]["id"]).status_code == 201  # 바꾼 답
    assert run(room.ta, room.cid, room.sid, daily["id"], "close", headers={}).status_code == 200
    late = answer(first, room.cid, room.sid, daily["id"], "a3", choice_id=daily["choices"][1]["id"])
    assert late.status_code == 409  # 마감 뒤 답은 받지 않는다(005)
    with world.db() as db:
        rows = db.execute("SELECT membership_id, client_key FROM quiz_answers WHERE quiz_id = ? ORDER BY id", (daily["id"],)).fetchall()
        who = db.execute(
            "SELECT type, actor_kind FROM events WHERE classroom_id = ? AND type IN ('quiz_opened', 'quiz_closed') ORDER BY id",
            (room.cid,),
        ).fetchall()
    assert [r["client_key"] for r in rows] == ["a1", "b1", "a2"] and len({r["membership_id"] for r in rows}) == 2
    assert [tuple(r) for r in who] == [("quiz_opened", "assistant"), ("quiz_closed", "assistant")]


def test_a_student_who_never_checked_in_can_answer_the_daily_quiz(world, room):
    daily = made(create(room.prof, room.cid, room.sid, SHORT))
    assert put(room.prof, room.cid, room.sid, daily["id"], True).status_code == 200
    run(room.prof, room.cid, room.sid, daily["id"], "open")
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM attendance_marks WHERE classroom_id = ?", (room.cid,)).fetchone()[0] == 0
    res = answer(room.student, room.cid, room.sid, daily["id"], "k1", text="출석 안 했어요")
    assert res.status_code == 201, res.text
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM quiz_answers WHERE quiz_id = ?", (daily["id"],)).fetchone()[0] == 1


def test_short_answers_are_not_graded_and_choice_correctness_does_not_change_storage(world, room):
    choice = made(create(room.prof, room.cid, room.sid, CHOICE))
    short = made(create(room.prof, room.cid, room.sid, SHORT))
    assert put(room.prof, room.cid, room.sid, choice["id"], True).status_code == 200
    run(room.prof, room.cid, room.sid, choice["id"], "open")
    right = next(c for c in choice["choices"] if c["correct"])
    wrong = next(c for c in choice["choices"] if not c["correct"])
    first, second = room.students
    ok = answer(first, room.cid, room.sid, choice["id"], "r", choice_id=right["id"])
    bad = answer(second, room.cid, room.sid, choice["id"], "w", choice_id=wrong["id"])
    assert (ok.status_code, bad.status_code) == (201, 201)
    assert set(ok.json()) == set(bad.json()) == {"mine"}  # 정답 여부가 응답에 나오지 않는다
    run(room.prof, room.cid, room.sid, choice["id"], "close")
    run(room.prof, room.cid, room.sid, short["id"], "open")
    assert answer(first, room.cid, room.sid, short["id"], "s", text="아무 말").status_code == 201
    with world.db() as db:
        columns = {r["name"] for r in db.execute("PRAGMA table_info(quiz_answers)")}
        stored = db.execute("SELECT COUNT(*) FROM quiz_answers WHERE classroom_id = ?", (room.cid,)).fetchone()[0]
    assert stored == 3 and not columns & {"correct", "score", "is_correct", "graded"}
