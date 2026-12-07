"""005 T011: 결과 보이기·내리기 서버. AC13, AC19·AC22(내용), AC20, AC24, C4, C6, C8.

- 결과 보이기: 마감한 퀴즈만(준비됨·열림은 409). 다른 퀴즈가 열려 있으면 409(AC8 문구). 보이는 퀴즈를 (그 퀴즈, 1)로,
  회차 `version`을 올리고 `quiz_result_shown`을 기록한다. 끝난 회차에서도 막지 않는다(사용자 결정).
- 학생·프로젝터의 `quiz.shown`과 `live`에 `protect`를 거친 결과와 정답 선택지 번호가 있다. 두 화면이 같은 값이다.
  단답은 응답 인원만이고 글은 없다. 교수 화면은 실제 숫자를 그대로 가진다.
- 내리기: 보이는 퀴즈가 그 퀴즈일 때만 (NULL, 0)으로. 아니면 바뀌는 것 없이 200(사용자 결정). 열린 퀴즈는 내릴 수 없다.
- 다른 퀴즈를 열거나 다른 퀴즈의 결과를 보이면 앞의 카드가 내려간다(열 하나). 내린 퀴즈도 다시 결과를 보일 수 있다.
"""

import json

import pytest
from attendance_world import act, make_session
from conftest import ORIGIN
from test_chat_post import recorder
from test_quiz_manage import CHOICE, answer_rows, create, made
from test_quiz_run import (
    NO_PERMISSION,
    OTHER_OPEN,
    live,
    public,
    quiz_class,
    run,
    session_row,
    shown_events,
)

from app import quiz_results, quizzes
from app.realtime import PROFESSOR_ONLY, SCREENS_ONLY

NOT_CLOSED = "마감한 퀴즈만 결과를 보일 수 있습니다."
OPEN_CANNOT_DISMISS = quizzes.DISMISS_OPEN
SECRET_SHORT = "학생이 쓴 비밀 단답"


def show_events(world, cid):
    with world.db() as db:
        return [
            (r["type"], json.loads(r["payload"]))
            for r in db.execute(
                "SELECT type, payload FROM events WHERE classroom_id = ? "
                "AND type IN ('quiz_result_shown', 'quiz_dismissed') ORDER BY id",
                (cid,),
            )
        ]


def more_members(world, cid, n):
    """응답 10명 이상을 만들려고 멤버십만 DB에 더한다(입장 절차는 다른 테스트가 본다)."""
    with world.db() as db:
        for i in range(n):
            db.execute(
                "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, '2026-03-01T09:00:00+00:00')",
                (cid, f"추가{i}"),
            )


def closed(world, prof, cid, sid, quiz, picks=()):
    assert run(prof, cid, sid, quiz["id"], "open").status_code == 200
    answer_rows(world, cid, sid, quiz["id"], list(picks))
    assert run(prof, cid, sid, quiz["id"], "close").status_code == 200


def ids(quiz):
    return [c["id"] for c in quiz["choices"]]


# --- 결과 보이기 ----------------------------------------------------------------------------------


def test_showing_the_result_marks_the_session_records_and_tells_everyone(world):
    prof, cid, sid, _, choice, _ = quiz_class(world, students=2)
    a, b, _c = ids(choice)
    closed(world, prof, cid, sid, choice, [b, a])
    before = session_row(world, sid)["version"]
    rec = recorder(world)
    res = run(prof, cid, sid, choice["id"], "show")
    assert res.status_code == 200, res.text
    assert session_row(world, sid) == {"quiz_shown_id": choice["id"], "quiz_result_shown": 1, "version": before + 1}
    assert show_events(world, cid) == [("quiz_result_shown", {"session_id": sid, "quiz_id": choice["id"]})]
    [(_, event, _)] = shown_events(rec)
    assert "to" not in event
    (seq,) = world.db().execute("SELECT id FROM events WHERE type = 'quiz_result_shown'").fetchone()
    # 응답 2명(10명 미만): 분포 없이 정답률 구간만. 정답(b)을 1명 골라 50% → "50~75%"
    result = {"correct_choice_id": b, "distribution": None, "other": None, "correct_percent": None, "correct_band": 50}
    assert event == {
        "type": "quiz.shown", "session_id": sid, "version": before + 1, "seq": seq,
        "shown": {**public(choice, "closed"), "result_shown": True, "result": result},
    }
    assert res.json() == {"shown": event["shown"], "version": before + 1}
    # 목록 상태는 그대로라 교수 목록 알림은 없다. 프로젝터는 응답 인원을 함께 받는다(학생은 받지 않는다)
    assert [e["type"] for _, e, _ in rec.published] == ["quiz.shown", "quiz.count"]
    count = rec.published[1][1]
    assert count == {"type": "quiz.count", "to": SCREENS_ONLY, "session_id": sid, "quiz_id": choice["id"], "n": 2}


