"""007 T013: 강좌 설정 탭의 채팅 금칙어 관리(AC14). 교수 전용(`chat.words`).

- `GET|POST /api/classrooms/{id}/chat-words`, `DELETE …/chat-words/{w}`.
- 라우트는 `class_access.guard_class`로 건다(학생에게 AC30 문구 403이 나가게, chat.py와 같다).
- 낱말은 `tidy_text`(NFC, 브라우저 `trim()`과 같은 공백 제거)로 정리한 뒤 2~50자(코드 포인트)만 받는다. 중복은 `word_key`로 본다.
- 보관된 강좌는 목록만 볼 수 있다: 권한 판단은 허용하고 쓰기 409는 여기서 거절한다(roster·sessions와 같은 자리).
- 지우기는 `removed_at`만 쓴다(C6). 기록(`events`)에는 낱말 번호만 남기고 원문은 남기지 않는다.
"""

import sqlite3
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel

from app import events
from app.authz import Action, Granted
from app.chat_core import tidy_text
from app.chat_filter import MAX_WORDS, word_key
from app.class_access import guard_class
from app.classrooms import load_classroom
from app.clock import Clock
from app.db import get_db, transaction

router = APIRouter()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
WordsGuard = Annotated[Granted, Depends(guard_class(Action.CHAT_WORDS, load_classroom))]

BAD_LENGTH = "금칙어는 2~50자로 입력해 주세요."
DUPLICATE = "이미 등록된 금칙어입니다."
TOO_MANY = "금칙어는 강좌당 100개까지 등록할 수 있습니다."
ARCHIVED = "보관된 강좌에서는 금칙어를 바꿀 수 없습니다. 목록만 볼 수 있습니다."
NOT_FOUND = "찾을 수 없는 금칙어입니다."


class NewWord(BaseModel):
    word: object = None  # 형식 검사는 직접 해서 한국어 안내를 준다


def _clock(request: Request) -> Clock:
    return request.app.state.clock


def _live_count(db: sqlite3.Connection, classroom_id: int) -> int:
    (count,) = db.execute(
        "SELECT COUNT(*) FROM chat_filter_words WHERE classroom_id = ? AND removed_at IS NULL", (classroom_id,)
    ).fetchone()
    return count


@router.get("/api/classrooms/{classroom_id}/chat-words")
def list_words(granted: WordsGuard, db: Db):
    rows = db.execute(
        "SELECT id, word FROM chat_filter_words WHERE classroom_id = ? AND removed_at IS NULL ORDER BY id",
        (granted.resource.id,),
    ).fetchall()
    return {"words": [{"id": r["id"], "word": r["word"]} for r in rows]}


@router.post("/api/classrooms/{classroom_id}/chat-words", status_code=201)
def add_word(body: NewWord, granted: WordsGuard, db: Db, request: Request):
    classroom_id = granted.resource.id
    if granted.resource.status != "active":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    word = tidy_text(body.word)
    if word is None or not 2 <= len(word) <= 50:
        raise HTTPException(status_code=422, detail=BAD_LENGTH)
    key = word_key(word)
    now = _clock(request).now()
    with transaction(db):
        # 쓰기 잠금을 얻은 뒤 센다: 동시에 온 101번째 등록이 둘 다 통과하지 못한다(DB 트리거가 한 번 더 막는다)
        status = db.execute("SELECT status FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()["status"]
        if status != "active":
            raise HTTPException(status_code=409, detail=ARCHIVED)
        taken = db.execute(
            "SELECT 1 FROM chat_filter_words WHERE classroom_id = ? AND word_key = ? AND removed_at IS NULL",
            (classroom_id, key),
        ).fetchone()
        if taken is not None:
            raise HTTPException(status_code=409, detail=DUPLICATE)
        if _live_count(db, classroom_id) >= MAX_WORDS:
            raise HTTPException(status_code=409, detail=TOO_MANY)
        cursor = db.execute(
            "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref) "
            "VALUES (?, ?, ?, ?, 'professor', ?)",
            (classroom_id, word, key, now.isoformat(), granted.actor.github_id),
        )
        word_id = cursor.lastrowid
        events.record_event(
            db, classroom_id, "chat_word_added", "professor", granted.actor.github_id, None, {"word_id": word_id}, now
        )
    return {"word": {"id": word_id, "word": word}}


@router.delete("/api/classrooms/{classroom_id}/chat-words/{word_id}")
def remove_word(word_id: int, granted: WordsGuard, db: Db, request: Request):
    classroom_id = granted.resource.id
    if granted.resource.status != "active":
        raise HTTPException(status_code=409, detail=ARCHIVED)
    now = _clock(request).now()
    with transaction(db):
        status = db.execute("SELECT status FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()["status"]
        if status != "active":
            raise HTTPException(status_code=409, detail=ARCHIVED)
        changed = db.execute(
            "UPDATE chat_filter_words SET removed_at = ?, removed_by_ref = ? "
            "WHERE id = ? AND classroom_id = ? AND removed_at IS NULL",
            (now.isoformat(), granted.actor.github_id, word_id, classroom_id),
        ).rowcount
        if changed != 1:
            raise HTTPException(status_code=404, detail=NOT_FOUND)
        events.record_event(
            db, classroom_id, "chat_word_removed", "professor", granted.actor.github_id, None, {"word_id": word_id}, now
        )
    return {"id": word_id, "removed": True}
