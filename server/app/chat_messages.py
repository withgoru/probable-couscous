"""채팅 글 저장·읽기와 보는 사람별 모양(004 plan "인터페이스").

보는 사람마다 글의 모양이 다르다.
- 교수(`professor`): 학생 글에 공개 시각(`pending_until`)까지. 교수 화면은 대기 중인 글도 본다(AC13).
- 쓴 학생 본인(`author`): 자기 글에 `mine`과 공개 시각("곧 모두에게 보입니다", AC2).
- 모두(`public`): 다른 학생·프로젝터. 닉네임·내용·시각만. 멤버십 번호는 싣지 않는다(C7).
교수 글은 누구에게나 `{id, author: "professor", body, at}`, 조교 글은 `author: "assistant"`이다(조교 번호 없음).
"""

import sqlite3
from datetime import datetime
from typing import Literal

from app.chat_core import is_hidden

Viewer = Literal["professor", "author", "public"]
# 회차 글 목록을 받는 사람(T007). replay = 끝난 회차 다시 보기(공개되고 숨기지 않은 글만, AC8)
ListViewer = Literal["professor", "student", "projector", "replay"]
ListingKind = Literal["post", "hold", "approve"]

_SELECT = (
    "SELECT m.id, m.classroom_id, m.session_id, m.author_kind, m.membership_id, m.github_id, m.assistant_id, "
    "m.body, m.client_key, m.created_at, m.visible_at, mb.nickname, coalesce(l.id, m.id) AS seq, l.kind AS listing_kind "
    "FROM chat_messages m "
    "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id "
    "LEFT JOIN chat_listing l ON l.id = ("
    "SELECT l2.id FROM chat_listing l2 "
    "WHERE l2.message_id = m.id AND l2.classroom_id = m.classroom_id "
    "ORDER BY l2.id DESC LIMIT 1)"
)


def _seq_of(row: sqlite3.Row | dict) -> int:
    seq = row["seq"]
    return row["id"] if seq is None else seq


def _listing_kind_of(row: sqlite3.Row | dict) -> str:
    kind = row["listing_kind"]
    return "post" if kind is None else kind


def insert_listing(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    message_id: int,
    kind: ListingKind,
    actor_kind: str,
    actor_ref: int | None,
    now: datetime,
) -> int:
    """공개 순서 기록(`chat_listing`) 한 행을 쓴다. 행 번호(`seq`)를 돌려준다."""
    return db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (classroom_id, session_id, message_id, kind, actor_kind, actor_ref, now.isoformat()),
    ).lastrowid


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
    kind: ListingKind = "post",
    assistant_id: int | None = None,
) -> int:
    """글 한 개와 공개 순서 기록(`post`, 승인제 학생 글은 `hold`)을 함께 쓴다. 부르는 쪽의 쓰기 트랜잭션 안에서 부른다.

    작성자 종류마다 정확히 한 열만 채운다: 학생 `membership_id`, 교수 `github_id`, 조교 `assistant_id`(DB가 한 번 더 막는다).
    """
    message_id = db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, assistant_id, body, "
        "client_key, created_at, visible_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (
            classroom_id,
            session_id,
            author_kind,
            membership_id,
            github_id,
            assistant_id,
            body,
            client_key,
            now.isoformat(),
            visible_at.isoformat(),
        ),
    ).lastrowid
    actor_ref = {"student": membership_id, "assistant": assistant_id}.get(author_kind, github_id)
    insert_listing(db, classroom_id, session_id, message_id, kind, author_kind, actor_ref, now)
    return message_id


def load_message(db: sqlite3.Connection, message_id: int) -> sqlite3.Row | None:
    return db.execute(_SELECT + " WHERE m.id = ?", (message_id,)).fetchone()


def find_press(
    db: sqlite3.Connection, session_id: int, author_kind: str, author_ref: int, client_key: str
) -> sqlite3.Row | None:
    """같은 작성자의 같은 누름(`client_key`)으로 이미 쓴 글. 다시 누르면 이 글을 돌려준다."""
    column = {"student": "membership_id", "assistant": "assistant_id"}.get(author_kind, "github_id")
    return db.execute(
        _SELECT + f" WHERE m.session_id = ? AND m.author_kind = ? AND m.{column} = ? AND m.client_key = ?",
        (session_id, author_kind, author_ref, client_key),
    ).fetchone()


def hidden(db: sqlite3.Connection, message_id: int) -> bool:
    """지금 숨겨져 있는지(관리 기록의 마지막 행, C6)."""
    actions = db.execute("SELECT action FROM chat_moderation WHERE message_id = ? ORDER BY id", (message_id,))
    return is_hidden(r["action"] for r in actions)


