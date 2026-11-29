"""003 수정: 명단이 바뀐 뒤 진행 중인 수업의 교수 화면에 "출석 N / M"을 다시 알린다(AC6 "M은 명단 인원").

명단(`classrooms`, `join_requests`)은 출석 모듈(`attendance`)보다 아래에 있어 그것을 가져올 수 없다(순환).
그래서 알리는 일만 여기 둔다. 저장이 끝난 **뒤에** 부른다(C13). 알리다 실패해도 저장 결과는 그대로다.
"""

import logging
import sqlite3

from starlette.requests import HTTPConnection

from app import attendance_state
from app.db import read_snapshot
from app.realtime import PROFESSOR_ONLY, publish_class

log = logging.getLogger(__name__)


def publish_live_tally(request: HTTPConnection, db: sqlite3.Connection, classroom_id: int) -> None:
    """진행 중인 회차가 있으면 그 회차의 출석 수를 교수 화면에 알린다. 없으면 아무것도 하지 않는다.

    세는 데 실패해도(DB가 잠김 등) 저장은 이미 끝났으므로 응답을 오류로 바꾸지 않는다. 화면은 다음 출석이나
    수업 상태를 다시 받을 때 맞춰진다.
    """
    try:
        with read_snapshot(db):
            row = db.execute(
                "SELECT id FROM class_sessions WHERE classroom_id = ? AND status = 'live'", (classroom_id,)
            ).fetchone()
            if row is None:
                return
            tally = attendance_state.professor_tally(db, classroom_id, row["id"])
    except Exception:
        log.exception("출석 수를 알리지 못했습니다. 명단 저장은 끝났습니다(강좌 %s).", classroom_id)
        return
    publish_class(request, classroom_id, "attendance.tally", session_id=row["id"], **tally, to=PROFESSOR_ONLY)
