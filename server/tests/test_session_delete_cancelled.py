"""002 T041: 시작했다가 취소한 회차를 지운다(AC4, AC56).

취소된 회차는 `first_started_at`이 비어 삭제가 허용되지만, 시작이 연 출석 창(`attendance_windows`)이 회차를 가리켜
지금까지는 외래 키로 실패했다. 삭제 처리기가 같은 트랜잭션에서 그 회차의 창을 먼저 지운다.
창은 코드 난수와 시각뿐이고 학생 기록이 아니다. 열고 닫은 사실은 `events`에 남는다(C6). 학생 기록은 지우지 않는다.
"""

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_session_cancel_start import cancel, live_class, windows
from test_session_lifecycle import row

STARTED = "한 번이라도 시작한 회차는 삭제할 수 없습니다."


def delete(prof, cid, sid):
    return prof.delete(f"/api/classrooms/{cid}/sessions/{sid}", headers=ORIGIN)


def window_count(world, sid):
    with world.db() as db:
        return db.execute("SELECT COUNT(*) FROM attendance_windows WHERE session_id = ?", (sid,)).fetchone()[0]


def event_types(world, cid):
    with world.db() as db:
        return [r["type"] for r in db.execute("SELECT type FROM events WHERE classroom_id = ? ORDER BY id", (cid,))]


def test_a_cancelled_session_can_be_deleted(world):
    prof, cid, sid, _, _ = live_class(world)
    assert cancel(prof, cid, sid).status_code == 200
    assert window_count(world, sid) == 1  # 취소는 창을 지우지 않는다
    assert delete(prof, cid, sid).status_code == 204
    assert window_count(world, sid) == 0
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM class_sessions WHERE id = ?", (sid,)).fetchone()[0] == 0


def test_the_open_and_close_records_stay_after_the_delete(world):
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    delete(prof, cid, sid)
    types = event_types(world, cid)
    for kept in ("attendance_opened", "attendance_closed", "session_started", "session_start_cancelled", "session_deleted"):
        assert kept in types, kept  # 지운 것은 창 행뿐이고 기록은 남는다(C6)


def test_start_cancel_start_cancel_then_delete(world):
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    world.clock.advance(minutes=1)
    assert act(prof, cid, sid, "start").status_code == 200
    world.clock.advance(minutes=1)
    cancel(prof, cid, sid)
    assert window_count(world, sid) == 2
    assert delete(prof, cid, sid).status_code == 204
    assert window_count(world, sid) == 0
    assert event_types(world, cid).count("session_start_cancelled") == 2


def test_other_sessions_windows_are_not_touched(world):
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    other = make_session(prof, cid, "2회차")
    act(prof, cid, other, "start")
    assert delete(prof, cid, sid).status_code == 204
    assert window_count(world, other) == 1
    assert len(windows(world, other)) == 1


@pytest.mark.parametrize("what", ["live", "ended"])
def test_a_session_that_was_started_and_not_cancelled_still_cannot_be_deleted(world, what):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    if what == "ended":
        act(prof, cid, sid, "end")
    res = delete(prof, cid, sid)
    assert res.status_code == 409 and res.json()["detail"] == STARTED  # AC4
    assert window_count(world, sid) == 1
    assert row(world, sid)["status"] == what


def test_a_never_started_session_is_deleted_as_before(world):
    prof, cid = make_classroom(world)
    sid = make_session(prof, cid)
    assert window_count(world, sid) == 0
    assert delete(prof, cid, sid).status_code == 204


def test_a_failed_delete_leaves_the_windows_in_place(world):
    # 같은 트랜잭션이라 지우는 도중 실패하면 창도 그대로다
    prof, cid, sid, _, _ = live_class(world)
    cancel(prof, cid, sid)
    with world.db() as db:
        db.execute(
            "CREATE TRIGGER block_session_delete BEFORE DELETE ON class_sessions BEGIN SELECT RAISE(ABORT, '막음'); END"
        )
    with pytest.raises(Exception):  # noqa: B017 - 서버 오류가 시험 클라이언트로 올라온다
        delete(prof, cid, sid)
    assert window_count(world, sid) == 1


def test_the_purge_helper_only_deletes_windows_of_sessions_without_a_start_record(world):
    # 시작한 기록이 남은 회차(진행 중·종료)의 창은 이 함수가 지우지 않는다. 삭제 처리기의 409와 별개로 한 번 더 막는다
    from app import purge

    prof, cid, sid, _, _ = live_class(world)
    with world.db() as db:
        assert purge.delete_cancelled_session_windows(db, cid, sid) == 0
    assert window_count(world, sid) == 1
    cancel(prof, cid, sid)
    with world.db() as db:
        assert purge.delete_cancelled_session_windows(db, cid, sid) == 1
        assert purge.delete_cancelled_session_windows(db, cid, sid) == 0  # 다시 불러도 같다
    assert window_count(world, sid) == 0