@pytest.mark.parametrize("stage", ["ready", "open"])
def test_only_a_closed_quiz_can_show_its_result(world, stage):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    if stage == "open":
        run(prof, cid, sid, choice["id"], "open")
    before = session_row(world, sid)
    res = run(prof, cid, sid, choice["id"], "show")
    assert (res.status_code, res.json()["detail"]) == (409, NOT_CLOSED)
    assert session_row(world, sid) == before
    assert show_events(world, cid) == []


def test_showing_a_result_while_another_quiz_is_open_is_refused(world):
    # 열린 퀴즈의 카드가 학생 화면에서 사라져 답할 수 없게 되지 않게 막는다(사용자 결정, AC8 문구)
    prof, cid, sid, _, choice, short = quiz_class(world)
    closed(world, prof, cid, sid, short)
    run(prof, cid, sid, choice["id"], "open")
    before = session_row(world, sid)
    res = run(prof, cid, sid, short["id"], "show")
    assert (res.status_code, res.json()["detail"]) == (409, OTHER_OPEN)
    assert session_row(world, sid) == before
    assert show_events(world, cid) == []


def test_showing_again_changes_nothing(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    first = run(prof, cid, sid, choice["id"], "show").json()
    rec = recorder(world)
    again = run(prof, cid, sid, choice["id"], "show")
    assert again.status_code == 200
    assert again.json() == first
    assert len(show_events(world, cid)) == 1
    assert rec.published == []


def test_showing_the_result_of_the_shown_closed_card_bumps_the_version(world):
    # 마감 카드(결과 없음)가 보이는 중에 결과를 보이면 같은 퀴즈라도 바뀐다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    assert session_row(world, sid)["quiz_result_shown"] == 0
    before = session_row(world, sid)["version"]
    run(prof, cid, sid, choice["id"], "show")
    assert session_row(world, sid)["version"] == before + 1


def test_showing_another_result_replaces_the_card(world):
    prof, cid, sid, _, choice, short = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    closed(world, prof, cid, sid, short)
    run(prof, cid, sid, choice["id"], "show")
    run(prof, cid, sid, short["id"], "show")
    assert session_row(world, sid)["quiz_shown_id"] == short["id"]
    # 다른 퀴즈를 열어도 내려간다(결과 표시도 꺼진다)
    third = made(create(prof, cid, sid))
    run(prof, cid, sid, third["id"], "open")
    row = session_row(world, sid)
    assert (row["quiz_shown_id"], row["quiz_result_shown"]) == (third["id"], 0)


def test_the_result_can_be_shown_after_the_session_ended(world):
    # 사용자 결정: 끝난 회차에서도 막지 않는다. 이어서 하기로 다시 열면 그 카드가 보인다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    assert act(prof, cid, sid, "end").status_code == 200
    res = run(prof, cid, sid, choice["id"], "show")
    assert res.status_code == 200, res.text
    assert session_row(world, sid)["quiz_shown_id"] == choice["id"]


# --- 결과 내용(AC19, AC22, AC24, C4) ------------------------------------------------------------------


def _student_and_projector(prof, student, cid, sid):
    seen_student = live(student, cid, sid)["quiz"]["shown"]
    seen_projector = live(prof, cid, sid, "projector")["quiz"]["shown"]
    return seen_student, seen_projector


@pytest.mark.constitution
def test_c4_students_and_projector_get_the_same_protected_result(world):
    # 12명: a 6, b(정답) 4, c 2 → b·c는 5명 미만이라 "기타"(6명). 정답이 "기타"에 있으니 정답률은 구간(33% → 25~50%)
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    more_members(world, cid, 11)
    a, b, c = ids(choice)
    closed(world, prof, cid, sid, choice, [a] * 6 + [b] * 4 + [c] * 2)
    rec = recorder(world)
    run(prof, cid, sid, choice["id"], "show")
    expected = {
        "correct_choice_id": b,
        "distribution": [{"choice_id": a, "percent": 50}],
        "other": {"choice_ids": [b, c], "percent": 50},
        "correct_percent": None,
        "correct_band": 25,
    }
    seen_student, seen_projector = _student_and_projector(prof, student, cid, sid)
    [(_, event, _)] = shown_events(rec)
    assert seen_student["result"] == seen_projector["result"] == event["shown"]["result"] == expected
    # 보호 규칙은 한 곳(quiz_results.protect)을 거친다
    with world.db() as db:
        tallied = quiz_results.tally(db, cid, choice["id"])
    assert quiz_results.protect(tallied.counts_by_position(), tallied.correct_position).correct_band == 25
    # 학생 화면에는 선택지별 수와 응답 인원이 없다(AC20). 프로젝터는 응답 인원 하나만(AC22)
    for word in ('"count"', '"total"'):
        assert word not in json.dumps(seen_student) and word not in json.dumps(event)
    assert seen_projector["count"] == 12


@pytest.mark.constitution
def test_c4_a_visible_correct_choice_shows_its_exact_rate(world):
    # 10명: a 5, b(정답) 5 → 둘 다 보이고 정답률 50%
    prof, cid, sid, (student,), _, _ = quiz_class(world)
    more_members(world, cid, 9)
    two = made(create(prof, cid, sid, {**CHOICE, "choices": ["예", "아니오"], "correct": 1}))
    a, b = ids(two)
    closed(world, prof, cid, sid, two, [a] * 5 + [b] * 5)
    run(prof, cid, sid, two["id"], "show")
    seen_student, seen_projector = _student_and_projector(prof, student, cid, sid)
    assert seen_student["result"] == seen_projector["result"] == {
        "correct_choice_id": b,
        "distribution": [{"choice_id": a, "percent": 50}, {"choice_id": b, "percent": 50}],
        "other": None,
        "correct_percent": 50,
        "correct_band": None,
    }


def test_no_answers_gives_an_empty_result_with_the_correct_choice(world):
    # 응답 0명: 정답만 있고 비율·구간은 없다(화면 문구는 화면 작업에서 정한다)
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    run(prof, cid, sid, choice["id"], "show")
    seen_student, seen_projector = _student_and_projector(prof, student, cid, sid)
    assert seen_student["result"] == seen_projector["result"] == {
        "correct_choice_id": choice["choices"][1]["id"],
        "distribution": None, "other": None, "correct_percent": None, "correct_band": None,
    }


@pytest.mark.constitution
def test_c4_a_short_answer_result_is_the_count_only(world):
    prof, cid, sid, (student, _), _, short = quiz_class(world, students=2)
    closed(world, prof, cid, sid, short, ["내 단답", SECRET_SHORT])
    rec = recorder(world)
    run(prof, cid, sid, short["id"], "show")
    seen_student, seen_projector = _student_and_projector(prof, student, cid, sid)
    [(_, event, _)] = shown_events(rec)
    assert seen_student["result"] == seen_projector["result"] == event["shown"]["result"] == {"total": 2}
    for payload in (seen_student, seen_projector, event):
        assert SECRET_SHORT not in json.dumps(payload, ensure_ascii=False)
    assert seen_student["mine"]["text"] == "내 단답"  # 내 답은 본인에게만(T009)


def test_the_student_still_gets_their_own_answer_with_the_result(world):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    a = ids(choice)[0]
    closed(world, prof, cid, sid, choice, [a])
    run(prof, cid, sid, choice["id"], "show")
    seen = live(student, cid, sid)["quiz"]["shown"]
    assert (seen["mine"]["choice_id"], seen["result"]["correct_choice_id"]) == (a, ids(choice)[1])


def test_the_professor_keeps_the_real_numbers(world):
    prof, cid, sid, _, choice, _ = quiz_class(world, students=2)
    a, b, _c = ids(choice)
    closed(world, prof, cid, sid, choice, [a, b])
    rec = recorder(world)
    run(prof, cid, sid, choice["id"], "show")
    body = live(prof, cid, sid)["quiz"]
    assert body["shown"] == {"id": choice["id"], "result_shown": True}
    result = {q["id"]: q for q in body["quizzes"]}[choice["id"]]["result"]
    assert (result["total"], [c["count"] for c in result["choices"]]) == (2, [1, 1, 0])
    # 실제 숫자는 교수 전용 알림에만 있다(결과 보이기는 모두가 받는 알림 하나)
    assert all(e.get("to") != PROFESSOR_ONLY for _, e, _ in rec.published)


@pytest.mark.constitution
def test_c4_dismissed_or_replaced_results_leave_no_result_behind(world):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice, [ids(choice)[1]])
    run(prof, cid, sid, choice["id"], "show")
    third = made(create(prof, cid, sid))
    run(prof, cid, sid, third["id"], "open")
    seen_student, seen_projector = _student_and_projector(prof, student, cid, sid)
    for seen in (seen_student, seen_projector):
        assert "result" not in seen
        assert seen["result_shown"] is False


