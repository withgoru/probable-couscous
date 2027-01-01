"""012 소스 저장소의 미리 보기와 비파괴 동기화(T008·T009, plan "인터페이스", AC3·AC6~AC11·AC15, C2·C3·C6·C12·C13).

흐름
1. 읽기 전용 토큰으로 기본 브랜치의 가장 새 산출물과, 그 커밋의 회차 목록(`classroom.json` 또는 폴더 규칙)을 읽는다.
2. 산출물을 임시 폴더에 받아 검사한다(T006·T007). 임시 파일은 요청이 끝나면 지운다.
3. 회차마다 할 일을 정한다. 미리 보기는 여기서 끝나고 DB와 묶음 파일을 바꾸지 않는다.
4. 동기화는 회차를 하나씩 반영한다. 회차 하나가 실패해도 다른 회차는 간다(AC11). 압축 풀기는 쓰기 잠금 밖에서 하고,
   바꾸는 순간의 트랜잭션에서 회차 상태를 다시 본다. 끝에 실행과 항목을 추가한다(C6).

회차와 수업 기록은 지우지 않는다. 지우는 것은 바뀐 묶음의 이전 파일과, 이번에 만들다 실패한 빈 회차뿐이다.
"""

from __future__ import annotations

import logging
import shutil
import sqlite3
import tempfile
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app import publish_connect as publish
from app.authz import Action, Granted, decide
from app.classrooms import load_classroom
from app.db import transaction
from app.decks import live_deck, record_deck, reset_position
from app.events import record_event
from app.pdf_links import live_link
from app.publish_github import PublishError
from app.realtime import publish_class
from app.sessions import TITLE_MAX
from app.slidev_source_connect import BASE, UNREACHABLE, RunGuard, _failure, current_source
from app.slidev_source_github import Artifact, SourceRepo, open_source
from app.slidev_source_inspect import (
    MANIFEST_NAME,
    DeckInspection,
    ManifestError,
    SourceEntry,
    SourcePlan,
    ZipSafetyError,
    inspect_artifact_zip,
    plan_from_repo_files,
)

log = logging.getLogger(__name__)
router = APIRouter()

ARTIFACT_NAME = "classroom-decks"  # GitHub Actions `upload-artifact`의 name
MANIFEST_MAX_BYTES = 1024 * 1024

NOT_CONNECTED = "연결된 Slidev 소스 저장소가 없습니다. 먼저 저장소를 연결해 주세요."
BUSY = "동기화가 진행 중입니다. 끝난 뒤 다시 눌러 주세요."
NO_ARTIFACT = (
    f"가져올 산출물이 없습니다. 저장소의 기본 브랜치에서 GitHub Actions를 실행해 {ARTIFACT_NAME} 산출물을 만들어 주세요."
)
NO_SESSIONS = "저장소에서 회차를 찾지 못했습니다. sessions/01-이름/slides.md 폴더를 두거나 classroom.json을 확인해 주세요."
TOO_LARGE = "산출물이 너무 큽니다. {mb}MB 이하가 되도록 나누거나 줄여 주세요."
EXPIRED = "산출물의 보관 기간이 지났습니다. GitHub Actions를 다시 실행해 주세요."
MESSAGES = {
    "deferred_live": "수업 중인 회차라 갱신을 보류했습니다.",
    "deferred_pdf": "PDF를 수업 슬라이드로 쓰는 회차라 갱신을 보류했습니다.",
}
SAVE_FAILED = "이 회차의 묶음을 저장하지 못했습니다. 다시 동기화해 주세요."


class SourceError(Exception):
    """실행 전체를 멈추는 실패. `kind`는 기록의 `error_kind`다."""

    def __init__(self, status: int, kind: str, message: str) -> None:
        super().__init__(kind)
        self.status, self.kind, self.message = status, kind, message


@dataclass
class Item:
    entry: SourceEntry
    action: str
    session_id: int | None = None
    deck_id: int | None = None
    reason: str | None = None
    message: str | None = None

    def set(self, action: str, reason: str | None = None, message: str | None = None) -> Item:
        self.action, self.reason = action, reason
        self.message = message or MESSAGES.get(action)
        return self


@dataclass
class Fetched:
    artifact: Artifact
    zip_path: Path
    plan: SourcePlan
    results: dict[str, DeckInspection]


# ---- 읽기


def _plan(repo: SourceRepo, commit_sha: str) -> SourcePlan:
    blobs = repo.file_blobs(commit_sha)
    files = dict.fromkeys(blobs, b"")
    if MANIFEST_NAME in blobs:
        sha, size = blobs[MANIFEST_NAME]
        if size > MANIFEST_MAX_BYTES:
            raise ManifestError(MANIFEST_NAME, "파일이 너무 큽니다.")
        files[MANIFEST_NAME] = repo.blob(sha)
    return plan_from_repo_files(files)


