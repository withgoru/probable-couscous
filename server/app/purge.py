"""보관 후 6개월이 지난 강좌의 개인정보 정리(C11, plan '보관 후 6개월 삭제', T031).

하루 한 번 돈다. 지우는 것: 명단, 멤버십과 사람의 연결과 기기 인증 기록, 입장 요청, 인증 챌린지, 메일 발송 대기,
그리고 어느 강좌에도 이어지지 않게 된 계정과 그 기기 로그인(사람 쪽은 `identity` 모듈이 지운다, C9).
출석 창, 출석 기록, 수기 요청(사유)과 그 처리도 지운다(003 plan '보관 기간', T012).
출석 창은 시작했다가 취소한 회차를 지울 때도 `delete_cancelled_session_windows`가 그 회차의 것만 지운다(002 T041).
채팅 글, 숨김·복원 기록, 작성자 확인 기록도 지운다(004 plan '데이터 모델', T012). 이 표들을 지우는 코드는 여기뿐이다.
금칙어(`chat_filter_words`), 조교의 로그인·인증 챌린지·조교(이름·이메일)도 지우고 조교 입장 링크(`classrooms.assistant_invite_token`)를
비운다(007 AC22, T019). 강좌 행은 남는다. 조교 번호는 기록(events)에 남지만 이메일이 없다. 이 표들을 지우는 코드도 여기뿐이다.
퀴즈 응답(단답 글), 선택지, 퀴즈도 지운다(005 plan '데이터 모델', T007). 퀴즈를 지우는 곳은 여기와 연 적 없는 퀴즈 지우기뿐이다.
회차의 보이는 퀴즈는 외래 키가 없어 함께 (없음, 0)으로 비운다.
공개 결과·시도·연결과 슬라이드 PDF 행도 지우고 PDF 파일 폴더도 지운다(006 plan '데이터 모델', T019). 이 표들을 지우는 코드는 여기뿐이다.
012 소스 저장소의 동기화 항목·실행·회차 매핑·연결도 지운다(012 plan '데이터 모델').
GitHub 저장소에 올린 자료는 지우지 않고 GitHub에 어떤 요청도 보내지 않는다(스펙 오류 표).
남기는 것: 강좌, 회차, 멤버십(가명), 기록(events, C6).
교수가 강좌를 삭제할 때(001 T040~T042)는 보관 시각과 상관없이 같은 범위를 바로 지운다: `purge_classroom_now`는 한 트랜잭션으로,
삭제 처리기처럼 이미 연 트랜잭션 안에서는 `purge_classroom_unlocked`와 (트랜잭션이 끝난 뒤) `remove_pdf_files`를 쓴다.
지우는 코드가 이 파일 하나뿐이라는 점은 그대로다. 강좌마다 한 트랜잭션이고, 정리 결과를 같은 트랜잭션에서
`pii_purged` 기록으로 남긴다. 같은 입력에 여러 번 돌려도 결과가 같다: 지운 것이 없고 이미 기록이 있으면 다시 기록하지 않는다.
"""

import calendar
import logging
import shutil
import sqlite3
import threading
from collections.abc import Callable
from datetime import datetime
from pathlib import Path

from app import events, identity
from app.clock import Clock
from app.db import transaction

log = logging.getLogger(__name__)

RETENTION_MONTHS = 6
# 외래 키 순서: 기록과 처리가 요청을 가리키므로 요청보다 먼저 지운다. 창은 아무도 가리키지 않는다
ATTENDANCE_TABLES = ("attendance_marks", "attendance_decisions", "attendance_requests", "attendance_windows")
# 004 채팅. 작성자 확인, 공개 순서(007), 숨김 기록이 글을 가리키므로 그 셋부터 지운다(plan "데이터 모델")
CHAT_TABLES = ("identity_lookups", "chat_listing", "chat_moderation", "chat_messages")
# 007 금칙어(강좌만 가리킨다)와 조교. 로그인·챌린지가 조교를 가리키므로 조교가 맨 끝이다. 발송 대기 메일(조교 이메일)은 mail_outbox가 지운다
MODERATION_TABLES = ("chat_filter_words",)
ASSISTANT_TABLES = ("assistant_logins", "assistant_challenges", "classroom_assistants")
# 005 퀴즈. 응답이 선택지와 퀴즈를, 선택지가 퀴즈를 가리키므로 응답부터 지운다
QUIZ_TABLES = ("quiz_answers", "quiz_choices", "quizzes")
# 006 공개. 결과가 시도를, 시도가 연결을, PDF 표는 회차만 가리키므로 결과부터 지운다. 저장소에 올린 자료는 건드리지 않는다
PUBLISH_TABLES = ("publish_results", "publish_attempts", "publish_links", "session_pdfs")
# 011 강좌 PDF. 연결이 원본과 회차를 가리키므로 연결부터 지운다. 파일은 `remove_pdf_files`가 강좌 폴더째 지운다
PDF_TABLES = ("session_pdf_links", "course_pdfs")
# 012 소스 저장소 동기화. 항목이 실행을, 실행이 연결을 가리키므로 항목부터 지운다
SLIDEV_TABLES = ("slidev_sync_items", "slidev_sync_runs", "slidev_session_links", "slidev_source_links")
DAY_SECONDS = 24 * 60 * 60
THREAD_NAME = "pii-purge"