# --- 내리기 ------------------------------------------------------------------------------------


@pytest.mark.parametrize("with_result", [True, False])
def test_dismissing_clears_the_card_records_and_tells_everyone(world, with_result):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    if with_result:
        run(prof, cid, sid, choice["id"], "show")
    before = session_row(world, sid)["version"]
    rec = recorder(world)
    res = run(prof, cid, sid, choice["id"], "dismiss")
    assert res.status_code == 200, res.text
    assert session_row(world, sid) == {"quiz_shown_id": None, "quiz_result_shown": 0, "version": before + 1}
    assert show_events(world, cid)[-1] == ("quiz_dismissed", {"session_id": sid, "quiz_id": choice["id"]})
    [(_, event, _)] = shown_events(rec)
    (seq,) = world.db().execute("SELECT MAX(id) FROM events WHERE type = 'quiz_dismissed'").fetchone()
    assert event == {"type": "quiz.shown", "session_id": sid, "version": before + 1, "seq": seq, "shown": None}
    assert res.json() == {"shown": None, "version": before + 1}
    assert live(student, cid, sid)["quiz"] == {"shown": None}
    assert live(prof, cid, sid)["quiz"]["shown"] is None


def test_dismissing_a_quiz_that_is_not_shown_changes_nothing(world):
    # 사용자 결정: 두 번 누름·늦게 온 요청처럼 다룬다. 다른 퀴즈가 보이는 중이면 그 카드를 그대로 둔다
    prof, cid, sid, _, choice, short = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    closed(world, prof, cid, sid, short)
    before = session_row(world, sid)
    rec = recorder(world)
    for quiz in (choice, choice):  # 보이지 않는 퀴즈, 두 번
        res = run(prof, cid, sid, quiz["id"], "dismiss")
        assert res.status_code == 200, res.text
        assert res.json()["shown"]["id"] == short["id"]
    assert session_row(world, sid) == before
    assert show_events(world, cid) == []
    assert rec.published == []


