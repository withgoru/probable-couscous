"""008 T012: 결석 자동 면제 횟수 설정과 강좌 항목 노출 시험 (AC24~AC26, AC31, plan 위험 12)."""

import json

import pytest
from assistant_world import assistant_client, seed_assistant
from attendance_world import act, entered_student, make_classroom, make_session
from conftest import ORIGIN

BAD_LIMIT = "0 이상 100 이하의 정수로 입력해 주세요."


def _put(client, cid, payload):
    return client.put(f"/api/classrooms/{cid}/participation/settings", json=payload, headers=ORIGIN)


def _events(world, cid):
    with world.db() as db:
        rows = db.execute(
            "SELECT actor_kind, actor_ref, payload FROM events "
            "WHERE classroom_id = ? AND type = 'absence_exemption_changed' ORDER BY id",
            (cid,),
        ).fetchall()
    return [(r["actor_kind"], r["actor_ref"], json.loads(r["payload"])) for r in rows]


def test_default_is_two_and_accepts_zero_and_hundred(world):
    prof, cid = make_classroom(world, name="웹")
    assert prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"] == 2

    res0 = _put(prof, cid, {"absence_exemption_limit": 0})
    assert (res0.status_code, res0.json()) == (200, {"absence_exemption_limit": 0})
    res100 = _put(prof, cid, {"absence_exemption_limit": 100})
    assert (res100.status_code, res100.json()) == (200, {"absence_exemption_limit": 100})
    assert prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"] == 100

    # 같은 값 다시 저장 -> 기록 없음
    again = _put(prof, cid, {"absence_exemption_limit": 100})
    assert (again.status_code, again.json()) == (200, {"absence_exemption_limit": 100})
    ev = _events(world, cid)
    assert [(p["from"], p["to"]) for _, _, p in ev] == [(2, 0), (0, 100)]
    assert all(kind == "professor" and isinstance(ref, int) for kind, ref, _ in ev)


@pytest.mark.parametrize(
    "payload",
    [
        {"absence_exemption_limit": -1},
        {"absence_exemption_limit": 101},
        {"absence_exemption_limit": 2.5},
        {"absence_exemption_limit": True},
        {"absence_exemption_limit": False},
        {"absence_exemption_limit": "3"},
        {"absence_exemption_limit": None},
        {"absence_exemption_limit": ""},
        {},
    ],
)
def test_invalid_values_return_422_without_changing_db(world, payload):
    prof, cid = make_classroom(world, name="웹")
    res = _put(prof, cid, payload)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_LIMIT)
    assert prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"] == 2
    assert _events(world, cid) == []


def test_changing_limit_recalculates_past_sessions_and_works_when_archived(world):
    prof, cid = make_classroom(world, name="알고리즘")
    entered_student(world, prof, cid, "s1@x.kr", no="1", name="김일")
    for i in range(4):
        sid = make_session(prof, cid, f"{i + 1}회차")
        assert act(prof, cid, sid, "start").status_code == 200
        assert act(prof, cid, sid, "end").status_code == 200

    # E=2, S=4, 결석 4 -> 유효 결석 2 -> 50점
    assert prof.get(f"/api/classrooms/{cid}/participation").json()["students"][0]["score"] == "50"
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200

    # 보관된 강좌에서도 변경 가능: E=3 -> 유효 결석 1 -> 75점
    assert _put(prof, cid, {"absence_exemption_limit": 3}).status_code == 200
    assert prof.get(f"/api/classrooms/{cid}/participation").json()["students"][0]["score"] == "75"
    assert prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"] == 3


def test_classroom_item_exemption_limit_is_owner_only(world):
    """plan 위험 12: GET /api/classrooms/{id}의 absence_exemption_limit는 소유 교수만 읽는다."""
    prof, cid = make_classroom(world, owner="kim", name="웹")
    student = entered_student(world, prof, cid, "s@x.kr", no="1", name="김일")
    _aid, token = seed_assistant(world, cid)
    assistant = assistant_client(world, cid, token)
    other_prof = world.client("lee")

    assert prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"] == 2
    assert world.client().get(f"/api/classrooms/{cid}").status_code == 401
    assert student.get(f"/api/classrooms/{cid}").status_code == 401
    for client in (assistant, other_prof):
        res = client.get(f"/api/classrooms/{cid}")
        assert res.status_code == 403
        assert "absence_exemption_limit" not in res.text


def test_concurrent_saves_keep_last_written_value(world):
    import threading

    prof, cid = make_classroom(world, name="동시")
    results = []
    barrier = threading.Barrier(2)

    def send(val):
        c = world.client("kim")
        barrier.wait()
        r = _put(c, cid, {"absence_exemption_limit": val})
        results.append((val, r.status_code, r.json()))

    t1 = threading.Thread(target=send, args=(4,))
    t2 = threading.Thread(target=send, args=(7,))
    t1.start()
    t2.start()
    t1.join()
    t2.join()

    assert all(code == 200 for _, code, _ in results)
    final = prof.get(f"/api/classrooms/{cid}").json()["absence_exemption_limit"]
    ev = _events(world, cid)
    assert final in (4, 7)
    assert ev[-1][2]["to"] == final
    assert ev[0][2]["from"] == 2
