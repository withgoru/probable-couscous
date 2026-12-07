"""005 T010: 응답 수 알림(200ms 묶음, `SCREENS_ONLY`). AC9, AC21(응답 수), C7, C13, C15.

- 답이 들어오면 교수 화면은 `quiz.tally`(실제 숫자), 프로젝터는 `quiz.count`(응답 인원만)를 받는다. 학생 화면은 둘 다 받지 않는다.
- 200ms 안에 답이 여럿 오면 한 번으로 묶이고, 마지막 답 뒤 200ms 안에 마지막 값이 반드시 나간다(plan 위험 3).
- `SCREENS_ONLY`는 교수 화면과 프로젝터에만 간다. 기존 `PROFESSOR_ONLY`·`MEMBER_ONLY`는 그대로다.
- 알림에 멤버십 번호·닉네임이 없다. 프로젝터 `live`의 보이는 퀴즈에는 응답 인원(`count`)이 있다.
"""

from datetime import UTC, datetime, timedelta

import pytest
from test_chat_post import recorder
from test_class_ws import WS_ORIGIN, drain, hang_guard  # noqa: F401  (실시간 테스트가 멈추지 않게)
from test_quiz_answer import answer, open_class
from test_quiz_run import live, run

from app.clock import ManualClock
from app.quiz_notify import WINDOW, QuizTallyNotifier
from app.realtime import MEMBER_ONLY, PROFESSOR_ONLY, SCREENS_ONLY, class_room


def notices(rec):
    return [(e["type"], e) for _, e, _ in rec.published if e["type"] in ("quiz.tally", "quiz.count")]


def flush(world):
    return world.app.state.quiz_notifier.flush_due()


def pick(client, cid, sid, quiz, n, key="k1"):
    assert answer(client, cid, sid, quiz["id"], key=key, choice_id=quiz["choices"][n]["id"]).status_code == 201


# --- 묶음 -------------------------------------------------------------------------------------------


def test_window_is_200ms():
    assert timedelta(milliseconds=200) == WINDOW


def test_an_answer_sends_tally_to_the_professor_and_count_to_screens_after_the_window(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 1)
    assert notices(rec) == []  # 바로 보내지 않는다
    assert flush(world) == []
    world.clock.advance(milliseconds=199)
    assert flush(world) == []
    world.clock.advance(milliseconds=1)
    assert flush(world) == [quiz["id"]]
    (_, tally), (_, count) = notices(rec)
    assert tally == {
        "type": "quiz.tally", "to": PROFESSOR_ONLY, "session_id": sid, "quiz_id": quiz["id"],
        "tally": {
            "total": 1,
            "choices": [{"choice_id": c["id"], "count": int(i == 1), "percent": 100 * int(i == 1)}
                        for i, c in enumerate(quiz["choices"])],
            "correct_percent": 100,
        },
    }
    assert count == {"type": "quiz.count", "to": SCREENS_ONLY, "session_id": sid, "quiz_id": quiz["id"], "n": 1}
    assert all(room == class_room(cid) for room, _, _ in rec.published)


def test_answers_within_the_window_are_sent_once_with_the_last_value(world):
    _prof, cid, sid, students, quiz = open_class(world, students=3)
    rec = recorder(world)
    for n, s in enumerate(students):
        pick(s, cid, sid, quiz, n)
        world.clock.advance(milliseconds=50)
    world.clock.advance(milliseconds=100)  # 첫 답 뒤 250ms
    assert flush(world) == [quiz["id"]]
    assert [kind for kind, _ in notices(rec)] == ["quiz.tally", "quiz.count"]
    assert notices(rec)[1][1]["n"] == 3
    assert notices(rec)[0][1]["tally"]["total"] == 3


def test_the_last_answer_always_goes_out_within_the_window(world):
    # 묶음이 나간 바로 뒤에 온 답도 200ms 안에 다음 묶음으로 나간다
    _prof, cid, sid, (s1, s2), quiz = open_class(world, students=2)
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 0)
    world.clock.advance(milliseconds=200)
    flush(world)
    pick(s2, cid, sid, quiz, 2)
    notifier = world.app.state.quiz_notifier
    assert notifier.next_due() - world.clock.now() <= timedelta(milliseconds=200)
    world.clock.advance(milliseconds=200)
    assert flush(world) == [quiz["id"]]
    assert [e["n"] for kind, e in notices(rec) if kind == "quiz.count"] == [1, 2]
    assert notifier.next_due() is None


