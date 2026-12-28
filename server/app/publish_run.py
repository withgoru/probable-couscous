"""공개하기: 시도 만들기와 올리기(006 T015, AC14~AC18, C3·C6·C12·C13).

`POST …/sessions/{s}/publish`는 확인과 선택을 검사하고, 올릴 파일을 **실제로 만들어** 한도를 보고, 쓰기 트랜잭션 안에서
snapshot과 진행 중 시도를 다시 확인한 뒤 시도 행을 쓰고 202를 준다. 올리는 일은 서버 스레드(`PublishRunner`)가 한다.
화면은 `GET …/publish/attempts/{a}`를 1초마다 묻는다.

- 올리는 스레드는 시도에 적힌 `link_id`의 연결(설치·저장소 번호)로 올린다. 공개 중에 연결을 끊거나 바꿔도 시도는 그 저장소에
  끝까지 올라가고 결과는 이전 연결에 붙는다. 상태 계산(T013)이 새 연결에서는 '공개 안 함'으로 본다(notes/T015).
- `failed`는 **확실히 안 올라간** 경우만 쓴다. 올라갔을 수도 있는 실패(`PublishError.uncertain`)와 올린 뒤 결과를 쓰다 난 오류는
  결과 없이 두고, 복구(T016)가 저장소의 커밋 표식으로 정한다. 복구는 서버를 시작할 때와 1분마다 올리고 있지 않은
  결과 없는 시도를 모두 확인하고(연결과 상관없이), 그동안 시도는 `checking`이다. 못 정하면 계속 `checking`이다.
- 결과 열 이름은 `error_kind`(글자 없는 코드)다. 조회 응답에서만 `error_code`로 내보낸다.
"""

from __future__ import annotations

import json
import logging
import secrets
import sqlite3
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, StrictBool, StrictInt

from app.authz import Action, Granted, _deny, decide, guard
from app.classrooms import load_classroom
from app.clock import Clock
from app.config import PUBLISH_NOT_CONFIGURED
from app.db import get_db, transaction
from app.decks import live_deck
from app.pdf_links import link_item
from app.publish_build import File, PublishInputs, SentItem, build_files
from app.publish_connect import APP_KEY, RATE_LIMITED, SHA, UNKNOWN, current_link, open_connection
from app.publish_deck import BLOCKED, deck_base_path, prepare_deck
from app.publish_github import COMMITS_PER_PAGE, GitHubClient, PublishError
from app.publish_oauth import WEB_URL
from app.publish_paths import UnsafePath, safe_path
from app.publish_pdf import PdfChoiceError, resolve_pdf
from app.publish_preview import (
    ARCHIVED,
    PDF_BLOCKED,
    PUBLISHING,
    check_ready,
    compute_snapshot,
    refuse,
    session_folder_for,
)
from app.publish_quizzes import NotACandidate, quiz_inputs
from app.publish_state import checking_ids, session_states
from app.sessions import load_session

log = logging.getLogger("app.publish")
router = APIRouter()

RECOVERY_INTERVAL = 60.0  # 결과 없는 시도를 확인하는 간격(초)
SCAN_PAGES = 5  # 표식을 찾으려고 훑는 커밋 쪽 수(쪽마다 100개)
SCAN_MARGIN = timedelta(minutes=10)  # 시도 시각보다 이만큼 앞부터 훑는다(두 시계가 어긋나도 놓치지 않게)
MAX_FILES = 300
MAX_BYTES = 60 * 1024 * 1024
LIMIT = "한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요."
STALE = "내용이 바뀌었습니다. 목록을 다시 확인해 주세요."
EMPTY = "공개할 항목을 하나 이상 고르세요."
PDF_NOTES = "PDF에 발표자 노트가 없는지 확인해 주세요."
PDF_LIMIT = "회차 PDF가 60MB를 넘습니다. 범위를 줄이거나 다시 내보내 주세요."
PDF_SLICE = "pdf_slice"  # 회차 PDF를 만들지 못한 시도의 실패 종류
NOT_CONFIRMED = "확인 상자를 체크해야 공개할 수 있습니다."
FAILED = "공개하지 못했습니다. 저장소에는 아무것도 올라가지 않았습니다. 잠시 뒤 다시 눌러 주세요."
NOT_FOUND = "공개 시도를 찾을 수 없습니다."
UNREACHABLE = "저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요."

