"""005 T005: 관리 페이지의 퀴즈 만들기·고치기·지우기 서버(AC1~AC5, AC25 서버 쪽, AC27, C5, C6, C8).

- `GET/POST /api/classrooms/{id}/sessions/{s}/quizzes`, `PUT/DELETE …/quizzes/{q}`. 권한은 `quiz.manage`.
- 만들기는 예정·진행 중 회차만. 고치기·지우기는 준비됨(연 적 없음)만. 끝난 회차의 준비됨 퀴즈는 지울 수 있고 고칠 수 없다.
- 보관된 강좌는 읽기만 된다. 스펙에 없는 거절 문구는 사용자가 정했다(2026-12-07, T005 노트).
- 만들기·고치기·지우기마다 `events`에 회차·퀴즈 번호만 남기고, 진행 중 회차면 교수 화면에만 `quiz.list`를 보낸다.
"""

import json

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_chat_post import live_class, recorder

from app.quiz_results import tally
from app.realtime import PROFESSOR_ONLY, class_room

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
ENDED = "이 회차는 수업이 끝났습니다. 퀴즈는 예정·진행 중 회차에서만 만들거나 고칠 수 있습니다."
OPENED = "이미 연 퀴즈는 고치거나 지울 수 없습니다."
ARCHIVED = "보관된 강좌의 퀴즈는 볼 수만 있습니다."
PROMPT_ERROR = "문제는 1~300자로 써 주세요."
CHOICE_ERROR = "선택지는 1~100자로 써 주세요."
SAME_CHOICE = "같은 선택지가 있습니다. 하나를 고쳐 주세요."
CORRECT_ERROR = "정답을 하나 골라 주세요."
COUNT_ERROR = "선택지는 2~5개로 만들어 주세요."
BAD_REQUEST = "요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요."

CHOICE = {"kind": "choice", "prompt": "2 + 2는?", "choices": ["3", "4", "5"], "correct": 1}
SHORT = {"kind": "short", "prompt": "대한민국의 수도는?"}


def base(cid, sid):
    return f"/api/classrooms/{cid}/sessions/{sid}/quizzes"


def create(client, cid, sid, body=CHOICE, headers=ORIGIN):
    return client.post(base(cid, sid), json=body, headers=headers)


def edit(client, cid, sid, qid, body, headers=ORIGIN):
    return client.put(f"{base(cid, sid)}/{qid}", json=body, headers=headers)


def delete(client, cid, sid, qid, headers=ORIGIN):
    return client.delete(f"{base(cid, sid)}/{qid}", headers=headers)


def listed(client, cid, sid):
    res = client.get(base(cid, sid))
    assert res.status_code == 200, res.text
    return res.json()["quizzes"]


def scheduled(world):
    prof, cid = make_classroom(world)
    return prof, cid, make_session(prof, cid)


def made(res):
    assert res.status_code == 201, res.text
    return res.json()["quiz"]


def set_state(world, qid, opened=False, closed=False):
    """열기·마감 경로(T008)가 아직 없어 DB에서 바로 연다."""
    with world.db() as db:
        if opened:
            db.execute("UPDATE quizzes SET opened_at = '2026-03-01T09:00:00+00:00' WHERE id = ?", (qid,))
        if closed:
            db.execute(
                "UPDATE quizzes SET closed_at = '2026-03-01T09:05:00+00:00', closed_by = 'professor' WHERE id = ?",
                (qid,),
            )


def quiz_events(world, cid):
    rows = world.db().execute(
        "SELECT type, actor_kind, payload FROM events WHERE classroom_id = ? AND type LIKE 'quiz_%' ORDER BY id",
        (cid,),
    ).fetchall()
    return [(t, k, json.loads(p)) for t, k, p in rows]


# --- 목록과 만들기(AC1, AC2, AC4) -----------------------------------------------------------


