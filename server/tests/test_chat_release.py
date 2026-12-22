"""004 T006: 공개 작업(5초 범퍼)과 재시작 복원. AC5·AC13·AC16의 서버 쪽.

테스트 앱은 작업 스레드를 끄고(`start_mail_worker=False`) 가짜 시계로 `release_due()`를 직접 부른다.
스레드 자체는 마지막 테스트가 실제 시계로 따로 본다.
"""

import sqlite3
import threading
import time
from datetime import UTC, datetime, timedelta

from conftest import BASE, ORIGIN, FakeProvider
from fastapi.testclient import TestClient
from test_chat_post import Recorder, live_class, post, recorder

from app.chat_release import ChatReleaser
from app.clock import SystemClock
from app.db import connect
from app.main import create_app
from app.realtime import PUBLIC_ONLY, class_room


def releaser(world):
    return world.app.state.chat_releaser


def hide(world, cid, sid, message_id, action="hide"):
    # 숨김 경로는 T008. 여기서는 관리 기록을 직접 넣는다(숨김 상태 = 마지막 기록)
    db = world.db()
    db.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, 'professor', 101, ?)",
        (cid, sid, message_id, action, world.clock.now().isoformat()),
    )
    db.commit()


def released(rec):
    return [(room, e["message"]["id"]) for room, e, _ in rec.published if e["type"] == "chat.message"]


# --- 5초 뒤 한 번 --------------------------------------------------------------------------


def test_student_message_goes_to_everyone_five_seconds_later_once(world):
    _, cid, sid, (s1,) = live_class(world)
    message = post(s1, cid, sid).json()["message"]
    rec = recorder(world)
    world.clock.advance(seconds=4.9)
    assert releaser(world).release_due() == []
    assert rec.published == []
    world.clock.advance(seconds=0.1)
    assert releaser(world).release_due() == [message["id"]]
    [(room, event, _)] = rec.published
    assert room == class_room(cid)
    assert event["to"] == PUBLIC_ONLY  # 학생·프로젝터만(운영 화면은 `chat.created`로 이미 가졌다, 007)
    assert event == {
        "type": "chat.message",
        "to": PUBLIC_ONLY,
        "session_id": sid,
        "message": {  # 모두에게 가는 모양: mine·공개 시각·멤버십 번호가 없다
            "id": message["id"],
            "seq": message["seq"],
            "author": "student",
            "nickname": message["nickname"],
            "body": message["body"],
            "at": message["at"],
        },
    }
    world.clock.advance(seconds=10)
    assert releaser(world).release_due() == []  # 두 번 보내지 않는다
    assert len(rec.published) == 1


def test_messages_are_released_in_order_of_their_public_time(world):
    _, cid, sid, (s1, s2) = live_class(world, students=2)
    first = post(s1, cid, sid, "먼저", key="a").json()["message"]["id"]
    world.clock.advance(seconds=1)
    second = post(s2, cid, sid, "다음", key="a").json()["message"]["id"]
    rec = recorder(world)
    world.clock.advance(seconds=10)
    assert releaser(world).release_due() == [first, second]
    assert [mid for _, mid in released(rec)] == [first, second]


def test_professor_messages_are_not_queued(world):
    prof, cid, sid, _ = live_class(world)
    post(prof, cid, sid, key="p")
    assert releaser(world).pending() == 0


# --- 숨김 ---------------------------------------------------------------------------------


def test_message_hidden_before_its_public_time_never_goes_out(world):
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    hide(world, cid, sid, mid)
    rec = recorder(world)
    world.clock.advance(seconds=5)
    assert releaser(world).release_due() == []
    assert rec.published == []


def test_message_hidden_then_restored_before_its_public_time_goes_out(world):
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    hide(world, cid, sid, mid)
    hide(world, cid, sid, mid, "restore")
    rec = recorder(world)
    world.clock.advance(seconds=5)
    assert releaser(world).release_due() == [mid]
    assert released(rec) == [(class_room(cid), mid)]


