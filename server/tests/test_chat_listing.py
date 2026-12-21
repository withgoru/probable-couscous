"""007 T004: 공개 순서 기록(`chat_listing`), 상태 계산(`chat_state`), `seq` 순서와 옛 글 방어."""

from datetime import UTC, datetime, timedelta

import pytest
from test_chat_live import live_chat, moderate
from test_chat_post import live_class, post

from app.chat_messages import (
    backfill_missing_listing,
    chat_state,
    find_press,
    insert_listing,
    insert_message,
    load_message,
    recent_messages,
    recent_query,
    session_messages,
)
from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

T0 = datetime(2026, 3, 1, 9, 0, 0, tzinfo=UTC)
T_PAST = T0 - timedelta(seconds=1)
T_FUTURE = T0 + timedelta(seconds=5)


def make_row(
    *,
    id: int = 10,
    seq: int | None = 20,
    listing_kind: str | None = "post",
    author_kind: str = "student",
    membership_id: int | None = 1,
    github_id: int | None = None,
    assistant_id: int | None = None,
    nickname: str | None = "수달",
    body: str = "안녕하세요",
    created_at: datetime = T_PAST,
    visible_at: datetime = T_PAST,
) -> dict:
    return {
        "id": id,
        "seq": seq,
        "listing_kind": listing_kind,
        "author_kind": author_kind,
        "membership_id": membership_id,
        "github_id": github_id,
        "assistant_id": assistant_id,
        "nickname": nickname,
        "body": body,
        "created_at": created_at.isoformat(),
        "visible_at": visible_at.isoformat(),
    }


# --- chat_state 단위 표 테스트 (plan '상태 계산') -----------------------------------------------


@pytest.mark.parametrize(
    ("listing_kind", "hidden_now", "visible_at", "viewer", "own", "expected_kind"),
    [
        # post (자유 모드): 공개 시각 전
        ("post", False, T_FUTURE, "professor", False, "prof_pending"),
        ("post", False, T_FUTURE, "student", True, "author_pending"),
        ("post", False, T_FUTURE, "student", False, "none"),
        ("post", False, T_FUTURE, "projector", False, "none"),
        ("post", False, T_FUTURE, "replay", True, "none"),
        ("post", False, T_FUTURE, "replay", False, "none"),
        # post (자유 모드): 공개 시각 지남
        ("post", False, T_PAST, "professor", False, "prof_visible"),
        ("post", False, T_PAST, "student", True, "public_mine"),
        ("post", False, T_PAST, "student", False, "public"),
        ("post", False, T_PAST, "projector", False, "public"),
        ("post", False, T_PAST, "replay", True, "public_mine"),
        ("post", False, T_PAST, "replay", False, "public"),
        # hold (승인 대기): visible_at이 지났더라도 비공개
        ("hold", False, T_PAST, "professor", False, "prof_hold"),
        ("hold", False, T_PAST, "student", True, "author_hold"),
        ("hold", False, T_PAST, "student", False, "none"),
        ("hold", False, T_PAST, "projector", False, "none"),
        ("hold", False, T_PAST, "replay", True, "none"),
        ("hold", False, T_PAST, "replay", False, "none"),
        # approve (승인됨): visible_at이 미래라도 공개
        ("approve", False, T_FUTURE, "professor", False, "prof_approved"),
        ("approve", False, T_FUTURE, "student", True, "public_mine"),
        ("approve", False, T_FUTURE, "student", False, "public"),
        ("approve", False, T_FUTURE, "projector", False, "public"),
        ("approve", False, T_FUTURE, "replay", True, "public_mine"),
        ("approve", False, T_FUTURE, "replay", False, "public"),
        # 숨김: 어느 상태든 공개 안 됨, 본인은 내용 없는 숨김 항목(replay 제외), 교수는 원문+hidden
        ("post", True, T_PAST, "professor", False, "prof_hidden"),
        ("hold", True, T_PAST, "professor", False, "prof_hold_hidden"),
        ("approve", True, T_PAST, "professor", False, "prof_approved_hidden"),
        ("post", True, T_PAST, "student", True, "hidden_mine"),
        ("hold", True, T_PAST, "student", True, "hidden_mine"),
        ("approve", True, T_PAST, "student", True, "hidden_mine"),
        ("post", True, T_PAST, "student", False, "none"),
        ("hold", True, T_PAST, "projector", False, "none"),
        ("approve", True, T_PAST, "replay", True, "none"),
        # 옛 글(chat_listing 행 없음 -> listing_kind=None, seq=None): post와 같고 seq는 id로 대체
        (None, False, T_PAST, "student", False, "public_fallback"),
        (None, False, T_FUTURE, "student", True, "author_pending_fallback"),
    ],
)
def test_chat_state_table(listing_kind, hidden_now, visible_at, viewer, own, expected_kind):
    seq = None if listing_kind is None else 20
    row = make_row(id=10, seq=seq, listing_kind=listing_kind, visible_at=visible_at, membership_id=1)
    member = 1 if own else 2
    got = chat_state(row, viewer, hidden_now, T0, member)

    if expected_kind == "none":
        assert got is None
    elif expected_kind == "hidden_mine":
        assert got == {"id": 10, "seq": 20, "hidden": True, "mine": True}
    elif expected_kind == "public":
        assert got == {
            "id": 10,
            "seq": 20,
            "author": "student",
            "nickname": "수달",
            "body": "안녕하세요",
            "at": T_PAST.isoformat(),
        }
    elif expected_kind == "public_fallback":
        assert got["seq"] == 10
        assert "review" not in got
    elif expected_kind == "public_mine":
        assert got["mine"] is True
        assert got["seq"] == 20
        assert "pending_until" not in got
        assert "review" not in got
    elif expected_kind == "author_pending":
        assert got["mine"] is True
        assert got["seq"] == 20
        assert got["pending_until"] == visible_at.isoformat()
        assert "review" not in got
    elif expected_kind == "author_pending_fallback":
        assert got["seq"] == 10
        assert got["pending_until"] == visible_at.isoformat()
    elif expected_kind == "author_hold":
        assert got["mine"] is True
        assert got["seq"] == 20
        assert got["review"] == "pending"
        assert "pending_until" not in got
    elif expected_kind == "prof_pending":
        assert got["hidden"] is False
        assert got["pending_until"] == visible_at.isoformat()
        assert "review" not in got
    elif expected_kind == "prof_visible":
        assert got["hidden"] is False
        assert got["seq"] == 20
        assert "review" not in got
    elif expected_kind == "prof_hold":
        assert got["hidden"] is False
        assert got["review"] == "pending"
        assert "pending_until" not in got
    elif expected_kind == "prof_approved":
        assert got["hidden"] is False
        assert got["review"] == "approved"
    elif expected_kind == "prof_hidden":
        assert got["hidden"] is True
        assert got["body"] == "안녕하세요"
    elif expected_kind == "prof_hold_hidden":
        assert got["hidden"] is True
        assert got["review"] == "pending"
    elif expected_kind == "prof_approved_hidden":
        assert got["hidden"] is True
        assert got["review"] == "approved"
    else:
        raise AssertionError(expected_kind)


