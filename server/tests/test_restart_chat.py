"""004 T012(C13): 수업 중에 서버 프로세스가 갑자기 죽어도(SIGKILL) 채팅이 그대로 남는다.

001 `test_restart_process.py`, 002 `test_restart_class.py`, 003 `test_restart_attendance.py`와 같이 실제 uvicorn
프로세스를 띄워 채팅을 주고받은 뒤 강제로 죽이고, 같은 DB로 새 프로세스를 띄워 확인한다.

- 글(내용·닉네임·시각까지), 숨김·복원 기록, 읽기 전용, 프로젝터 표시, 강좌의 시작 모드, 조회 기록이 남는다.
  회차 `version`도 같다.
- 죽기 직전에 보낸 학생 글(공개 대기)은 새 프로세스가 공개 시각에 모두에게 낸다(T006 노트: 시작할 때 다시 맡는다).
  대기 중에 숨긴 글은 다시 맡아도 나가지 않는다.
"""

import json
import sqlite3
import time
from datetime import UTC, datetime

import pytest
from test_chat_post import READ_ONLY
from test_restart_attendance import enter
from test_restart_class import login, socket
from test_restart_process import Process, free_port, servers  # noqa: F401  (servers는 fixture)


def chat_url(cid, sid):
    return f"/api/class/{cid}/sessions/{sid}/chat"


def say(client, cid, sid, body, key):
    res = client.post(chat_url(cid, sid), json={"body": body, "client_key": key})
    assert res.status_code == 201, res.text
    return res.json()["message"]


def live(client, cid, sid, role=None):
    query = f"?role={role}" if role else ""
    res = client.get(f"/api/class/{cid}/sessions/{sid}/live{query}")
    assert res.status_code == 200, res.text
    return res.json()


def seconds_left(message):
    return (datetime.fromisoformat(message["pending_until"]) - datetime.now(UTC)).total_seconds()


def wait_until_public(message):
    if (left := seconds_left(message)) > 0:
        time.sleep(left + 0.2)


@pytest.mark.constitution
def test_c13_chat_survives_a_killed_process(servers, tmp_path):  # noqa: F811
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
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code == 200

    kept = say(s1, cid, sid, "남아야 할 질문", "k1")
    hidden = say(s2, cid, sid, "숨길 글", "k2")
    teacher = say(prof, cid, sid, "교수 공지", "p1")
    wait_until_public(hidden)
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{hidden['id']}/hide").status_code == 200
    for action in ("hide", "restore"):  # 숨겼다가 복원한 글
        assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{kept['id']}/{action}").status_code == 200
    settings = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json={"on_projector": True})
    assert settings.status_code == 200, settings.text
    looked = prof.post(f"/api/classrooms/{cid}/identity-lookups", json={"message_id": kept["id"], "reason": "threat"})
    assert looked.status_code == 201, looked.text
    assert prof.put(f"/api/classrooms/{cid}/chat-start-mode", json={"mode": "read_only"}).status_code == 200
    waiting = say(s1, cid, sid, "죽기 직전에 보낸 글", "k3")  # 공개 대기 중에 죽인다
    held = say(s2, cid, sid, "대기 중에 숨긴 글", "k4")
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{held['id']}/hide").status_code == 200
    settings = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json={"mode": "read_only"})
    version = settings.json()["version"]
    before_prof = live(prof, cid, sid)["chat"]["messages"]  # 교수 보기: 모든 글의 내용·닉네임·시각·숨김

    a.kill()  # 답을 받은 뒤 바로 죽인다. 종료 처리는 없다
    b = Process(port, db)
    servers.append(b)
    prof, s1, s2 = (b.client(cookies=c.cookies) for c in (prof, s1, s2))

    # 공개 대기 글: 새 프로세스의 공개 작업(시작할 때 DB에서 다시 맡는다)이 공개 시각에 낸다
    with socket(b, s2, cid) as ws:
        assert seconds_left(waiting) > 0, "새 프로세스가 공개 시각 전에 떠야 공개 작업이 다시 맡았는지 볼 수 있습니다"
        while True:
            event = json.loads(ws.recv(timeout=10))
            if event["type"] == "chat.message" and event["message"]["id"] == waiting["id"]:
                waiting_left = seconds_left(waiting)  # 도착 즉시 잰다(아래 held 대기가 섞이지 않게)
                break
        while seconds_left(held) > -0.7:  # 숨긴 대기 글의 공개 시각이 지나도 나가지 않는다
            try:
                event = json.loads(ws.recv(timeout=0.3))
            except TimeoutError:
                continue
            assert not (event["type"] == "chat.message" and event["message"]["id"] == held["id"])
    assert -1 <= waiting_left <= 0.1  # 공개 시각이 지나고 1초 안에 나왔다(plan 위험 3)

    chat = live(prof, cid, sid)["chat"]
    assert (chat["mode"], chat["on_projector"]) == ("read_only", True)
    assert chat["messages"] == before_prof
    assert live(prof, cid, sid)["session"]["version"] == version
    other = [m["id"] for m in live(s1, cid, sid)["chat"]["messages"]]
    assert other == [kept["id"], teacher["id"], waiting["id"]]  # 남이 쓴 숨긴 글은 없다
    assert {"id": hidden["id"], "seq": hidden["seq"], "hidden": True, "mine": True} in live(s2, cid, sid)["chat"]["messages"]
    projector = [m["id"] for m in live(prof, cid, sid, "projector")["chat"]["messages"]]
    assert projector == [kept["id"], teacher["id"], waiting["id"]]
    res = s1.post(chat_url(cid, sid), json={"body": "읽기 전용인데", "client_key": "k4"})
    assert (res.status_code, res.json()["detail"]) == (409, READ_ONLY)
    assert {"id": held["id"], "seq": held["seq"], "hidden": True, "mine": True} in live(s2, cid, sid)["chat"]["messages"]
    mine = next(c for c in prof.get("/api/classrooms").json()["classrooms"] if c["id"] == cid)
    assert mine["chat_start_mode"] == "read_only"
    with sqlite3.connect(db) as conn:
        actions = conn.execute("SELECT message_id, action FROM chat_moderation ORDER BY id").fetchall()
    assert actions == [(hidden["id"], "hide"), (kept["id"], "hide"), (kept["id"], "restore"), (held["id"], "hide")]
    history = prof.get(f"/api/classrooms/{cid}/identity-lookups").json()["lookups"]
    assert [(h["message_id"], h["reason"]) for h in history] == [(kept["id"], "threat")]