def view(row: sqlite3.Row | dict, viewer: Viewer) -> dict:
    """보는 사람에게 보낼 글 한 개. 모든 응답에 공개 순서(`seq`)를 싣는다."""
    seq = _seq_of(row)
    if row["author_kind"] in ("professor", "assistant"):
        # 교수 글과 조교 글은 누구에게나 같은 모양이다. 조교는 몇 명이든 "assistant"이고 조교 번호·이름이 없다(AC27, C7)
        return {"id": row["id"], "seq": seq, "author": row["author_kind"], "body": row["body"], "at": row["created_at"]}
    shaped: dict = {
        "id": row["id"],
        "seq": seq,
        "author": "student",
        "nickname": row["nickname"],
        "body": row["body"],
        "at": row["created_at"],
    }
    if viewer == "author":
        shaped["mine"] = True
    if viewer in ("author", "professor") and _listing_kind_of(row) not in ("hold", "approve"):
        shaped["pending_until"] = row["visible_at"]
    return shaped


def chat_state(
    row: sqlite3.Row | dict, viewer: ListViewer, hidden_now: bool, now: datetime, membership_id: int | None
) -> dict | None:
    """공개 순서 기록(`chat_listing`)·숨김·시각·보는 사람으로 글 상태를 계산한다(007 plan '상태 계산').

    - `listing_kind`가 없으면(마이그레이션 뒤 첫 쓰기 전 옛 글, 직접 INSERT 테스트) `post`로, `seq`는 글 번호로 본다.
    - `post`: `visible_at <= now`이고 숨기지 않았을 때 공개.
    - `hold`: 비공개. 본인에게 `review: "pending"`, 운영 화면에 `review: "pending"`.
    - `approve`: 숨기지 않았으면 공개(`visible_at` 무관). 운영 화면에 `review: "approved"`.
    - 숨김: 어느 상태든 비공개. 본인(학생 화면)은 내용 없는 숨김 항목, 교수는 원문과 `hidden: True`.
    """
    seq = _seq_of(row)
    listing_kind = _listing_kind_of(row)
    if listing_kind == "hold":
        is_public = False
    elif listing_kind == "approve":
        is_public = True
    else:
        is_public = datetime.fromisoformat(row["visible_at"]) <= now
    own = membership_id is not None and row["membership_id"] == membership_id
    if viewer == "professor":
        item = view(row, "professor")
        if row["author_kind"] == "student":
            item["hidden"] = hidden_now
            if listing_kind == "hold":
                item["review"] = "pending"
            elif listing_kind == "approve":
                item["review"] = "approved"
        return item
    if own and viewer in ("student", "replay"):
        if hidden_now:
            return {"id": row["id"], "seq": seq, "hidden": True, "mine": True} if viewer == "student" else None
        if is_public:
            return {**view(row, "public"), "mine": True}
        if viewer != "student":
            return None
        if listing_kind == "hold":
            return {**view(row, "public"), "mine": True, "review": "pending"}
        return view(row, "author")
    if is_public and not hidden_now:
        return view(row, "public")
    return None


def _row_with_listing(row: sqlite3.Row, seq: int, kind: str) -> dict:
    item = dict(row)
    item["seq"] = seq
    item["listing_kind"] = kind
    return item


