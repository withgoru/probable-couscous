"""공개 준비 화면의 목록과 `snapshot`(006 T014, AC8~AC10, AC12, AC13, AC15, AC18, AC21, C2~C4).

`GET /api/classrooms/{id}/sessions/{s}/publish/preview`는 읽기만 한다(GitHub에도 읽기 요청뿐이다). 올리는 일은 T015다.

- 종료된 회차에 연결이 있을 때만 연다. 아니면 409와 `{code, message}`로 거절한다(`not_ended`, `not_connected`).
- 후보는 네 종류다. 거두지 않은 보낸 항목, 슬라이드 PDF, 슬라이드 묶음, 마감한 퀴즈. 퀴즈 값은 `publish_quizzes`가 주는 것(보호 규칙을
  거친 값)만 쓰고 응답 표는 읽지 않는다(C4). 경고는 후보 번호별 참/거짓뿐이다(C7).
- 공개하기를 쓸 수 없는 사유(보관된 강좌, 저장소에 닿을 수 없음, 이미 공개 중)는 `blocked`에 담고 후보는 그대로 준다.
- `compute_snapshot`은 순수 함수다. 공개하기(T015)가 같은 함수로 다시 계산해 다르면 거절한다.
- `selection`(고른 것)의 모양: `{"items": [번호], "pdf": 번호|null, "deck": 번호|null, "quizzes": [번호]}`. T015가 시도에 이 모양으로
  저장하고, 여기서 이전 선택을 읽는다.
"""

import hashlib
import json
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse

from app.authz import Action, Granted, guard
from app.classrooms import load_classroom
from app.config import PUBLISH_NOT_CONFIGURED
from app.db import get_db
from app.decks import live_deck
from app.pdf_links import OUT_OF_RANGE, link_item, live_link
from app.publish_build import (
    BAND_LABELS,
    DECK_REWRITE_SUFFIXES,
    DECK_SENTINEL,
    ChoiceQuiz,
    PublishInputs,
    SentItem,
    build_files,
)
from app.publish_connect import current_link, open_connection
from app.publish_deck import BLOCKED, deck_base_path, prepare_deck
from app.publish_oauth import WEB_URL
from app.publish_paths import UnsafePath, session_folder
from app.publish_privacy import candidate_warnings
from app.publish_quizzes import closed_quizzes, quiz_inputs
from app.publish_state import checking_ids, session_states
from app.sessions import load_session

router = APIRouter()

MAX_FILES = 300
MAX_BYTES = 60 * 1024 * 1024
NOT_ENDED = "수업이 끝난 뒤 공개할 수 있습니다."
NOT_ENDED_AGAIN = "수업이 끝난 뒤 다시 공개할 수 있습니다."
NOT_CONNECTED = "공개하려면 먼저 저장소를 연결하세요."
PDF_BLOCKED = {
    "unreadable": "이 PDF는 읽을 수 없습니다. 다시 올려 주세요.",
    OUT_OF_RANGE: "PDF가 바뀌어 쪽 범위가 문서를 넘습니다. 범위를 다시 지정해 주세요.",
}
PUBLISHING = "다른 화면에서 공개하는 중입니다."
ARCHIVED = "보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다."
PAGES_OFF = "저장소에서 GitHub Pages를 켜야 묶음이 열립니다."
WARNING = "학생 개인 정보로 보이는 내용이 있습니다."
EMPTY = {
    "items": "이 회차에는 보낸 항목이 없습니다.",
    "pdf": "이 회차에는 슬라이드 PDF가 없습니다.",
    "deck": "이 회차에는 슬라이드 묶음이 없습니다.",
    "quizzes": "이 회차에는 퀴즈 결과가 없습니다.",
}

Db = Annotated[sqlite3.Connection, Depends(get_db)]
ReadGuard = Annotated[Granted, Depends(guard(Action.PUBLISH_READ, load_classroom))]