Db = Annotated[sqlite3.Connection, Depends(get_db)]
RunGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_RUN, load_classroom))]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]


def check_limits(files: list[File]) -> bool:
    """올릴 파일(문서, PDF, 묶음 안의 파일)이 300개 이하이고 합계가 60MB 이하이면 참."""
    return len(files) <= MAX_FILES and sum(len(f.data) for f in files) <= MAX_BYTES


# ---- 올리는 스레드


@dataclass(frozen=True)
class Job:
    attempt_id: int
    classroom_id: int
    token: str
    folder: str
    installation_id: int
    repo_id: int
    files: tuple[File, ...]
    kind: str = "publish"  # publish | republish | unpublish
    owned: dict[str, str] | None = None  # 지난번에 이 도구가 올린 {경로: 블롭 번호}. 다시 공개·내리기가 지울 후보(T017)


class PublishRunner:
    """올리는 일을 서버 스레드 풀(2개)에서 한다. 시도마다 DB 연결을 새로 연다.

    `in_flight`는 지금 올리고 있는(올리려고 자리를 잡은) 시도 번호다. 복구의 확인은 이 시도를 건너뛴다.
    `checking`은 올렸는지 몰라 복구가 확인하는 시도 번호다. 확인으로 정해질 때까지 남는다(못 정하면 계속 남는다).
    """

    def __init__(
        self,
        open_db: Callable[[], sqlite3.Connection],
        github: GitHubClient,
        clock: Clock,
        workers: int = 2,
        recovery_interval: float = RECOVERY_INTERVAL,
    ) -> None:
        self._open_db = open_db
        self._github = github
        self._clock = clock
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="publish")
        self._cond = threading.Condition()
        self._active: set[int] = set()
        self._checking: set[int] = set()
        self._recovery_interval = recovery_interval
        self._recovery_lock = threading.Lock()  # 확인은 한 번에 하나만(1분 확인이 겹치지 않게)
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def in_flight(self) -> frozenset[int]:
        with self._cond:
            return frozenset(self._active)

    @property
    def checking(self) -> frozenset[int]:
        with self._cond:
            return frozenset(self._checking)

    def reserve(self, attempt_id: int) -> None:
        """시도 행을 쓰는 트랜잭션 안에서 부른다(커밋과 `submit` 사이에 복구가 이 시도를 가로채지 않게)."""
        with self._cond:
            self._active.add(attempt_id)

    def release(self, attempt_id: int) -> None:
        with self._cond:
            self._active.discard(attempt_id)
            self._cond.notify_all()

    def submit(self, job: Job) -> None:
        try:
            self._pool.submit(self._run, job)
        except RuntimeError:  # 서버가 멈추는 중이다. 시도는 결과 없이 남고 다시 시작할 때 복구가 정한다
            self.release(job.attempt_id)

    def wait(self, timeout: float = 30) -> bool:
        """지금 올리는 일이 모두 끝날 때까지 기다린다(시험과 종료용)."""
        with self._cond:
            return self._cond.wait_for(lambda: not self._active, timeout)

    def start_recovery(self) -> None:
        """서버를 시작할 때 결과 없는 시도를 확인 중으로 올리고, 확인을 바로 한 번 한 뒤 1분마다 한다."""
        if self._thread is not None:
            return
        self.adopt()  # 첫 확인이 끝나기 전에도 화면이 "확인하는 중"을 보이게 한다
        self._thread = threading.Thread(target=self._recovery_loop, name="publish-recovery", daemon=True)
        self._thread.start()

    def shutdown(self) -> None:
        self._stop.set()
        self._pool.shutdown(wait=False, cancel_futures=True)

    # ---- 복구(T016)

    def adopt(self) -> list[int]:
        """결과 없고 올리고 있지도 않은 시도를 모두 `checking`에 올린다(연결과 상관없이). 그 번호들."""
        db = self._open_db()
        try:
            orphans = _pending_attempts(db)
        finally:
            db.close()
        # 순서가 중요하다: 결과 없는 시도를 먼저 읽고 그 뒤에 올리는 시도를 본다(그 사이에 만든 시도는 이미 자리를 잡았다)
        with self._cond:
            mine = [row for row in orphans if row["id"] not in self._active]
            self._checking.update(row["id"] for row in mine)
        return [row["id"] for row in mine]

    def recover_once(self) -> None:
        """결과 없는 시도를 한 번 확인한다. 정한 것은 결과로 쓰고, 못 정한 것은 `checking`으로 남긴다."""
        with self._recovery_lock:
            db = self._open_db()
            try:
                pending = _pending_attempts(db)
                with self._cond:
                    mine = [row for row in pending if row["id"] not in self._active]
                    self._checking.update(row["id"] for row in mine)
                    self._checking.intersection_update(row["id"] for row in pending)  # 정해진 것은 뺀다
                for row in mine:
                    try:
                        self._recover(db, row)
                    except Exception:  # noqa: BLE001 (한 시도가 못 정해도 다음 시도를 확인한다. 원인 문구는 싣지 않는다)
                        log.warning("공개 시도 %s를 아직 확인하지 못했습니다. 계속 확인합니다.", row["id"])
            finally:
                db.close()

    def _recovery_loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.recover_once()
            except Exception:
                log.exception("공개 결과 확인을 마치지 못했습니다. 다음에 다시 합니다.")
            self._stop.wait(self._recovery_interval)

    def _recover(self, db: sqlite3.Connection, row: sqlite3.Row) -> None:
        try:
            repo = self._github.open(row["installation_id"], row["repo_id"])
            sha = self._find_marker(repo, row)
            if sha is None:
                outcome: dict = {"outcome": "failed", "error_kind": "unknown"}
            else:
                outcome = {"outcome": "succeeded", "commit_sha": sha, "files": _owned(repo.changed_files(sha), row["folder"])}
        except PublishError:
            return  # 저장소에 닿지 못했다. 정하지 못한다
        job = Job(row["id"], row["classroom_id"], row["token"], row["folder"], row["installation_id"], row["repo_id"], ())
        self._write(db, job, **outcome)
        with self._cond:
            self._checking.discard(row["id"])

    def _find_marker(self, repo, row: sqlite3.Row) -> str | None:
        """저장소의 최근 커밋에서 이 시도의 표식을 찾는다. 없다고 확실할 때만 None, 훑다 만 경우는 `PublishError`."""
        since = (datetime.fromisoformat(row["created_at"]) - SCAN_MARGIN).isoformat()
        line = f"Publish-Attempt: {row['token']}"
        for page in range(1, SCAN_PAGES + 1):
            found = repo.commit_messages(since=since, page=page)
            for sha, message in found:
                if line in message.splitlines():
                    return sha
            if len(found) < COMMITS_PER_PAGE:
                return None  # 끝까지 훑었고 없다
        raise PublishError("unknown")  # 더 훑지 않는다. 못 정한다

    def _run(self, job: Job) -> None:
        try:
            db = self._open_db()
            try:
                self._upload(db, job)
            finally:
                db.close()
        except Exception:
            log.exception("공개 시도 %s를 마치지 못했습니다. 결과 없이 남기고 복구가 확인합니다.", job.attempt_id)
            self._orphan(job.attempt_id)
        finally:
            self.release(job.attempt_id)

    def _orphan(self, attempt_id: int) -> None:
        """올렸는지 모르는 시도를 바로 확인 중으로 올린다(다음 확인은 1분 안에 한다)."""
        with self._cond:
            self._checking.add(attempt_id)

    def _upload(self, db: sqlite3.Connection, job: Job) -> None:
        try:
            repo = self._github.open(job.installation_id, job.repo_id)
            done = repo.commit(
                list(job.files), [], f"{job.kind}: {job.folder}", attempt=job.token, owned=job.owned, folder=job.folder
            )
        except PublishError as err:
            if err.uncertain:
                self._orphan(job.attempt_id)
                return
            self._write(db, job, "failed", error_kind=err.code)
        except UnsafePath:
            self._write(db, job, "failed", error_kind="unknown")
        else:
            files = [{"path": path, "sha": sha} for path, sha in done.files]  # 내리기는 올린 것이 없어 빈 목록이다
            self._write(db, job, "succeeded", commit_sha=done.sha, files=files)

    def _write(
        self,
        db: sqlite3.Connection,
        job: Job,
        outcome: str,
        *,
        commit_sha: str | None = None,
        files: list | None = None,
        error_kind: str | None = None,
    ) -> None:
        with transaction(db):
            db.execute(
                "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, files, error_kind, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    job.classroom_id,
                    job.attempt_id,
                    outcome,
                    commit_sha,
                    json.dumps(files or [], ensure_ascii=False),
                    error_kind,
                    self._clock.now().isoformat(),
                ),
            )


