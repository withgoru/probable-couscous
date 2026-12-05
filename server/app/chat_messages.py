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
# 회차 글 목록을 받는 사람(T007). replay = 끝난 회차 다시 보기(공개되고 숨기지 않은 글만, AC8)
ListViewer = Literal["professor", "student", "projector", "replay"]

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


def _shape(
    row: sqlite3.Row, viewer: ListViewer, hidden_now: bool, now: datetime, membership_id: int | None
) -> dict | None:
    """보는 사람에게 보일 글 한 개, 보이지 않으면 None. 모든 목록이 이 규칙 하나를 쓴다.

    - professor: 모든 글. 학생 글에 공개 시각과 숨김 여부(숨긴 글도 원문까지, AC15).
    - student: 공개되고 숨기지 않은 글(내 글은 `mine`), 아직 공개 전인 내 글(공개 시각, AC2),
      숨겨진 내 글은 내용 없는 항목(AC17). 남의 대기 글·숨긴 글은 없다.
    - projector: 공개되고 숨기지 않은 글만(AC21).
    - replay: 끝난 회차 다시 보기. 공개되고 숨기지 않은 글만, 내 글은 `mine`(AC8).
    """
    is_public = datetime.fromisoformat(row["visible_at"]) <= now
    own = membership_id is not None and row["membership_id"] == membership_id
    if viewer == "professor":
        item = view(row, "professor")
        if row["author_kind"] == "student":
            item["hidden"] = hidden_now
        return item
    if own and viewer in ("student", "replay"):
        if hidden_now:
            return {"id": row["id"], "hidden": True, "mine": True} if viewer == "student" else None
        if is_public:
            return {**view(row, "public"), "mine": True}
        return view(row, "author") if viewer == "student" else None
    if is_public and not hidden_now:
        return view(row, "public")
    return None


def session_messages(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    viewer: ListViewer,
    now: datetime,
    membership_id: int | None = None,
) -> list[dict]:
    """회차의 모든 글 목록(쓴 순서). 교수 화면, 관리 페이지, 끝난 회차 다시 보기가 쓴다(AC8, AC12).

    숨김 상태는 한 번에 읽는다(글마다 읽지 않는다, plan 위험 2). 보이는 규칙은 `_shape`.
    """
    rows = db.execute(
        _SELECT + " WHERE m.classroom_id = ? AND m.session_id = ? ORDER BY m.id", (classroom_id, session_id)
    ).fetchall()
    # 회차의 글을 거쳐 읽는다(회차 색인 → 글 번호 색인). 관리 기록 표만 거르면 모든 강좌의 기록을 훑는다(리뷰)
    actions: dict[int, list[str]] = {}
    for r in db.execute(
        "SELECT cm.message_id, cm.action FROM chat_messages m "
        "JOIN chat_moderation cm ON cm.message_id = m.id AND cm.classroom_id = m.classroom_id "
        "WHERE m.classroom_id = ? AND m.session_id = ? ORDER BY cm.id",
        (classroom_id, session_id),
    ):
        actions.setdefault(r["message_id"], []).append(r["action"])
    shaped: list[dict] = []
    for row in rows:
        hidden_now = is_hidden(actions.get(row["id"], ()))  # 마지막 기록이 상태다(C6). 모르는 기록은 오류
        item = _shape(row, viewer, hidden_now, now, membership_id)
        if item is not None:
            shaped.append(item)
    return shaped


# 학생·프로젝터가 다시 받을 때의 글 수(AC34, AC21). 그보다 오래된 글은 학생 화면의 '이전 글 더 보기'로 받는다
RECENT_LIMIT = 30

# 글마다 마지막 관리 기록 하나(숨김 상태, C6). `chat_moderation_latest (message_id, id)` 색인으로 한 행만 읽는다
_LATEST_ACTION = (
    "(SELECT cm.action FROM chat_moderation cm WHERE cm.message_id = m.id AND cm.classroom_id = m.classroom_id "
    "ORDER BY cm.id DESC LIMIT 1) AS latest_action"
)


def recent_query(before: bool = False) -> str:
    """회차의 글을 번호 역순으로, 마지막 관리 기록과 함께 읽는 질의(`chat_messages_session_order` 색인).

    `before`면 세 번째 인자보다 번호가 작은 글만 읽는다(이전 글 더 보기, T030).
    """
    return (
        _SELECT.replace(" FROM chat_messages m", ", " + _LATEST_ACTION + " FROM chat_messages m", 1)
        + " WHERE m.classroom_id = ? AND m.session_id = ?"
        + (" AND m.id < ?" if before else "")
        + " ORDER BY m.id DESC"
    )


def recent_messages(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    viewer: ListViewer,
    now: datetime,
    membership_id: int | None = None,
    before: int | None = None,
) -> tuple[list[dict], bool]:
    """보는 사람에게 보이는 글 가운데 번호가 큰 `RECENT_LIMIT`개(번호 순)와, 그보다 오래된 보이는 글이 있는지.

    번호 역순으로 읽으며 `_shape`로 거르고, 하나 더 보이는 글을 만나면 멈춘다. 보이지 않는 글(남의 대기·숨긴 글)은
    세지 않으므로 화면에는 늘 30개가 보인다. 공개 시각은 목록 전체와 같은 규칙(`_shape`)으로 비교한다.
    `before`가 있으면 그 번호보다 작은 글에서 같은 일을 한다(이전 글 더 보기, AC34). 번호는 바뀌지 않으므로
    그사이 새 글·숨김이 생겨도 쪽이 밀리지 않는다.
    """
    picked: list[dict] = []
    has_more = False
    params = (classroom_id, session_id) if before is None else (classroom_id, session_id, before)
    for row in db.execute(recent_query(before is not None), params):
        hidden_now = is_hidden(() if row["latest_action"] is None else (row["latest_action"],))
        item = _shape(row, viewer, hidden_now, now, membership_id)
        if item is None:
            continue
        if len(picked) == RECENT_LIMIT:
            has_more = True
            break
        picked.append(item)
    picked.reverse()
    return picked, has_more
