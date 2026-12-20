"""이슈 #11: 반쯤 끊긴(half-open) 연결. FIN/RST 없이 패킷만 사라지는 상태를 TCP 프록시로 만든다.

실제 uvicorn 프로세스에 학생 WebSocket만 프록시를 거쳐 붙인다. `blackhole()`은 그때 열려 있는 연결의 바이트를 양쪽 다
버리고 한쪽이 닫혀도 다른 쪽에 알리지 않는다. 새 연결은 정상으로 지난다(와이파이가 돌아온 뒤의 재접속).

확인하는 것
- 서버는 WebSocket 핑으로 끊긴 학생을 알아채고 현황에서 뺀다. 운영은 uvicorn 기본값(20초·20초)이고 시험만 줄인다.
- 학생 쪽 소켓에는 닫힘이 닿지 않고 서버의 주기 `heartbeat`(T053)만 끊긴다. 화면은 이 침묵으로 알아챈다(T054).
- 다시 붙어 `live`를 받으면 끊긴 동안의 위치·자료·채팅이 빠짐없이 있다(C12, C13).

한계: 프록시의 커널은 계속 ACK하므로 TCP 재전송 시간 초과는 일어나지 않는다. 프로토콜·앱 수준의 감지만 본다.
"""

import json
import socket as tcp
import threading
import time

import pytest
import test_restart_process
import uvicorn
from test_restart_class import FIXTURE, enter, goto, login, socket, until
from test_restart_process import Process, free_port, servers  # noqa: F401  (servers는 fixture)
from websockets.sync.client import connect as ws_connect

PING = 0.5  # 시험에서만 쓰는 핑 간격과 응답 제한(초)
BEAT = 0.2  # 시험에서만 쓰는 heartbeat 간격(초)


class BlackholeProxy:
    def __init__(self, upstream_port: int):
        self.upstream_port = upstream_port
        self.listener = tcp.create_server(("127.0.0.1", 0))
        self.port = self.listener.getsockname()[1]
        self.links: list[tuple[threading.Event, tcp.socket, tcp.socket]] = []
        threading.Thread(target=self._accept, daemon=True).start()

    def _accept(self):
        while True:
            try:
                down, _ = self.listener.accept()
            except OSError:
                return  # 닫혔다
            up = tcp.create_connection(("127.0.0.1", self.upstream_port))
            dead = threading.Event()
            self.links.append((dead, down, up))
            for source, target in ((down, up), (up, down)):
                threading.Thread(target=self._pump, args=(source, target, dead), daemon=True).start()

    def _pump(self, source, target, dead):
        try:
            while data := source.recv(65536):
                if not dead.is_set():
                    target.sendall(data)
        except OSError:
            pass
        if not dead.is_set():  # 끊긴 연결의 EOF는 전하지 않는다. 전하면 깨끗한 종료가 된다
            try:
                target.shutdown(tcp.SHUT_WR)
            except OSError:
                pass

    def blackhole(self):
        for dead, _, _ in self.links:
            dead.set()

    def close(self):
        self.listener.close()
        for _, down, up in self.links:
            for sock in (down, up):
                try:
                    sock.shutdown(tcp.SHUT_RDWR)
                except OSError:
                    pass
                sock.close()


@pytest.fixture
def short_ping(monkeypatch):
    """서버 스크립트에만 짧은 핑과 heartbeat 간격을 넣는다. 앱 코드와 운영 기본값은 그대로다."""
    before = 'log_level="warning")'
    assert before in test_restart_process.SCRIPT
    patched = test_restart_process.SCRIPT.replace(
        before, f'log_level="warning", ws_ping_interval={PING}, ws_ping_timeout={PING})'
    )
    assert "\nuvicorn.run(app," in patched
    patched = patched.replace("\nuvicorn.run(app,", f"\napp.state.heartbeat_seconds = {BEAT}\nuvicorn.run(app,")
    monkeypatch.setattr(test_restart_process, "SCRIPT", patched)


def test_production_relies_on_uvicorn_default_ping():
    config = uvicorn.Config(app=None)
    assert (config.ws_ping_interval, config.ws_ping_timeout) == (20.0, 20.0)


def presence_until(ws, follow: int, seconds: float) -> None:
    deadline = time.monotonic() + seconds
    while True:
        message = json.loads(ws.recv(timeout=max(deadline - time.monotonic(), 0)))  # 지나면 TimeoutError
        if message["type"] == "presence" and message["follow"] == follow:
            return


