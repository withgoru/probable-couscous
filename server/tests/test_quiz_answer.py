"""005 T009: 학생 응답 서버. AC16, AC17(서버 쪽), AC28, AC29, C6, C7, C8, C13.

- `POST /api/class/{c}/sessions/{s}/quizzes/{q}/answers {choice_id | text, client_key}` → 201 `{mine}`.
- 답 바꾸기는 새 행이다(추가만, C6). 최종 답은 학생마다 마지막 행이다. 같은 `client_key`는 처음 행을 돌려준다.
- 빈 답·길이 초과는 422(AC17 문구). 다른 퀴즈의 선택지는 422. 열리지 않은 퀴즈 409, 마감 뒤 409(오류 표 문구).
- 학생 `live`의 보이는 퀴즈에 내 최종 답(`mine`)이 있다. 다른 학생의 답은 없다.
- 마감과 답 쓰기는 같은 쓰기 잠금으로 차례가 정해진다(plan 위험 6).
"""

import re
import sqlite3
import threading

import pytest
from attendance_world import entered_student, invite_token, make_classroom, make_session
from conftest import ORIGIN
from test_chat_post import live_class, recorder
from test_quiz_manage import SHORT, create, made
from test_quiz_run import live, run

from app import quizzes
from app.db import connect
from app.quiz_results import tally

EMPTY = "답을 고르거나 써 주세요."  # AC17
TOO_LONG = "답은 1~100자로 써 주세요."  # AC17
CLOSED = "퀴즈가 마감되어 답을 받지 않았습니다."  # 오류 표
NOT_OPEN = quizzes.ANSWER_NOT_OPEN
BAD_REQUEST = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."
NOT_MEMBER = "이 강좌에 입장한 학생만 답할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def answer(client, cid, sid, qid, key="k1", headers=ORIGIN, **value):
    return client.post(
        f"/api/class/{cid}/sessions/{sid}/quizzes/{qid}/answers", json={**value, "client_key": key}, headers=headers
    )


def answers(world, qid):
    with world.db() as db:
        return [
            dict(r)
            for r in db.execute(
                "SELECT membership_id, choice_id, text, client_key FROM quiz_answers WHERE quiz_id = ? ORDER BY id", (qid,)
            )
        ]


def second_device(world, prof, cid, email):
    """이미 입장한 학생이 다른 기기에서 같은 이메일로 다시 입장한다(같은 멤버십)."""
    token = invite_token(prof, cid)
    world.clock.advance(minutes=2)  # 같은 이메일의 코드 다시 받기 간격
    device = world.client()
    assert device.post(f"/api/join/{token}/email", json={"email": email}, headers=ORIGIN).json()["next"] == "code"
    world.app.state.mail_worker.process_due()
    code = re.search(r"\b(\d{6})\b", [m for m in world.app.state.mailer.sent if m.to == email][-1].text).group(1)
    assert device.post(f"/api/join/{token}/code", json={"email": email, "code": code}, headers=ORIGIN).status_code == 200
    assert device.post(f"/api/join/{token}/enter", headers=ORIGIN).status_code == 200
    return device


def open_class(world, students=1, kind="choice"):
    prof, cid, sid, people = live_class(world, students)
    quiz = made(create(prof, cid, sid) if kind == "choice" else create(prof, cid, sid, SHORT))
    assert run(prof, cid, sid, quiz["id"], "open").status_code == 200
    return prof, cid, sid, people, quiz


# --- 답 내기·바꾸기 ---------------------------------------------------------------------------