def session_messages(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    viewer: ListViewer,
    now: datetime,
    membership_id: int | None = None,
) -> list[dict]:
    """회차의 모든 글 목록(`seq` 순). 교수 화면, 관리 페이지, 끝난 회차 다시 보기가 쓴다(AC8, AC12).

    숨김·공개 순서 기록은 한 번에 읽는다(글마다 읽지 않는다, plan 위험 2). 보이는 규칙은 `chat_state`.
    """
    rows = db.execute(
        "SELECT m.id, m.classroom_id, m.session_id, m.author_kind, m.membership_id, m.github_id, m.assistant_id, "
        "m.body, m.client_key, m.created_at, m.visible_at, mb.nickname FROM chat_messages m "
        "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id "
        "WHERE m.classroom_id = ? AND m.session_id = ? ORDER BY m.id",
        (classroom_id, session_id),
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
    latest_listing: dict[int, tuple[int, str]] = {}
    for r in db.execute(
        "SELECT cl.message_id, cl.id AS seq, cl.kind FROM chat_listing cl "
        "WHERE cl.classroom_id = ? AND cl.session_id = ? ORDER BY cl.id",
        (classroom_id, session_id),
    ):
        latest_listing[r["message_id"]] = (r["seq"], r["kind"])
    ordered = sorted(
        ((latest_listing.get(row["id"], (row["id"], "post")), row) for row in rows),
        key=lambda pair: (pair[0][0], pair[1]["id"]),
    )
    shaped: list[dict] = []
    for (seq, kind), row in ordered:
        hidden_now = is_hidden(actions.get(row["id"], ()))  # 마지막 기록이 상태다(C6). 모르는 기록은 오류
        item = chat_state(_row_with_listing(row, seq, kind), viewer, hidden_now, now, membership_id)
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
    """회차의 글을 공개 순서(`chat_listing.id` = `seq`) 역순으로, 마지막 행만 마지막 관리 기록과 함께 읽는 질의.

    `chat_listing_by_session (session_id, id)`로 역순 스캔하고, `chat_listing_latest (message_id, id)`로
    더 큰 `seq` 행이 없는(마지막 상태) 행만 남긴다. `before`면 세 번째 인자보다 `seq`가 작은 행만 읽는다.
    서버 기동 시 `backfill_missing_listing()`이 모든 옛 글을 채우므로 운영에서는 `chat_listing`에
    항상 행이 있으며, `chat_listing` 행이 없는 비정상/직접 삽입 행은 의도적으로 이 경로에서 제외된다.
    """
    return (
        "SELECT l.id AS seq, l.kind AS listing_kind, "
        "m.id, m.classroom_id, m.session_id, m.author_kind, m.membership_id, m.github_id, m.assistant_id, "
        "m.body, m.client_key, m.created_at, m.visible_at, mb.nickname, "
        + _LATEST_ACTION
        + " FROM chat_listing l "
        "JOIN chat_messages m ON m.id = l.message_id AND m.classroom_id = l.classroom_id "
        "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id "
        "WHERE l.classroom_id = ? AND l.session_id = ?"
        + (" AND l.id < ?" if before else "")
        + " AND NOT EXISTS ("
        "SELECT 1 FROM chat_listing l2 WHERE l2.message_id = l.message_id AND l2.id > l.id"
        ") ORDER BY l.id DESC"
    )


def last_listing_kind(db: sqlite3.Connection, message_id: int) -> str | None:
    """글의 마지막 공개 순서 기록 종류. 기록이 없으면(옛 글) None."""
    r = db.execute("SELECT kind FROM chat_listing WHERE message_id = ? ORDER BY id DESC LIMIT 1", (message_id,)).fetchone()
    return None if r is None else r["kind"]


def hold_waiting(
    db: sqlite3.Connection, classroom_id: int, session_id: int, by: tuple[str, int], now: datetime
) -> list[int]:
    """자유 → 승인제 전환: 아직 공개 시각이 오지 않은 학생 글(마지막 행이 `post`)에 `hold`를 쌓는다. 글 번호들을 돌려준다.

    쓰기 잠금 안에서 부른다. `visible_at <= now`인 글은 이미 공개 상태(정각 포함)라 건드리지 않는다.
    숨겨 둔 글도 쌓는다(복원하면 승인 대기로 돌아가야 한다, AC7).
    """
    # SQLite 3.45 이하의 julianday()는 1ms 단위라 1µs 경계(예: 4.999999초)에서 파이썬 시각 비교와 어긋난다.
    # SQL에서는 1초 여유로 좁히고, 정확한 경계 판정은 chat_state와 같은 datetime.fromisoformat 비교로 맞춘다.
    rows = db.execute(
        "SELECT m.id, m.visible_at FROM chat_messages m WHERE m.classroom_id = ? AND m.session_id = ? "
        "AND m.author_kind = 'student' AND julianday(m.visible_at) >= julianday(?) - (1.0 / 86400.0) "
        "AND (SELECT l.kind FROM chat_listing l WHERE l.message_id = m.id ORDER BY l.id DESC LIMIT 1) = 'post' "
        "ORDER BY m.id",
        (classroom_id, session_id, now.isoformat()),
    ).fetchall()
    waiting = [r["id"] for r in rows if datetime.fromisoformat(r["visible_at"]) > now]
    for message_id in waiting:
        insert_listing(db, classroom_id, session_id, message_id, "hold", *by, now)
    return waiting


def waiting_count(db: sqlite3.Connection, session_id: int, membership_id: int) -> int:
    """이 학생이 이 회차에 둔 승인 대기 글 수(마지막 행이 `hold`, 숨기지 않은 글). 자유 전환 뒤 남은 `hold`도 센다."""
    (count,) = db.execute(
        "SELECT COUNT(*) FROM chat_messages m WHERE m.session_id = ? AND m.author_kind = 'student' "
        "AND coalesce(m.membership_id, m.github_id, m.assistant_id) = ? "
        "AND (SELECT l.kind FROM chat_listing l WHERE l.message_id = m.id ORDER BY l.id DESC LIMIT 1) = 'hold' "
        "AND coalesce((SELECT cm.action FROM chat_moderation cm WHERE cm.message_id = m.id ORDER BY cm.id DESC LIMIT 1), "
        "'restore') != 'hide'",
        (session_id, membership_id),
    ).fetchone()
    return count


def own_kept_outside_window(
    db: sqlite3.Connection, classroom_id: int, session_id: int, membership_id: int, now: datetime, window_seq: int
) -> list[dict]:
    """최근 30개 바깥으로 밀려난 본인의 승인 대기·숨김 글(AC10). `seq` 순. 학생 화면의 `live`가 함께 돌려준다."""
    rows = db.execute(
        "SELECT l.id AS seq, l.kind AS listing_kind, m.id, m.classroom_id, m.session_id, m.author_kind, m.membership_id, "
        "m.github_id, m.assistant_id, m.body, m.client_key, m.created_at, m.visible_at, mb.nickname, "
        "(SELECT cm.action FROM chat_moderation cm WHERE cm.message_id = m.id AND cm.classroom_id = m.classroom_id "
        "ORDER BY cm.id DESC LIMIT 1) AS latest_action "
        "FROM chat_messages m "
        "JOIN chat_listing l ON l.id = (SELECT l2.id FROM chat_listing l2 WHERE l2.message_id = m.id ORDER BY l2.id DESC LIMIT 1) "
        "LEFT JOIN memberships mb ON mb.id = m.membership_id AND mb.classroom_id = m.classroom_id "
        "WHERE m.session_id = ? AND m.author_kind = 'student' "
        "AND coalesce(m.membership_id, m.github_id, m.assistant_id) = ? AND m.classroom_id = ? AND l.id < ? "
        "ORDER BY l.id",
        (session_id, membership_id, classroom_id, window_seq),
    ).fetchall()
    kept: list[dict] = []
    for row in rows:
        hidden_now = is_hidden(() if row["latest_action"] is None else (row["latest_action"],))
        if row["listing_kind"] != "hold" and not hidden_now:
            continue
        item = chat_state(row, "student", hidden_now, now, membership_id)
        if item is not None:
            kept.append(item)
    return kept


def backfill_missing_listing(db: sqlite3.Connection) -> int:
    """`chat_listing` 행이 없는 옛 글에 `post` 행을 글 번호 순서로 채운다(T001~T002 사이 틈 정리)."""
    return db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "SELECT m.classroom_id, m.session_id, m.id, 'post', m.author_kind, "
        "coalesce(m.membership_id, m.github_id, m.assistant_id), m.created_at "
        "FROM chat_messages m "
        "WHERE NOT EXISTS (SELECT 1 FROM chat_listing l WHERE l.message_id = m.id) "
        "ORDER BY m.id"
    ).rowcount


def recent_messages(
    db: sqlite3.Connection,
    classroom_id: int,
    session_id: int,
    viewer: ListViewer,
    now: datetime,
    membership_id: int | None = None,
    before: int | None = None,
) -> tuple[list[dict], bool]:
    """보는 사람에게 보이는 글 가운데 `seq`가 큰 `RECENT_LIMIT`개(`seq` 순)와, 그보다 오래된 보이는 글이 있는지.

    `chat_listing` 역순으로 읽으며 `chat_state`로 거르고, 하나 더 보이는 글을 만나면 멈춘다. 보이지 않는 글
    (남의 대기·숨긴 글)은 세지 않는다. `before`가 있으면 그 `seq`보다 작은 글에서 같은 일을 한다(AC34).
    """
    picked: list[dict] = []
    has_more = False
    params = (classroom_id, session_id) if before is None else (classroom_id, session_id, before)
    for row in db.execute(recent_query(before is not None), params):
        hidden_now = is_hidden(() if row["latest_action"] is None else (row["latest_action"],))
        item = chat_state(row, viewer, hidden_now, now, membership_id)
        if item is None:
            continue
        if len(picked) == RECENT_LIMIT:
            has_more = True
            break
        picked.append(item)
    picked.reverse()
    return picked, has_more
