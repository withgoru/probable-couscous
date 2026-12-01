"""채팅 글 저장·읽기와 보는 사람별 모양(004 plan "인터페이스").

보는 사람마다 글의 모양이 다르다.
- 교수(`professor`): 학생 글에 공개 시각(`pending_until`)까지. 교수 화면은 대기 중인 글도 본다(AC13).
- 쓴 학생 본인(`author`): 자기 글에 `mine`과 공개 시각("곧 모두에게 보입니다", AC2).
- 모두(`public`): 다른 학생·프로젝터. 닉네임·내용·시각만. 멤버십 번호는 싣지 않는다(C7).
교수 글은 누구에게나 `{id, author: "professor", body, at}`이다.
"""

import sqlite3
from datetime import datetime
from typing import Literal

from app.chat_core import is_hidden

Viewer = Literal["professor", "author", "public"]

_SELECT = (
    "SELECT m.id, m.classroom_id, m.session_id, m.author_kind, m.membership_id, m.github_id, m.body, m.client_key, "
    "m.created_at, m.visible_at, mb.nickname FROM chat_messages m "
    "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id"
)


def insert_message(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    author_kind: str,
    membership_id: int | None,
    github_id: int | None,
    body: str,
    client_key: str,
    now: datetime,
    visible_at: datetime,
) -> int:
    """글 한 개를 쓴다. 부르는 쪽의 쓰기 트랜잭션 안에서 부른다."""
    return db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, body, client_key, "
        "created_at, visible_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            classroom_id,
            session_id,
            author_kind,
            membership_id,
            github_id,
            body,
            client_key,
            now.isoformat(),
            visible_at.isoformat(),
        ),
    ).lastrowid


def load_message(db: sqlite3.Connection, message_id: int) -> sqlite3.Row | None:
    return db.execute(_SELECT + " WHERE m.id = ?", (message_id,)).fetchone()


def find_press(
    db: sqlite3.Connection, session_id: int, author_kind: str, author_ref: int, client_key: str
) -> sqlite3.Row | None:
    """같은 작성자의 같은 누름(`client_key`)으로 이미 쓴 글. 다시 누르면 이 글을 돌려준다."""
    column = "membership_id" if author_kind == "student" else "github_id"
    return db.execute(
        _SELECT + f" WHERE m.session_id = ? AND m.author_kind = ? AND m.{column} = ? AND m.client_key = ?",
        (session_id, author_kind, author_ref, client_key),
    ).fetchone()


def hidden(db: sqlite3.Connection, message_id: int) -> bool:
    """지금 숨겨져 있는지(관리 기록의 마지막 행, C6)."""
    actions = db.execute("SELECT action FROM chat_moderation WHERE message_id = ? ORDER BY id", (message_id,))
    return is_hidden(r["action"] for r in actions)


def view(row: sqlite3.Row, viewer: Viewer) -> dict:
    """보는 사람에게 보낼 글 한 개."""
    if row["author_kind"] == "professor":
        return {"id": row["id"], "author": "professor", "body": row["body"], "at": row["created_at"]}
    shaped = {
        "id": row["id"],
        "author": "student",
        "nickname": row["nickname"],
        "body": row["body"],
        "at": row["created_at"],
    }
    if viewer == "author":
        shaped["mine"] = True
    if viewer in ("author", "professor"):
        shaped["pending_until"] = row["visible_at"]
    return shaped