def test_release_announces_while_still_holding_the_write_lock(world):
    # 숨김 트랜잭션이 공개 알림과 숨김 알림 사이에 끼지 못하게, 알림은 쓰기 잠금을 쥔 채 보낸다(리뷰)
    _, cid, sid, (s1,) = live_class(world)
    post(s1, cid, sid)
    locked_while_publishing: list[bool] = []

    class Probe:
        def publish(self, room, event):
            other = connect(world.settings.database_path)
            other.execute("PRAGMA busy_timeout = 0")
            try:
                other.execute("BEGIN IMMEDIATE")
                other.execute("ROLLBACK")
                locked_while_publishing.append(False)
            except sqlite3.OperationalError:  # database is locked
                locked_while_publishing.append(True)
            finally:
                other.close()

    world.app.state.bus = Probe()
    world.clock.advance(seconds=5)
    releaser(world).release_due()
    assert locked_while_publishing == [True]


def test_release_reads_the_hidden_state_under_the_write_lock(world, caplog):
    # 숨김 트랜잭션이 쓰기 잠금을 잡고 있는 동안 공개 작업은 기다리고, 커밋된 숨김을 본다(경합 없음)
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    rec = recorder(world)
    world.clock.advance(seconds=5)
    holder = world.db()
    holder.execute("BEGIN IMMEDIATE")
    holder.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, 'hide', 'professor', 101, ?)",
        (cid, sid, mid, world.clock.now().isoformat()),
    )
    result: list = []
    started = threading.Event()
    real_open = releaser(world)._open_db

    def opening():
        started.set()
        return real_open()

    releaser(world)._open_db = opening
    worker = threading.Thread(target=lambda: result.append(releaser(world).release_due()))
    worker.start()
    assert started.wait(5)
    time.sleep(0.2)
    assert worker.is_alive()  # 잠금을 기다린다
    holder.execute("COMMIT")
    worker.join(timeout=10)
    assert result == [[]]
    assert rec.published == []
    assert not [r for r in caplog.records if r.levelname == "ERROR"]  # 잠금 시간 초과가 아니라 숨김을 보고 건너뛰었다


def test_a_database_error_on_one_message_does_not_stop_the_others(world, monkeypatch):
    from app import chat_release

    _, cid, sid, (s1, s2) = live_class(world, students=2)
    bad = post(s1, cid, sid, key="a").json()["message"]["id"]
    good = post(s2, cid, sid, key="a").json()["message"]["id"]
    rec = recorder(world)
    real_load = chat_release.load_message

    def flaky(db, message_id):
        if message_id == bad:
            raise RuntimeError("디스크 오류")
        return real_load(db, message_id)

    monkeypatch.setattr(chat_release, "load_message", flaky)
    world.clock.advance(seconds=5)
    assert releaser(world).release_due() == [good]
    assert released(rec) == [(class_room(cid), good)]


def test_scheduling_the_same_message_twice_sends_it_once(world):
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    at = world.clock.now() + timedelta(seconds=5)
    releaser(world).schedule(mid, at)
    releaser(world).load_pending()  # 서버 시작 때의 다시 맡기와 겹쳐도
    assert releaser(world).pending() == 1
    rec = recorder(world)
    world.clock.advance(seconds=5)
    assert releaser(world).release_due() == [mid]
    assert len(released(rec)) == 1


def test_a_released_message_can_be_queued_again(world):
    # 보낸 글은 대기열 표시에서도 빠진다(오래 켜 둔 서버에서 쌓이지 않고, 다시 넣으면 들어간다)
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=5)
    releaser(world).release_due()
    releaser(world).schedule(mid, world.clock.now() + timedelta(seconds=1))
    assert releaser(world).pending() == 1


def test_naive_times_are_refused_at_once(world):
    import pytest

    with pytest.raises(ValueError):
        releaser(world).schedule(1, datetime(2026, 3, 1, 9))


def test_one_broken_message_does_not_stop_the_others(world, monkeypatch):
    _, cid, sid, (s1, s2) = live_class(world, students=2)
    bad = post(s1, cid, sid, key="a").json()["message"]["id"]
    good = post(s2, cid, sid, key="a").json()["message"]["id"]
    rec = recorder(world)
    real_publish = rec.publish

    def flaky(room, event):
        if event["message"]["id"] == bad:
            raise RuntimeError("연결 오류")
        real_publish(room, event)

    rec.publish = flaky
    world.clock.advance(seconds=5)
    assert releaser(world).release_due() == [good]
    assert released(rec) == [(class_room(cid), good)]