def test_changing_an_answer_sends_the_new_distribution(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 0, key="a")
    world.clock.advance(milliseconds=200)
    flush(world)
    pick(s1, cid, sid, quiz, 2, key="b")
    world.clock.advance(milliseconds=200)
    flush(world)
    tallies = [e["tally"] for kind, e in notices(rec) if kind == "quiz.tally"]
    assert [[c["count"] for c in t["choices"]] for t in tallies] == [[1, 0, 0], [0, 0, 1]]
    assert [e["n"] for kind, e in notices(rec) if kind == "quiz.count"] == [1, 1]


def test_short_answer_tally_has_groups(world):
    _prof, cid, sid, (s1, s2), quiz = open_class(world, students=2, kind="short")
    rec = recorder(world)
    answer(s1, cid, sid, quiz["id"], text="Seoul")
    answer(s2, cid, sid, quiz["id"], text="seoul ")
    world.clock.advance(milliseconds=200)
    flush(world)
    (_, tally), (_, count) = notices(rec)
    assert tally["tally"] == {"total": 2, "groups": [{"text": "Seoul", "count": 2}]}
    assert count["n"] == 2


def test_refused_or_repeated_presses_send_nothing(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    pick(s1, cid, sid, quiz, 0)
    world.clock.advance(milliseconds=200)
    flush(world)
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 0)  # 같은 누름
    assert answer(s1, cid, sid, quiz["id"], key="empty").status_code == 422
    world.clock.advance(milliseconds=200)
    assert flush(world) == []
    assert notices(rec) == []


def test_notices_have_no_membership_or_nickname(world):
    _prof, cid, sid, (s1,), quiz = open_class(world)
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 0)
    world.clock.advance(milliseconds=200)
    flush(world)
    with world.db() as db:
        nickname = db.execute("SELECT nickname FROM memberships WHERE classroom_id = ?", (cid,)).fetchone()[0]
    for _, event in notices(rec):
        assert "membership_id" not in str(event) and nickname not in str(event)
    assert set(notices(rec)[1][1]) == {"type", "to", "session_id", "quiz_id", "n"}


# --- 알림 작업 단위(가짜 시계) ------------------------------------------------------------------------


class FakeBus:
    def __init__(self):
        self.published = []

    def publish(self, room, event):
        self.published.append((room, event))


def unit(world):
    clock = ManualClock(datetime(2026, 3, 2, 9, tzinfo=UTC))
    bus = FakeBus()
    return QuizTallyNotifier(world.db, lambda: bus, clock), bus, clock


def test_a_notice_during_a_flush_is_not_lost(world):
    # 묶음을 보내는 중에 들어온 답은 다음 묶음으로 나간다(보내기 전에 대기를 비운다)
    _prof, cid, sid, (_s1,), quiz = open_class(world)
    notifier, bus, clock = unit(world)
    notifier.notice(cid, sid, quiz["id"])
    clock.advance(milliseconds=200)
    real = bus.publish

    def publish_and_answer(room, event):
        real(room, event)
        if len(bus.published) == 1:
            notifier.notice(cid, sid, quiz["id"])

    bus.publish = publish_and_answer
    assert notifier.flush_due() == [quiz["id"]]
    assert notifier.next_due() == clock.now() + WINDOW


def test_one_broken_quiz_does_not_stop_the_others(world):
    _prof, cid, sid, (_s1,), quiz = open_class(world)
    notifier, bus, clock = unit(world)
    notifier.notice(cid, sid, 999999)  # 없는 퀴즈
    notifier.notice(cid, sid, quiz["id"])
    clock.advance(milliseconds=200)
    assert notifier.flush_due() == [quiz["id"]]
    assert {e["quiz_id"] for _, e in bus.published} == {quiz["id"]}


def test_the_thread_sends_without_being_called(world):
    import time

    from app.clock import SystemClock

    _prof, cid, sid, (_s1,), quiz = open_class(world)
    bus = FakeBus()
    notifier = QuizTallyNotifier(world.db, lambda: bus, SystemClock())
    notifier.start()
    try:
        notifier.notice(cid, sid, quiz["id"])
        deadline = time.monotonic() + 2
        while not bus.published and time.monotonic() < deadline:
            time.sleep(0.02)
    finally:
        notifier.stop()
    assert [e["type"] for _, e in bus.published] == ["quiz.tally", "quiz.count"]
    assert not notifier.running()


# --- 받는 쪽 거르기 --------------------------------------------------------------------------------


