"""004 T029: `live`의 최근 30개와 `has_more`. AC34·AC35·AC21(서버 쪽), AC8, AC12(서버 쪽).

학생·프로젝터가 `live`를 받을 때(처음 열기, 새로 고침, 다시 연결) 채팅은 그 사람에게 보이는 글 가운데
번호가 큰 30개와, 그보다 오래된 보이는 글이 있는지(`has_more`)다. 교수 `live`, 관리 페이지 목록,
끝난 회차 다시 보기는 지금처럼 모든 글이다(plan "최근 30개로 자르기").
"""

import pytest
from attendance_world import act
from test_chat_live import ended_chat, ids, live_chat, moderate
from test_chat_post import live_class, post

from app.chat_messages import RECENT_LIMIT
from app.db import MIGRATIONS_DIR, connect, migrate


def admin_list(prof, cid, sid):
    res = prof.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages")
    assert res.status_code == 200, res.text
    return res.json()["messages"]


def fill_professor(prof, cid, sid, n, start=0):
    """교수 글 n개(바로 공개된다). 번호 순서대로 돌려준다."""
    return [post(prof, cid, sid, f"교수 {k}", key=f"p{k}").json()["message"]["id"] for k in range(start, start + n)]


def fill_student(world, client, cid, sid, n, tag):
    """학생 글 n개. 보내기 제한(3초)을 넘기도록 시계를 민다. 마지막 글까지 공개 시각이 지난다."""
    made = []
    for k in range(n):
        res = post(client, cid, sid, f"{tag} {k}", key=f"{tag}{k}")
        assert res.status_code == 201, res.text
        made.append(res.json()["message"]["id"])
        world.clock.advance(seconds=3)
    world.clock.advance(seconds=5)
    return made


def test_the_limit_is_thirty():
    assert RECENT_LIMIT == 30


# --- 학생·프로젝터: 최근 30개(AC34, AC21) ----------------------------------------------------


def test_student_and_projector_get_the_latest_thirty_of_seventy(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 70)
    for chat in (live_chat(a, cid, sid), live_chat(prof, cid, sid, view="projector")):
        assert ids(chat["messages"]) == made[-30:]  # 번호 순(오래된 것이 위)
        assert chat["has_more"] is True


def test_professor_admin_list_and_replay_are_not_limited(world):
    # AC12(교수 화면), 관리 페이지 목록(2026-12-05 결정), AC8(다시 보기)은 모든 글이다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    made_a = fill_student(world, a, cid, sid, 35, "a")
    made_b = fill_student(world, b, cid, sid, 35, "b")
    everything = sorted(made_a + made_b)
    professor = live_chat(prof, cid, sid)
    assert ids(professor["messages"]) == everything
    assert professor["has_more"] is False
    assert ids(admin_list(prof, cid, sid)) == everything
    assert ids(live_chat(a, cid, sid)["messages"]) == everything[-30:]
    act(prof, cid, sid, "end")
    assert ids(ended_chat(a, cid, sid)["messages"]) == everything


@pytest.mark.parametrize(("count", "more"), [(0, False), (1, False), (30, False), (31, True)])
def test_has_more_is_true_only_past_thirty(world, count, more):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, count)
    for chat in (live_chat(a, cid, sid), live_chat(prof, cid, sid, view="projector")):
        assert ids(chat["messages"]) == made[-30:]
        assert chat["has_more"] is more


def test_only_messages_the_student_can_see_are_counted(world):
    # 남의 숨긴 글·남의 대기 글은 세지 않는다. 내 대기 글과 숨긴 내 글(내용 없는 항목)은 센다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    older = fill_professor(prof, cid, sid, 30)
    a_hidden = post(a, cid, sid, "A 숨김", key="ah").json()["message"]["id"]
    b_hidden = post(b, cid, sid, "B 숨김", key="bh").json()["message"]["id"]
    world.clock.advance(seconds=5)
    moderate(world, cid, sid, a_hidden)
    moderate(world, cid, sid, b_hidden)
    a_pending = post(a, cid, sid, "A 대기", key="ap").json()["message"]["id"]
    b_pending = post(b, cid, sid, "B 대기", key="bp").json()["message"]["id"]

    a_chat = live_chat(a, cid, sid)
    # A에게 보이는 글: 교수 30 + 숨긴 내 글 + 내 대기 글 = 32 → 최근 30개
    assert ids(a_chat["messages"]) == older[2:] + [a_hidden, a_pending]
    assert a_chat["has_more"] is True
    assert a_chat["messages"][-2] == {"id": a_hidden, "seq": a_hidden, "hidden": True, "mine": True}
    assert a_chat["messages"][-1]["pending_until"]

    b_chat = live_chat(b, cid, sid)
    assert ids(b_chat["messages"]) == older[2:] + [b_hidden, b_pending]
    assert b_chat["has_more"] is True

    projector = live_chat(prof, cid, sid, view="projector")  # 교수 30개만 보인다
    assert ids(projector["messages"]) == older
    assert projector["has_more"] is False