def test_choice_answer_is_saved_and_returned_as_mine(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    pick = quiz["choices"][1]["id"]
    res = answer(s1, cid, sid, quiz["id"], choice_id=pick)
    assert res.status_code == 201, res.text
    assert res.json() == {"mine": {"choice_id": pick, "text": None}}
    [row] = answers(world, quiz["id"])
    assert (row["choice_id"], row["text"], row["client_key"]) == (pick, None, "k1")


def test_short_answer_is_cleaned_and_saved(world):
    _prof, cid, sid, (s1,), quiz = open_class(world, kind="short")
    res = answer(s1, cid, sid, quiz["id"], text="  서울 ")
    assert res.status_code == 201, res.text
    assert res.json() == {"mine": {"choice_id": None, "text": "서울"}}
    assert [r["text"] for r in answers(world, quiz["id"])] == ["서울"]


def test_changing_the_answer_adds_a_row_and_the_last_one_counts(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    first, second = quiz["choices"][0]["id"], quiz["choices"][2]["id"]
    answer(s1, cid, sid, quiz["id"], key="a", choice_id=first)
    res = answer(s1, cid, sid, quiz["id"], key="b", choice_id=second)
    assert res.json() == {"mine": {"choice_id": second, "text": None}}
    assert [r["choice_id"] for r in answers(world, quiz["id"])] == [first, second]  # 바꾼 기록이 모두 남는다(AC29)
    with world.db() as db:
        counted = tally(db, cid, quiz["id"])
    assert counted.total == 1 and [c.count for c in counted.choices] == [0, 0, 1]


def test_the_same_press_returns_the_first_row(world):
    # 다시 눌러도 하나로 센다(오류 표). 그사이 바꾼 답이 있어도 그 누름의 처음 행을 돌려준다
    _prof, cid, sid, (s1,), quiz = open_class(world)
    first, second = quiz["choices"][0]["id"], quiz["choices"][1]["id"]
    answer(s1, cid, sid, quiz["id"], key="a", choice_id=first)
    answer(s1, cid, sid, quiz["id"], key="b", choice_id=second)
    res = answer(s1, cid, sid, quiz["id"], key="a", choice_id=second)
    assert (res.status_code, res.json()) == (201, {"mine": {"choice_id": first, "text": None}})
    assert len(answers(world, quiz["id"])) == 2


def test_the_same_press_after_closing_returns_the_first_row(world):
    # 응답이 끊겨 다시 보낸 누름은 마감 뒤에도 처음 행을 돌려준다(받은 답이므로 "받지 않았습니다"가 아니다)
    prof, cid, sid, (s1,), quiz = open_class(world)
    pick = quiz["choices"][0]["id"]
    answer(s1, cid, sid, quiz["id"], choice_id=pick)
    run(prof, cid, sid, quiz["id"], "close")
    res = answer(s1, cid, sid, quiz["id"], choice_id=pick)
    assert (res.status_code, res.json()) == (201, {"mine": {"choice_id": pick, "text": None}})


def test_two_devices_of_one_student_count_once(world):
    # 한 학생(멤버십)의 응답은 기기가 여럿이어도 하나로 센다(AC29)
    prof, cid, sid, (s1,), quiz = open_class(world)
    phone = second_device(world, prof, cid, "s1@x.kr")
    with world.db() as db:
        assert db.execute("SELECT COUNT(DISTINCT id) FROM memberships WHERE classroom_id = ?", (cid,)).fetchone()[0] == 1
    answer(s1, cid, sid, quiz["id"], key="laptop", choice_id=quiz["choices"][0]["id"])
    answer(phone, cid, sid, quiz["id"], key="phone", choice_id=quiz["choices"][1]["id"])
    with world.db() as db:
        assert tally(db, cid, quiz["id"]).total == 1


def test_answers_are_not_published(world):
    # 응답 수 알림은 T010이다. 답 자체는 누구에게도 보내지 않는다(C7)
    _prof, cid, sid, (s1,), quiz = open_class(world)
    rec = recorder(world)
    answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
    assert [e for _, e, _ in rec.published if e["type"] not in ("quiz.tally", "quiz.count")] == []


# --- 형식 검사(422) ------------------------------------------------------------------------------


@pytest.mark.parametrize("value", [{}, {"choice_id": None}])
def test_choice_without_a_pick_is_empty(world, value):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    res = answer(s1, cid, sid, quiz["id"], **value)
    assert (res.status_code, res.json()["detail"]) == (422, EMPTY)
    assert answers(world, quiz["id"]) == []


@pytest.mark.parametrize(("value", "message"), [
    ({}, EMPTY), ({"text": ""}, EMPTY), ({"text": "   "}, EMPTY), ({"text": 3}, EMPTY),
    ({"text": "가" * 101}, TOO_LONG), ({"text": "가\x00나"}, TOO_LONG),
])
def test_short_answer_must_be_1_to_100_characters(world, value, message):
    _prof, cid, sid, (s1,), quiz = open_class(world, kind="short")
    res = answer(s1, cid, sid, quiz["id"], **value)
    assert (res.status_code, res.json()["detail"]) == (422, message)
    assert answers(world, quiz["id"]) == []


def test_100_characters_are_accepted(world):
    _prof, cid, sid, (s1,), quiz = open_class(world, kind="short")
    assert answer(s1, cid, sid, quiz["id"], text="가" * 100).status_code == 201


@pytest.mark.parametrize("bad", ["other_quiz", "missing", True, "1", 1.0, 10**20, -(10**20)])
def test_a_choice_of_another_quiz_or_not_a_number_is_refused(world, bad):
    prof, cid, sid, (s1,), quiz = open_class(world)
    other = made(create(prof, cid, sid))
    value = {"other_quiz": other["choices"][0]["id"], "missing": 999999}.get(bad, bad) if isinstance(bad, str) else bad
    res = answer(s1, cid, sid, quiz["id"], choice_id=value)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_REQUEST)
    assert answers(world, quiz["id"]) == []


@pytest.mark.parametrize("key", [None, "", "x" * 65, 7, "\x00ab"])
def test_client_key_is_required(world, key):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    res = answer(s1, cid, sid, quiz["id"], key=key, choice_id=quiz["choices"][0]["id"])
    assert (res.status_code, res.json()["detail"]) == (422, BAD_REQUEST)


def test_choice_quiz_ignores_text_and_short_quiz_ignores_choice(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    res = answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"], text="무시된다")
    assert res.json()["mine"]["text"] is None


# --- 상태(409·404) --------------------------------------------------------------------------------


def test_a_ready_quiz_cannot_be_answered(world):
    prof, cid, sid, (s1,), _ = open_class(world)
    ready = made(create(prof, cid, sid))
    res = answer(s1, cid, sid, ready["id"], choice_id=ready["choices"][0]["id"])
    assert (res.status_code, res.json()["detail"]) == (409, NOT_OPEN)


def test_a_closed_quiz_does_not_take_answers_and_the_earlier_answer_stays(world):
    prof, cid, sid, (s1,), quiz = open_class(world)
    first = quiz["choices"][0]["id"]
    answer(s1, cid, sid, quiz["id"], key="a", choice_id=first)
    run(prof, cid, sid, quiz["id"], "close")
    res = answer(s1, cid, sid, quiz["id"], key="b", choice_id=quiz["choices"][1]["id"])
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED)
    assert [r["choice_id"] for r in answers(world, quiz["id"])] == [first]


def test_an_open_quiz_of_an_ended_session_does_not_take_answers(world):
    # 수업 종료 때의 자동 마감은 T012다. 그 전에도 끝난 회차의 열린 퀴즈는 답을 받지 않는다(AC28)
    _prof, cid, sid, (s1,), quiz = open_class(world)
    with world.db() as db:
        db.execute("UPDATE class_sessions SET status = 'ended' WHERE id = ?", (sid,))
    res = answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED)