def _pending_attempts(db: sqlite3.Connection) -> list[sqlite3.Row]:
    """결과 없는 시도 전부(연결과 상관없이) 그 시도가 적은 연결의 설치·저장소 번호와 함께."""
    return db.execute(
        "SELECT a.id, a.classroom_id, a.token, a.folder, a.created_at, l.installation_id, l.repo_id "
        "FROM publish_attempts a JOIN publish_links l ON l.id = a.link_id AND l.classroom_id = a.classroom_id "
        "LEFT JOIN publish_results r ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE r.id IS NULL ORDER BY a.id"
    ).fetchall()


def _owned(changed: list[tuple[str, str]], folder: str) -> list[dict]:
    """그 커밋이 바꾼 파일 가운데 이 시도의 회차 폴더 안의 것만(안전하지 않은 경로는 뺀다)."""
    out = []
    for path, sha in changed:
        if path.startswith(folder + "/"):
            try:
                out.append({"path": safe_path(path), "sha": sha})
            except UnsafePath:
                continue
    return out


def owned_files(db: sqlite3.Connection, classroom_id: int, session_id: int, commit_sha: str | None) -> dict[str, str]:
    """지금 공개됨으로 보이게 한 마지막 성공 시도(공개·다시 공개)가 올린 파일의 {경로: 블롭 번호}."""
    if commit_sha is None:
        return {}
    row = db.execute(
        "SELECT r.files FROM publish_attempts a JOIN publish_results r "
        "ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE a.classroom_id = ? AND a.session_id = ? AND r.outcome = 'succeeded' AND r.commit_sha = ? "
        "AND a.kind IN ('publish', 'republish') ORDER BY a.id DESC LIMIT 1",
        (classroom_id, session_id, commit_sha),
    ).fetchone()
    try:
        listed = [] if row is None else json.loads(row["files"])
    except ValueError:
        listed = []
    return {
        f["path"]: f["sha"]
        for f in listed
        if isinstance(f, dict) and isinstance(f.get("path"), str) and isinstance(f.get("sha"), str)
    }