def test_hiding_one_of_the_latest_brings_in_the_next_older_one(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_student(world, a, cid, sid, 32, "a")
    moderate(world, cid, sid, made[-1])
    projector = live_chat(prof, cid, sid, view="projector")
    assert ids(projector["messages"]) == made[1:31]  # 숨긴 마지막 글 대신 그다음 오래된 글이 들어왔다
    assert projector["has_more"] is True
    moderate(world, cid, sid, made[-1], action="restore")
    projector = live_chat(prof, cid, sid, view="projector")
    assert ids(projector["messages"]) == made[2:]


def test_hidden_others_older_than_the_window_do_not_make_has_more(world):
    # 30개 밖에 숨긴 글만 남으면 보일 글이 없으므로 has_more는 거짓이다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    b_hidden = post(b, cid, sid, "B 숨김", key="bh").json()["message"]["id"]
    world.clock.advance(seconds=5)
    moderate(world, cid, sid, b_hidden)
    made = fill_professor(prof, cid, sid, 30)
    chat = live_chat(a, cid, sid)
    assert ids(chat["messages"]) == made
    assert chat["has_more"] is False


def test_a_message_joins_the_window_exactly_at_its_public_time(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    made = fill_professor(prof, cid, sid, 30)
    mid = post(a, cid, sid).json()["message"]["id"]
    world.clock.advance(seconds=4.999)
    chat = live_chat(b, cid, sid)
    assert ids(chat["messages"]) == made and chat["has_more"] is False
    world.clock.advance(seconds=0.001)
    chat = live_chat(b, cid, sid)
    assert ids(chat["messages"]) == made[1:] + [mid] and chat["has_more"] is True


def test_the_window_is_read_without_walking_every_message(world, monkeypatch):
    # 최근 30개는 글 수에 비례해 읽지 않는다: 관리 기록을 회차 전체로 한꺼번에 읽지 않고, 글은 번호 역순으로 31개쯤에서 멈춘다
    prof, cid, sid, (a,) = live_class(world)
    fill_professor(prof, cid, sid, 200)
    from app import chat_messages

    shaped: list[int] = []
    real = chat_messages.chat_state

    def counting(row, *args, **kwargs):
        shaped.append(row["id"])
        return real(row, *args, **kwargs)

    monkeypatch.setattr(chat_messages, "chat_state", counting)
    live_chat(a, cid, sid)
    assert 0 < len(shaped) <= RECENT_LIMIT + 1


# --- 색인(0006) ------------------------------------------------------------------------------


def test_0006_adds_the_session_order_index_once(tmp_path):
    import shutil
    from datetime import UTC, datetime

    from app.clock import ManualClock

    old = tmp_path / "old"
    old.mkdir()
    for path in sorted(MIGRATIONS_DIR.glob("000[1-5]_*.sql")):
        shutil.copy(path, old / path.name)
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    conn = connect(tmp_path / "app.db")
    migrate(conn, old, clock)
    assert migrate(conn, MIGRATIONS_DIR, clock)[:1] == ["0006_chat_recent"]  # 뒤 스펙의 파일이 이어 붙는다
    cols = [r["name"] for r in conn.execute("PRAGMA index_info('chat_messages_session_order')")]
    assert cols == ["session_id", "id"]
    assert migrate(conn, MIGRATIONS_DIR, clock) == []
    conn.close()


def test_the_window_query_uses_the_session_order_index(world):
    from app.chat_messages import recent_query

    db = world.db()
    plan = " | ".join(r["detail"] for r in db.execute("EXPLAIN QUERY PLAN " + recent_query(), (1, 1)))
    assert "chat_listing_by_session" in plan, plan
    assert "chat_listing_latest" in plan, plan
    assert "TEMP B-TREE" not in plan, plan  # 정렬을 따로 하지 않는다
    assert "chat_moderation_latest" in plan, plan  # 숨김은 글마다 마지막 기록 하나


# --- 리뷰 반영: 학생 시점, 맨 위에 쌓인 남의 대기 글, 모든 글 목록과 같음 ---------------------------


def membership_of(world, cid, message_id):
    return world.db().execute("SELECT membership_id FROM chat_messages WHERE id = ?", (message_id,)).fetchone()[0]


def test_student_view_of_hiding_inside_the_window(world):
    # 남의 글을 숨기면 그다음 오래된 글이 채우고, 내 글을 숨기면 내용 없는 항목이 자리를 지킨다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    older = fill_professor(prof, cid, sid, 30)
    b_msg = fill_student(world, b, cid, sid, 1, "b")[0]
    a_msg = fill_student(world, a, cid, sid, 1, "a")[0]
    assert ids(live_chat(a, cid, sid)["messages"]) == older[2:] + [b_msg, a_msg]
    moderate(world, cid, sid, b_msg)
    chat = live_chat(a, cid, sid)
    assert ids(chat["messages"]) == older[1:] + [a_msg]
    assert chat["has_more"] is True
    moderate(world, cid, sid, a_msg)
    chat = live_chat(a, cid, sid)
    assert ids(chat["messages"]) == older[1:] + [a_msg]  # 숨긴 내 글도 센다
    assert chat["messages"][-1] == {"id": a_msg, "seq": a_msg, "hidden": True, "mine": True}


def test_more_than_thirty_pending_messages_of_others_on_top_are_skipped(world):
    # 200명이 5초 안에 쓰면 맨 위에 남의 대기 글이 쌓인다. 그 글은 세지 않고 그 아래 보이는 글 30개를 준다
    from datetime import timedelta

    from app.chat_messages import insert_message

    prof, cid, sid, (a, b) = live_class(world, students=2)
    made = fill_professor(prof, cid, sid, 31)
    b_first = post(b, cid, sid, "B", key="b0").json()["message"]["id"]
    b_member = membership_of(world, cid, b_first)
    now = world.clock.now()
    db = world.db()
    pending = [
        insert_message(db, cid, sid, "student", b_member, None, f"대기 {k}", f"bk{k}", now, now + timedelta(seconds=5))
        for k in range(40)
    ]
    db.commit()
    chat = live_chat(a, cid, sid)
    assert ids(chat["messages"]) == made[-30:]
    assert chat["has_more"] is True
    b_chat = live_chat(b, cid, sid)  # 쓴 학생에게는 자기 대기 글 30개가 최근이다
    assert ids(b_chat["messages"]) == pending[-30:]
    assert b_chat["has_more"] is True


@pytest.mark.parametrize("viewer", ["student", "projector"])
def test_the_window_is_the_tail_of_the_full_list(world, viewer):
    # 섞인 글(교수, 내 글, 남의 글, 숨김, 복원, 대기)에서 최근 30개는 모든 글 목록의 마지막 30개와 같다
    from app.chat_messages import recent_messages, session_messages

    prof, cid, sid, (a, b) = live_class(world, students=2)
    written = []
    for k in range(25):
        written.append(post(prof, cid, sid, f"교수 {k}", key=f"p{k}").json()["message"]["id"])
        client, tag = (a, "a") if k % 2 else (b, "b")
        written.append(post(client, cid, sid, f"{tag} {k}", key=f"{tag}{k}").json()["message"]["id"])
        world.clock.advance(seconds=1.6)
        if k % 5 == 4:
            moderate(world, cid, sid, written[-1])
        if k % 10 == 9:
            moderate(world, cid, sid, written[-1], action="restore")
    member = membership_of(world, cid, written[3]) if viewer == "student" else None
    now = world.clock.now()
    db = world.db()
    full = session_messages(db, cid, sid, viewer, now, member)
    recent, more = recent_messages(db, cid, sid, viewer, now, member)
    assert len(full) > 30
    assert recent == full[-30:]
    assert more is True
