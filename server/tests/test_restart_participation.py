"""008 T018(C13): 서버 프로세스가 갑자기 죽어도(SIGKILL) 참여 점수가 같은 값으로 다시 계산된다.

`test_restart_quiz.py`와 같이 실제 uvicorn 프로세스를 띄워 면제 횟수·오늘의 퀴즈 지정·출석·응답을 쓴 뒤 강제로 죽이고, 같은 DB로 새
프로세스를 띄워 `GET participation`과 CSV를 비교한다. 두 번 죽인다. 점수는 저장하지 않으므로 같은 기록에서 같은 값이 나와야 한다.
"""

import sqlite3

import pytest
from test_restart_attendance import enter
from test_restart_class import login
from test_restart_process import Process, free_port, servers  # noqa: F401  (servers는 fixture)
from test_restart_quiz import answer, restart, run


def snapshot(prof, cid):
    body = prof.get(f"/api/classrooms/{cid}/participation").json()
    sheet = prof.get(f"/api/classrooms/{cid}/participation.csv").content
    body.pop("server_now")  # 시계만 다르다
    return body, sheet


def present(prof, cid, sid, entry):
    res = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/attendance/{entry}", json={"status": "present"})
    assert res.status_code == 200, res.text


@pytest.mark.constitution
def test_c13_the_participation_score_is_recomputed_the_same_after_a_killed_process(servers, tmp_path):  # noqa: F811
    db, port = tmp_path / "app.db", free_port()
    a = Process(port, db)
    servers.append(a)

    prof = login(a)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    for no, name, email in (("1", "김철수", "s1@x.kr"), ("2", "이영희", "s2@x.kr")):
        assert prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": no, "name": name, "email": email}).status_code == 201
    s1, _s2 = (enter(a, token, email) for email in ("s1@x.kr", "s2@x.kr"))
    entries = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.put(f"/api/classrooms/{cid}/participation/settings", json={"absence_exemption_limit": 1}).status_code == 200

    first, second, third = (
        prof.post(f"/api/classrooms/{cid}/sessions", json={"title": f"{n}회차"}).json()["id"] for n in (1, 2, 3)
    )
    quiz = prof.post(
        f"/api/classrooms/{cid}/sessions/{first}/quizzes", json={"kind": "short", "prompt": "수도는?"}
    ).json()["quiz"]
    assert prof.put(f"/api/classrooms/{cid}/sessions/{first}/quizzes/{quiz['id']}/daily", json={"daily": True}).status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/sessions/{first}/start").status_code == 200
    present(prof, cid, first, entries["s1@x.kr"])
    run(prof, cid, first, quiz["id"], "open")
    answer(s1, cid, first, quiz["id"], "t1", text="서울")
    run(prof, cid, first, quiz["id"], "close")
    assert prof.post(f"/api/classrooms/{cid}/sessions/{first}/end").status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/sessions/{second}/start").status_code == 200
    present(prof, cid, second, entries["s2@x.kr"])
    assert prof.post(f"/api/classrooms/{cid}/sessions/{second}/end").status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/sessions/{third}/start").status_code == 200  # 수업 중인 채로 죽는다

    before_body, before_csv = snapshot(prof, cid)
    assert before_body["started"] == 3 and before_body["live"] is True and before_body["daily_opened"] == 1
    assert before_body["exemption_limit"] == 1
    students = {s["student_no"]: s for s in before_body["students"]}
    assert (students["1"]["attended"], students["1"]["daily_answered"], students["1"]["score"]) == (1, 1, "66.7")  # 결석 2, 면제 1
    assert (students["2"]["attended"], students["2"]["daily_answered"], students["2"]["score"]) == (1, 0, "66.7")

    for _ in range(2):  # 두 번 죽인다
        (prof,) = restart(servers, port, db, prof)
        after_body, after_csv = snapshot(prof, cid)
        assert after_body == before_body
        assert after_csv == before_csv
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (cid,)).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM quizzes WHERE is_daily = 1").fetchone()[0] == 1