def test_screens_only_reaches_professor_and_projector_but_not_students(world):
    from test_class_ws import connect as ws_connect
    from test_class_ws import live_class as ws_live_class

    prof, cid, _sid, _, student = ws_live_class(world)
    with ws_connect(prof, cid) as teacher, ws_connect(prof, cid, "projector") as projector, \
            ws_connect(student, cid) as pupil:
        for ws in (teacher, projector, pupil):
            assert ws.receive_json()["type"] == "ready"
        bus = world.app.state.bus
        for to in (SCREENS_ONLY, PROFESSOR_ONLY):
            bus.publish(class_room(cid), {"type": "probe", "to": to, "n": 1})
        bus.publish(class_room(cid), {"type": "probe", "to": MEMBER_ONLY, "membership_id": -1})

        def probes(ws):
            return [m for m in drain(world, ws, cid) if m["type"] == "probe"]

        assert probes(teacher) == [{"type": "probe", "n": 1}] * 2
        assert probes(projector) == [{"type": "probe", "n": 1}]
        assert probes(pupil) == []


# --- live의 count ------------------------------------------------------------------------------------


def test_projector_live_has_the_answer_count_but_students_and_professor_shown_do_not(world):
    prof, cid, sid, (s1, s2), quiz = open_class(world, students=2)
    assert live(prof, cid, sid, "projector")["quiz"]["shown"]["count"] == 0
    pick(s1, cid, sid, quiz, 0, key="a")
    pick(s1, cid, sid, quiz, 1, key="b")  # 바꿔도 한 명
    pick(s2, cid, sid, quiz, 2)
    assert live(prof, cid, sid, "projector")["quiz"]["shown"]["count"] == 2
    assert "count" not in live(s1, cid, sid)["quiz"]["shown"]
    assert "count" not in live(prof, cid, sid)["quiz"]["shown"]
    run(prof, cid, sid, quiz["id"], "close")
    assert live(prof, cid, sid, "projector")["quiz"]["shown"]["count"] == 2


@pytest.mark.parametrize("role", ["student", "projector"])
def test_quiz_shown_broadcast_has_no_count(world, role):
    # `quiz.shown`은 학생도 받으므로 응답 수를 싣지 않는다(AC20). 프로젝터는 `quiz.count`와 `live`로 안다
    prof, cid, sid, (s1,), quiz = open_class(world)
    pick(s1, cid, sid, quiz, 0)
    rec = recorder(world)
    run(prof, cid, sid, quiz["id"], "close")
    shown = [e for _, e, _ in rec.published if e["type"] == "quiz.shown"]
    assert shown and all("count" not in e["shown"] for e in shown)


# --- 리뷰에서 더한 것 ----------------------------------------------------------------------------