# --- 재시작 --------------------------------------------------------------------------------


def restarted_app(world):
    """같은 DB로 앱을 새로 만든다(메모리의 대기열은 버려진다). 시작할 때 대기 글을 DB에서 다시 맡는다."""
    app = create_app(world.settings, clock=world.clock, auth_provider=FakeProvider(), start_mail_worker=False)
    runner = TestClient(app, base_url=BASE)
    runner.__enter__()
    return app, runner


def test_pending_message_survives_a_restart_and_goes_out_at_its_time(world):
    _, cid, sid, (s1,) = live_class(world)
    waiting = post(s1, cid, sid, key="a").json()["message"]["id"]
    world.clock.advance(seconds=2)
    app, runner = restarted_app(world)
    try:
        assert app.state.chat_releaser.pending() == 1
        rec = Recorder(world.settings.database_path)
        app.state.bus = rec
        world.clock.advance(seconds=2.9)
        assert app.state.chat_releaser.release_due() == []
        world.clock.advance(seconds=0.1)
        assert app.state.chat_releaser.release_due() == [waiting]
        assert released(rec) == [(class_room(cid), waiting)]
    finally:
        runner.__exit__(None, None, None)


def test_messages_already_public_before_the_restart_are_not_sent_again(world):
    _, cid, sid, (s1,) = live_class(world)
    post(s1, cid, sid, key="a")
    world.clock.advance(seconds=6)  # 서버가 멈춘 사이 공개 시각이 지났다
    app, runner = restarted_app(world)
    try:
        assert app.state.chat_releaser.pending() == 0  # 다시 연결한 화면이 통째로 받는다(T007)
    finally:
        runner.__exit__(None, None, None)


# --- 실제 스레드 ----------------------------------------------------------------------------


def test_the_worker_thread_releases_on_time_and_stops(world):
    # 실제 시계와 스레드: 공개 시각이 조금 뒤인 글을 넣으면 그때 한 번 보내고, 멈추면 스레드가 끝난다
    _, cid, sid, (s1,) = live_class(world)
    mid = post(s1, cid, sid).json()["message"]["id"]
    seen: list[tuple[float, int]] = []
    bus = Recorder(world.settings.database_path)
    real_publish = bus.publish

    def stamp(room, event):
        real_publish(room, event)
        seen.append((time.monotonic(), event["message"]["id"]))

    bus.publish = stamp
    clock = SystemClock()
    worker = ChatReleaser(lambda: connect(world.settings.database_path), lambda: bus, clock)
    worker.start()
    try:
        assert worker.running()
        started = time.monotonic()
        worker.schedule(mid, datetime.now(UTC) + timedelta(seconds=0.4))
        deadline = time.monotonic() + 5
        while not seen and time.monotonic() < deadline:
            time.sleep(0.02)
        assert [m for _, m in seen] == [mid]
        assert 0.3 <= seen[0][0] - started <= 3.0  # 공개 시각에 맞춰(일찍 보내지 않는다)
    finally:
        thread = worker._thread
        worker.stop()
    assert not worker.running()
    assert thread is not None and not thread.is_alive()  # 멈출 때 스레드가 끝날 때까지 기다린다


def test_app_lifecycle_starts_and_stops_the_worker(tmp_path):
    from app.config import Settings

    settings = Settings(
        base_url=BASE, professor_github_ids=(101,), github_client_id="c", github_client_secret="s",
        server_secret="s", database_path=tmp_path / "app.db", client_dist=tmp_path / "none",
    )
    app = create_app(settings, auth_provider=FakeProvider(), start_mail_worker=True)
    with TestClient(app, base_url=BASE) as client:
        assert app.state.chat_releaser.running()
        assert client.get("/api/health", headers=ORIGIN).status_code == 200
    assert not app.state.chat_releaser.running()


def test_no_worker_thread_when_background_work_is_off(world):
    # 테스트 앱(start_mail_worker=False)에는 스레드가 없다. 테스트가 release_due()를 직접 부르며 겨루지 않게
    assert not world.app.state.chat_releaser.running()