def test_unknown_quiz_or_session_is_404(world):
    prof, cid, sid, (s1,), quiz = open_class(world)
    other = make_session(prof, cid, "2회차")
    for s, q in ((sid, 999999), (other, quiz["id"]), (999999, quiz["id"])):
        res = answer(s1, cid, s, q, choice_id=quiz["choices"][0]["id"])
        assert res.status_code == 404, (s, q)


# --- 권한 ---------------------------------------------------------------------------------------


def test_a_student_who_did_not_check_in_can_answer(world):
    # 출석과 상관없다(AC16). live_class의 학생은 출석하지 않았다
    _prof, cid, sid, (s1,), quiz = open_class(world)
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM attendance_marks WHERE session_id = ?", (sid,)).fetchone()[0] == 0
    assert answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"]).status_code == 201


def test_removed_or_signed_out_students_cannot_answer(world):
    prof, cid, sid, (s1, s2), quiz = open_class(world, students=2)
    ids = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['s1@x.kr']}", headers=ORIGIN).status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/roster/{ids['s2@x.kr']}/revoke-login", headers=ORIGIN).status_code == 200
    for s in (s1, s2):
        res = answer(s, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
        assert res.status_code == 403, res.text
    assert answers(world, quiz["id"]) == []


def test_student_removed_after_the_permission_check_cannot_answer(world, monkeypatch):
    from app import identity

    _prof, cid, sid, (s1,), quiz = open_class(world)
    monkeypatch.setattr(identity, "roster_entry_of", lambda *_a: None)
    res = answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
    assert (res.status_code, res.json()["detail"]) == (403, NOT_MEMBER)
    assert answers(world, quiz["id"]) == []


def test_professor_other_classroom_student_and_missing_origin_are_refused(world):
    prof, cid, sid, (s1,), quiz = open_class(world)
    other_prof, other = make_classroom(world, owner="lee", name="다른 강좌")
    stranger = entered_student(world, other_prof, other, "x@x.kr")
    pick = quiz["choices"][0]["id"]
    res = answer(prof, cid, sid, quiz["id"], choice_id=pick)
    assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    res = answer(stranger, cid, sid, quiz["id"], choice_id=pick)
    assert (res.status_code, res.json()["detail"]) == (403, NOT_MEMBER)
    assert answer(s1, cid, sid, quiz["id"], headers={}, choice_id=pick).status_code == 403
    assert answers(world, quiz["id"]) == []


# --- live의 mine ---------------------------------------------------------------------------------


def test_student_live_has_only_my_final_answer(world):
    prof, cid, sid, (s1, s2), quiz = open_class(world, students=2)
    assert live(s1, cid, sid)["quiz"]["shown"]["mine"] is None
    answer(s1, cid, sid, quiz["id"], key="a", choice_id=quiz["choices"][0]["id"])
    answer(s1, cid, sid, quiz["id"], key="b", choice_id=quiz["choices"][2]["id"])
    answer(s2, cid, sid, quiz["id"], choice_id=quiz["choices"][1]["id"])
    assert live(s1, cid, sid)["quiz"]["shown"]["mine"] == {"choice_id": quiz["choices"][2]["id"], "text": None}
    assert live(s2, cid, sid)["quiz"]["shown"]["mine"] == {"choice_id": quiz["choices"][1]["id"], "text": None}
    run(prof, cid, sid, quiz["id"], "close")  # 마감 뒤에도 내 최종 답이 남는다(AC18)
    assert live(s1, cid, sid)["quiz"]["shown"]["mine"]["choice_id"] == quiz["choices"][2]["id"]


def test_projector_and_professor_live_have_no_mine(world):
    prof, cid, sid, (s1,), quiz = open_class(world)
    answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
    assert "mine" not in live(prof, cid, sid, "projector")["quiz"]["shown"]
    assert "mine" not in str(live(prof, cid, sid)["quiz"])


# --- 경합(plan 위험 6) -----------------------------------------------------------------------------


@pytest.mark.parametrize("order", ["close_first", "answer_first"])
def test_close_and_answer_are_ordered_by_the_write_lock(world, order):
    # 다른 연결이 쓰기 잠금을 쥔 채 마감하는 동안 답이 들어온다. 답은 잠금을 기다렸다가 마감을 보고 409다
    _prof, cid, sid, (s1,), quiz = open_class(world)
    pick = quiz["choices"][0]["id"]
    if order == "answer_first":
        assert answer(s1, cid, sid, quiz["id"], key="early", choice_id=pick).status_code == 201
    holder = connect(world.settings.database_path)
    holder.execute("BEGIN IMMEDIATE")
    holder.execute(
        "UPDATE quizzes SET closed_at = '2026-03-01T09:05:00+00:00', closed_by = 'professor' WHERE id = ?", (quiz["id"],)
    )
    result = {}
    late = threading.Thread(
        target=lambda: result.setdefault("res", answer(s1, cid, sid, quiz["id"], key="late", choice_id=pick))
    )
    late.start()
    late.join(timeout=0.5)
    assert late.is_alive()  # 잠금을 기다린다
    holder.execute("COMMIT")
    holder.close()
    late.join()
    assert (result["res"].status_code, result["res"].json()["detail"]) == (409, CLOSED)
    keys = [r["client_key"] for r in answers(world, quiz["id"])]
    assert keys == (["early"] if order == "answer_first" else [])
    with world.db() as db:
        assert tally(db, cid, quiz["id"]).total == len(keys)


def test_the_insert_trigger_still_refuses_if_the_check_is_skipped(world, monkeypatch):
    # 앞선 검사를 빼도 트리거(열린 퀴즈에만 답)가 막고 같은 409가 나간다(이중 방어)
    prof, cid, sid, (s1,), quiz = open_class(world)
    run(prof, cid, sid, quiz["id"], "close")
    monkeypatch.setattr(quizzes, "_answer_refusal", lambda *a: None)
    res = answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"])
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED)


