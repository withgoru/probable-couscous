"""007 T022 필수 회귀(C13): 승인제 모드, 승인 대기(hold) 글, 금칙어, 조교 지정·로그인 유지는 서버 프로세스가 갑자기 죽어도(SIGKILL) 그대로다.

`test_restart_chat.py`와 같이 실제 uvicorn 프로세스를 띄워 조교 입장(메일 코드)·승인제·금칙어·조교 글을 거친 뒤 강제로 죽이고,
같은 DB로 새 프로세스를 띄워 확인한다. 조교의 로그인 쿠키는 새 프로세스에서도 그대로 쓰이고, 교수님께 알린 코드는 같은 값으로 보인다.
"""

import json
import re
import sqlite3
import time

import pytest
from test_restart_attendance import enter
from test_restart_class import login
from test_restart_process import Process, free_port, servers  # noqa: F401  (servers는 fixture)
from websockets.sync.client import connect as ws_connect

ASSISTANT_HEADER = {"X-Actor": "assistant"}


def last_code(client) -> str:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        text = client.get("/api/test/last-mail").json()["text"]
        if text:
            return re.search(r"\b(\d{6})\b", text).group(1)
        time.sleep(0.1)
    raise AssertionError("조교 코드 메일이 10초 안에 오지 않았습니다")


def assistant_enters(server, link, email, *, notify=False):
    """실제 입장 경로. notify면 코드를 입력하지 않고 교수님께 알리기까지만 한다."""
    client = server.client()
    assert client.get(f"/api/assistant/{link}").status_code == 200
    previous = client.get("/api/test/last-mail").json()["text"]
    assert client.post(f"/api/assistant/{link}/email", json={"email": email}).status_code == 200
    deadline = time.monotonic() + 10
    while client.get("/api/test/last-mail").json()["text"] == previous and time.monotonic() < deadline:
        time.sleep(0.1)
    code = last_code(client)
    if notify:
        assert client.post(f"/api/assistant/{link}/notify-professor", json={"email": email}).status_code == 200
        return client, code
    assert client.post(f"/api/assistant/{link}/code", json={"email": email, "code": code}).status_code == 200
    client.headers.update(ASSISTANT_HEADER)
    return client, code