def test_new_quizzes_are_ready_and_listed_in_creation_order(world):
    prof, cid, sid = scheduled(world)
    assert listed(prof, cid, sid) == []
    first = made(create(prof, cid, sid))
    second = made(create(prof, cid, sid, SHORT))
    assert first["state"] == "ready" and first["kind"] == "choice" and first["prompt"] == "2 + 2는?"
    assert [(c["label"], c["correct"]) for c in first["choices"]] == [("3", False), ("4", True), ("5", False)]
    assert all(type(c["correct"]) is bool for c in first["choices"])  # 1·0이 아니라 참·거짓
    assert first["result"] is None
    assert (second["kind"], second["choices"], second["result"]) == ("short", [], None)
    assert listed(prof, cid, sid) == [first, second]


def test_short_quiz_keeps_no_choices_even_if_sent(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid, {**SHORT, "choices": ["a", "b"], "correct": 0}))
    assert quiz["choices"] == []


def test_text_is_cleaned_before_saving(world):
    prof, cid, sid = scheduled(world)
    nfd = "가"
    quiz = made(create(prof, cid, sid, {**CHOICE, "prompt": f"  {nfd}?  ", "choices": [" 3 ", "4"], "correct": 0}))
    assert quiz["prompt"] == "가?"
    assert [c["label"] for c in quiz["choices"]] == ["3", "4"]


@pytest.mark.parametrize(
    ("body", "field", "index", "message"),
    [
        ({**CHOICE, "prompt": "  "}, "prompt", None, PROMPT_ERROR),
        ({**CHOICE, "prompt": "가" * 301}, "prompt", None, PROMPT_ERROR),
        ({**CHOICE, "choices": ["3", "", "5"]}, "choices", 1, CHOICE_ERROR),
        ({**CHOICE, "choices": ["3", "4", "가" * 101]}, "choices", 2, CHOICE_ERROR),
        ({**CHOICE, "choices": ["3", "4", " 3"]}, "choices", 2, SAME_CHOICE),
        ({**CHOICE, "correct": None}, "correct", None, CORRECT_ERROR),
        ({**CHOICE, "correct": 3}, "correct", None, CORRECT_ERROR),
        ({**CHOICE, "correct": -1}, "correct", None, CORRECT_ERROR),
        ({**CHOICE, "correct": True}, "correct", None, CORRECT_ERROR),
        ({**CHOICE, "choices": ["3"], "correct": 0}, "choices", None, COUNT_ERROR),
        ({**CHOICE, "choices": ["1", "2", "3", "4", "5", "6"]}, "choices", None, COUNT_ERROR),
        ({**CHOICE, "choices": "3, 4"}, "choices", None, COUNT_ERROR),
        ({**CHOICE, "kind": "essay"}, "kind", None, BAD_REQUEST),
        ({**SHORT, "prompt": None}, "prompt", None, PROMPT_ERROR),
    ],
)
def test_invalid_quiz_is_refused_field_by_field(world, body, field, index, message):
    # AC3: 칸별 문구. 저장하지 않는다
    prof, cid, sid = scheduled(world)
    res = create(prof, cid, sid, body)
    assert res.status_code == 422, res.text
    assert res.json()["detail"] == {"field": field, "index": index, "message": message}
    assert listed(prof, cid, sid) == []
    assert quiz_events(world, cid) == []


def test_five_choices_are_allowed(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid, {**CHOICE, "choices": ["1", "2", "3", "4", "5"], "correct": 4}))
    assert [c["correct"] for c in quiz["choices"]] == [False, False, False, False, True]


def test_live_session_can_have_quizzes_but_an_ended_one_cannot(world):
    prof, cid, sid = scheduled(world)
    assert act(prof, cid, sid, "start").status_code == 200
    made(create(prof, cid, sid))
    assert act(prof, cid, sid, "end").status_code == 200
    res = create(prof, cid, sid)
    assert res.status_code == 409
    assert res.json()["detail"] == {"field": None, "index": None, "message": ENDED}
    assert len(listed(prof, cid, sid)) == 1


# --- 고치기·지우기(AC4, AC5, AC25) ---------------------------------------------------------


