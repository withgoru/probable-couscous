"""WebSocket 주기 `heartbeat`(002 plan "half-open 연결 감지", T053). `/ws/class`와 `/ws/admin`이 함께 쓴다.

브라우저는 핑 프레임을 앱에 알려 주지 않아, 화면은 이 메시지가 끊긴 것으로 반쯤 끊긴 연결을 알아챈다.
상태가 아니므로 `version`·DB·`RoomBus`를 거치지 않고 그 연결에만 보낸다. 간격은 `app.state.heartbeat_seconds`.
"""

import asyncio
import contextlib
from collections.abc import Awaitable, Callable

HEARTBEAT_SECONDS = 20.0  # 화면의 제한(45초)은 이 간격 두 번과 여유다


async def heartbeat(send: Callable[[dict], Awaitable[None]], seconds: float) -> None:
    """취소될 때까지 보낸다. `send`는 그 연결의 송신 잠금을 거치는 함수여야 한다."""
    while True:
        await asyncio.sleep(seconds)
        await send({"type": "heartbeat"})


async def stop(tasks: set[asyncio.Task]) -> None:
    """한 연결의 태스크 가운데 아직 도는 것을 취소하고 끝날 때까지 기다린다."""
    running = [task for task in tasks if not task.done()]
    for task in running:
        task.cancel()
    for task in running:
        with contextlib.suppress(asyncio.CancelledError):
            await task