def months_before(when: datetime, months: int) -> datetime:
    """달력 기준으로 몇 달 전. 그 달에 같은 날이 없으면 말일로 맞춘다(예: 2월 28일의 6개월 전은 8월 28일)."""
    month_index = when.year * 12 + (when.month - 1) - months
    year, month = divmod(month_index, 12)
    day = min(when.day, calendar.monthrange(year, month + 1)[1])
    return when.replace(year=year, month=month + 1, day=day)


def retention_cutoff(now: datetime) -> str:
    """이 시각 이전(같은 시각 포함)에 보관한 강좌가 정리 대상이다. 정리 작업과 다시 열기가 같은 경계를 쓴다."""
    return months_before(now, RETENTION_MONTHS).isoformat()


def is_due(archived_at: str, now: datetime) -> bool:
    """보관 시각이 정리 대상인가. 경계 시각 정각도 대상이다(문자열 비교는 SQL과 같다)."""
    return archived_at <= retention_cutoff(now)


def _due_classrooms(db: sqlite3.Connection, now: datetime) -> list[int]:
    cutoff = retention_cutoff(now)
    rows = db.execute(
        "SELECT id FROM classrooms WHERE status = 'archived' AND archived_at IS NOT NULL AND archived_at <= ? ORDER BY id",
        (cutoff,),
    ).fetchall()
    return [r["id"] for r in rows]


def remove_pdf_files(pdf_root: Path | None, classroom_id: int) -> None:
    """강좌의 PDF 폴더를 지운다. 경로는 숫자 번호로만 만든다. 없으면 넘어가고, 못 지우면 기록만 남겨 다음 차례에 다시 한다."""
    if pdf_root is None:
        return
    try:
        shutil.rmtree(pdf_root / str(int(classroom_id)), ignore_errors=False)
    except FileNotFoundError:
        pass
    except OSError:
        log.exception("강좌 %s의 PDF 파일을 지우지 못했습니다. 다음 차례에 다시 시도합니다.", classroom_id)


def delete_cancelled_session_windows(db: sqlite3.Connection, classroom_id: int, session_id: int) -> int:
    """시작했다가 취소한 회차를 지울 때 그 회차의 출석 창 행만 지운다(002 T041, AC4·AC56).

    출석 창은 코드 난수와 시각뿐이고 학생 기록이 아니다. 열고 닫은 사실은 `events`에 남는다(C6). 시작한 기록이 남지 않은
    회차(`first_started_at`이 비어 있음)에만 지우고, 그렇지 않으면 아무것도 지우지 않는다. 지운 수를 돌려준다.
    출석 표시·요청·승인은 지우지 않는다(취소 조건이 막아 이 회차에는 없고, 있어도 이 함수는 건드리지 않는다).
    """
    return db.execute(
        "DELETE FROM attendance_windows WHERE session_id = ? AND classroom_id = ? AND EXISTS ("
        "SELECT 1 FROM class_sessions WHERE id = ? AND classroom_id = ? AND first_started_at IS NULL)",
        (session_id, classroom_id, session_id, classroom_id),
    ).rowcount


def delete_session_pdf_rows(db: sqlite3.Connection, classroom_id: int, session_id: int) -> list[int]:
    """회차를 지울 때 그 회차의 PDF 연결 행(지운 것 포함)과 006의 옛 행을 지운다(011 AC22). 강좌 원본은 남는다.

    회차 PDF 파일을 지울 수 있게 연결 번호를 돌려준다. 부르는 쪽의 쓰기 트랜잭션 안에서 부른다.
    """
    where = "WHERE session_id = ? AND classroom_id = ?"
    args = (session_id, classroom_id)
    links = [r["id"] for r in db.execute(f"SELECT id FROM session_pdf_links {where}", args)]
    db.execute(f"DELETE FROM session_pdf_links {where}", args)
    db.execute(f"DELETE FROM session_pdfs {where}", args)
    return links