@contextmanager
def _fetched(request: Request, link: sqlite3.Row) -> Iterator[Fetched]:
    github, _ = publish._configured(request)
    settings = request.app.state.settings
    root = request.app.state.deck_store.root
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".sync-", dir=root) as folder:
        try:
            repo = open_source(github, link["installation_id"], link["repo_id"], **request.app.state.slidev_source_options)
            artifact = repo.latest_artifact(ARTIFACT_NAME)
            if artifact is None:
                raise SourceError(422, "no_artifact", NO_ARTIFACT)
            plan = _plan(repo, artifact.commit_sha)
            if not plan.entries:
                raise SourceError(422, "no_sessions", NO_SESSIONS)
            zip_path = repo.download_artifact(artifact.id, Path(folder), max_bytes=settings.deck_max_bytes)
            inspected = inspect_artifact_zip(
                zip_path,
                plan=plan,
                max_zip_bytes=settings.deck_max_bytes,
                max_unzipped_bytes=settings.deck_max_unzipped_bytes,
                max_files=settings.deck_max_files,
            )
        except PublishError as err:
            raise SourceError(502, err.code, _message(err, settings.deck_max_bytes)) from None
        except ManifestError as err:
            raise SourceError(422, "manifest", str(err)) from None
        except ZipSafetyError as err:
            raise SourceError(422, err.reason_code, str(err)) from None
        yield Fetched(artifact, zip_path, plan, inspected.results)