def test_ready_quiz_can_be_edited_and_choices_are_renumbered(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid, {**CHOICE, "choices": ["1", "2", "3", "4"], "correct": 3}))
    res = edit(prof, cid, sid, quiz["id"], {**CHOICE, "prompt": "고친 문제", "choices": ["가", "나"], "correct": 0})
    assert res.status_code == 200, res.text
    after = res.json()["quiz"]
    assert (after["id"], after["prompt"], after["state"]) == (quiz["id"], "고친 문제", "ready")
    assert [(c["label"], c["correct"]) for c in after["choices"]] == [("가", True), ("나", False)]
    positions = world.db().execute(
        "SELECT position FROM quiz_choices WHERE quiz_id = ? ORDER BY position", (quiz["id"],)
    ).fetchall()
    assert [p for (p,) in positions] == [0, 1]
    assert listed(prof, cid, sid) == [after]
    tally(world.db(), cid, quiz["id"])  # 자리가 이어져 집계가 된다(T004 노트)


def test_kind_can_change_both_ways_before_opening(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    short = edit(prof, cid, sid, quiz["id"], SHORT).json()["quiz"]
    assert (short["kind"], short["choices"]) == ("short", [])
    back = edit(prof, cid, sid, quiz["id"], CHOICE).json()["quiz"]
    assert (back["kind"], len(back["choices"])) == ("choice", 3)


def test_invalid_edit_changes_nothing(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    res = edit(prof, cid, sid, quiz["id"], {**CHOICE, "choices": ["3", "3"], "correct": 0})
    assert res.status_code == 422
    assert res.json()["detail"]["message"] == SAME_CHOICE
    assert listed(prof, cid, sid) == [quiz]


def test_ready_quiz_can_be_deleted(world):
    prof, cid, sid = scheduled(world)
    keep = made(create(prof, cid, sid))
    gone = made(create(prof, cid, sid, SHORT))
    assert delete(prof, cid, sid, gone["id"]).status_code == 204
    assert listed(prof, cid, sid) == [keep]
    assert delete(prof, cid, sid, gone["id"]).status_code == 404  # 다시 지우면 없다


@pytest.mark.parametrize("closed", [False, True])
def test_opened_quiz_cannot_be_edited_or_deleted(world, closed):
    # AC5: 연 퀴즈(열림·마감됨)는 그대로다
    prof, cid, sid = scheduled(world)
    act(prof, cid, sid, "start")
    quiz = made(create(prof, cid, sid))
    set_state(world, quiz["id"], opened=True, closed=closed)
    for res in (edit(prof, cid, sid, quiz["id"], SHORT), delete(prof, cid, sid, quiz["id"])):
        assert res.status_code == 409
        assert res.json()["detail"] == {"field": None, "index": None, "message": OPENED}
    [after] = listed(prof, cid, sid)
    assert (after["prompt"], after["kind"], after["state"]) == ("2 + 2는?", "choice", "closed" if closed else "open")


def test_opened_quiz_in_an_ended_session_says_it_was_opened(world):
    # 끝난 회차의 연 퀴즈: "연 퀴즈" 문구가 먼저다(열어서 못 고친다는 것이 더 정확하다)
    prof, cid, sid = scheduled(world)
    act(prof, cid, sid, "start")
    quiz = made(create(prof, cid, sid))
    set_state(world, quiz["id"], opened=True, closed=True)
    act(prof, cid, sid, "end")
    res = edit(prof, cid, sid, quiz["id"], SHORT)
    assert res.status_code == 409 and res.json()["detail"]["message"] == OPENED


def test_ended_session_ready_quiz_can_be_deleted_but_not_edited(world):
    # AC25: 끝난 회차의 준비됨 퀴즈는 지울 수 있고 고치거나 열 수 없다
    prof, cid, sid = scheduled(world)
    act(prof, cid, sid, "start")
    quiz = made(create(prof, cid, sid))
    act(prof, cid, sid, "end")
    res = edit(prof, cid, sid, quiz["id"], SHORT)
    assert res.status_code == 409 and res.json()["detail"]["message"] == ENDED
    assert delete(prof, cid, sid, quiz["id"]).status_code == 204
    assert listed(prof, cid, sid) == []


# --- 결과(AC25) ------------------------------------------------------------------------------


def answer_rows(world, cid, sid, qid, picks):
    """학생 멤버십마다 답 하나를 DB에 바로 넣는다(답하기 경로는 T009)."""
    with world.db() as db:
        members = [r[0] for r in db.execute("SELECT id FROM memberships WHERE classroom_id = ? ORDER BY id", (cid,))]
        for m, value in zip(members, picks, strict=False):
            choice_id, text = (value, None) if isinstance(value, int) else (None, value)
            db.execute(
                "INSERT INTO quiz_answers(classroom_id, session_id, quiz_id, membership_id, choice_id, text, "
                "client_key, created_at) VALUES (?, ?, ?, ?, ?, ?, 'k', '2026-03-01T09:01:00+00:00')",
                (cid, sid, qid, m, choice_id, text),
            )


def test_closed_quizzes_carry_real_numbers(world):
    prof, cid, sid, _students = live_class(world, students=3)
    quiz = made(create(prof, cid, sid))
    short = made(create(prof, cid, sid, SHORT))
    ready = made(create(prof, cid, sid, {**SHORT, "prompt": "아직"}))
    a, b, _ = (c["id"] for c in quiz["choices"])
    set_state(world, quiz["id"], opened=True)
    answer_rows(world, cid, sid, quiz["id"], [b, b, a])
    set_state(world, quiz["id"], closed=True)
    set_state(world, short["id"], opened=True)
    answer_rows(world, cid, sid, short["id"], ["Seoul", "seoul", "부산"])
    set_state(world, short["id"], closed=True)

    by_id = {q["id"]: q for q in listed(prof, cid, sid)}
    assert by_id[quiz["id"]]["result"] == {
        "total": 3,
        "choices": [
            {"choice_id": a, "count": 1, "percent": 33},
            {"choice_id": b, "count": 2, "percent": 67},
            {"choice_id": quiz["choices"][2]["id"], "count": 0, "percent": 0},
        ],
        "correct_percent": 67,
    }
    assert by_id[short["id"]]["result"] == {"total": 3, "groups": [{"text": "Seoul", "count": 2}, {"text": "부산", "count": 1}]}
    assert by_id[ready["id"]]["result"] is None
    # 학생 번호·닉네임은 없다(AC14): 결과에는 위의 열쇠만 있다
    assert "학생" not in json.dumps(listed(prof, cid, sid), ensure_ascii=False)


def test_open_quiz_has_no_result_in_the_list(world):
    # 열린 퀴즈의 응답 수는 수업 화면 알림(T009)으로 간다. 목록의 결과는 마감한 것만이다
    prof, cid, sid, _ = live_class(world, students=1)
    quiz = made(create(prof, cid, sid))
    set_state(world, quiz["id"], opened=True)
    answer_rows(world, cid, sid, quiz["id"], [quiz["choices"][0]["id"]])
    [item] = listed(prof, cid, sid)
    assert (item["state"], item["result"]) == ("open", None)


# --- 기록과 알림(AC4, C6, C13) --------------------------------------------------------------


def test_each_change_is_recorded_with_numbers_only(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    edit(prof, cid, sid, quiz["id"], SHORT)
    delete(prof, cid, sid, quiz["id"])
    ids = {"session_id": sid, "quiz_id": quiz["id"]}
    assert quiz_events(world, cid) == [
        ("quiz_created", "professor", ids),
        ("quiz_edited", "professor", ids),
        ("quiz_deleted", "professor", ids),
    ]


def test_live_session_changes_reach_only_the_professor_screen(world):
    prof, cid, sid, _ = live_class(world)
    rec = recorder(world)
    quiz = made(create(prof, cid, sid))
    edited = edit(prof, cid, sid, quiz["id"], SHORT).json()["quiz"]
    delete(prof, cid, sid, quiz["id"])
    lists = [event for room, event, _ in rec.published if event["type"] == "quiz.list"]
    assert [room for room, event, _ in rec.published if event["type"] == "quiz.list"] == [class_room(cid)] * 3
    assert all(e["to"] == PROFESSOR_ONLY and e["session_id"] == sid for e in lists)
    assert [e["quizzes"] for e in lists] == [[quiz], [edited], []]
    # seq는 그 변경의 기록 번호다. 화면은 마지막으로 받은 것보다 작은 알림을 버린다(T005 노트)
    event_ids = [r[0] for r in world.db().execute(
        "SELECT id FROM events WHERE classroom_id = ? AND type LIKE 'quiz_%' ORDER BY id", (cid,)
    )]
    assert [e["seq"] for e in lists] == event_ids


def test_scheduled_session_changes_are_not_published(world):
    prof, cid, sid = scheduled(world)
    rec = recorder(world)
    quiz = made(create(prof, cid, sid))
    edit(prof, cid, sid, quiz["id"], SHORT)
    delete(prof, cid, sid, quiz["id"])
    assert rec.published == []


def test_refused_changes_are_not_recorded_or_published(world):
    prof, cid, sid, _ = live_class(world)
    quiz = made(create(prof, cid, sid))
    set_state(world, quiz["id"], opened=True)
    rec = recorder(world)
    edit(prof, cid, sid, quiz["id"], SHORT)
    delete(prof, cid, sid, quiz["id"])
    create(prof, cid, sid, {**CHOICE, "prompt": ""})
    assert rec.published == []
    assert [t for t, _, _ in quiz_events(world, cid)] == ["quiz_created"]


# --- 권한과 강좌(AC27, C5, C8) ---------------------------------------------------------------


def test_others_are_refused(world):
    prof, cid, sid, (student,) = live_class(world)
    quiz = made(create(prof, cid, sid))
    for client in (world.client("lee"), student):
        for res in (
            client.get(base(cid, sid)),
            create(client, cid, sid),
            edit(client, cid, sid, quiz["id"], SHORT),
            delete(client, cid, sid, quiz["id"]),
        ):
            assert res.status_code == 403, res.text
            assert res.json()["detail"] == NO_PERMISSION
    assert listed(prof, cid, sid) == [quiz]


def test_not_logged_in_is_refused(world):
    _prof, cid, sid = scheduled(world)
    assert world.client().get(base(cid, sid)).status_code == 401


def test_archived_classroom_is_read_only(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    assert listed(prof, cid, sid) == [quiz]
    for res in (create(prof, cid, sid), edit(prof, cid, sid, quiz["id"], SHORT), delete(prof, cid, sid, quiz["id"])):
        assert res.status_code == 409, res.text
        assert res.json()["detail"] == {"field": None, "index": None, "message": ARCHIVED}
    assert listed(prof, cid, sid) == [quiz]


def test_other_classroom_session_or_quiz_is_not_found(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    _, other_cid = make_classroom(world, name="자료구조")
    other_sid = make_session(prof, other_cid)
    assert prof.get(base(cid, other_sid)).status_code == 404
    assert create(prof, cid, other_sid).status_code == 404
    other_session = make_session(prof, cid, "2회차")
    assert edit(prof, cid, other_session, quiz["id"], SHORT).status_code == 404  # 다른 회차의 퀴즈
    assert delete(prof, cid, other_session, quiz["id"]).status_code == 404
    assert edit(prof, other_cid, other_sid, quiz["id"], SHORT).status_code == 404
    assert listed(prof, cid, sid) == [quiz]


def test_changes_need_the_origin_header(world):
    prof, cid, sid = scheduled(world)
    quiz = made(create(prof, cid, sid))
    assert create(prof, cid, sid, headers={}).status_code == 403
    assert edit(prof, cid, sid, quiz["id"], SHORT, headers={}).status_code == 403
    assert delete(prof, cid, sid, quiz["id"], headers={}).status_code == 403
    assert listed(prof, cid, sid) == [quiz]


def test_quiz_module_imports_on_its_own():
    # sessions가 이 모듈의 지우기 함수를 가져간다. 이 모듈을 먼저 가져와도 순환 import로 깨지지 않는다(리뷰)
    import subprocess
    import sys
    from pathlib import Path

    server = Path(__file__).resolve().parent.parent
    for first in ("app.quizzes", "app.sessions", "app.class_state"):
        done = subprocess.run([sys.executable, "-c", f"import {first}"], cwd=server, capture_output=True, text=True, check=False)
        assert done.returncode == 0, done.stderr
