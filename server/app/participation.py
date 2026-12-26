"""008 참여 점수 읽기·면제 설정·CSV 내보내기 라우트(T011, T012, T021).

- 소유 교수 전용(`participation.manage`, `guard_class`)이며 보관된 강좌에서도 동작한다(AC23, AC26, AC28).
- 점수는 저장하지 않고 출석·응답 기록에서 읽을 때마다 계산한다(C6).
- 학생·이메일·가명·대화는 이 모듈이 직접 읽지 않는다(C1, C7, C9). 대응표는 `identity.live_roster_by_membership`에서 받는다.
"""

import sqlite3
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from app import attendance_state, csv_export, events, identity, quiz_results
from app.authz import Action, Granted, actor_ref
from app.class_access import NOT_FOUND, guard_class
from app.classrooms import load_classroom
from app.db import get_db, read_snapshot, transaction
from app.participation_core import format_tenths, percent_tenths, score_of

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ManageGuard = Annotated[Granted, Depends(guard_class(Action.PARTICIPATION_MANAGE, load_classroom))]

NO_STORE = {"Cache-Control": "no-store"}
EXEMPTION_MIN = 0
EXEMPTION_MAX = 100
BAD_EXEMPTION = "0 이상 100 이하의 정수로 입력해 주세요."
CSV_HEADERS = [
    "학번",
    "이름",
    "출석 수",
    "결석 수",
    "면제된 결석 수",
    "시작한 회차 수",
    "참여 점수",
    "오늘의 퀴즈 응답 횟수",
    "열린 오늘의 퀴즈 수",
    "응답률",
]


def _snapshot(db: sqlite3.Connection, classroom_id: int, now: datetime) -> dict:
    row = db.execute(
        "SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (classroom_id,)
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    exemption_limit = row["absence_exemption_limit"]
    live = (
        db.execute(
            "SELECT 1 FROM class_sessions WHERE classroom_id = ? AND status = 'live' LIMIT 1",
            (classroom_id,),
        ).fetchone()
        is not None
    )
    sessions, matrix = attendance_state.attendance_matrix(db, classroom_id)
    started = len(sessions)
    daily_opened = quiz_results.daily_opened_count(db, classroom_id)
    answer_counts = quiz_results.daily_answer_counts(db, classroom_id)
    roster_map = identity.live_roster_by_membership(db, classroom_id)
    answered_by_entry: dict[int, int] = {}
    for member_key, count in answer_counts.items():
        entry_id = roster_map.get(member_key)
        if entry_id is not None:
            answered_by_entry[entry_id] = count

    students = []
    for entry_id, student_no, name, flags in sorted(matrix, key=lambda item: (item[1], item[0])):
        attended = sum(flags)
        calc = score_of(started, attended, exemption_limit)
        answered = answered_by_entry.get(entry_id, 0)
        rate = percent_tenths(answered, daily_opened)
        students.append(
            {
                "roster_entry_id": entry_id,
                "student_no": student_no,
                "name": name,
                "attended": attended,
                "absent": calc.absent,
                "exempted": calc.exempted,
                "score": None if calc.score_tenths is None else format_tenths(calc.score_tenths),
                "daily_answered": answered,
                "daily_rate": None if rate is None else format_tenths(rate),
            }
        )
    return {
        "started": started,
        "exemption_limit": exemption_limit,
        "daily_opened": daily_opened,
        "live": live,
        "students": students,
        "server_now": now.isoformat(),
    }


@router.get("/api/classrooms/{classroom_id}/participation")
def read_participation(granted: ManageGuard, db: Db, request: Request):
    """강좌 참여 현황과 출석 기준 점수, 오늘의 퀴즈 응답 횟수(AC7~AC12, AC16, AC18, AC19)."""
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with read_snapshot(db):
        body = _snapshot(db, classroom_id, now)
    return JSONResponse(body, headers=NO_STORE)


class ExemptionSettings(BaseModel):
    # bool·소수·문자열 자동 형변환을 막기 위해 raw object로 직접 검사한다
    absence_exemption_limit: object = None


def _clean_exemption(body: ExemptionSettings) -> int:
    if "absence_exemption_limit" not in body.model_fields_set:
        raise HTTPException(status_code=422, detail=BAD_EXEMPTION)
    value = body.absence_exemption_limit
    if type(value) is not int or not EXEMPTION_MIN <= value <= EXEMPTION_MAX:
        raise HTTPException(status_code=422, detail=BAD_EXEMPTION)
    return value


@router.put("/api/classrooms/{classroom_id}/participation/settings")
def set_participation_settings(body: ExemptionSettings, granted: ManageGuard, db: Db, request: Request):
    """결석 자동 면제 횟수 설정(AC24~AC26, AC31). 바뀌었을 때만 기록한다(C6). 보관된 강좌도 허용한다."""
    value = _clean_exemption(body)
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with transaction(db):
        row = db.execute(
            "SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (classroom_id,)
        ).fetchone()
        if row is None:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        before = row["absence_exemption_limit"]
        if before != value:
            db.execute(
                "UPDATE classrooms SET absence_exemption_limit = ? WHERE id = ?",
                (value, classroom_id),
            )
            events.record_event(
                db,
                classroom_id,
                "absence_exemption_changed",
                *actor_ref(granted.actor),
                None,
                {"from": before, "to": value},
                now,
            )
    return {"absence_exemption_limit": value}


@router.get("/api/classrooms/{classroom_id}/participation.csv")
def participation_csv(granted: ManageGuard, db: Db, request: Request):
    """참여 점수 CSV 내려받기(AC21~AC23). `GET participation`과 같은 스냅숏 계산을 쓴다."""
    classroom_id = granted.resource.id
    now = request.app.state.clock.now()
    with read_snapshot(db):
        data = _snapshot(db, classroom_id, now)
        file_name = csv_export.classroom_file_name(db, classroom_id, "참여 점수.csv")
    started = str(data["started"])
    daily_opened = str(data["daily_opened"])
    rows = (
        [
            s["student_no"],
            s["name"],
            str(s["attended"]),
            str(s["absent"]),
            str(s["exempted"]),
            started,
            "" if s["score"] is None else s["score"],
            str(s["daily_answered"]),
            daily_opened,
            "" if s["daily_rate"] is None else s["daily_rate"],
        ]
        for s in data["students"]
    )
    return csv_export.csv_response(CSV_HEADERS, rows, file_name=file_name, fallback_name="participation.csv")