def purge_classroom_unlocked(db: sqlite3.Connection, classroom_id: int, now: datetime) -> dict[str, int] | None:
    """한 강좌를 정리한다. 호출하는 쪽이 이미 연 쓰기 트랜잭션 안에서 부른다(강좌 삭제가 `deleted_at`, 이벤트와 한 번에 하려고).
    기록했으면 지운 수를, 지운 것도 없고 이미 기록이 있으면 None을 돌려준다. 파일은 건드리지 않는다."""
    counts = identity.forget_classroom_people(db, classroom_id)  # 명단을 가리키므로 먼저 지운다
    # 보이는 퀴즈 번호가 지울 퀴즈를 가리키지 않게 먼저 비운다(이 열에는 외래 키가 없다)
    db.execute(
        "UPDATE class_sessions SET quiz_shown_id = NULL, quiz_result_shown = 0, version = version + 1 "
        "WHERE classroom_id = ? AND (quiz_shown_id IS NOT NULL OR quiz_result_shown <> 0)",
        (classroom_id,),
    )
    tables = ("roster_entries", "join_requests", "mail_outbox", "login_challenges", *ATTENDANCE_TABLES, *CHAT_TABLES)
    for table in (*tables, *MODERATION_TABLES, *QUIZ_TABLES, *PUBLISH_TABLES, *PDF_TABLES, *SLIDEV_TABLES, *ASSISTANT_TABLES):
        counts[table] = db.execute(f"DELETE FROM {table} WHERE classroom_id = ?", (classroom_id,)).rowcount
    # 조교 입장 링크는 강좌 행에 있다. 행은 남기고 값만 비워 링크가 어디에도 풀리지 않게 한다
    db.execute("UPDATE classrooms SET assistant_invite_token = NULL WHERE id = ?", (classroom_id,))
    already = db.execute(
        "SELECT 1 FROM events WHERE classroom_id = ? AND type = 'pii_purged' LIMIT 1", (classroom_id,)
    ).fetchone()
    if already and not any(counts.values()):
        return None
    events.record_event(db, classroom_id, "pii_purged", "system", None, None, counts, now)
    return counts


def _purge_one(db: sqlite3.Connection, classroom_id: int, now: datetime) -> dict[str, int] | None:
    """한 강좌를 한 쓰기 트랜잭션으로 정리한다. 중간에 실패하면 그대로 남는다."""
    with transaction(db):
        return purge_classroom_unlocked(db, classroom_id, now)


def purge_classroom_now(
    db: sqlite3.Connection, classroom_id: int, now: datetime, pdf_root: Path | None = None
) -> dict[str, int] | None:
    """보관 시각과 상관없이 한 강좌를 바로 정리한다(`purge_due`와 같은 범위). 행을 지운 트랜잭션이 끝난 뒤에 PDF 폴더를 지운다."""
    counts = _purge_one(db, classroom_id, now)
    remove_pdf_files(pdf_root, classroom_id)
    return counts


def purge_due(db: sqlite3.Connection, now: datetime, pdf_root: Path | None = None) -> list[dict]:
    """보관 6개월이 지난 강좌를 모두 정리한다. 기록한 강좌마다 {classroom_id, counts}를 돌려준다."""
    results = []
    # 교수가 삭제한 강좌의 PDF 폴더를 못 지웠다면 여기서 다시 지운다(없으면 넘어간다)
    for row in db.execute("SELECT id FROM classrooms WHERE deleted_at IS NOT NULL ORDER BY id").fetchall():
        remove_pdf_files(pdf_root, row["id"])
    for classroom_id in _due_classrooms(db, now):
        counts = _purge_one(db, classroom_id, now)
        # 행을 지운 트랜잭션이 끝난 뒤에 파일을 지운다. 이미 정리된 강좌도 남은 파일이 있으면 지운다(멱등)
        remove_pdf_files(pdf_root, classroom_id)
        if counts is not None:
            results.append({"classroom_id": classroom_id, "counts": counts})
            log.info("보관 6개월이 지난 강좌 %s의 개인정보를 정리했습니다: %s", classroom_id, counts)
    return results


class PurgeJob:
    """시작할 때 한 번, 그 뒤 하루에 한 번 `purge_due`를 돈다. 실패해도 스레드는 멈추지 않고 다음 차례에 다시 한다."""

    def __init__(
        self,
        open_db: Callable[[], sqlite3.Connection],
        clock: Clock,
        interval_seconds: float = DAY_SECONDS,
        pdf_root: Path | None = None,
    ) -> None:
        self._open_db = open_db
        self._pdf_root = pdf_root
        self._clock = clock
        self.interval_seconds = interval_seconds
        self.last_result: list[dict] = []
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def run_once(self) -> list[dict]:
        db = self._open_db()
        try:
            self.last_result = purge_due(db, self._clock.now(), self._pdf_root)
        finally:
            db.close()
        return self.last_result

    def start(self) -> None:
        if self.is_running():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name=THREAD_NAME, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None

    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                self.run_once()
            except Exception:  # DB가 잠겼거나 일시 오류여도 다음 차례에 다시 한다
                log.exception("개인정보 정리 작업 중 오류가 났습니다. 다음 차례에 다시 시도합니다.")
            self._stop.wait(self.interval_seconds)
