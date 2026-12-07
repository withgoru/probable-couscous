"""005 T006: 분반 만들기·새 학기 복제 때 퀴즈 복사(AC6, C5).

- 회차마다 퀴즈와 선택지가 문제·순서·정답 그대로 '준비됨'으로 복사된다. 원본이 열렸거나 마감됐어도 준비됨이다.
- 응답, 보이는 퀴즈(`quiz_shown_id`, `quiz_result_shown`)는 복사하지 않는다.
- 복제가 도중에 실패하면 퀴즈도 함께 되돌려진다(회차 복사와 같은 쓰기 트랜잭션).
"""

from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_clone_sessions import clone, live_decks, make_source
from test_quiz_manage import CHOICE, SHORT, answer_rows, create, listed, made, set_state


def quiz_source(world):
    """회차 셋: 1회차(마감한 객관식에 응답, 보이는 중 + 준비된 단답), 2회차(준비된 객관식 다섯 칸), 3회차(퀴즈 없음)."""
    prof, cid = make_classroom(world)
    entered_student(world, prof, cid, "s1@x.kr")
    first, second, third = (make_session(prof, cid, title) for title in ("1회차", "2회차", "3회차"))
    act(prof, cid, first, "start")
    closed = made(create(prof, cid, first))
    short = made(create(prof, cid, first, SHORT))
    set_state(world, closed["id"], opened=True)
    answer_rows(world, cid, first, closed["id"], [closed["choices"][1]["id"]])
    set_state(world, closed["id"], closed=True)
    act(prof, cid, first, "end")
    # 종료는 보이는 카드를 비운다(T012). 끝난 뒤 결과를 보인 회차로 둔다(T011 사용자 결정)
    with world.db() as db:
        db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 1 WHERE id = ?", (closed["id"], first))
    five = made(create(prof, cid, second, {**CHOICE, "choices": ["가", "나", "다", "라", "마"], "correct": 4}))
    return prof, cid, (first, second, third), (closed, short, five)


def new_sessions(world, cid):
    with world.db() as db:
        return [
            dict(r)
            for r in db.execute(
                "SELECT id, title, quiz_shown_id, quiz_result_shown FROM class_sessions WHERE classroom_id = ? "
                "ORDER BY sort_order, id",
                (cid,),
            )
        ]


def without_ids(quiz):
    return {
        "kind": quiz["kind"],
        "prompt": quiz["prompt"],
        "choices": [(c["label"], c["correct"]) for c in quiz["choices"]],
    }


def test_quizzes_are_copied_ready_with_the_same_prompt_choices_and_answer(world):
    prof, cid, _, (closed, short, five) = quiz_source(world)
    res = clone(prof, cid, name="웹", section_name="화목반")
    assert res.status_code == 201, res.text
    new = res.json()["id"]
    first, second, third = new_sessions(world, new)
    copied_first = listed(prof, new, first["id"])
    assert [without_ids(q) for q in copied_first] == [without_ids(closed), without_ids(short)]  # 만든 순서 그대로
    assert [without_ids(q) for q in listed(prof, new, second["id"])] == [without_ids(five)]
    assert listed(prof, new, third["id"]) == []
    # 원본이 마감됐어도 복사본은 준비됨이고 결과가 없다. 다시 고치고 열 수 있다
    for q in copied_first + listed(prof, new, second["id"]):
        assert (q["state"], q["result"]) == ("ready", None)
    with world.db() as db:
        rows = db.execute(
            "SELECT opened_at, closed_at, closed_by FROM quizzes WHERE classroom_id = ?", (new,)
        ).fetchall()
    assert [tuple(r) for r in rows] == [(None, None, None)] * 3


def test_copied_quiz_was_made_at_clone_time(world):
    # 회차처럼 새 강좌에서 '만든 시각'은 복제한 시각이다
    prof, cid, _, _ = quiz_source(world)
    world.clock.advance(hours=3)
    new = clone(prof, cid).json()["id"]
    with world.db() as db:
        made_at = {r[0] for r in db.execute("SELECT created_at FROM quizzes WHERE classroom_id = ?", (new,))}
    assert made_at == {world.clock.now().isoformat()}


