"""퀴즈 응답 수 알림(005 T010, plan '응답 수 알리기', AC9, AC21, C7, C13, C15).

- 답이 커밋되면 처리기가 `notice(강좌, 회차, 퀴즈)`를 부른다. 퀴즈마다 처음 알린 때부터 200ms 뒤에 한 번 보낸다.
  그 사이 들어온 답은 그 한 번에 묶인다. 보낼 때 DB에서 지금 값을 읽으므로 마지막 값이 나간다.
- 보내기 직전에 그 퀴즈의 대기를 비운다. 읽는 중에 커밋된 답은 새 대기를 만들어 다음 200ms 안에 나간다
  (마지막 답 뒤 200ms 안에 마지막 값이 반드시 나간다, plan 위험 3).
- 교수 화면에는 `quiz.tally`(실제 숫자, `PROFESSOR_ONLY`), 프로젝터에는 `quiz.count`(응답 인원만, `SCREENS_ONLY`).
  학생 화면은 둘 다 받지 않는다(AC20). 멤버십 번호·닉네임은 싣지 않는다(C7).
- 이 작업은 실시간 알림만 맡는다. 화면은 다시 연결하면 `live`로 통째로 받는다(C13). 프로세스 하나 기준이다(C15).
"""

import logging
import sqlite3
import threading
from collections.abc import Callable
from datetime import datetime, timedelta

from app.clock import Clock
from app.db import read_snapshot
from app.quiz_results import professor_result
from app.realtime import PROFESSOR_ONLY, SCREENS_ONLY, RoomBus, class_room

log = logging.getLogger(__name__)
THREAD_NAME = "quiz-notify"
WINDOW = timedelta(milliseconds=200)
MAX_SLEEP_SECONDS = 30.0


class QuizTallyNotifier:
    def __init__(self, open_db: Callable[[], sqlite3.Connection], get_bus: Callable[[], RoomBus], clock: Clock) -> None:
        self._open_db = open_db
        self._get_bus = get_bus
        self._clock = clock
        self._pending: dict[int, tuple[datetime, int, int, int]] = {}  # 퀴즈 → (보낼 시각, 강좌, 회차, 다시 해 본 수)
        self._lock = threading.Lock()
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def notice(self, classroom_id: int, session_id: int, quiz_id: int) -> None:
        """답이 커밋된 뒤에 부른다. 이미 기다리는 퀴즈면 그 묶음에 들어간다."""
        with self._lock:
            if quiz_id in self._pending:
                return
            self._pending[quiz_id] = (self._clock.now() + WINDOW, classroom_id, session_id, 0)
        self._wake.set()

    def next_due(self) -> datetime | None:
        with self._lock:
            return min((due for due, _, _, _ in self._pending.values()), default=None)

    def flush_due(self) -> list[int]:
        """보낼 시각이 된 퀴즈의 지금 값을 보낸다. 보낸 퀴즈 번호."""
        now = self._clock.now()
        with self._lock:
            # 보낼 시각이 지났거나, 시계가 뒤로 맞춰져 창보다 멀리 남았으면 지금 보낸다(벽시계가 되돌아가도 멈추지 않게, 리뷰)
            due = sorted(
                (q, c, s, tries) for q, (at, c, s, tries) in self._pending.items() if at <= now or at - now > WINDOW
            )
            for quiz_id, _, _, _ in due:
                del self._pending[quiz_id]  # 읽기 전에 비운다. 그 뒤의 답은 새 묶음이 된다
        if not due:
            return []
        sent: list[int] = []
        failed: list[tuple[int, int, int, int]] = []
        try:
            db = self._open_db()
        except Exception:
            log.exception("퀴즈 응답 수 %d개를 알리지 못했습니다(DB를 열지 못함). 한 번 더 해 봅니다.", len(due))
            self._retry(due)
            return sent
        try:
            bus = self._get_bus()
            for item in due:
                quiz_id, classroom_id, session_id, _ = item
                try:
                    with read_snapshot(db):
                        tally = professor_result(db, classroom_id, quiz_id)
                    room = class_room(classroom_id)
                    base = {"session_id": session_id, "quiz_id": quiz_id}
                    bus.publish(room, {"type": "quiz.tally", "to": PROFESSOR_ONLY, **base, "tally": tally})
                    # 응답 인원은 같은 읽기의 합계다(답을 낸 학생 수, 프로젝터 `live`의 count와 같은 값)
                    bus.publish(room, {"type": "quiz.count", "to": SCREENS_ONLY, **base, "n": tally["total"]})
                    sent.append(quiz_id)
                except Exception:  # 한 퀴즈의 오류가 다른 퀴즈를 막지 않는다
                    log.exception("퀴즈 %s의 응답 수를 알리지 못했습니다.", quiz_id)
                    failed.append(item)
        finally:
            db.close()
        self._retry(failed)
        return sent

    def _retry(self, items: list[tuple[int, int, int, int]]) -> None:
        """실패한 퀴즈를 한 번만 다시 넣는다(마지막 값을 잃지 않게). 그 사이 새 답이 있으면 그 대기가 맡는다."""
        retry_at = self._clock.now() + WINDOW
        with self._lock:
            for quiz_id, classroom_id, session_id, tries in items:
                if tries == 0 and quiz_id not in self._pending:
                    self._pending[quiz_id] = (retry_at, classroom_id, session_id, 1)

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
            self._wake.clear()  # 여기 뒤에 들어온 알림은 아래 계산에 보이거나 깨움으로 알린다
            wait = MAX_SLEEP_SECONDS
            try:
                self.flush_due()
                due = self.next_due()
                if due is not None:
                    wait = min(wait, max(0.0, (due - self._clock.now()).total_seconds()))
            except Exception:
                log.exception("퀴즈 응답 수 알림 작업에서 오류가 났습니다. 계속합니다.")
                wait = 1.0
            self._wake.wait(wait)