# ---- 공개하기


class Selection(BaseModel):
    items: list[StrictInt] = []
    pdf: StrictInt | None = None
    deck: StrictInt | None = None
    quizzes: list[StrictInt] = []


class PublishBody(BaseModel):
    selection: Selection
    snapshot: str
    confirmed: StrictBool
    pdf_notes_confirmed: StrictBool = False


def _runner(request: Request) -> PublishRunner:
    runner = request.app.state.publish_runner
    if runner is None:
        raise HTTPException(status_code=503, detail=PUBLISH_NOT_CONFIGURED)
    return runner


def _github_failure(err: PublishError) -> HTTPException:
    if err.code == "no_access":
        return refuse(409, "unreachable", UNREACHABLE)
    message = {"rate_limit": RATE_LIMITED, "app_key": APP_KEY}.get(err.code, UNKNOWN)
    return refuse(502, "github", message)


def _busy(
    db: sqlite3.Connection, classroom_id: int, link_id: int, session_id: int, checking: frozenset[int]
) -> bool:
    state = session_states(db, classroom_id, link_id, checking).get(session_id)
    return state is not None and state.state in ("publishing", "checking")


def _chosen_items(db: sqlite3.Connection, classroom_id: int, session_id: int, ids: set[int]) -> tuple[SentItem, ...]:
    rows = db.execute(
        "SELECT id, body, url FROM session_items WHERE classroom_id = ? AND session_id = ? AND retracted_at IS NULL "
        "ORDER BY id",
        (classroom_id, session_id),
    ).fetchall()
    found = {row["id"]: row for row in rows}
    if not ids <= found.keys():
        raise refuse(409, "stale", STALE)
    return tuple(SentItem(text=found[i]["body"], url=found[i]["url"]) for i in sorted(ids))


