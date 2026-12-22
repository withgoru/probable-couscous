"""학생 글을 공개 시각에 다른 학생·프로젝터에 보내는 공개 작업(004 plan "공개 대기", T006).

- 글은 저장할 때 공개 시각(`visible_at`)을 함께 저장한다. 학생·프로젝터가 읽는 모든 경로는 그 시각으로 거르므로,
  이 작업이 늦거나 멈춰도 화면은 다시 받을 때 보인다. 이 작업은 실시간 알림만 맡는다.
- 메모리의 시각 순 대기열 하나. 공개 시각이 되면 그 글을 DB에서 다시 읽어, 숨기지 않았으면 `chat.message`를 보낸다.
  마지막 공개 순서 기록이 `hold`(승인 대기)·`approve`인 글은 내보내지 않는다(007). 숨김 여부를 읽고 **알리는 것까지** 쓰기 잠금(`BEGIN IMMEDIATE`) 안에서 한다. 숨김 트랜잭션과 차례로 돌아,
  공개 전에 커밋된 숨김은 반드시 보고(나가지 않음), 공개 뒤의 숨김은 이 알림 뒤에 `chat.hidden`을 보낸다(화면이 받는
  순서가 지켜진다, T005·T006 리뷰). 알리기는 막히지 않는다(구독자 큐에 넣을 뿐). 이 트랜잭션은 아무것도 쓰지 않는다.
- 공개 시각이 된 글들은 연결 하나, 잠금 한 번으로 함께 처리한다(200명이 몰려도 글마다 잠금을 잡지 않게).
- 서버가 뜰 때 아직 공개 시각이 오지 않은 글을 DB에서 다시 대기열에 넣는다(C13). 이미 지난 글은 보내지 않는다
  (그 사이 화면은 다시 연결하며 통째로 받는다).
- 프로세스 하나 기준이다(확정 스택). 여러 서버로 늘리면 `RoomBus`와 함께 바꾼다(C15).
"""

import heapq
import logging
import sqlite3
import threading
from collections.abc import Callable
from datetime import datetime

from app.chat_messages import hidden, load_message, view
from app.clock import Clock
from app.db import transaction
from app.realtime import PUBLIC_ONLY, RoomBus, class_room

log = logging.getLogger(__name__)
THREAD_NAME = "chat-release"
MAX_SLEEP_SECONDS = 30.0  # 대기열이 비어도 이만큼마다 깬다(시계가 바뀌어도 오래 자지 않게)