def _message(err: PublishError, limit: int) -> str:
    if err.code == "too_large":
        return TOO_LARGE.format(mb=limit // (1024 * 1024))
    if err.code == "expired":
        return EXPIRED
    if err.code in ("actions_permission", "app_key", "rate_limit"):
        return _failure(err)[1]
    return UNREACHABLE


def _member(zip_path: Path, name: str) -> Path:
    """검사를 지난 안쪽 zip 하나를 바깥 zip 옆에 풀어 둔다. 이름은 저장 경로에 쓰지 않는다."""
    with (
        tempfile.NamedTemporaryFile(dir=zip_path.parent, suffix=".zip", delete=False) as out,
        zipfile.ZipFile(zip_path) as outer,
        outer.open(name) as source,
    ):
        shutil.copyfileobj(source, out)
    return Path(out.name)


# ---- 판단


def _mapped(db: sqlite3.Connection, classroom_id: int, source_key: str) -> sqlite3.Row | None:
    return db.execute(
        "SELECT s.id, s.status FROM slidev_session_links l "
        "JOIN class_sessions s ON s.id = l.session_id AND s.classroom_id = l.classroom_id "
        "WHERE l.classroom_id = ? AND l.source_key = ?",
        (classroom_id, source_key),
    ).fetchone()


def _held(db: sqlite3.Connection, classroom_id: int, session: sqlite3.Row) -> str | None:
    """지금 이 회차를 덮어쓰면 안 되는 까닭."""
    if session["status"] == "live":
        return "deferred_live"
    pdf = live_link(db, classroom_id, session["id"])
    return "deferred_pdf" if pdf is not None and pdf["as_slides"] else None


def _judge(request: Request, db: sqlite3.Connection, classroom_id: int, fetched: Fetched, entry: SourceEntry) -> Item:
    """DB와 묶음 파일을 바꾸지 않고 이 회차에 할 일을 정한다."""
    store = request.app.state.deck_store
    item = Item(entry, "added")
    session = _mapped(db, classroom_id, entry.source_key)
    if session is not None:
        item.session_id = session["id"]
    result = fetched.results[entry.source_key]
    if result.status != "ok":
        return item.set(result.status, result.reason_code, result.message)
    if session is None:
        return item
    held = _held(db, classroom_id, session)
    if held:
        return item.set(held)
    deck = live_deck(db, classroom_id, session["id"])
    if deck is None or not store.exists(classroom_id, deck["id"]):
        return item.set("updated")
    inner = _member(fetched.zip_path, entry.artifact)
    try:
        same = store.same_content(classroom_id, deck["id"], inner)
    except (ValueError, OSError):
        return item.set("blocked_invalid", "bad_deck", SAVE_FAILED)
    finally:
        inner.unlink(missing_ok=True)
    if same:
        item.deck_id = deck["id"]
        return item.set("unchanged")
    return item.set("updated")


# ---- 반영


def _stopped(db: sqlite3.Connection, granted: Granted, link_id: int) -> str | None:
    """받는 사이에 강좌가 보관됐거나 연결이 바뀌었으면 더 반영하지 않는다."""
    classroom_id = granted.resource.id
    if not decide(granted.actor, Action.SLIDEV_SYNC_RUN, load_classroom(classroom_id, db)):
        return "archived"
    current = current_source(db, classroom_id)
    return None if current is not None and current["id"] == link_id else "link_changed"


def _apply(
    request: Request, db: sqlite3.Connection, granted: Granted, link_id: int, fetched: Fetched, item: Item
) -> str | None:
    """`added`·`updated` 하나를 반영한다. 묶음 행을 '지운 상태'로 넣고, 풀고, 한 트랜잭션에서 살린다(002와 같은 순서).

    푸는 사이에 강좌가 보관됐거나 연결이 바뀌었으면 반영하지 않고 그 까닭을 돌려준다."""
    classroom_id = granted.resource.id
    store, clock = request.app.state.deck_store, request.app.state.clock
    now = clock.now().isoformat()
    entry = item.entry
    inner = _member(fetched.zip_path, entry.artifact)
    created = item.session_id is None
    deck_id = old = None
    done = False
    changed = None
    try:
        with transaction(db):
            if created:
                title = entry.title[:TITLE_MAX].strip() or entry.source_key[:TITLE_MAX]
                (last,) = db.execute(
                    "SELECT COALESCE(MAX(sort_order), 0) FROM class_sessions WHERE classroom_id = ?", (classroom_id,)
                ).fetchone()
                item.session_id = db.execute(
                    "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, ?, ?, ?)",
                    (classroom_id, title, last + 1, now),
                ).lastrowid
                db.execute(
                    "INSERT INTO slidev_session_links(classroom_id, source_key, session_id) VALUES (?, ?, ?)",
                    (classroom_id, entry.source_key, item.session_id),
                )
            deck_id = db.execute(
                "INSERT INTO decks(classroom_id, session_id, original_name, slide_count, size_bytes, uploaded_at, "
                "removed_at) VALUES (?, ?, ?, 1, ?, ?, ?)",
                (classroom_id, item.session_id, Path(entry.artifact).name[:120], inner.stat().st_size, now, now),
            ).lastrowid
        meta = store.install(classroom_id, deck_id, inner)
        with transaction(db):
            stopped = _stopped(db, granted, link_id)
            if stopped:
                return stopped
            session = _mapped(db, classroom_id, entry.source_key)
            if session is None or session["id"] != item.session_id:
                item.session_id = None
                item.set("blocked_invalid", "session_gone", SAVE_FAILED)
                return None
            held = _held(db, classroom_id, session)
            if held:
                item.set(held)
                return None
            old = live_deck(db, classroom_id, item.session_id)
            if old is not None:
                db.execute("UPDATE decks SET removed_at = ? WHERE id = ?", (now, old["id"]))
            # 새 행은 decks.public 기본값 0(비공개)이다(AC3)
            db.execute("UPDATE decks SET slide_count = ?, removed_at = NULL WHERE id = ?", (meta.slide_count, deck_id))
            position = db.execute(
                "SELECT current_slide FROM class_sessions WHERE id = ? AND classroom_id = ?",
                (item.session_id, classroom_id),
            ).fetchone()
            if position["current_slide"] > meta.slide_count:  # AC8: 마지막 쪽으로
                reset_position(db, classroom_id, item.session_id)
                db.execute(
                    "UPDATE class_sessions SET current_slide = ? WHERE id = ? AND classroom_id = ?",
                    (meta.slide_count, item.session_id, classroom_id),
                )
            if created:
                record_event(db, classroom_id, "session_created", "professor", granted.actor.github_id, None,
                             {"session_id": item.session_id}, clock.now())
            record_deck(db, granted, "deck_uploaded", item.session_id, deck_id, clock)
            changed = db.execute(
                "SELECT status, version FROM class_sessions WHERE id = ? AND classroom_id = ?",
                (item.session_id, classroom_id),
            ).fetchone()
        item.deck_id, done = deck_id, True
    finally:
        inner.unlink(missing_ok=True)
        if not done and _discard(db, store, classroom_id, deck_id, item.session_id if created else None):
            item.session_id = None
    publish_class(request, classroom_id, "session.updated", session_id=item.session_id,
                  status=changed["status"], version=changed["version"])
    if old is not None:
        store.remove(classroom_id, old["id"])
    return None


def _discard(db, store, classroom_id: int, deck_id: int | None, new_session: int | None) -> bool:
    """반영하지 못한 묶음과, 그것 때문에 만든 빈 회차를 지운다. 그사이 시작한 회차는 남긴다. 회차를 지웠으면 참."""
    if deck_id is not None:
        store.remove(classroom_id, deck_id)
    with transaction(db):
        if deck_id is not None:
            db.execute("DELETE FROM decks WHERE id = ? AND removed_at IS NOT NULL", (deck_id,))
        if new_session is None:
            return False
        return (
            db.execute(
                "DELETE FROM class_sessions WHERE id = ? AND classroom_id = ? AND status = 'scheduled' "
                "AND first_started_at IS NULL AND NOT EXISTS (SELECT 1 FROM decks WHERE session_id = class_sessions.id)",
                (new_session, classroom_id),
            ).rowcount
            > 0
        )


# ---- 기록과 응답


def _counts(items: list[Item]) -> dict[str, int]:
    found = dict.fromkeys(("added", "updated", "deferred", "blocked", "unchanged"), 0)
    for item in items:
        found[item.action.split("_")[0]] += 1
    return found


def _record(
    db: sqlite3.Connection, classroom_id: int, link_id: int, now: str, items: list[Item],
    artifact: Artifact | None, error_kind: str | None,
) -> dict:
    counts = _counts(items)
    if error_kind is not None or (items and counts["blocked"] == len(items)):
        status = "failed"
    else:
        status = "partial" if counts["blocked"] else "ok"
    with transaction(db):
        run_id = db.execute(
            "INSERT INTO slidev_sync_runs(classroom_id, link_id, commit_sha, artifact_run_id, status, added_count, "
            "updated_count, deferred_count, blocked_count, error_kind, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (classroom_id, link_id, artifact and artifact.commit_sha, artifact and artifact.run_id, status,
             counts["added"], counts["updated"], counts["deferred"], counts["blocked"], error_kind, now),
        ).lastrowid
        db.executemany(
            "INSERT INTO slidev_sync_items(classroom_id, run_id, source_key, session_id, deck_id, action, "
            "reason_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [(classroom_id, run_id, i.entry.source_key, i.session_id, i.deck_id, i.action, i.reason, now)
             for i in items],
        )
    return {"id": run_id, "status": status, "error_kind": error_kind}