# --- DB 통합: 글쓰기 → chat_listing, seq 순서, 옛 글 방어 ---------------------------------------


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(T0))
    conn.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (T0.isoformat(),))
    conn.execute(
        "INSERT INTO classrooms(id, owner_github_id, name, invite_token, created_at) VALUES (1, 7, '알고리즘', 't', ?)",
        (T0.isoformat(),),
    )
    conn.execute(
        "INSERT INTO class_sessions(id, classroom_id, title, sort_order, status, created_at, first_started_at) "
        "VALUES (1, 1, '1회차', 1, 'live', ?, ?)",
        (T0.isoformat(), T0.isoformat()),
    )
    conn.execute(
        "INSERT INTO memberships(id, classroom_id, nickname, created_at) VALUES (1, 1, '수달', ?)",
        (T0.isoformat(),),
    )
    yield conn
    conn.close()


def test_insert_message_writes_post_row_in_chat_listing(db):
    mid = insert_message(db, 1, 1, "student", 1, None, "안녕", "k1", T0, T_FUTURE)
    row = db.execute("SELECT id, message_id, kind, actor_kind, actor_ref FROM chat_listing").fetchone()
    assert row is not None
    assert (row["message_id"], row["kind"], row["actor_kind"], row["actor_ref"]) == (mid, "post", "student", 1)
    loaded = load_message(db, mid)
    assert loaded["seq"] == row["id"]
    assert loaded["listing_kind"] == "post"


def test_approved_message_moves_to_its_approve_seq_in_lists_and_older(db):
    first = insert_message(db, 1, 1, "student", 1, None, "첫 글", "k1", T_PAST, T_PAST)
    held = insert_message(db, 1, 1, "student", 1, None, "보류 글", "k2", T_PAST, T_PAST)
    insert_listing(db, 1, 1, held, "hold", "professor", 7, T0)
    third = insert_message(db, 1, 1, "student", 1, None, "셋째 글", "k3", T_PAST, T_PAST)
    approve_seq = insert_listing(db, 1, 1, held, "approve", "professor", 7, T0)

    # 모든 목록(session_messages, recent_messages)이 승인된 글을 맨 아래(approve seq)에 둔다
    full = session_messages(db, 1, 1, "projector", T0)
    assert [m["id"] for m in full] == [first, third, held]
    assert full[-1]["seq"] == approve_seq
    assert [m["seq"] for m in full] == sorted(m["seq"] for m in full)

    recent, has_more = recent_messages(db, 1, 1, "projector", T0)
    assert recent == full
    assert has_more is False

    # before={approve_seq}는 승인된 글 앞의 두 글만 돌려준다
    older, more = recent_messages(db, 1, 1, "projector", T0, before=approve_seq)
    assert [m["id"] for m in older] == [first, third]
    assert more is False