def student_socket(proxy, server, client, cid):
    cookie = "; ".join(f"{name}={value}" for name, value in client.cookies.items())
    return ws_connect(
        f"ws://127.0.0.1:{proxy.port}/ws/class/{cid}",
        additional_headers={"Origin": server.base, "Cookie": cookie},
        ping_interval=None,  # 브라우저는 먼저 핑을 보내지 않는다(서버 핑에 답하기만 한다)
        open_timeout=10,
        close_timeout=0.1,
    )


def test_half_open_student_is_dropped_and_recovers_everything(servers, tmp_path, short_ping):  # noqa: F811
    server = Process(free_port(), tmp_path / "app.db")
    servers.append(server)
    prof = login(server)
    cid = prof.post("/api/classrooms", json={"name": "웹"}).json()["id"]
    token = prof.get(f"/api/classrooms/{cid}/invite").json()["token"]
    roster = {"student_no": "1", "name": "김철수", "email": "kim@x.kr"}
    assert prof.post(f"/api/classrooms/{cid}/roster", json=roster).status_code == 201
    student = enter(server, token, "kim@x.kr")
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    session = f"/api/classrooms/{cid}/sessions/{sid}"
    upload = prof.put(
        f"{session}/deck",
        params={"filename": "a.zip"},
        content=FIXTURE.read_bytes(),
        headers={"Content-Type": "application/zip"},
    )
    assert upload.status_code == 200, upload.text
    assert prof.post(f"{session}/start").status_code == 200
    live_url = f"/api/class/{cid}/sessions/{sid}/live"

    def send_item(key, body):
        response = prof.post(f"{session}/items", json={"body": body, "client_key": key})
        assert response.status_code == 201, response.text
        return response.json()["item"]["id"]

    proxy = BlackholeProxy(server.port)
    try:
        with socket(server, prof, cid) as teacher, student_socket(proxy, server, student, cid) as phone:
            until(phone, "ready")
            presence_until(teacher, 1, 10)
            retracted_later = send_item("k0", "끊기기 전 자료")
            until(phone, "item.created")
            # 정상 연결은 핑에 답하므로 여러 번의 핑 주기가 지나도 남아 있다
            with pytest.raises(TimeoutError):
                presence_until(teacher, 0, PING * 4)
            until(phone, "heartbeat")

            proxy.blackhole()
            started = time.monotonic()
            goto(teacher, sid, 2, 0, "a")
            last = goto(teacher, sid, 3, 1, "b")["version"]
            presence_until(teacher, 0, 10)  # 서버가 알아채고 뺐다
            assert time.monotonic() - started < PING * 2 + 3

            kept = [send_item("k1", "끊긴 동안 1"), send_item("k2", "끊긴 동안 2")]
            assert prof.post(f"{session}/items/{retracted_later}/retract").status_code == 200
            said = student.post(f"/api/class/{cid}/sessions/{sid}/chat", json={"body": "질문", "client_key": "c1"})
            assert said.status_code == 201, said.text
            answered = prof.post(f"/api/class/{cid}/sessions/{sid}/chat", json={"body": "답", "client_key": "c2"})
            assert answered.status_code == 201, answered.text

            # 학생 쪽에는 발행도 닫힘도 오지 않고 heartbeat만 끊긴다. 화면(T054)이 알아챌 수 있는 것은 이 침묵이다
            with pytest.raises(TimeoutError):
                while True:  # 끊기 전에 도착해 쌓인 것을 비운다
                    phone.recv(timeout=BEAT * 5)

            with student_socket(proxy, server, student, cid) as again:
                until(again, "ready")
                until(again, "heartbeat")  # 새 연결에는 다시 온다
                state = student.get(live_url).json()
                assert state["current"] == {"slide": 3, "click": 1}
                assert state["session"]["version"] > last  # 자료 보내기·거두기도 version을 올린다
                assert [i["id"] for i in state["items"]] == kept
                assert [m["body"] for m in state["chat"]["messages"]] == ["질문", "답"]
                # 받은 상태 바로 다음 version이 새 연결로 온다(빈틈이 없다)
                goto(teacher, sid, 4, 0, "c")
                position = until(again, "position")
                assert position["version"] == state["session"]["version"] + 1
                assert position["current"] == {"slide": 4, "click": 0}
    finally:
        proxy.close()
