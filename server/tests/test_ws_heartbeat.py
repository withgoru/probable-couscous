"""002 T053(plan 위험 18): `/ws/class`·`/ws/admin`이 주기 `heartbeat`를 보낸다.

브라우저는 핑 프레임을 앱에 알려 주지 않는다. 화면(T054)이 이 메시지가 끊긴 것을 보고 half-open을 알아챈다.
상태가 아니므로 `version`, DB, `RoomBus`를 건드리지 않고, 다른 발행과 같은 송신 잠금을 거친다.
"""

import asyncio
from types import SimpleNamespace

import pytest
from starlette.testclient import TestClient  # noqa: F401  (world가 쓴다)
from test_admin_ws import connect as connect_admin
from test_class_ws import connect, hang_guard, live_class, position_row, until  # noqa: F401  (hang_guard는 fixture)

from app.realtime import InMemoryRoomBus, admin_room, class_room
from app.ws_admin import admin_screen
from app.ws_class import Presence, class_screen
from app.ws_heartbeat import HEARTBEAT_SECONDS

HEARTBEAT = {"type": "heartbeat"}
FAST = 0.02


def test_default_interval_is_20_seconds(world):
    assert HEARTBEAT_SECONDS == 20.0
    assert world.app.state.heartbeat_seconds == 20.0


def dump(world) -> list[str]:
    with world.db() as db:
        return list(db.iterdump())


@pytest.mark.parametrize("who", ["professor", "projector", "student"])
def test_class_screens_get_heartbeats_without_touching_state(world, monkeypatch, who):
    prof, cid, sid, _, student = live_class(world)
    world.app.state.heartbeat_seconds = FAST
    client = student if who == "student" else prof
    with connect(client, cid, role="projector" if who == "projector" else None) as ws:
        assert ws.receive_json()["type"] == "ready"  # heartbeat보다 ready가 먼저다
        until(ws, "heartbeat")
        published = []
        monkeypatch.setattr(world.app.state.bus, "publish", lambda *a: published.append(a))
        before, row = dump(world), position_row(world, sid)
        for _ in range(3):
            assert ws.receive_json() == HEARTBEAT
        assert published == []
        assert position_row(world, sid) == row
        assert dump(world) == before


def test_admin_screen_gets_heartbeats_without_touching_state(world, monkeypatch):
    prof, cid, _, _, _ = live_class(world)
    world.app.state.heartbeat_seconds = FAST
    with connect_admin(prof, cid) as ws:
        assert ws.receive_json() == {"type": "ready"}
        published = []
        monkeypatch.setattr(world.app.state.bus, "publish", lambda *a: published.append(a))
        before = dump(world)
        for _ in range(3):
            assert ws.receive_json() == HEARTBEAT
        assert published == []
        assert dump(world) == before


# --- 연결 태스크를 직접 본다: 송신 겹침과 정리 --------------------------------------------------


class FakeSocket:
    """라우트 함수를 바로 부르는 가짜 연결. 보내는 중에 다른 보내기가 겹치면 기록한다."""

    def __init__(self, bus):
        state = SimpleNamespace(bus=bus, allowed_origin="o", heartbeat_seconds=0.001, presence=Presence())
        self.app = SimpleNamespace(state=state)
        self.headers = {"origin": "o"}
        self.query_params = {}
        self.sent: list[dict] = []
        self.overlapped = False
        self.sending = False
        self.gone = asyncio.Event()
        self.broken = False

    async def accept(self):
        pass

    async def send_json(self, message):
        if self.broken:
            raise RuntimeError("닫힌 연결")
        self.overlapped |= self.sending
        self.sending = True
        await asyncio.sleep(0.002)  # 보내는 동안 다른 태스크가 끼어들 틈
        self.sending = False
        self.sent.append(message)

    async def receive(self):
        await self.gone.wait()
        return {"type": "websocket.disconnect"}

    async def close(self, code=1000):
        pass


def professor():
    return SimpleNamespace(
        resource=SimpleNamespace(id=1), actor=SimpleNamespace(kind="professor", membership_id=None, assistant_id=None)
    )


ROUTES = {
    "class": (lambda ws: class_screen(ws, professor(), None), class_room(1)),
    "admin": (lambda ws: admin_screen(ws, professor()), admin_room(1)),
}


async def wait_for(condition):
    async with asyncio.timeout(5):
        while not condition():
            await asyncio.sleep(0.001)


@pytest.mark.parametrize("name", ROUTES)
def test_heartbeats_and_publishes_never_write_at_the_same_time(name):
    route, room = ROUTES[name]

    async def run():
        bus = InMemoryRoomBus()
        ws = FakeSocket(bus)
        task = asyncio.create_task(route(ws))
        await wait_for(lambda: HEARTBEAT in ws.sent)
        for number in range(30):
            bus.publish(room, {"type": "n", "number": number})
            await asyncio.sleep(0.001)
        await wait_for(lambda: sum(m["type"] == "n" for m in ws.sent) == 30)
        ws.gone.set()
        await task
        assert not ws.overlapped
        assert [m["number"] for m in ws.sent if m["type"] == "n"] == list(range(30))
        assert sum(m == HEARTBEAT for m in ws.sent) > 1

    asyncio.run(run())


@pytest.mark.parametrize("how", ["disconnect", "send_fails", "cancel"])
@pytest.mark.parametrize("name", ROUTES)
def test_no_task_is_left_when_a_connection_ends(name, how):
    route, _ = ROUTES[name]

    async def run():
        bus = InMemoryRoomBus()
        ws = FakeSocket(bus)
        task = asyncio.create_task(route(ws))
        await wait_for(lambda: HEARTBEAT in ws.sent)
        if how == "disconnect":
            ws.gone.set()
        elif how == "send_fails":
            ws.broken = True  # 다음 heartbeat를 보내다 실패하면 연결을 정리한다
        else:
            task.cancel()
        async with asyncio.timeout(5):
            await asyncio.wait([task])
        assert task.cancelled() if how == "cancel" else task.exception() is None
        assert asyncio.all_tasks() == {asyncio.current_task()}
        assert bus.rooms() == []

    asyncio.run(run())