@router.post("/api/classrooms/{classroom_id}/sessions/{session_id}/publish", status_code=202)
def publish(session_id: int, body: PublishBody, request: Request, granted: RunGuard, db: Db):
    classroom_id = granted.resource.id
    runner = _runner(request)
    checking = checking_ids(request)
    github = request.app.state.publish_github
    load_session(db, classroom_id, session_id)  # 이 강좌의 회차가 아니면 404
    session = db.execute(
        "SELECT title, status, started_at FROM class_sessions WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    ).fetchone()
    link = current_link(db, classroom_id)
    state = session_states(db, classroom_id, None if link is None else link["id"], checking).get(session_id)
    check_ready(session["status"], state is not None and state.last_published_at is not None, link)

    choice = body.selection
    if body.confirmed is not True:
        raise refuse(422, "not_confirmed", NOT_CONFIRMED)
    if not (choice.items or choice.pdf is not None or choice.deck is not None or choice.quizzes):
        raise refuse(422, "empty", EMPTY)
    if _busy(db, classroom_id, link["id"], session_id, checking):
        raise refuse(409, "publishing", PUBLISHING)
    if compute_snapshot(db, classroom_id, session_id, link["id"]) != body.snapshot:
        raise refuse(409, "stale", STALE)

    # 고른 번호를 지금 후보와 하나씩 맞춰 본다(snapshot만으로는 열린 퀴즈 같은 것을 못 거른다)
    sent = _chosen_items(db, classroom_id, session_id, set(choice.items))
    try:
        quizzes = quiz_inputs(db, classroom_id, session_id, set(choice.quizzes))
    except NotACandidate as err:
        raise refuse(422, "not_candidate", str(err)) from None
    try:
        pdf_row = resolve_pdf(db, classroom_id, session_id, choice.pdf, body.pdf_notes_confirmed)
    except PdfChoiceError as err:
        if err.kind == "not_confirmed":
            raise refuse(422, "pdf_notes", PDF_NOTES) from None
        raise refuse(409, "stale", STALE) from None
    deck_row = None
    if choice.deck is not None:
        deck_row = live_deck(db, classroom_id, session_id)
        if deck_row is None or deck_row["id"] != choice.deck:
            raise refuse(409, "stale", STALE)
    prepared = None
    if deck_row is not None:
        prepared = prepare_deck(request.app.state.deck_store, classroom_id, deck_row["id"])
        if prepared.blocked is not None:
            raise refuse(422, "deck_blocked", prepared.blocked)

    pdf_bytes = None
    if pdf_row is not None:
        blocked = PDF_BLOCKED.get(link_item(pdf_row)["status"])
        if blocked is not None:
            raise refuse(422, "pdf_blocked", blocked)
        path = request.app.state.pdf_store.slice_path(classroom_id, pdf_row["id"])
        if not path.is_file():
            request.app.state.pdf_backfill.ensure_slice(db, pdf_row["id"])
        try:
            if path.stat().st_size > MAX_BYTES:  # 상한을 넘는 파일은 메모리에 올리지 않는다(C12)
                raise refuse(422, "limit", PDF_LIMIT)
            pdf_bytes = path.read_bytes()
        except OSError:
            pass  # 아래에서 실패한 시도로 남긴다. GitHub에는 아무것도 보내지 않는다(C3)

    selection = json.dumps(
        {"items": sorted(set(choice.items)), "pdf": choice.pdf, "deck": choice.deck, "quizzes": sorted(set(choice.quizzes))},
        separators=(",", ":"),
    )
    folder = session_folder_for(db, classroom_id, session_id, session["title"])
    token = secrets.token_urlsafe(24)
    now = request.app.state.clock.now().isoformat()

    def new_attempt() -> tuple[int, str, list | None]:
        """쓰기 잠금 안에서 다시 확인하고 시도를 만든다(두 번 눌러도, 두 화면에서도 한 번, AC17)."""
        decision = decide(granted.actor, Action.PUBLISH_RUN, load_classroom(classroom_id, db))
        if not decision:
            raise _deny(decision)  # 그사이 보관됐다
        now_link = current_link(db, classroom_id)
        if now_link is None or now_link["id"] != link["id"]:
            raise refuse(409, "stale", STALE)  # 그사이 연결이 바뀌었다
        if _busy(db, classroom_id, link["id"], session_id, checking):
            raise refuse(409, "publishing", PUBLISHING)
        if compute_snapshot(db, classroom_id, session_id, link["id"]) != body.snapshot:
            raise refuse(409, "stale", STALE)
        again = session_states(db, classroom_id, link["id"], checking).get(session_id)
        kind = "republish" if again is not None and again.state == "published" else "publish"
        owned = owned_files(db, classroom_id, session_id, again.commit_sha) if kind == "republish" else None
        attempt_id = db.execute(
            "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (classroom_id, session_id, kind, link["id"], folder, selection, token, now),
        ).lastrowid
        return attempt_id, kind, owned

    if pdf_row is not None and pdf_bytes is None:
        with transaction(db):
            attempt_id, _, _ = new_attempt()
            db.execute(
                "INSERT INTO publish_results(classroom_id, attempt_id, outcome, files, error_kind, created_at) "
                "VALUES (?, ?, 'failed', '[]', ?, ?)",
                (classroom_id, attempt_id, PDF_SLICE, now),
            )
        return JSONResponse({"attempt_id": attempt_id}, status_code=202)

    # 올릴 때 Pages 상태와 주소를 읽어 묶음 경로를 정한다(꺼짐·확인 불가면 기본 규칙. 주소는 저장하지 않는다)
    connection, repo = open_connection(github, link)
    if repo is None:
        if connection["status"] == "unreachable":
            raise refuse(409, "unreachable", UNREACHABLE)
        raise refuse(502, "github", connection["message"] or UNKNOWN)
    started = None if session["started_at"] is None else datetime.fromisoformat(session["started_at"])
    try:
        deck_base = None
        if prepared is not None:
            pages = repo.pages()
            deck_base = deck_base_path(folder, repo.full_name, pages.url if pages.state == "on" else None)
        files = build_files(
            PublishInputs(
                folder, session["title"], started, items=sent, quizzes=quizzes,
                deck_files=() if prepared is None else prepared.files, pdf=pdf_bytes, deck_base=deck_base,
            )
        )
    except UnsafePath:
        raise refuse(422, "deck_blocked", BLOCKED) from None
    if not check_limits(files):
        raise refuse(422, "limit", LIMIT)

    with transaction(db):
        attempt_id, kind, owned = new_attempt()
        runner.reserve(attempt_id)
    runner.submit(
        Job(attempt_id, classroom_id, token, folder, link["installation_id"], link["repo_id"], tuple(files), kind, owned)
    )
    return JSONResponse({"attempt_id": attempt_id}, status_code=202)


# ---- 내리기(T017, AC22·AC23)

NOT_PUBLISHED = "공개된 회차가 아닙니다."
UNPUBLISH_NOT_CONFIRMED = "확인 상자를 체크해야 내릴 수 있습니다."


class UnpublishBody(BaseModel):
    confirmed: StrictBool


def _published_state(db, classroom_id: int, link, session_id: int, checking):
    state = session_states(db, classroom_id, None if link is None else link["id"], checking).get(session_id)
    if state is None or state.state not in ("published", "publishing", "checking"):
        raise refuse(409, "not_published", NOT_PUBLISHED)
    if state.state != "published":
        raise refuse(409, "publishing", PUBLISHING)
    return state


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/unpublish")
def unpublish_info(session_id: int, request: Request, granted: ReadGuard, db: Db):
    """내리기 확인 상자에 쓸 값: 저장소, 회차 폴더, 지울 파일 수. 지금 내릴 수 없으면 `blocked`에 이유가 있다."""
    classroom_id = granted.resource.id
    if request.app.state.publish_github is None:
        raise HTTPException(status_code=503, detail=PUBLISH_NOT_CONFIGURED)
    load_session(db, classroom_id, session_id)
    link = current_link(db, classroom_id)
    state = session_states(db, classroom_id, None if link is None else link["id"], checking_ids(request)).get(session_id)
    if link is None or state is None or state.state == "none":
        raise refuse(409, "not_published", NOT_PUBLISHED)
    oauth = request.app.state.publish_oauth
    web = WEB_URL if oauth is None else oauth.web_url
    ok = state.commit_sha is not None and SHA.fullmatch(state.commit_sha) is not None
    base = f"{web}/{quote(link['repo_name'], safe='/')}"
    blocked = None
    if granted.resource.status == "archived":
        blocked = ARCHIVED
    elif state.state != "published":
        blocked = PUBLISHING
    owned = owned_files(db, classroom_id, session_id, state.commit_sha)
    body = {
        "repo": link["repo_name"],
        "repo_url": base,
        "folder": state.folder,
        "folder_url": f"{base}/tree/{state.commit_sha}/{quote(state.folder, safe='/')}" if ok and state.folder else None,
        "file_count": len(owned),
        "last_published_at": state.last_published_at,
        "blocked": blocked,
    }
    return JSONResponse(body, headers={"Cache-Control": "no-store"})


@router.post("/api/classrooms/{classroom_id}/sessions/{session_id}/unpublish", status_code=202)
def unpublish(session_id: int, body: UnpublishBody, request: Request, granted: RunGuard, db: Db):
    """이 도구가 올린 파일(마지막 성공 결과의 `files`)만 지우는 커밋 하나를 만든다. 회차가 진행 중으로 돌아가 있어도 된다(AC23)."""
    classroom_id = granted.resource.id
    runner = _runner(request)
    checking = checking_ids(request)
    github = request.app.state.publish_github
    load_session(db, classroom_id, session_id)
    link = current_link(db, classroom_id)
    _published_state(db, classroom_id, link, session_id, checking)
    if body.confirmed is not True:
        raise refuse(422, "not_confirmed", UNPUBLISH_NOT_CONFIRMED)
    connection, repo = open_connection(github, link)
    if repo is None:
        if connection["status"] == "unreachable":
            raise refuse(409, "unreachable", UNREACHABLE)
        raise refuse(502, "github", connection["message"] or UNKNOWN)
    token = secrets.token_urlsafe(24)
    now = request.app.state.clock.now().isoformat()
    with transaction(db):  # 쓰기 잠금 안에서 다시 확인한다(두 번 눌러도 한 번, AC17)
        decision = decide(granted.actor, Action.PUBLISH_RUN, load_classroom(classroom_id, db))
        if not decision:
            raise _deny(decision)
        now_link = current_link(db, classroom_id)
        if now_link is None or now_link["id"] != link["id"]:
            raise refuse(409, "stale", STALE)
        state = _published_state(db, classroom_id, now_link, session_id, checking)
        owned = owned_files(db, classroom_id, session_id, state.commit_sha)
        selection = json.dumps({"items": [], "pdf": None, "deck": None, "quizzes": []}, separators=(",", ":"))
        attempt_id = db.execute(
            "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
            "VALUES (?, ?, 'unpublish', ?, ?, ?, ?, ?)",
            (classroom_id, session_id, link["id"], state.folder, selection, token, now),
        ).lastrowid
        runner.reserve(attempt_id)
    runner.submit(
        Job(attempt_id, classroom_id, token, state.folder, link["installation_id"], link["repo_id"], (), "unpublish", owned)
    )
    return JSONResponse({"attempt_id": attempt_id}, status_code=202)


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/publish/attempts/{attempt_id}")
def publish_attempt(session_id: int, attempt_id: int, request: Request, granted: ReadGuard, db: Db):
    classroom_id = granted.resource.id
    row = db.execute(
        "SELECT a.id, a.kind, a.folder, l.repo_name, r.outcome, r.commit_sha, r.error_kind "
        "FROM publish_attempts a JOIN publish_links l ON l.id = a.link_id AND l.classroom_id = a.classroom_id "
        "LEFT JOIN publish_results r ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE a.id = ? AND a.classroom_id = ? AND a.session_id = ?",
        (attempt_id, classroom_id, session_id),
    ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    runner: PublishRunner | None = request.app.state.publish_runner
    if row["outcome"] is None:
        checking = runner is not None and attempt_id in runner.checking
        body: dict = {"state": "checking" if checking else "running"}
    elif row["outcome"] == "succeeded":
        oauth = request.app.state.publish_oauth
        web = WEB_URL if oauth is None else oauth.web_url
        sha, base = row["commit_sha"], f"{web}/{quote(row['repo_name'], safe='/')}"
        ok = SHA.fullmatch(sha) is not None
        body = {
            "state": "succeeded",
            "commit_url": f"{base}/commit/{sha}" if ok else None,
            # 내린 뒤에는 그 폴더가 없어 올라간 위치로 가는 링크를 주지 않는다
            "folder_url": f"{base}/tree/{sha}/{quote(row['folder'], safe='/')}" if ok and row["kind"] != "unpublish" else None,
        }
    else:
        code = row["error_kind"]
        body = {"state": "failed", "error_code": code, "message": {"rate_limit": RATE_LIMITED, "app_key": APP_KEY}.get(code, FAILED)}
    return JSONResponse(body, headers={"Cache-Control": "no-store"})