class ChatReleaser:
    def __init__(self, open_db: Callable[[], sqlite3.Connection], get_bus: Callable[[], RoomBus], clock: Clock) -> None:
        self._open_db = open_db
        self._get_bus = get_bus
        self._clock = clock
        self._queue: list[tuple[datetime, int]] = []  # (공개 시각, 글 번호)
        self._queued: set[int] = set()
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    # 대기열 ---------------------------------------------------------------------------------------

    def schedule(self, message_id: int, visible_at: datetime) -> None:
        """글을 공개 시각에 보내도록 넣는다. 저장(커밋)이 끝난 뒤에 부른다. 같은 글은 한 번만 들어간다."""
        if visible_at.tzinfo is None:  # 시각 비교가 TypeError로 작업을 멈추지 않게 처음부터 막는다
            raise ValueError("공개 시각에는 시간대가 있어야 합니다.")
        with self._lock:
            if message_id in self._queued:
                return
            self._queued.add(message_id)
            heapq.heappush(self._queue, (visible_at, message_id))
        self._wake.set()

    def load_pending(self) -> int:
        """아직 공개 시각이 오지 않은 글을 DB에서 다시 넣는다(서버를 다시 시작했을 때). 넣은 수."""
        now = self._clock.now()
        db = self._open_db()
        try:
            # SQLite 3.45 이하의 julianday()는 1ms 단위라 1초 여유로 읽고 파이썬에서 정확히 거른다
            rows = db.execute(
                "SELECT m.id, m.visible_at FROM chat_messages m "
                "WHERE julianday(m.visible_at) >= julianday(?) - (1.0 / 86400.0) "
                "AND coalesce((SELECT l.kind FROM chat_listing l WHERE l.message_id = m.id ORDER BY l.id DESC LIMIT 1), "
                "'post') = 'post' ORDER BY m.id",
                (now.isoformat(),),
            ).fetchall()
        finally:
            db.close()
        loaded = 0
        for row in rows:
            visible_at = datetime.fromisoformat(row["visible_at"])
            if visible_at > now:
                self.schedule(row["id"], visible_at)
                loaded += 1
        return loaded

    def pending(self) -> int:
        with self._lock:
            return len(self._queue)

    def next_due(self) -> datetime | None:
        with self._lock:
            return self._queue[0][0] if self._queue else None

    # 한 번의 처리 ---------------------------------------------------------------------------------

    def release_due(self) -> list[int]:
        """공개 시각이 된 글을 보낸다. 보낸 글 번호(숨긴 글은 빠진다)."""
        now = self._clock.now()
        due: list[int] = []
        with self._lock:
            while self._queue and self._queue[0][0] <= now:
                _, message_id = heapq.heappop(self._queue)
                self._queued.discard(message_id)
                due.append(message_id)
        if not due:
            return []
        sent: list[int] = []
        try:
            db = self._open_db()
        except Exception:
            log.exception("채팅 글 %d개를 공개하지 못했습니다(DB를 열지 못함). 화면이 다시 받을 때 보입니다.", len(due))
            return sent
        try:
            with transaction(db):
                bus = self._get_bus()
                for message_id in due:
                    try:
                        if self._release_one(db, bus, message_id):
                            sent.append(message_id)
                    except Exception:  # 한 글의 오류가 다른 글을 막지 않는다. 그 글은 화면이 다시 받을 때 보인다
                        log.exception("채팅 글 %s를 공개하지 못했습니다.", message_id)
        except Exception:  # 잠금을 얻지 못함 등. 실시간 알림만 빠지고, 화면이 다시 받을 때 보인다
            log.exception("채팅 글 %d개를 공개하지 못했습니다.", len(due))
        finally:
            db.close()
        return sent

    @staticmethod
    def _release_one(db: sqlite3.Connection, bus: RoomBus, message_id: int) -> bool:
        """쓰기 잠금 안에서 부른다. 마지막 행이 `post`이고 숨기지 않았으면 그 안에서 알린다.

        그사이 승인제로 바뀌어 `hold`가 쌓였거나(먼저 커밋된 쪽이 이긴다, AC8) 이미 승인된 글이면 내보내지 않는다.
        학생·프로젝터에게만 보낸다(`PUBLIC_ONLY`): 운영 화면은 글을 받을 때 이미 가졌다.
        """
        row = load_message(db, message_id)
        if row is None or row["listing_kind"] not in (None, "post") or hidden(db, message_id):
            return False
        event = {
            "type": "chat.message", "to": PUBLIC_ONLY, "session_id": row["session_id"], "message": view(row, "public"),
        }
        bus.publish(class_room(row["classroom_id"]), event)
        return True

    # 스레드 ---------------------------------------------------------------------------------------

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name=THREAD_NAME, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def _run(self) -> None:
        while not self._stop.is_set():
            self._wake.clear()  # 여기 뒤에 들어온 글은 아래 계산에 보이거나 깨움으로 알린다(놓치지 않는다)
            wait = MAX_SLEEP_SECONDS
            try:
                self.release_due()
                due = self.next_due()
                if due is not None:
                    wait = min(wait, max(0.0, (due - self._clock.now()).total_seconds()))
            except Exception:  # 뜻밖의 오류로 작업이 조용히 멈추지 않게 남기고 계속한다
                log.exception("채팅 공개 작업에서 오류가 났습니다. 계속합니다.")
                wait = 1.0
            self._wake.wait(wait)