def _body(artifact: Artifact, items: list[Item], **extra) -> JSONResponse:
    return JSONResponse(
        {
            "commit_sha": artifact.commit_sha,
            "artifact_run_id": artifact.run_id,
            "items": [
                {"source_key": i.entry.source_key, "title": i.entry.title, "action": i.action,
                 "session_id": i.session_id, "reason": i.reason, "message": i.message}
                for i in items
            ],
            "counts": _counts(items),
            **extra,
        },
        headers={"Cache-Control": "no-store"},
    )


def _link(request: Request, db: sqlite3.Connection, classroom_id: int) -> sqlite3.Row:
    publish._configured(request)
    link = current_source(db, classroom_id)
    if link is None:
        raise HTTPException(status_code=409, detail=NOT_CONNECTED)
    return link


@router.post(BASE + "/preview")
def preview(request: Request, granted: RunGuard, db: publish.Db):
    classroom_id = granted.resource.id
    link = _link(request, db, classroom_id)
    try:
        with _fetched(request, link) as fetched:
            items = [_judge(request, db, classroom_id, fetched, e) for e in fetched.plan.entries]
            return _body(fetched.artifact, items)
    except SourceError as err:
        raise HTTPException(status_code=err.status, detail=err.message) from None


@router.post(BASE + "/sync")
def synchronize(request: Request, granted: RunGuard, db: publish.Db):
    classroom_id = granted.resource.id
    link = _link(request, db, classroom_id)
    busy = request.app.state.slidev_sync_busy
    with request.app.state.slidev_sync_lock:
        if classroom_id in busy:
            raise HTTPException(status_code=409, detail=BUSY)
        busy.add(classroom_id)
    try:
        return _run(request, db, granted, link)
    finally:
        busy.discard(classroom_id)


def _run(request: Request, db: sqlite3.Connection, granted: Granted, link: sqlite3.Row) -> JSONResponse:
    classroom_id = granted.resource.id
    now = request.app.state.clock.now().isoformat()
    items: list[Item] = []
    stopped = None
    try:
        with _fetched(request, link) as fetched:
            for entry in fetched.plan.entries:
                stopped = _stopped(db, granted, link["id"])
                if stopped:
                    break
                item = _judge(request, db, classroom_id, fetched, entry)
                if item.action in ("added", "updated"):
                    try:
                        stopped = _apply(request, db, granted, link["id"], fetched, item)
                    except Exception:  # 한 회차의 실패가 다른 회차를 막지 않는다(AC11)
                        log.exception("동기화 항목을 저장하지 못했습니다(강좌 %s)", classroom_id)
                        item.set("blocked_invalid", "save_failed", SAVE_FAILED)
                if stopped:
                    break
                items.append(item)
            run = _record(db, classroom_id, link["id"], now, items, fetched.artifact, stopped)
            return _body(fetched.artifact, items, run=run)
    except SourceError as err:
        _record(db, classroom_id, link["id"], now, [], None, err.kind)
        raise HTTPException(status_code=err.status, detail=err.message) from None