def test_64_character_key_is_accepted(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    assert answer(s1, cid, sid, quiz["id"], key="x" * 64, choice_id=quiz["choices"][0]["id"]).status_code == 201


def test_other_integrity_errors_are_not_reported_as_closed(world, monkeypatch):
    # 다른 제약 위반은 "마감"으로 숨기지 않는다(앞선 검사의 빈틈을 드러낸다, 리뷰)
    _prof, cid, sid, (s1,), quiz = open_class(world, kind="short")
    monkeypatch.setattr(quizzes, "clean_short_answer", lambda raw: "가" * 101)  # 길이 CHECK에 걸리는 글
    with pytest.raises(sqlite3.IntegrityError):
        answer(s1, cid, sid, quiz["id"], text="서울")


def test_a_key_with_a_lone_surrogate_is_refused(world):
    # JSON의 \ud800 이스케이프로 온 홀로 선 서로게이트(파이썬 클라이언트로는 만들 수 없어 바이트로 보낸다)
    _prof, cid, sid, (s1,), quiz = open_class(world)
    raw = '{"client_key": "a\\ud800b", "choice_id": ' + str(quiz["choices"][0]["id"]) + "}"
    res = s1.post(
        f"/api/class/{cid}/sessions/{sid}/quizzes/{quiz['id']}/answers",
        content=raw.encode(), headers={**ORIGIN, "Content-Type": "application/json"},
    )
    assert (res.status_code, res.json()["detail"]) == (422, BAD_REQUEST)


# --- 변이 검사에서 더한 것 ---------------------------------------------------------------------------


def test_two_students_with_the_same_key_each_keep_their_own_answer(world):
    # 같은 누름 찾기는 그 학생의 것만 본다(남의 답을 돌려주지 않는다, C7)
    _prof, cid, sid, (s1, s2), quiz = open_class(world, students=2)
    a, b = quiz["choices"][0]["id"], quiz["choices"][1]["id"]
    assert answer(s1, cid, sid, quiz["id"], key="k1", choice_id=a).json()["mine"]["choice_id"] == a
    assert answer(s2, cid, sid, quiz["id"], key="k1", choice_id=b).json()["mine"]["choice_id"] == b
    assert len(answers(world, quiz["id"])) == 2


def test_a_key_used_on_an_earlier_quiz_is_a_new_press_on_the_next_quiz(world):
    prof, cid, sid, (s1,), first = open_class(world)
    answer(s1, cid, sid, first["id"], key="k1", choice_id=first["choices"][0]["id"])
    run(prof, cid, sid, first["id"], "close")
    second = made(create(prof, cid, sid))
    run(prof, cid, sid, second["id"], "open")
    pick = second["choices"][2]["id"]
    res = answer(s1, cid, sid, second["id"], key="k1", choice_id=pick)
    assert (res.status_code, res.json()["mine"]["choice_id"]) == (201, pick)
    assert [r["choice_id"] for r in answers(world, second["id"])] == [pick]


def test_the_answer_row_points_at_its_session(world):
    # 번호가 겹치지 않게 앞 회차와 퀴즈를 만들어 둔다(회차 번호 자리에 퀴즈 번호가 들어가는 실수를 잡는다)
    prof, cid, sid, (s1,), _ = open_class(world)
    for _ in range(3):
        made(create(prof, cid, sid))
    later = make_session(prof, cid, "2회차")
    from attendance_world import act

    act(prof, cid, sid, "end")
    act(prof, cid, later, "start")
    quiz = made(create(prof, cid, later))
    run(prof, cid, later, quiz["id"], "open")
    assert quiz["id"] != later
    assert answer(s1, cid, later, quiz["id"], choice_id=quiz["choices"][0]["id"]).status_code == 201
    with world.db() as db:
        assert db.execute("SELECT session_id FROM quiz_answers WHERE quiz_id = ?", (quiz["id"],)).fetchone()[0] == later


def test_short_quiz_ignores_a_choice(world):
    _prof, cid, sid, (s1,), quiz = open_class(world, kind="short")
    res = answer(s1, cid, sid, quiz["id"], text="답", choice_id=1)
    assert (res.status_code, res.json()) == (201, {"mine": {"choice_id": None, "text": "답"}})


def test_the_roster_is_read_again_inside_the_write_lock(world):
    # 다른 연결이 쓰기 잠금을 쥔 채 이 학생을 명단에서 뺀다. 답은 잠금을 기다렸다가 빠진 것을 보고 403이다
    prof, cid, sid, (s1,), quiz = open_class(world)
    entry = prof.get(f"/api/classrooms/{cid}/roster").json()["entries"][0]["id"]
    holder = connect(world.settings.database_path)
    holder.execute("BEGIN IMMEDIATE")
    holder.execute("UPDATE roster_entries SET removed_at = '2026-03-01T09:05:00+00:00' WHERE id = ?", (entry,))
    result = {}
    late = threading.Thread(
        target=lambda: result.setdefault("res", answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"]))
    )
    late.start()
    late.join(timeout=0.5)
    assert late.is_alive()
    holder.execute("COMMIT")
    holder.close()
    late.join()
    assert (result["res"].status_code, result["res"].json()["detail"]) == (403, NOT_MEMBER)
    assert answers(world, quiz["id"]) == []
