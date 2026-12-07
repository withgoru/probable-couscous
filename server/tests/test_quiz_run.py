"""005 T008: 열기·마감 서버와 `live`의 퀴즈. AC8, AC10(서버 쪽), AC20, C4, C6, C8, C13.

- 열기: 진행 중 회차의 준비됨 퀴즈만. `opened_at`을 채우고 보이는 퀴즈를 (그 퀴즈, 0)으로, 회차 `version`을 올린다.
  모두 `quiz.shown`을 받는다. 다른 퀴즈가 열려 있으면 409(AC8 문구). 두 퀴즈를 동시에 열어도 하나만 된다.
- 마감: 열린 퀴즈만. `closed_by='professor'`. 이미 마감이면 그대로 돌려준다. 모두 `quiz.shown`(state closed).
- `live`의 `quiz`: 교수는 모든 퀴즈(정답, 열린·마감 퀴즈의 실제 숫자)와 `shown`, `connected`. 학생·프로젝터는 `shown`만.
- 열린 퀴즈와, 마감했지만 결과를 보이지 않은 퀴즈는 학생·프로젝터에 정답·분포·단답 글이 없다(C4).
"""

import json
import threading

import pytest
from attendance_world import act, make_session
from conftest import ORIGIN
from test_chat_post import live_class, recorder
from test_quiz_manage import SHORT, answer_rows, create, made

from app import quizzes
from app.realtime import PROFESSOR_ONLY, class_room

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
OTHER_OPEN = "열린 퀴즈를 먼저 마감해 주세요."  # AC8
NOT_LIVE = quizzes.OPEN_NOT_LIVE
CLOSED_ALREADY = quizzes.CLOSED_CANNOT_OPEN
NOT_OPEN = quizzes.CLOSE_NOT_OPEN


def run(client, cid, sid, qid, what, headers=ORIGIN):
    return client.post(f"/api/classrooms/{cid}/sessions/{sid}/quizzes/{qid}/{what}", headers=headers)


def live(client, cid, sid, role=None):
    suffix = "?role=projector" if role == "projector" else ""
    res = client.get(f"/api/class/{cid}/sessions/{sid}/live{suffix}")
    assert res.status_code == 200, res.text
    return res.json()


def session_row(world, sid):
    with world.db() as db:
        return dict(db.execute(
            "SELECT quiz_shown_id, quiz_result_shown, version FROM class_sessions WHERE id = ?", (sid,)
        ).fetchone())


def quiz_row(world, qid):
    with world.db() as db:
        return dict(db.execute("SELECT opened_at, closed_at, closed_by FROM quizzes WHERE id = ?", (qid,)).fetchone())


def run_events(world, cid):
    with world.db() as db:
        return [
            (r["type"], r["actor_ref"], json.loads(r["payload"]))
            for r in db.execute(
                "SELECT type, actor_ref, payload FROM events WHERE classroom_id = ? AND type IN ('quiz_opened', 'quiz_closed') "
                "ORDER BY id",
                (cid,),
            )
        ]


def shown_events(rec):
    return [p for p in rec.published if p[1]["type"] == "quiz.shown"]


def list_events(rec):
    return [p for p in rec.published if p[1]["type"] == "quiz.list"]


def quiz_class(world, students=1):
    prof, cid, sid, people = live_class(world, students)
    choice = made(create(prof, cid, sid))
    short = made(create(prof, cid, sid, SHORT))
    return prof, cid, sid, people, choice, short


def public(quiz, state):
    """학생·프로젝터에 보이는 퀴즈 모양: 정답 표시 없음."""
    return {
        "id": quiz["id"],
        "kind": quiz["kind"],
        "prompt": quiz["prompt"],
        "choices": [{"id": c["id"], "label": c["label"]} for c in quiz["choices"]],
        "state": state,
    }


# --- 열기 ---------------------------------------------------------------------------------------