def test_dismissing_a_ready_quiz_changes_nothing(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    res = run(prof, cid, sid, choice["id"], "dismiss")
    assert res.status_code == 200
    assert res.json()["shown"] is None


def test_an_open_quiz_cannot_be_dismissed(world):
    # 열린 퀴즈 카드가 사라지면 학생이 답할 수 없다(결과 보이기의 같은 결정). 화면에는 버튼이 없다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    before = session_row(world, sid)
    res = run(prof, cid, sid, choice["id"], "dismiss")
    assert (res.status_code, res.json()["detail"]) == (409, OPEN_CANNOT_DISMISS)
    assert session_row(world, sid) == before


def test_a_dismissed_quiz_can_show_its_result_again(world):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice, [ids(choice)[1]])
    run(prof, cid, sid, choice["id"], "show")
    run(prof, cid, sid, choice["id"], "dismiss")
    res = run(prof, cid, sid, choice["id"], "show")
    assert res.status_code == 200, res.text
    assert live(student, cid, sid)["quiz"]["shown"]["result"]["correct_choice_id"] == ids(choice)[1]
    assert [t for t, _ in show_events(world, cid)] == ["quiz_result_shown", "quiz_dismissed", "quiz_result_shown"]


# --- 권한(C8)·없는 것 ------------------------------------------------------------------------------


@pytest.mark.parametrize("what", ["show", "dismiss"])
def test_student_other_professor_and_missing_origin_are_refused(world, what):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    before = session_row(world, sid)
    for client in (student, world.client("lee")):
        res = run(client, cid, sid, choice["id"], what)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
    assert run(prof, cid, sid, choice["id"], what, headers={}).status_code == 403
    assert session_row(world, sid) == before
    assert show_events(world, cid) == []


@pytest.mark.parametrize("what", ["show", "dismiss"])
def test_archived_classroom_cannot_show_or_dismiss(world, what):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    act(prof, cid, sid, "end")
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    res = run(prof, cid, sid, choice["id"], what)
    assert (res.status_code, res.json()["detail"]) == (409, "보관된 강좌는 수업을 시작할 수 없습니다.")


