"""008 T023: 보관·정리·삭제와 참여 데이터 (AC23, AC26, AC32, C6, C11, plan 위험 5).

- 보관된 강좌에서 소유 교수는 참여 읽기·CSV·면제 설정이 되고, 지정·해제는 409다.
- 보관 6개월 정리와 강좌 삭제는 같은 범위를 지운다(`purge.py`는 바꾸지 않았다): 오늘의 퀴즈 지정은 `quizzes` 행과 함께, 응답·출석 기록도 함께
  사라지고, 면제 횟수·지정 변경의 `events` 기록은 남으며 이메일이 없다. 두 번 돌려도 같다.
- 정리된 강좌의 참여 읽기는 수강생 0명 상태, 삭제된 강좌는 새 라우트가 모두 404 "삭제된 강좌입니다."다.
- `absence_exemption_limit`은 개인정보가 아닌 강좌 설정이라 강좌 행에 남는다(plan 위험 5의 현재 동작을 고정한다).
"""

import json

import pytest
from attendance_world import act
from conftest import ORIGIN
from participation_world import csv_bytes, participation, seed
from test_c7_email_scan import EMAIL_SHAPE

from app import purge

DELETED = "삭제된 강좌입니다."


def counts(world, cid):
    with world.db() as db:
        return {
            "quizzes": db.execute("SELECT COUNT(*) FROM quizzes WHERE classroom_id = ?", (cid,)).fetchone()[0],
            "daily": db.execute("SELECT COUNT(*) FROM quizzes WHERE classroom_id = ? AND is_daily = 1", (cid,)).fetchone()[0],
            "answers": db.execute("SELECT COUNT(*) FROM quiz_answers WHERE classroom_id = ?", (cid,)).fetchone()[0],
            "marks": db.execute("SELECT COUNT(*) FROM attendance_marks WHERE classroom_id = ?", (cid,)).fetchone()[0],
            "roster": db.execute("SELECT COUNT(*) FROM roster_entries WHERE classroom_id = ?", (cid,)).fetchone()[0],
        }


def kept_events(world, cid):
    with world.db() as db:
        return [
            (r["type"], json.loads(r["payload"]), r["payload"])
            for r in db.execute(
                "SELECT type, payload FROM events WHERE classroom_id = ? "
                "AND type IN ('absence_exemption_changed', 'quiz_daily_changed') ORDER BY id",
                (cid,),
            )
        ]


def archived_course(world, limit=7):
    w = seed(world)
    assert w.prof.put(
        f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": limit}, headers=ORIGIN
    ).status_code == 200
    assert act(w.prof, w.cid, w.live, "end").status_code == 200
    assert w.prof.post(f"/api/classrooms/{w.cid}/archive", headers=ORIGIN).status_code == 200
    return w


def test_an_archived_classroom_reads_downloads_and_saves_but_cannot_designate(world):
    w = archived_course(world)
    body = participation(w)
    assert (body["started"], body["exemption_limit"], len(body["students"])) == (3, 7, 3)
    assert csv_bytes(w).decode("utf-8-sig").count("\r\n") == 4  # 머리 줄 + 학생 셋
    assert w.prof.put(
        f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": 1}, headers=ORIGIN
    ).json() == {"absence_exemption_limit": 1}
    first_quiz = w.quizzes[0]["id"]
    for value in (False, True):
        res = w.prof.put(
            f"/api/classrooms/{w.cid}/sessions/{w.sessions[0]}/quizzes/{first_quiz}/daily", json={"daily": value}, headers=ORIGIN
        )
        assert (res.status_code, res.json()["detail"]["message"]) == (409, "보관된 강좌의 퀴즈는 볼 수만 있습니다.")


@pytest.mark.constitution
def test_the_six_month_purge_removes_designations_and_records_but_keeps_events_and_the_limit(world):
    w = archived_course(world)
    before = counts(world, w.cid)
    assert before == {"quizzes": 2, "daily": 2, "answers": 3, "marks": 3, "roster": 3}
    events_before = kept_events(world, w.cid)
    assert len(events_before) >= 3  # 면제 횟수 변경 하나, 시드의 지정 둘

    world.clock.advance(days=200)  # 보관 6개월 뒤
    with world.db() as db:
        first = purge.purge_due(db, world.clock.now())
    assert [r["classroom_id"] for r in first] == [w.cid]
    assert counts(world, w.cid) == {"quizzes": 0, "daily": 0, "answers": 0, "marks": 0, "roster": 0}
    assert kept_events(world, w.cid) == events_before  # 변경 기록은 개인정보가 없어 남는다(C6)
    assert not [e for e in events_before if EMAIL_SHAPE.search(e[2])]
    with world.db() as db:
        assert db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (w.cid,)).fetchone()[0] == 7
        assert db.execute("SELECT COUNT(*) FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (w.cid,)).fetchone()[0] == 1
    # 두 번 돌려도 같다
    with world.db() as db:
        assert purge.purge_due(db, world.clock.now()) == []
    assert counts(world, w.cid)["quizzes"] == 0 and kept_events(world, w.cid) == events_before
    # 정리된 강좌: 읽기는 수강생 0명 상태, 점수 재료는 없다(200일이 지나 교수 로그인이 만료됐으니 다시 로그인한다)
    w.prof = world.client("kim")
    w.prof.headers.update(ORIGIN)
    body = participation(w)
    assert (body["students"], body["daily_opened"], body["exemption_limit"]) == ([], 0, 7)
    assert csv_bytes(w).decode("utf-8-sig") == "학번,이름,출석 수,결석 수,면제된 결석 수,시작한 회차 수,참여 점수,오늘의 퀴즈 응답 횟수,열린 오늘의 퀴즈 수,응답률\r\n"


@pytest.mark.constitution
def test_deleting_the_classroom_removes_the_same_scope_at_once_and_closes_every_new_route(world):
    w = archived_course(world)
    events_before = kept_events(world, w.cid)
    res = w.prof.post(f"/api/classrooms/{w.cid}/delete", json={"name": "참여 강좌"}, headers=ORIGIN)
    assert res.status_code == 200, res.text
    assert counts(world, w.cid) == {"quizzes": 0, "daily": 0, "answers": 0, "marks": 0, "roster": 0}  # 6개월을 기다리지 않는다
    assert kept_events(world, w.cid) == events_before
    with world.db() as db:
        assert db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (w.cid,)).fetchone()[0] == 7
    base = f"/api/classrooms/{w.cid}"
    for method, url, body in (
        ("get", f"{base}/participation", None),
        ("get", f"{base}/participation.csv", None),
        ("put", f"{base}/participation/settings", {"absence_exemption_limit": 3}),
        ("put", f"{base}/sessions/{w.sessions[0]}/quizzes/{w.quizzes[0]['id']}/daily", {"daily": True}),
    ):
        kwargs = {} if body is None else {"json": body, "headers": ORIGIN}
        res = getattr(w.prof, method)(url, **kwargs)
        assert (res.status_code, res.json()["detail"]) == (404, DELETED), (method, url)
    with world.db() as db:
        assert db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (w.cid,)).fetchone()[0] == 7


def test_purge_leaves_other_classrooms_untouched(world):
    other = seed(world, name="다른 강좌", owner="lee")
    w = archived_course(world)
    world.clock.advance(days=200)
    with world.db() as db:
        purge.purge_due(db, world.clock.now())
    assert counts(world, w.cid)["quizzes"] == 0  # 정리된 강좌와
    assert counts(world, other.cid)["daily"] == 2 and counts(world, other.cid)["answers"] == 3  # 그렇지 않은 강좌
