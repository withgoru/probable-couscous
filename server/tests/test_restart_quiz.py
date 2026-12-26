"""005 T012(C13): 수업 중에 서버 프로세스가 갑자기 죽어도(SIGKILL) 퀴즈가 그대로 남는다.

004 `test_restart_chat.py`와 같이 실제 uvicorn 프로세스를 띄워 퀴즈를 열고 답한 뒤 강제로 죽이고, 같은 DB로 새
프로세스를 띄워 확인한다. 두 번 죽인다.

1. 퀴즈가 열린 채로: 퀴즈 목록·상태, 응답과 바꾼 기록, 보이는 퀴즈, 학생 `live`의 `mine`이 같다. 새 프로세스에서도
   답을 받는다(열린 채로 `live`에 나온다, plan C13).
2. 결과를 보인 채로: 보이는 퀴즈와 결과 보임, 학생·프로젝터의 결과가 같다.
"""

import sqlite3

import pytest
from test_restart_attendance import enter
from test_restart_class import login
from test_restart_process import Process, free_port, servers  # noqa: F401  (servers는 fixture)


def live(client, cid, sid, role=None):
    query = f"?role={role}" if role else ""
    res = client.get(f"/api/class/{cid}/sessions/{sid}/live{query}")
    assert res.status_code == 200, res.text
    return res.json()["quiz"]


def answer(client, cid, sid, qid, key, **value):
    res = client.post(f"/api/class/{cid}/sessions/{sid}/quizzes/{qid}/answers", json={"client_key": key, **value})
    assert res.status_code == 201, res.text


def run(prof, cid, sid, qid, what):
    res = prof.post(f"/api/classrooms/{cid}/sessions/{sid}/quizzes/{qid}/{what}")
    assert res.status_code == 200, res.text
    return res.json()


def answers(db):
    with sqlite3.connect(db) as conn:
        return conn.execute("SELECT quiz_id, membership_id, choice_id, text, client_key FROM quiz_answers ORDER BY id").fetchall()


def restart(servers, port, db, *clients):  # noqa: F811
    servers[-1].kill()  # 답을 받은 뒤 바로 죽인다. 종료 처리는 없다
    b = Process(port, db)
    servers.append(b)
    return [b.client(cookies=c.cookies) for c in clients]


@pytest.mark.constitution
def test_c13_quizzes_survive_a_killed_process(servers, tmp_path):  # noqa: F811
    db, port = tmp_path / "app.db", free_port()
    a = Process(port, db)
    servers.append(a)

    prof = login(a)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    for no, name, email in (("1", "김철수", "s1@x.kr"), ("2", "이영희", "s2@x.kr")):
        r = prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": no, "name": name, "email": email})
        assert r.status_code == 201, r.text
    s1, s2 = (enter(a, token, email) for email in ("s1@x.kr", "s2@x.kr"))
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    base = f"/api/classrooms/{cid}/sessions/{sid}/quizzes"
    short = prof.post(base, json={"kind": "short", "prompt": "수도는?"}).json()["quiz"]
    choice = prof.post(base, json={"kind": "choice", "prompt": "2 + 2는?", "choices": ["3", "4", "5"], "correct": 1})
    choice = choice.json()["quiz"]
    a3, a4, a5 = (c["id"] for c in choice["choices"])
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code == 200

    # 단답은 답을 받고 마감, 객관식은 열린 채로 답과 바꾼 답을 남긴다
    run(prof, cid, sid, short["id"], "open")
    answer(s1, cid, sid, short["id"], "t1", text="서울")
    run(prof, cid, sid, short["id"], "close")
    run(prof, cid, sid, choice["id"], "open")
    answer(s1, cid, sid, choice["id"], "c1", choice_id=a3)
    answer(s1, cid, sid, choice["id"], "c2", choice_id=a4)  # 답 바꾸기
    answer(s2, cid, sid, choice["id"], "c3", choice_id=a5)
    before = (live(prof, cid, sid), live(s1, cid, sid), live(s2, cid, sid), live(prof, cid, sid, "projector"))
    version = prof.get(f"/api/class/{cid}/sessions/{sid}/live").json()["session"]["version"]
    kept = answers(db)
    assert before[1]["shown"]["mine"]["choice_id"] == a4

    prof, s1, s2 = restart(servers, port, db, prof, s1, s2)
    after = (live(prof, cid, sid), live(s1, cid, sid), live(s2, cid, sid), live(prof, cid, sid, "projector"))
    assert after == before
    assert prof.get(f"/api/class/{cid}/sessions/{sid}/live").json()["session"]["version"] == version
    assert answers(db) == kept
    answer(s2, cid, sid, choice["id"], "c4", choice_id=a4)  # 열린 채로 남아 새 프로세스도 답을 받는다
    assert live(s2, cid, sid)["shown"]["mine"]["choice_id"] == a4

    # 결과를 보인 채로 죽인다
    run(prof, cid, sid, choice["id"], "close")
    shown = run(prof, cid, sid, choice["id"], "show")
    before = (live(prof, cid, sid), live(s1, cid, sid), live(s2, cid, sid), live(prof, cid, sid, "projector"))
    assert before[1]["shown"]["result"] == shown["shown"]["result"]

    prof, s1, s2 = restart(servers, port, db, prof, s1, s2)
    after = (live(prof, cid, sid), live(s1, cid, sid), live(s2, cid, sid), live(prof, cid, sid, "projector"))
    assert after == before
    assert after[0]["shown"] == {"id": choice["id"], "result_shown": True}
    assert after[1]["shown"]["result"] == after[3]["shown"]["result"]


@pytest.mark.constitution
def test_c13_the_daily_quiz_designation_survives_a_killed_process(servers, tmp_path):  # noqa: F811
    """008 T005: 오늘의 퀴즈 지정은 먼저 저장소에 기록되어 서버가 죽어도 그대로고, 연 뒤에도 고정이다."""
    db, port = tmp_path / "app.db", free_port()
    a = Process(port, db)
    servers.append(a)

    prof = login(a)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    base = f"/api/classrooms/{cid}/sessions/{sid}/quizzes"
    first = prof.post(base, json={"kind": "short", "prompt": "수도는?"}).json()["quiz"]
    second = prof.post(base, json={"kind": "short", "prompt": "나라는?"}).json()["quiz"]
    res = prof.put(f"{base}/{first['id']}/daily", json={"daily": True})
    assert res.status_code == 200, res.text

    (prof,) = restart(servers, port, db, prof)
    assert [(q["id"], q["daily"]) for q in prof.get(base).json()["quizzes"]] == [(first["id"], True), (second["id"], False)]
    assert prof.put(f"{base}/{second['id']}/daily", json={"daily": True}).status_code == 409  # 하나뿐이라는 규칙도 그대로

    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code == 200
    run(prof, cid, sid, first["id"], "open")
    (prof,) = restart(servers, port, db, prof)
    operator = live(prof, cid, sid)["quizzes"]
    assert [(q["id"], q["state"], q["daily"]) for q in operator] == [(first["id"], "open", True), (second["id"], "ready", False)]
    res = prof.put(f"{base}/{first['id']}/daily", json={"daily": False})
    assert res.status_code == 409  # 연 퀴즈의 지정은 다시 시작해도 바뀌지 않는다
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT id FROM quizzes WHERE is_daily = 1").fetchall() == [(first["id"],)]