@pytest.mark.constitution
def test_c13_approval_mode_and_held_messages_survive_a_killed_process(servers, tmp_path):  # noqa: F811
    """007 T009(C6, C13): 승인제 모드, 승인 대기(`hold`), 승인한 순서가 프로세스가 죽어도 그대로이고, 대기 글은 자동 공개되지 않는다."""
    db, port = tmp_path / "app.db", free_port()
    a = Process(port, db)
    servers.append(a)

    prof = login(a)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    for no, name, email in (("1", "김철수", "s1@x.kr"), ("2", "이영희", "s2@x.kr")):
        assert prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": no, "name": name, "email": email}).status_code == 201
    s1, s2 = (enter(a, token, email) for email in ("s1@x.kr", "s2@x.kr"))
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code == 200

    switching = say(s1, cid, sid, "전환 순간 공개 대기였던 글", "k1")  # 자유 모드의 5초 대기 중에 승인제로 바꾼다
    settings = prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json={"mode": "approval"})
    assert settings.status_code == 200 and settings.json()["mode"] == "approval", settings.text
    version = settings.json()["version"]
    approved_late = say(s2, cid, sid, "먼저 보냈지만 나중에 승인", "k2")
    time.sleep(3.1)  # 3초 전송 간격
    approved_first = say(s1, cid, sid, "나중에 보냈지만 먼저 승인", "k3")
    waiting = say(s2, cid, sid, "계속 대기", "k4")
    for message in (approved_first, approved_late):
        res = prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{message['id']}/approve")
        assert res.status_code == 200, res.text
    before_prof = live(prof, cid, sid)["chat"]["messages"]

    a.kill()
    b = Process(port, db)
    servers.append(b)
    prof, s1, s2 = (b.client(cookies=c.cookies) for c in (prof, s1, s2))

    time.sleep(6)  # 전환 전의 공개 시각이 한참 지났다: 자동 공개되면 안 된다
    chat = live(prof, cid, sid)["chat"]
    assert chat["mode"] == "approval"
    assert "read_only" not in chat
    assert live(prof, cid, sid)["session"]["version"] == version
    assert chat["messages"] == before_prof
    public = [m["id"] for m in live(prof, cid, sid, "projector")["chat"]["messages"]]
    assert public == [approved_first["id"], approved_late["id"]]  # 승인한 순서, 대기 글은 없다
    assert [m["id"] for m in live(s1, cid, sid)["chat"]["messages"]] == [switching["id"], approved_first["id"], approved_late["id"]]
    assert {m["id"]: m.get("review") for m in live(s2, cid, sid)["chat"]["messages"]}[waiting["id"]] == "pending"
    with sqlite3.connect(db) as conn:
        kinds = conn.execute("SELECT message_id, kind FROM chat_listing WHERE message_id IN (?, ?, ?) ORDER BY id",
                             (switching["id"], waiting["id"], approved_first["id"])).fetchall()
    assert (switching["id"], "hold") in kinds and (waiting["id"], "hold") in kinds and (approved_first["id"], "approve") in kinds
    res = prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{waiting['id']}/approve")  # 새 프로세스에서도 승인할 수 있다
    assert res.status_code == 200 and res.json()["message"]["review"] == "approved"
    assert [m["id"] for m in live(prof, cid, sid, "projector")["chat"]["messages"]][-1] == waiting["id"]