def test_an_answer_refused_after_closing_sends_nothing(world):
    prof, cid, sid, (s1,), quiz = open_class(world)
    run(prof, cid, sid, quiz["id"], "close")
    rec = recorder(world)
    assert answer(s1, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"]).status_code == 409
    world.clock.advance(milliseconds=200)
    assert flush(world) == []
    assert notices(rec) == []


def test_a_wall_clock_set_back_does_not_stall_the_notice(world):
    # 운영의 벽시계가 뒤로 맞춰지면 보낼 시각이 먼 미래가 된다. 창보다 멀면 지금 보낸다
    _prof, cid, sid, (_s1,), quiz = open_class(world)
    notifier, _bus, clock = unit(world)
    notifier.notice(cid, sid, quiz["id"])
    clock.set(clock.now() - timedelta(minutes=10))
    assert notifier.flush_due() == [quiz["id"]]


def test_a_failed_quiz_is_tried_once_more(world, monkeypatch):
    from app import quiz_notify

    _prof, cid, sid, (_s1,), quiz = open_class(world)
    notifier, _bus, clock = unit(world)
    calls = []
    real = quiz_notify.professor_result

    def flaky(db, c, q):
        calls.append(q)
        if len(calls) == 1:
            raise RuntimeError("잠깐 실패")
        return real(db, c, q)

    monkeypatch.setattr(quiz_notify, "professor_result", flaky)
    notifier.notice(cid, sid, quiz["id"])
    clock.advance(milliseconds=200)
    assert notifier.flush_due() == []
    assert notifier.next_due() == clock.now() + WINDOW  # 한 번 더 넣었다
    clock.advance(milliseconds=200)
    assert notifier.flush_due() == [quiz["id"]]


def test_a_quiz_that_keeps_failing_is_dropped_after_one_retry(world):
    _prof, cid, sid, (_s1,), _quiz = open_class(world)
    notifier, _bus, clock = unit(world)
    notifier.notice(cid, sid, 999999)  # 없는 퀴즈
    for _ in range(2):
        clock.advance(milliseconds=200)
        assert notifier.flush_due() == []
    assert notifier.next_due() is None


def test_a_db_that_cannot_open_is_tried_once_more(world):
    _prof, cid, sid, (_s1,), quiz = open_class(world)
    clock = ManualClock(datetime(2026, 3, 2, 9, tzinfo=UTC))
    bus = FakeBus()
    opened = []

    def open_db():
        opened.append(1)
        if len(opened) == 1:
            raise OSError("열 수 없다")
        return world.db()

    notifier = QuizTallyNotifier(open_db, lambda: bus, clock)
    notifier.notice(cid, sid, quiz["id"])
    clock.advance(milliseconds=200)
    assert notifier.flush_due() == []
    clock.advance(milliseconds=200)
    assert notifier.flush_due() == [quiz["id"]]


def test_a_student_websocket_never_gets_tally_or_count(world):
    from test_class_ws import connect as ws_connect
    from test_class_ws import live_class as ws_live_class
    from test_quiz_manage import create, made

    prof, cid, sid, _, student = ws_live_class(world)
    quiz = made(create(prof, cid, sid))
    run(prof, cid, sid, quiz["id"], "open")
    with ws_connect(prof, cid, "projector") as projector, ws_connect(student, cid) as pupil:
        for ws in (projector, pupil):
            assert ws.receive_json()["type"] == "ready"
        assert answer(student, cid, sid, quiz["id"], choice_id=quiz["choices"][0]["id"]).status_code == 201
        world.clock.advance(milliseconds=200)
        assert flush(world) == [quiz["id"]]
        assert [m["type"] for m in drain(world, projector, cid)] == ["quiz.count"]
        assert [m["type"] for m in drain(world, pupil, cid) if m["type"].startswith("quiz.")] == []


# --- 변이 검사에서 더한 것 ---------------------------------------------------------------------------


def test_classroom_and_session_numbers_are_not_mixed_up(world):
    # 강좌·회차 번호가 겹치지 않게 앞 강좌와 회차를 만들어 둔다
    from attendance_world import make_classroom, make_session

    other_prof, other = make_classroom(world, owner="lee", name="앞 강좌")
    for title in ("가", "나", "다"):
        make_session(other_prof, other, title)
    _prof, cid, sid, (s1,), quiz = open_class(world)
    assert cid != sid
    rec = recorder(world)
    pick(s1, cid, sid, quiz, 0)
    world.clock.advance(milliseconds=200)
    assert flush(world) == [quiz["id"]]
    assert {(room, e["session_id"]) for room, e, _ in rec.published} == {(class_room(cid), sid)}


def test_every_due_quiz_is_sent_in_one_flush(world):
    prof, cid, sid, (_s1,), first = open_class(world)
    notifier, _bus, clock = unit(world)
    run(prof, cid, sid, first["id"], "close")
    from test_quiz_manage import create, made

    second = made(create(prof, cid, sid))
    notifier.notice(cid, sid, second["id"])
    notifier.notice(cid, sid, first["id"])
    clock.advance(milliseconds=200)
    assert sorted(notifier.flush_due()) == sorted([first["id"], second["id"]])


def test_next_due_is_the_earliest(world):
    notifier, _bus, clock = unit(world)
    start = clock.now()
    notifier.notice(1, 1, 10)
    clock.advance(milliseconds=100)
    notifier.notice(1, 1, 11)
    assert notifier.next_due() == start + WINDOW


def test_stop_ends_the_thread_quickly(world):
    import time

    notifier, _bus, _clock = unit(world)
    notifier.start()
    thread = notifier._thread
    began = time.monotonic()
    notifier.stop()
    assert time.monotonic() - began < 1
    assert not thread.is_alive() and not notifier.running()


def test_app_lifecycle_starts_and_stops_the_notifier(tmp_path):
    from conftest import BASE, ORIGIN, FakeProvider
    from starlette.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    settings = Settings(
        base_url=BASE, professor_github_ids=(101,), github_client_id="c", github_client_secret="s",
        server_secret="s", database_path=tmp_path / "app.db", client_dist=tmp_path / "none",
    )
    app = create_app(settings, auth_provider=FakeProvider(), start_mail_worker=True)
    with TestClient(app, base_url=BASE) as client:
        assert app.state.quiz_notifier.running()
        assert client.get("/api/health", headers=ORIGIN).status_code == 200
    assert not app.state.quiz_notifier.running()


def test_no_notifier_thread_when_background_work_is_off(world):
    assert not world.app.state.quiz_notifier.running()