@pytest.mark.parametrize("what", ["show", "dismiss"])
def test_unknown_quiz_or_session_is_404(world, what):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    res = run(prof, cid, sid, 999999, what)
    assert (res.status_code, res.json()["detail"]) == (404, quizzes.QUIZ_NOT_FOUND)
    res = run(prof, cid, 999999, choice["id"], what)
    assert (res.status_code, res.json()["detail"]) == (404, quizzes.SESSION_NOT_FOUND)


def test_a_quiz_of_another_session_is_404(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    other = make_session(prof, cid, "2회차")
    for what in ("show", "dismiss"):
        res = run(prof, cid, other, choice["id"], what)
        assert (res.status_code, res.json()["detail"]) == (404, quizzes.QUIZ_NOT_FOUND)


def test_showing_after_another_card_tells_the_projector_this_quizs_count(world):
    # 다른 퀴즈 카드가 보이던 프로젝터는 이 퀴즈의 응답 인원을 `quiz.count`로 안다(T011 리뷰)
    prof, cid, sid, _, choice, short = quiz_class(world, students=2)
    closed(world, prof, cid, sid, choice, [ids(choice)[0]] * 2)
    closed(world, prof, cid, sid, short, ["가"])
    rec = recorder(world)
    run(prof, cid, sid, choice["id"], "show")
    [(_, count, _)] = [p for p in rec.published if p[1]["type"] == "quiz.count"]
    assert (count["quiz_id"], count["n"], count["to"]) == (choice["id"], 2, SCREENS_ONLY)
    assert all(word not in json.dumps(count) for word in ('"choices"', '"tally"'))


# --- 변이 검사에서 더한 것 ---------------------------------------------------------------------------


def test_showing_and_dismissing_touch_only_their_session(world):
    # 보이는 퀴즈는 회차마다다. 같은 강좌의 다른 회차 판은 그대로다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    other = make_session(prof, cid, "2회차")
    elsewhere = made(create(prof, cid, other))
    with world.db() as db:
        db.execute(
            "UPDATE quizzes SET opened_at = '2026-03-01T09:00:00+00:00', closed_at = '2026-03-01T09:05:00+00:00', "
            "closed_by = 'professor' WHERE id = ?",
            (elsewhere["id"],),
        )
        db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 1 WHERE id = ?", (elsewhere["id"], other))
    kept = session_row(world, other)
    for what in ("show", "dismiss"):
        assert run(prof, cid, sid, choice["id"], what).status_code == 200
        assert session_row(world, other) == kept, what


@pytest.mark.parametrize("what", ["show", "dismiss"])
def test_archiving_in_another_tab_after_the_permission_check_is_refused(world, monkeypatch, what):
    # 권한 확인 뒤 쓰기 잠금 전에 보관됐으면 잠금 안에서 다시 보고 거절한다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    before = session_row(world, sid)
    real = quizzes.transaction

    def archive_first(db):
        db.execute("UPDATE classrooms SET status = 'archived' WHERE id = ?", (cid,))
        return real(db)

    monkeypatch.setattr(quizzes, "transaction", archive_first)
    res = run(prof, cid, sid, choice["id"], what)
    assert (res.status_code, res.json()["detail"]["message"]) == (409, quizzes.ARCHIVED)
    assert session_row(world, sid) == before
    assert show_events(world, cid) == []


class SessionCheckingBus:
    """발행하는 순간 다른 연결로 회차 판을 읽어, 바뀐 내용이 이미 커밋됐는지 적는다(C13)."""

    def __init__(self, database_path):
        self.database_path = database_path
        self.seen = []

    def publish(self, room, event):
        from app.db import connect as db_connect

        with db_connect(self.database_path) as db:
            row = db.execute(
                "SELECT quiz_shown_id, quiz_result_shown, version FROM class_sessions WHERE id = ?", (event["session_id"],)
            ).fetchone()
        self.seen.append((event["type"], tuple(row), event.get("version")))

    def subscribe(self, room):  # pragma: no cover
        raise NotImplementedError


@pytest.mark.constitution
def test_c13_show_and_dismiss_notices_go_out_after_the_change_is_committed(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    closed(world, prof, cid, sid, choice)
    checking = SessionCheckingBus(world.settings.database_path)
    world.app.state.bus = checking
    shown = run(prof, cid, sid, choice["id"], "show").json()["version"]
    dismissed = run(prof, cid, sid, choice["id"], "dismiss").json()["version"]
    assert checking.seen == [
        ("quiz.shown", (choice["id"], 1, shown), shown),
        ("quiz.count", (choice["id"], 1, shown), None),
        ("quiz.shown", (None, 0, dismissed), dismissed),
    ]