def test_copies_are_new_rows_in_the_new_classroom(world):
    # C5: 새 강좌의 새 번호. 원본 퀴즈·선택지를 가리키지 않는다
    prof, cid, (source_first, _, _), (closed, _, _) = quiz_source(world)
    new = clone(prof, cid).json()["id"]
    first, second, _ = new_sessions(world, new)
    copied = listed(prof, new, first["id"])[0]
    assert copied["id"] != closed["id"]
    assert not {c["id"] for c in copied["choices"]} & {c["id"] for c in closed["choices"]}
    with world.db() as db:
        assert db.execute(
            "SELECT COUNT(*) FROM quiz_choices c JOIN quizzes q ON q.id = c.quiz_id "
            "WHERE q.classroom_id = ? AND c.classroom_id <> q.classroom_id",
            (new,),
        ).fetchone()[0] == 0
        positions = db.execute(
            "SELECT position FROM quiz_choices WHERE quiz_id = ? ORDER BY position", (listed(prof, new, second["id"])[0]["id"],)
        ).fetchall()
    assert [p for (p,) in positions] == [0, 1, 2, 3, 4]
    # 원본은 그대로다
    assert [q["state"] for q in listed(prof, cid, source_first)] == ["closed", "ready"]


def test_answers_and_the_shown_quiz_are_not_copied(world):
    prof, cid, _, _ = quiz_source(world)
    new = clone(prof, cid).json()["id"]
    assert new_sessions(world, cid)[0]["quiz_shown_id"] is not None  # 원본은 보이는 중이다
    assert all((s["quiz_shown_id"], s["quiz_result_shown"]) == (None, 0) for s in new_sessions(world, new))
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM quiz_answers WHERE classroom_id = ?", (new,)).fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM quiz_answers WHERE classroom_id = ?", (cid,)).fetchone()[0] == 1


def test_copied_quiz_can_be_edited_like_any_ready_quiz(world):
    prof, cid, _, _ = quiz_source(world)
    new = clone(prof, cid).json()["id"]
    first = new_sessions(world, new)[0]
    quiz = listed(prof, new, first["id"])[0]
    res = prof.put(f"/api/classrooms/{new}/sessions/{first['id']}/quizzes/{quiz['id']}", json=SHORT, headers=ORIGIN)
    assert res.status_code == 200, res.text


def test_a_failure_while_copying_leaves_no_quizzes_behind(world, monkeypatch):
    prof, cid, _, _ = quiz_source(world)
    with world.db() as db:
        before = [db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("classrooms", "quizzes", "quiz_choices")]

    # 1회차 퀴즈를 복사한 뒤 2회차 퀴즈를 복사하다 실패한다
    from app import session_clone

    real = session_clone._copy_quizzes
    calls = []

    def fails_second_time(*args):
        calls.append(args)
        if len(calls) == 2:
            raise RuntimeError("디스크가 가득 찼다")
        return real(*args)

    monkeypatch.setattr(session_clone, "_copy_quizzes", fails_second_time)
    res = clone(prof, cid)
    assert res.status_code == 500
    with world.db() as db:
        after = [db.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("classrooms", "quizzes", "quiz_choices")]
    assert after == before


def test_session_with_a_deck_gets_its_quizzes_too(world):
    # 묶음이 있는 회차도 퀴즈가 복사된다(묶음 복사 앞에서 부른다, 변이 검사)
    prof, cid, ids, _ = make_source(world)
    quiz = made(create(prof, cid, ids[0]))
    new = clone(prof, cid).json()["id"]
    decks = live_decks(world, new)
    with_deck = next(s for s in new_sessions(world, new) if s["title"] == "1회차")["id"]
    assert with_deck in decks
    assert [without_ids(q) for q in listed(prof, new, with_deck)] == [without_ids(quiz)]