def compute_snapshot(
    db: sqlite3.Connection, classroom_id: int, session_id: int, link_id: int | None
) -> str:
    """목록이 바뀌었는지 알아보는 값. 후보 번호(거두지 않은 항목, 마감한 퀴즈, 살아 있는 PDF·묶음), 회차 `version`과 진행 상태,
    마지막으로 성공한 공개 시도 번호, 지금 연결 번호로 만든다. 글 내용은 넣지 않는다."""
    session = db.execute(
        "SELECT status, version FROM class_sessions WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    ).fetchone()
    pdf, deck = live_link(db, classroom_id, session_id), live_deck(db, classroom_id, session_id)
    items = db.execute(
        "SELECT id FROM session_items WHERE classroom_id = ? AND session_id = ? AND retracted_at IS NULL ORDER BY id",
        (classroom_id, session_id),
    ).fetchall()
    done = db.execute(  # 올리기를 마친 시도가 생기면 그 전 화면의 요청은 낡은 것이다(AC17)
        "SELECT MAX(a.id) AS id FROM publish_attempts a JOIN publish_results r "
        "ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE a.classroom_id = ? AND a.session_id = ? AND r.outcome = 'succeeded'",
        (classroom_id, session_id),
    ).fetchone()
    parts = {
        "session": None if session is None else [session["status"], session["version"]],
        "link": link_id,
        "items": [row["id"] for row in items],
        "quizzes": [row["id"] for row in closed_quizzes(db, classroom_id, session_id)],
        "pdf": None if pdf is None else pdf["id"],
        "deck": None if deck is None else deck["id"],
        "published": done["id"],
    }
    return hashlib.sha256(
        json.dumps(parts, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


@dataclass(frozen=True)
class Previous:
    """지난 공개에서 고른 것과 그 시도의 시각."""

    at: datetime
    items: frozenset[int]
    pdf: int | None
    deck: int | None
    quizzes: frozenset[int]


def _ids(value: object) -> frozenset[int]:
    if not isinstance(value, list):
        return frozenset()
    return frozenset(v for v in value if isinstance(v, int) and not isinstance(v, bool))


def _one(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def parse_selection(raw: str, at: datetime) -> Previous:
    try:
        data = json.loads(raw)
    except ValueError:
        data = None
    data = data if isinstance(data, dict) else {}
    return Previous(
        at,
        _ids(data.get("items")),
        _one(data.get("pdf")),
        _one(data.get("deck")),
        _ids(data.get("quizzes")),
    )


def previous_selection(
    db: sqlite3.Connection, classroom_id: int, session_id: int, commit_sha: str | None
) -> Previous | None:
    """공개됨으로 보이게 한 마지막 성공 시도(공개·다시 공개)가 고른 것."""
    if commit_sha is None:
        return None
    row = db.execute(
        "SELECT a.selection, a.created_at FROM publish_attempts a JOIN publish_results r "
        "ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE a.classroom_id = ? AND a.session_id = ? AND r.outcome = 'succeeded' AND r.commit_sha = ? "
        "AND a.kind IN ('publish', 'republish') ORDER BY a.id DESC LIMIT 1",
        (classroom_id, session_id, commit_sha),
    ).fetchone()
    return (
        None
        if row is None
        else parse_selection(row["selection"], datetime.fromisoformat(row["created_at"]))
    )


def _later(previous: Previous | None, stamp: str | None) -> bool:
    return (
        previous is not None and stamp is not None and datetime.fromisoformat(stamp) > previous.at
    )


def _refuse(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


refuse = _refuse  # 공개하기(T015)가 같은 모양으로 거절한다


def check_ready(session_status: str, published_before: bool, link: sqlite3.Row | None) -> None:
    """종료된 회차에 연결이 있어야 한다. 미리보기와 공개하기가 같은 순서와 문구로 거절한다."""
    if session_status != "ended":
        raise _refuse(409, "not_ended", NOT_ENDED_AGAIN if published_before else NOT_ENDED)
    if link is None:
        raise _refuse(409, "not_connected", NOT_CONNECTED)


def session_folder_for(db: sqlite3.Connection, classroom_id: int, session_id: int, title: str) -> str:
    """회차 폴더. 처음 공개할 때 정한 값이 있으면 그것, 없으면 지금 이름으로 만든다."""
    first = db.execute(
        "SELECT folder FROM publish_attempts WHERE classroom_id = ? AND session_id = ? ORDER BY id LIMIT 1",
        (classroom_id, session_id),
    ).fetchone()
    return first["folder"] if first is not None else session_folder(classroom_id, session_id, title)


def _band(quiz: ChoiceQuiz) -> str | None:
    return None if quiz.correct_band is None else BAND_LABELS[quiz.correct_band]


def _quiz_preview(quiz: object) -> dict:
    if not isinstance(quiz, ChoiceQuiz):
        return {"kind": "short", "prompt": quiz.prompt, "total": quiz.total}
    text = [c.text for c in quiz.choices]
    return {
        "kind": "choice",
        "prompt": quiz.prompt,
        "choices": [{"text": c.text, "correct": c.correct} for c in quiz.choices],
        "distribution": None
        if quiz.distribution is None
        else [
            {"text": text[position], "percent": percent} for position, percent in quiz.distribution
        ],
        "other": None if quiz.other is None else {"percent": quiz.other[1]},
        "correct_percent": quiz.correct_percent,
        "correct_band": _band(quiz),
    }


def _candidate(
    id_: int,
    *,
    checked: bool,
    is_new: bool,
    preview: dict,
    file_count=0,
    bytes_=0,
    warning=None,
    blocked=None,
    **extra,
):
    return {
        "id": id_,
        "checked": checked and blocked is None,
        "is_new": is_new,
        "warning": warning,
        "blocked": blocked,
        "file_count": file_count,
        "bytes": bytes_,
        "preview": preview,
        **extra,
    }


def _section(kind: str, candidates: list[dict], **extra) -> dict:
    return {"empty_message": None if candidates else EMPTY[kind], "candidates": candidates, **extra}


def _deck_bytes(files, base: str) -> int:
    base_bytes, total = base.encode("ascii"), 0
    for f in files:
        total += len(f.data)
        if f.path.endswith(DECK_REWRITE_SUFFIXES):
            total += f.data.count(DECK_SENTINEL) * (len(base_bytes) - len(DECK_SENTINEL))
    return total


@router.get("/api/classrooms/{classroom_id}/sessions/{session_id}/publish/preview")
def publish_preview(session_id: int, request: Request, granted: ReadGuard, db: Db):
    classroom_id = granted.resource.id
    github, oauth = request.app.state.publish_github, request.app.state.publish_oauth
    if github is None:
        raise HTTPException(status_code=503, detail=PUBLISH_NOT_CONFIGURED)
    load_session(db, classroom_id, session_id)  # 이 강좌의 회차가 아니면 404
    session = db.execute(
        "SELECT title, status, version, started_at FROM class_sessions WHERE id = ? AND classroom_id = ?",
        (session_id, classroom_id),
    ).fetchone()
    link = current_link(db, classroom_id)
    state = session_states(db, classroom_id, None if link is None else link["id"], checking_ids(request)).get(session_id)
    published_before = state is not None and state.last_published_at is not None
    check_ready(session["status"], published_before, link)

    connection, repo = open_connection(github, link)
    pages = repo.pages() if repo is not None else None
    pages_state = "unknown" if pages is None else pages.state
    previous = previous_selection(
        db, classroom_id, session_id, state.commit_sha if published_before else None
    )

    folder = session_folder_for(db, classroom_id, session_id, session["title"])
    started = (
        None if session["started_at"] is None else datetime.fromisoformat(session["started_at"])
    )

    def document(**inputs) -> int:
        return len(build_files(PublishInputs(folder, session["title"], started, **inputs))[0].data)

    base_size = document()
    warnings = candidate_warnings(db, classroom_id, session_id)

    items = []
    for row in db.execute(
        "SELECT id, body, url, created_at FROM session_items WHERE classroom_id = ? AND session_id = ? "
        "AND retracted_at IS NULL ORDER BY id",
        (classroom_id, session_id),
    ):
        flagged = warnings.items.get(row["id"], False)
        checked = row["id"] in previous.items if previous is not None else True
        items.append(
            _candidate(
                row["id"],
                checked=checked and not flagged,
                is_new=_later(previous, row["created_at"]),
                preview={"text": row["body"], "url": row["url"]},
                bytes_=document(items=(SentItem(text=row["body"], url=row["url"]),)) - base_size,
                warning=WARNING if flagged else None,
            )
        )

    link_row = live_link(db, classroom_id, session_id)
    pdfs = []
    if link_row is not None:
        linked = link_item(link_row)
        pdfs.append(
            _candidate(
                linked["link_id"],
                checked=previous is not None and previous.pdf == linked["link_id"],
                is_new=_later(previous, link_row["created_at"]),
                preview={
                    "name": linked["original_name"],
                    "size_bytes": linked["size_bytes"],
                    "first_page": linked["first_page"],
                    "last_page": linked["last_page"],
                },
                file_count=1,
                bytes_=linked["size_bytes"] or 0,
                blocked=PDF_BLOCKED.get(linked["status"]),
                needs_notes_confirmation=True,
            )
        )

    deck = live_deck(db, classroom_id, session_id)
    decks = []
    if deck is not None:
        prepared = prepare_deck(request.app.state.deck_store, classroom_id, deck["id"])
        blocked, count, size = prepared.blocked, 0, 0
        if blocked is None:
            try:
                site = pages.url if pages is not None and pages.state == "on" else None
                size = _deck_bytes(prepared.files, deck_base_path(folder, connection["repo"], site))
                count = prepared.file_count
            except UnsafePath:
                blocked = BLOCKED
        decks.append(
            _candidate(
                deck["id"],
                checked=previous is not None and previous.deck == deck["id"],
                is_new=_later(previous, deck["uploaded_at"]),
                preview={
                    "name": deck["original_name"],
                    "slide_count": deck["slide_count"],
                    "file_count": count,
                    "size_bytes": size,
                },
                file_count=count,
                bytes_=size,
                blocked=blocked,
            )
        )

    quizzes = []
    closed = {row["id"]: row for row in closed_quizzes(db, classroom_id, session_id)}
    ids = sorted(closed)
    for quiz_id, quiz in zip(ids, quiz_inputs(db, classroom_id, session_id, ids), strict=True):
        flagged = warnings.quizzes.get(quiz_id, False)
        stamp = db.execute("SELECT closed_at FROM quizzes WHERE id = ?", (quiz_id,)).fetchone()[
            "closed_at"
        ]
        quizzes.append(
            _candidate(
                quiz_id,
                checked=previous is not None and quiz_id in previous.quizzes and not flagged,
                is_new=_later(previous, stamp),
                preview=_quiz_preview(quiz),
                bytes_=document(quizzes=(quiz,)) - base_size,
                warning=WARNING if flagged else None,
            )
        )

    blocked = None
    if granted.resource.status == "archived":
        blocked = ARCHIVED
    elif connection["status"] == "unreachable":
        blocked = connection["message"]
    elif state is not None and state.state in ("publishing", "checking"):
        blocked = PUBLISHING

    web = WEB_URL if oauth is None else oauth.web_url
    body = {
        "session": {
            "id": session_id,
            "title": session["title"],
            "status": session["status"],
            "version": session["version"],
            "started_at": session["started_at"],
        },
        "state": "none" if state is None else state.state,
        "republish": previous is not None,
        "last_published_at": None if state is None else state.last_published_at,
        "blocked": blocked,
        "repo": {
            "name": connection["repo"],
            **{k: v for k, v in connection.items() if k != "repo"},
        },
        "repo_url": f"{web}/{quote(connection['repo'], safe='/')}",
        "pages": {"state": pages_state},
        "limits": {"max_files": MAX_FILES, "max_bytes": MAX_BYTES},
        "document": {"file_count": 1, "bytes": base_size},
        "items": _section("items", items),
        "pdf": _section("pdf", pdfs),
        "deck": _section(
            "deck", decks, message=PAGES_OFF if decks and pages_state != "on" else None
        ),
        "quizzes": _section("quizzes", quizzes),
        "snapshot": compute_snapshot(db, classroom_id, session_id, link["id"]),
    }
    return JSONResponse(body, headers={"Cache-Control": "no-store"})
