"""회차의 공개 상태(006 T013). 저장하지 않고 공개 기록에서 계산한다(C6).

규칙
- 결과 없는 시도가 있으면 `publishing`이다. 복구가 확인하는 중인 시도(`checking`)면 `checking`이다.
  이때도 마지막 공개 날짜와 커밋은 그 시도 앞의 값을 그대로 보인다.
- 아니면 결과가 성공인 마지막 시도가 정한다. 공개·다시 공개이고 그 시도의 연결이 지금 연결과 같으면 `published`,
  내리기이거나 연결이 다르면 `none`이다. 실패한 시도는 건너뛰어 이전 상태가 그대로다.
- 연결을 끊거나 바꾸면 시도의 연결(`link_id`)이 지금 연결과 어긋나 모든 회차가 저절로 `none`이 된다(AC3).
  같은 저장소를 끊었다 다시 이어도 새 연결이다.
- 회차 진행 상태(진행 중으로 되돌림)는 입력이 아니다. 되돌려도 공개됨이 그대로다(AC23).
"""

import sqlite3
from collections.abc import Iterable
from dataclasses import dataclass

from fastapi import Request

PUBLISHED = ("publish", "republish")


@dataclass(frozen=True)
class Try:
    """공개 시도 하나와 그 결과(없으면 `outcome=None`)."""

    id: int
    kind: str
    link_id: int
    folder: str
    created_at: str
    outcome: str | None
    commit_sha: str | None
    result_at: str | None


@dataclass(frozen=True)
class SessionState:
    state: str  # none | published | publishing | checking
    last_published_at: str | None
    commit_sha: str | None
    folder: str | None


NONE = SessionState("none", None, None, None)


def compute(tries: Iterable[Try], current_link_id: int | None, checking: frozenset[int] = frozenset()) -> SessionState:
    """`tries`는 한 회차의 시도 전부. 순서는 상관없다(번호로 정한다)."""
    ordered = sorted(tries, key=lambda t: t.id)
    if not ordered:
        return NONE
    settled = [t for t in ordered if t.outcome == "succeeded"]
    last = settled[-1] if settled else None
    base = NONE
    if last is not None and last.kind in PUBLISHED and current_link_id is not None and last.link_id == current_link_id:
        base = SessionState("published", last.result_at, last.commit_sha, last.folder)
    pending = [t for t in ordered if t.outcome is None]
    if pending:
        folder = base.folder or pending[-1].folder
        return SessionState("checking" if pending[-1].id in checking else "publishing", base.last_published_at, base.commit_sha, folder)
    return base


def checking_ids(request: Request) -> frozenset[int]:
    """복구가 확인 중인 시도 번호. 카드·미리보기·공개하기가 같은 값을 `session_states`에 넘긴다."""
    runner = request.app.state.publish_runner
    return frozenset() if runner is None else runner.checking


def session_states(
    db: sqlite3.Connection, classroom_id: int, link_id: int | None, checking: Iterable[int] = ()
) -> dict[int, SessionState]:
    """강좌의 모든 회차(순서대로)의 상태. `link_id`는 지금 연결의 번호(없으면 None)."""
    rows = db.execute(
        "SELECT s.id AS session_id, a.id, a.kind, a.link_id, a.folder, a.created_at, r.outcome, r.commit_sha, "
        "r.created_at AS result_at "
        "FROM class_sessions s "
        "LEFT JOIN publish_attempts a ON a.session_id = s.id AND a.classroom_id = s.classroom_id "
        "LEFT JOIN publish_results r ON r.attempt_id = a.id AND r.classroom_id = a.classroom_id "
        "WHERE s.classroom_id = ? ORDER BY s.sort_order, s.id, a.id",
        (classroom_id,),
    ).fetchall()
    grouped: dict[int, list[Try]] = {}
    for row in rows:
        bucket = grouped.setdefault(row["session_id"], [])
        if row["id"] is not None:
            bucket.append(
                Try(row["id"], row["kind"], row["link_id"], row["folder"], row["created_at"], row["outcome"],
                    row["commit_sha"], row["result_at"])
            )
    watched = frozenset(checking)
    return {sid: compute(tries, link_id, watched) for sid, tries in grouped.items()}