@pytest.mark.constitution
def test_c13_assistants_words_and_approval_survive_a_killed_process(servers, tmp_path):  # noqa: F811
    db, port = tmp_path / "app.db", free_port()
    a = Process(port, db)
    servers.append(a)

    prof = login(a)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    student_link = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    assert prof.post(f"/api/classrooms/{cid}/roster", json={"student_no": "1", "name": "김철수", "email": "s1@x.kr"}).status_code == 201
    s1 = enter(a, student_link, "s1@x.kr")
    for name, email in (("일조교", "ta1@x.kr"), ("이조교", "ta2@x.kr")):
        assert prof.post(f"/api/classrooms/{cid}/assistants", json={"name": name, "email": email}).status_code == 201
    link = prof.post(f"/api/classrooms/{cid}/assistants/invite/regenerate").json()["token"]
    ta, _ = assistant_enters(a, link, "ta1@x.kr")
    _waiting, waiting_code = assistant_enters(a, link, "ta2@x.kr", notify=True)  # 메일이 늦어 교수님께 알린 조교
    assert prof.post(f"/api/classrooms/{cid}/chat-words", json={"word": "금칙어"}).status_code == 201
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    assert prof.post(f"/api/classrooms/{cid}/sessions/{sid}/start").status_code == 200
    base = f"/api/classrooms/{cid}/sessions/{sid}"
    chat = f"/api/class/{cid}/sessions/{sid}/chat"

    assert ta.put(base + "/chat-settings", json={"mode": "approval"}).json()["mode"] == "approval"  # 조교가 승인제로 바꿨다
    held = s1.post(chat, json={"body": "승인 대기 글", "client_key": "h1"}).json()["message"]
    announce = ta.post(chat, json={"body": "조교 안내", "client_key": "t1"}).json()["message"]
    refused = s1.post(chat, json={"body": "금칙어 포함", "client_key": "h2"})
    assert refused.status_code in (422, 429), refused.text  # 금칙어는 걸린다(3초 제한이 먼저 올 수 있어 간격을 둔다)
    time.sleep(3.2)
    refused = s1.post(chat, json={"body": "금칙어 포함", "client_key": "h3"})
    assert refused.status_code == 422
    version = ta.get(f"/api/class/{cid}/sessions/{sid}/live").json()["session"]["version"]
    before = ta.get(f"/api/class/{cid}/sessions/{sid}/live").json()["chat"]["messages"]
    codes_before = prof.get(f"/api/classrooms/{cid}/assistants/pending-codes").json()["items"]
    assert [c["code"] for c in codes_before] == [waiting_code]

    a.kill()
    b = Process(port, db)
    servers.append(b)
    prof, s1, ta = (b.client(cookies=c.cookies) for c in (prof, s1, ta))
    ta.headers.update(ASSISTANT_HEADER)

    live = ta.get(f"/api/class/{cid}/sessions/{sid}/live")  # 조교 로그인 유지: 같은 쿠키로 새 프로세스에서도 들어간다
    assert live.status_code == 200, live.text
    body = live.json()
    assert (body["chat"]["mode"], body["session"]["version"]) == ("approval", version)
    assert body["chat"]["messages"] == before
    review = {m["id"]: m.get("review") for m in body["chat"]["messages"]}
    assert review[held["id"]] == "pending" and announce["id"] in review  # 승인 대기 글은 그대로 대기, 조교 글은 그대로
    assert [m["id"] for m in prof.get(f"/api/class/{cid}/sessions/{sid}/live", params={"role": "projector"}).json()["chat"]["messages"]] == [announce["id"]]
    assert s1.post(chat, json={"body": "금칙어 포함", "client_key": "h4"}).status_code == 422  # 금칙어가 그대로다
    me = ta.get(f"/api/assistant/{link}/me")
    assert me.json() == {"state": "entered", "classroom_id": cid}
    listed = prof.get(f"/api/classrooms/{cid}/assistants").json()["items"]
    assert [(i["name"], i["signed_in"]) for i in listed] == [("일조교", True), ("이조교", False)]
    codes_after = prof.get(f"/api/classrooms/{cid}/assistants/pending-codes").json()["items"]  # 알린 코드가 같은 값으로 보인다
    assert [c["code"] for c in codes_after] == [waiting_code]
    approved = ta.post(f"{base}/chat/{held['id']}/approve")  # 새 프로세스에서 조교가 승인할 수 있다
    assert approved.status_code == 200 and approved.json()["message"]["review"] == "approved"
    cookie = "; ".join(f"{name}={value}" for name, value in ta.cookies.items())
    with ws_connect(
        f"ws://127.0.0.1:{b.port}/ws/class/{cid}?as=assistant", additional_headers={"Origin": b.base, "Cookie": cookie}, open_timeout=10
    ) as ws:
        assert json.loads(ws.recv(timeout=10)) == {"type": "ready", "role": "assistant"}
    with sqlite3.connect(db) as conn:
        assert conn.execute("SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL").fetchone()[0] == 1
        kinds = conn.execute("SELECT kind, actor_kind FROM chat_listing WHERE message_id = ? ORDER BY id", (held["id"],)).fetchall()
        assert kinds == [("hold", "student"), ("approve", "assistant")]
        assert conn.execute("SELECT COUNT(*) FROM chat_filter_words WHERE removed_at IS NULL").fetchone()[0] == 1
        mode_events = conn.execute("SELECT actor_kind FROM events WHERE type = 'chat_mode_changed'").fetchall()
        assert mode_events == [("assistant",)]
