"""008 T014 필수 회귀(C6): 참여 점수는 읽을 때마다 계산하는 파생 값이고, 쓰는 길이 없다 (AC11, AC31).

- 출석 기록(수기 보정, 수기 요청 승인)을 추가하면 같은 흐름의 다음 요청에서 점수가 바뀐다. 기록은 추가만 쌓인다.
- 어느 표에도 점수·참여·응답률 열이 없고, `participation` 아래에서 쓰는 라우트는 면제 횟수 설정 하나뿐이다.
- 면제 횟수 변경과 오늘의 퀴즈 지정·해제는 `events`에 쌓이고 수정·삭제·덮어쓰기가 트리거로 막힌다.
"""

import json
import sqlite3

import pytest
from conftest import ORIGIN
from participation_world import designate, participation, seed
from test_attendance_requests import ask, decide, requests
from test_attendance_table import change

from app.authz import registered_routes

SETTINGS = "/api/classrooms/{classroom_id}/participation/settings"


def set_limit(w, value):
    res = w.prof.put(f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": value}, headers=ORIGIN)
    assert res.status_code == 200, res.text


def row(body, student_no):
    return next(s for s in body["students"] if s["student_no"] == student_no)


def mark_count(world):
    with world.db() as db:
        return db.execute("SELECT COUNT(*) FROM attendance_marks").fetchone()[0]


@pytest.mark.constitution
def test_adding_attendance_records_changes_the_score_at_once_and_only_appends(world):
    w = seed(world)
    set_limit(w, 0)  # 면제 없이 점수가 바로 보이게
    entry = w.ids["s3@x.kr"]
    before = row(participation(w), "20240003")
    assert (before["attended"], before["score"]) == (0, "0")
    marks_before = mark_count(world)

    # 수기 보정: 출석으로 → 같은 흐름의 다음 요청에서 바뀐다
    assert change(w.prof, w.cid, w.live, entry, "present").status_code == 200
    after = row(participation(w), "20240003")
    assert (after["attended"], after["absent"], after["score"]) == (1, 2, "33.3")
    # 다시 결석으로: 기록을 고치지 않고 새로 쌓아 값이 되돌아온다
    assert change(w.prof, w.cid, w.live, entry, "absent").status_code == 200
    assert row(participation(w), "20240003")["score"] == "0"
    assert mark_count(world) == marks_before + 2

    # 수기 요청 승인: 학생의 요청을 교수가 승인하면 출석 (수기)로 세어진다
    assert ask(w.kids["s3@x.kr"], w.cid, w.live).status_code == 201
    (request,) = [r for r in requests(world, w.live) if r["roster_entry_id"] == entry]
    assert row(participation(w), "20240003")["attended"] == 0  # 요청만으로는 바뀌지 않는다
    assert decide(w.prof, w.cid, request["id"], "approve").status_code == 200
    approved = row(participation(w), "20240003")
    assert (approved["attended"], approved["score"]) == (1, "33.3")


@pytest.mark.constitution
def test_no_table_or_column_stores_a_score_a_participation_figure_or_a_rate(world):
    with world.db() as db:
        tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
        columns = [(t, c["name"]) for t in tables for c in db.execute(f"PRAGMA table_info({t})")]
    assert not [t for t in tables if "score" in t or "participation" in t]
    assert not [(t, c) for t, c in columns if any(w in c for w in ("score", "participation", "rate", "percent"))]


@pytest.mark.constitution
def test_the_only_write_route_under_participation_is_the_exemption_setting(world):
    routes = [(m, p) for m, p in registered_routes(world.app) if "participation" in p]
    writes = sorted((m, p) for m, p in routes if m not in {"GET", "HEAD", "OPTIONS"})
    assert writes == [("PUT", SETTINGS)]
    assert sorted(m for m, _ in routes if m == "GET") == ["GET", "GET"]  # 표와 CSV
    # 점수·응답을 쓰려는 요청은 받는 길이 없다
    w = seed(world)
    for method in ("post", "put", "patch", "delete"):
        res = getattr(w.prof, method)(f"/api/classrooms/{w.cid}/participation", headers=ORIGIN)
        assert res.status_code in (404, 405), (method, res.status_code)
    before = participation(w)["students"]
    res = w.prof.put(
        f"/api/classrooms/{w.cid}/participation/settings",
        json={"score": 100, "student_no": "20240003", "absence_exemption_limit": "x"},
        headers=ORIGIN,
    )
    assert res.status_code == 422
    assert participation(w)["students"] == before


@pytest.mark.constitution
def test_exemption_and_designation_changes_pile_up_in_events_and_cannot_be_rewritten(world):
    w = seed(world)
    set_limit(w, 5)
    set_limit(w, 5)  # 같은 값은 쌓지 않는다
    set_limit(w, 1)
    ready = w.prof.post(
        f"/api/classrooms/{w.cid}/sessions/{w.live}/quizzes", json={"kind": "short", "prompt": "새 퀴즈"}, headers=ORIGIN
    ).json()["quiz"]
    designate(w.prof, w.cid, w.live, ready["id"], True)
    designate(w.prof, w.cid, w.live, ready["id"], False)
    with world.db() as db:
        rows = db.execute(
            "SELECT id, type, payload FROM events WHERE type IN ('absence_exemption_changed', 'quiz_daily_changed') ORDER BY id"
        ).fetchall()
    changes = [(r["type"], json.loads(r["payload"])) for r in rows]
    assert [c for c in changes if c[0] == "absence_exemption_changed"] == [
        ("absence_exemption_changed", {"from": 2, "to": 5}),
        ("absence_exemption_changed", {"from": 5, "to": 1}),
    ]
    daily = [p for t, p in changes if t == "quiz_daily_changed"]
    assert {"session_id": w.live, "quiz_id": ready["id"], "from": False, "to": True} in daily
    assert {"session_id": w.live, "quiz_id": ready["id"], "from": True, "to": False} in daily
    assert sum(1 for p in daily if p["quiz_id"] in {q["id"] for q in w.quizzes}) == 2

    with world.db() as db:
        victim = rows[0]["id"]
        for sql in (
            "UPDATE events SET payload = '{}' WHERE id = ?",
            "DELETE FROM events WHERE id = ?",
            (
                "INSERT OR REPLACE INTO events(id, classroom_id, type, actor_kind, payload, created_at) "
                "VALUES (?, 1, 'x', 'professor', '{}', '2026-01-01T00:00:00+00:00')"
            ),
        ):
            with pytest.raises(sqlite3.DatabaseError):
                db.execute(sql, (victim,))