def test_messages_without_chat_listing_row_are_treated_as_post(db):
    # T001~T002 사이(또는 테스트 직접 INSERT)에 chat_listing 행 없이 들어간 옛 글
    orphan = db.execute(
        "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, body, client_key, "
        "created_at, visible_at) VALUES (1, 1, 'student', 1, '옛 글', 'old1', ?, ?)",
        (T_PAST.isoformat(), T_PAST.isoformat()),
    ).lastrowid
    newer = insert_message(db, 1, 1, "professor", None, 7, "새 글", "p1", T0, T0)

    loaded = load_message(db, orphan)
    assert loaded["seq"] == orphan
    assert loaded["listing_kind"] is None
    assert chat_state(loaded, "projector", False, T0, None)["seq"] == orphan

    full = session_messages(db, 1, 1, "projector", T0)
    assert [m["id"] for m in full] == [orphan, newer]
    # 앱 기동 시 backfill_missing_listing이 채운 뒤에는 O(30) 색인 경로(recent_messages)에도 나온다
    assert backfill_missing_listing(db) == 1
    assert backfill_missing_listing(db) == 0  # 두 번 실행해도 멱등
    recent, has_more = recent_messages(db, 1, 1, "projector", T0)
    assert {m["id"] for m in recent} == {orphan, newer}
    assert has_more is False


def test_recent_query_uses_chat_listing_indexes_without_temp_btree(db):
    plan = " | ".join(r["detail"] for r in db.execute("EXPLAIN QUERY PLAN " + recent_query(), (1, 1)))
    assert "chat_listing_by_session" in plan, plan
    assert "chat_listing_latest" in plan, plan
    assert "chat_moderation_latest" in plan, plan
    assert "TEMP B-TREE" not in plan, plan


# --- HTTP 통합: 모든 응답에 seq 포함 & client_key 재전송이 chat_state 반환 ----------------------


def test_post_live_older_admin_and_resend_include_seq_and_current_state(world):
    prof, cid, sid, (a,) = live_class(world)
    res = post(a, cid, sid, "첫 질문", key="dup-1")
    assert res.status_code == 201
    msg = res.json()["message"]
    assert isinstance(msg["seq"], int)

    # 숨긴 뒤 같은 client_key 재전송 -> 옛 pending_until이 아니라 숨김 상태 + seq 반환
    world.clock.advance(seconds=5)
    moderate(world, cid, sid, msg["id"])
    again = post(a, cid, sid, "첫 질문", key="dup-1")
    assert again.status_code == 201
    assert again.json()["message"] == {"id": msg["id"], "seq": msg["seq"], "hidden": True, "mine": True}

    # 관리 페이지 목록·live·older에도 seq 포함
    admin = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages").json()["messages"]
    assert admin[0]["seq"] == msg["seq"]
    prof_live = live_chat(prof, cid, sid)["messages"]
    assert prof_live[0]["seq"] == msg["seq"]

    # find_press도 seq와 listing_kind를 돌려준다
    db = world.db()
    member = db.execute("SELECT membership_id FROM chat_messages WHERE id = ?", (msg["id"],)).fetchone()[0]
    found = find_press(db, sid, "student", member, "dup-1")
    assert found["seq"] == msg["seq"]
    assert found["listing_kind"] == "post"


def test_older_uses_seq_boundary_when_approved_message_has_larger_seq(world):
    prof, cid, sid, (a,) = live_class(world)
    m1 = post(a, cid, sid, "1", key="k1").json()["message"]
    world.clock.advance(seconds=3)
    m2 = post(a, cid, sid, "2", key="k2").json()["message"]
    world.clock.advance(seconds=3)
    m3 = post(prof, cid, sid, "3", key="k3").json()["message"]
    world.clock.advance(seconds=5)

    with world.db() as db:
        insert_listing(db, cid, sid, m2["id"], "hold", "professor", 7, world.clock.now())
        approve_seq = insert_listing(db, cid, sid, m2["id"], "approve", "professor", 7, world.clock.now())

    # before=approve_seq면 승인된 m2보다 앞인 m1, m3만 온다
    res = a.get(f"/api/class/{cid}/sessions/{sid}/chat/older?before={approve_seq}")
    assert res.status_code == 200
    assert [m["id"] for m in res.json()["messages"]] == [m1["id"], m3["id"]]