def test_opening_fills_opened_at_shows_the_quiz_and_tells_everyone(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    before = session_row(world, sid)["version"]
    rec = recorder(world)
    res = run(prof, cid, sid, choice["id"], "open")
    assert res.status_code == 200, res.text
    assert quiz_row(world, choice["id"])["opened_at"] == world.clock.now().isoformat()
    assert session_row(world, sid) == {"quiz_shown_id": choice["id"], "quiz_result_shown": 0, "version": before + 1}
    [(room, event, _)] = shown_events(rec)
    assert room == class_room(cid)
    assert "to" not in event  # 학생·프로젝터·교수 모두(AC8 1초 안)
    (seq,) = [e for e in world.db().execute("SELECT id FROM events WHERE type = 'quiz_opened'").fetchone()]
    assert event == {
        "type": "quiz.shown", "session_id": sid, "version": before + 1, "seq": seq,
        "shown": {**public(choice, "open"), "result_shown": False},
    }
    assert res.json() == {"shown": event["shown"], "version": before + 1}


def test_opening_and_closing_send_the_professor_list_with_open_numbers(world):
    # 교수 화면은 같은 `seq`의 `quiz.list`로 목록 상태와 열린 퀴즈의 숫자를 맞춘다(관리 쪽과 같은 차례)
    prof, cid, sid, _, choice, _ = quiz_class(world)
    rec = recorder(world)
    run(prof, cid, sid, choice["id"], "open")
    answer_rows(world, cid, sid, choice["id"], [choice["choices"][0]["id"]])
    run(prof, cid, sid, choice["id"], "close")
    opened, closed = list_events(rec)
    seqs = [e for (e,) in world.db().execute("SELECT id FROM events WHERE type IN ('quiz_opened', 'quiz_closed') ORDER BY id")]
    for (room, event, _), seq, state in ((opened, seqs[0], "open"), (closed, seqs[1], "closed")):
        assert (room, event["to"], event["seq"]) == (class_room(cid), PROFESSOR_ONLY, seq)
        assert event["quizzes"][0]["state"] == state
        assert event["quizzes"][0]["choices"][0]["correct"] is False  # 정답 표시는 교수 화면에만
    assert closed[1]["quizzes"][0]["result"]["total"] == 1
    # 열기·마감 둘 다 모두가 받는 알림과 교수 목록이 한 번씩이다
    assert [e["type"] for _, e, _ in rec.published] == ["quiz.shown", "quiz.list", "quiz.shown", "quiz.list"]


def test_creating_while_a_quiz_is_open_keeps_its_numbers_in_the_list(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    answer_rows(world, cid, sid, choice["id"], [choice["choices"][2]["id"]])
    rec = recorder(world)
    made(create(prof, cid, sid))
    [(_, event, _)] = list_events(rec)
    assert event["quizzes"][0]["result"]["total"] == 1


def test_opening_is_recorded_with_numbers_only(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    assert run_events(world, cid) == [("quiz_opened", 101, {"session_id": sid, "quiz_id": choice["id"]})]


def test_only_one_quiz_can_be_open(world):
    prof, cid, sid, _, choice, short = quiz_class(world)
    assert run(prof, cid, sid, choice["id"], "open").status_code == 200
    res = run(prof, cid, sid, short["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, OTHER_OPEN)
    assert quiz_row(world, short["id"])["opened_at"] is None
    assert session_row(world, sid)["quiz_shown_id"] == choice["id"]


def test_the_database_keeps_one_open_quiz_even_without_the_check(world, monkeypatch):
    # 앞선 검사를 빼도 부분 고유 색인이 막고 같은 409가 나간다(이중 방어)
    prof, cid, sid, _, choice, short = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    monkeypatch.setattr(quizzes, "_other_open_quiz", lambda *a: None)
    res = run(prof, cid, sid, short["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, OTHER_OPEN)
    assert quiz_row(world, short["id"])["opened_at"] is None


def test_opening_two_quizzes_at_once_opens_only_one(world):
    prof, cid, sid, _, choice, short = quiz_class(world)
    statuses = []
    start = threading.Barrier(2)

    def press(qid):
        start.wait()
        statuses.append(run(prof, cid, sid, qid, "open").status_code)

    threads = [threading.Thread(target=press, args=(q["id"],)) for q in (choice, short)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(statuses) == [200, 409]
    with world.db() as db:
        opened = db.execute("SELECT COUNT(*) FROM quizzes WHERE session_id = ? AND opened_at IS NOT NULL", (sid,)).fetchone()[0]
    assert opened == 1


def test_opening_the_open_quiz_again_changes_nothing(world):
    # 두 번 누름: 그대로 돌려주고 기록·발행하지 않는다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    first = run(prof, cid, sid, choice["id"], "open").json()
    rec = recorder(world)
    world.clock.advance(seconds=3)
    res = run(prof, cid, sid, choice["id"], "open")
    assert (res.status_code, res.json()) == (200, first)
    assert rec.published == []
    assert len(run_events(world, cid)) == 1


def test_a_closed_quiz_cannot_be_opened_again(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    run(prof, cid, sid, choice["id"], "close")
    res = run(prof, cid, sid, choice["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED_ALREADY)


@pytest.mark.parametrize("status", ["scheduled", "ended"])
def test_only_a_live_session_can_open_a_quiz(world, status):
    prof, cid, sid, _, _, _ = quiz_class(world)
    other = make_session(prof, cid, "2회차")
    quiz = made(create(prof, cid, other))
    if status == "ended":
        act(prof, cid, sid, "end")
        act(prof, cid, other, "start")
        act(prof, cid, other, "end")
    res = run(prof, cid, other, quiz["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, NOT_LIVE)
    assert quiz_row(world, quiz["id"])["opened_at"] is None


def test_unknown_or_other_session_quiz_is_404(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    other = make_session(prof, cid, "2회차")
    for s, q in ((sid, 999999), (other, choice["id"]), (999999, choice["id"])):
        res = run(prof, cid, s, q, "open")
        assert res.status_code == 404, (s, q)


# --- 마감 ---------------------------------------------------------------------------------------


def test_closing_marks_professor_and_tells_everyone(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    before = session_row(world, sid)["version"]
    world.clock.advance(seconds=30)
    rec = recorder(world)
    res = run(prof, cid, sid, choice["id"], "close")
    assert res.status_code == 200, res.text
    assert quiz_row(world, choice["id"])["closed_at"] == world.clock.now().isoformat()
    assert quiz_row(world, choice["id"])["closed_by"] == "professor"
    assert session_row(world, sid) == {"quiz_shown_id": choice["id"], "quiz_result_shown": 0, "version": before + 1}
    [(room, event, _)] = shown_events(rec)
    assert room == class_room(cid) and "to" not in event
    assert event["shown"] == {**public(choice, "closed"), "result_shown": False}
    assert event["version"] == before + 1
    assert run_events(world, cid)[-1] == (
        "quiz_closed", 101, {"session_id": sid, "quiz_id": choice["id"], "by": "professor"}
    )


def test_closing_again_returns_the_same_and_records_nothing(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    first = run(prof, cid, sid, choice["id"], "close").json()
    rec = recorder(world)
    res = run(prof, cid, sid, choice["id"], "close")
    assert (res.status_code, res.json()) == (200, first)
    assert rec.published == []
    assert [t for t, _, _ in run_events(world, cid)] == ["quiz_opened", "quiz_closed"]


def test_a_ready_quiz_cannot_be_closed(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    res = run(prof, cid, sid, choice["id"], "close")
    assert (res.status_code, res.json()["detail"]) == (409, NOT_OPEN)
    assert quiz_row(world, choice["id"]) == {"opened_at": None, "closed_at": None, "closed_by": None}


def test_after_closing_another_quiz_can_be_opened(world):
    prof, cid, sid, _, choice, short = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    run(prof, cid, sid, choice["id"], "close")
    assert run(prof, cid, sid, short["id"], "open").status_code == 200
    assert session_row(world, sid)["quiz_shown_id"] == short["id"]  # 앞의 카드는 내려간다(AC13)


def test_closing_a_quiz_that_is_not_shown_keeps_the_shown_card(world):
    # 결과 보이기(T011)로 다른 마감 퀴즈가 보이는 중이면 그 카드를 그대로 둔다
    prof, cid, sid, _, choice, short = quiz_class(world)
    run(prof, cid, sid, short["id"], "open")
    run(prof, cid, sid, short["id"], "close")
    run(prof, cid, sid, choice["id"], "open")
    with world.db() as db:
        db.execute("UPDATE class_sessions SET quiz_shown_id = ?, quiz_result_shown = 1 WHERE id = ?", (short["id"], sid))
    rec = recorder(world)
    assert run(prof, cid, sid, choice["id"], "close").status_code == 200
    assert session_row(world, sid)["quiz_shown_id"] == short["id"]
    [(_, event, _)] = shown_events(rec)
    assert event["shown"]["id"] == short["id"]
    # 교수 화면은 목록으로 마감을 안다
    [(_, listed, _)] = list_events(rec)
    assert {q["id"]: q["state"] for q in listed["quizzes"]}[choice["id"]] == "closed"


# --- 권한 ---------------------------------------------------------------------------------------


def test_student_other_professor_and_missing_origin_are_refused(world):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    lee = world.client("lee")
    for client in (student, lee):
        for what in ("open", "close"):
            res = run(client, cid, sid, choice["id"], what)
            assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION), (client, what)
    assert run(prof, cid, sid, choice["id"], "open", headers={}).status_code == 403
    assert quiz_row(world, choice["id"])["opened_at"] is None
    assert run_events(world, cid) == []


def test_archived_classroom_cannot_run_quizzes(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    act(prof, cid, sid, "end")
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    res = run(prof, cid, sid, choice["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, "보관된 강좌는 수업을 시작할 수 없습니다.")  # 002 권한 문구
    assert quiz_row(world, choice["id"])["opened_at"] is None


# --- live -----------------------------------------------------------------------------------------


def test_professor_live_has_every_quiz_answers_shown_and_connected(world):
    prof, cid, sid, _, choice, short = quiz_class(world, students=2)
    run(prof, cid, sid, choice["id"], "open")
    answer_rows(world, cid, sid, choice["id"], [choice["choices"][1]["id"]])
    with world.db() as db:
        members = [r[0] for r in db.execute("SELECT id FROM memberships WHERE classroom_id = ? ORDER BY id", (cid,))]
    presence = world.app.state.presence
    presence.set(cid, members[0], 1, "follow")
    presence.set(cid, members[1], 2, "browse")
    body = live(prof, cid, sid)["quiz"]
    assert body["shown"] == {"id": choice["id"], "result_shown": False}
    assert body["connected"] == 2  # 따라가기 + 직접 넘겨 보기(AC9의 접속 M명)
    listed = {q["id"]: q for q in body["quizzes"]}
    assert [q["id"] for q in body["quizzes"]] == [choice["id"], short["id"]]
    assert [c["correct"] for c in listed[choice["id"]]["choices"]] == [False, True, False]
    assert listed[choice["id"]]["state"] == "open"
    # 열린 퀴즈도 실제 숫자가 있다(AC9). 준비됨은 없다
    assert listed[choice["id"]]["result"]["total"] == 1
    assert [c["count"] for c in listed[choice["id"]]["result"]["choices"]] == [0, 1, 0]
    assert listed[short["id"]]["result"] is None


def test_professor_live_without_a_shown_quiz(world):
    prof, cid, sid, _, _, _ = quiz_class(world)
    body = live(prof, cid, sid)["quiz"]
    assert (body["shown"], body["connected"]) == (None, 0)


@pytest.mark.parametrize("role", ["student", "projector"])
def test_student_and_projector_live_have_only_the_shown_quiz(world, role):
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    client = student if role == "student" else prof
    assert live(client, cid, sid, role)["quiz"] == {"shown": None}
    run(prof, cid, sid, choice["id"], "open")
    # 학생에게는 내 최종 답(T009), 프로젝터에는 응답 인원(T010)이 더해진다
    mine = {"mine": None} if role == "student" else {"count": 0}
    assert live(client, cid, sid, role)["quiz"] == {"shown": {**public(choice, "open"), "result_shown": False, **mine}}


def test_admin_list_still_has_no_result_for_an_open_quiz(world):
    # 관리 페이지 목록은 마감한 퀴즈만 결과를 싣는다(AC25, T005). 수업 화면 `live`만 열린 퀴즈 숫자를 싣는다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    listed = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/quizzes").json()["quizzes"]
    assert listed[0]["state"] == "open" and listed[0]["result"] is None


# --- C4: 열린·결과를 보이지 않은 퀴즈의 정답·분포·단답 글 ------------------------------------------


SECRET_SHORT = "학생이 쓴 비밀 단답"


def _leaks(payload: object, choice) -> list[str]:
    text = json.dumps(payload, ensure_ascii=False)
    found = [word for word in ('"correct"', "is_correct", '"count"', '"percent"', '"groups"', '"total"', SECRET_SHORT)
             if word in text]
    return found


@pytest.mark.constitution
@pytest.mark.parametrize("stage", ["open", "closed"])
def test_c4_students_and_projector_get_no_answer_or_distribution_before_the_result_is_shown(world, stage):
    # 비밀 단답은 다른 학생(둘째 멤버십)의 답이다. 학생 본인의 답은 `mine`으로 본인에게만 간다(T009)
    prof, cid, sid, (student, _), choice, short = quiz_class(world, students=2)
    for quiz, picks in ((short, ["내 단답", SECRET_SHORT]), (choice, [choice["choices"][1]["id"]] * 2)):
        rec = recorder(world)
        assert run(prof, cid, sid, quiz["id"], "open").status_code == 200
        answer_rows(world, cid, sid, quiz["id"], picks)
        if stage == "closed" or quiz is short:
            assert run(prof, cid, sid, quiz["id"], "close").status_code == 200
        everyone = [e for _, e, _ in rec.published if e.get("to") != PROFESSOR_ONLY]
        assert everyone and all(_leaks(e, quiz) == [] for e in everyone)
        for client, role in ((student, "student"), (prof, "projector")):
            seen = live(client, cid, sid, role)["quiz"]
            if role == "projector":  # 응답 인원 하나는 프로젝터에 보인다(AC21, T010). 선택지별 수는 없다
                assert isinstance(seen["shown"].pop("count"), int)
            assert _leaks(seen, quiz) == [], role
    # 교수 화면에는 정답과 실제 숫자가 있다
    assert _leaks(live(prof, cid, sid)["quiz"], choice) != []


# --- 변이 검사에서 더한 것 ---------------------------------------------------------------------------


class CommitCheckingBus:
    """발행하는 순간 다른 연결로 읽어, 열기·마감과 회차 판이 이미 커밋됐는지 적는다(C13)."""

    def __init__(self, database_path, quiz_id):
        self.database_path = database_path
        self.quiz_id = quiz_id
        self.seen = []

    def publish(self, room, event):
        from app.db import connect as db_connect

        with db_connect(self.database_path) as db:
            q = db.execute("SELECT opened_at, closed_at FROM quizzes WHERE id = ?", (self.quiz_id,)).fetchone()
            v = db.execute("SELECT version FROM class_sessions WHERE id = ?", (event["session_id"],)).fetchone()[0]
        self.seen.append((event["type"], q[0] is not None, q[1] is not None, v, event.get("version")))

    def subscribe(self, room):  # pragma: no cover
        raise NotImplementedError


@pytest.mark.constitution
def test_c13_quiz_notices_go_out_after_the_change_is_committed(world):
    prof, cid, sid, _, choice, _ = quiz_class(world)
    checking = CommitCheckingBus(world.settings.database_path, choice["id"])
    world.app.state.bus = checking
    opened = run(prof, cid, sid, choice["id"], "open").json()["version"]
    closed = run(prof, cid, sid, choice["id"], "close").json()["version"]
    assert checking.seen == [
        ("quiz.shown", True, False, opened, opened),
        ("quiz.list", True, False, opened, None),
        ("quiz.shown", True, True, closed, closed),
        ("quiz.list", True, True, closed, None),
    ]


def test_an_open_quiz_in_another_session_does_not_block(world):
    # 한 번에 하나는 회차마다다. 다른 회차에 열린 채 남은 퀴즈는 막지 않는다
    prof, cid, sid, _, choice, _ = quiz_class(world)
    other = make_session(prof, cid, "2회차")
    stale = made(create(prof, cid, other))
    with world.db() as db:
        db.execute("UPDATE quizzes SET opened_at = '2026-03-01T09:00:00+00:00' WHERE id = ?", (stale["id"],))
    res = run(prof, cid, sid, choice["id"], "open")
    assert res.status_code == 200, res.text
    assert res.json()["shown"]["id"] == choice["id"]


def test_live_carries_the_result_shown_flag(world):
    # 표시 값과 결과 내용이 `live`에 실린다(결과 보이기 경로와 결과 모양은 test_quiz_show.py, T011)
    prof, cid, sid, (student,), choice, _ = quiz_class(world)
    run(prof, cid, sid, choice["id"], "open")
    run(prof, cid, sid, choice["id"], "close")
    with world.db() as db:
        db.execute("UPDATE class_sessions SET quiz_result_shown = 1 WHERE id = ?", (sid,))
    assert live(prof, cid, sid)["quiz"]["shown"] == {"id": choice["id"], "result_shown": True}
    seen = live(student, cid, sid)["quiz"]["shown"]
    assert seen["result_shown"] is True
    assert seen["result"]["correct_choice_id"] == choice["choices"][1]["id"]
    assert live(prof, cid, sid, "projector")["quiz"]["shown"]["result"] == seen["result"]


def test_pressing_open_again_answers_the_same_even_after_the_session_ended(world):
    # 두 번 누름 확인이 진행 중 검사보다 먼저다. 마감한 퀴즈는 "다시 열 수 없음"이 먼저 나간다
    prof, cid, sid, _, choice, short = quiz_class(world)
    first = run(prof, cid, sid, choice["id"], "open").json()
    run(prof, cid, sid, choice["id"], "close")
    run(prof, cid, sid, short["id"], "open")
    shown = run(prof, cid, sid, short["id"], "open").json()
    with world.db() as db:
        db.execute("UPDATE class_sessions SET status = 'ended' WHERE id = ?", (sid,))
    assert run(prof, cid, sid, short["id"], "open").json() == shown
    res = run(prof, cid, sid, choice["id"], "open")
    assert (res.status_code, res.json()["detail"]) == (409, CLOSED_ALREADY)
    assert first["shown"]["id"] == choice["id"]


def test_closing_in_an_unknown_session_says_the_session_is_missing(world):
    prof, cid, _, _, choice, _ = quiz_class(world)
    res = run(prof, cid, 999999, choice["id"], "close")
    assert (res.status_code, res.json()["detail"]) == (404, "찾을 수 없는 회차입니다.")
