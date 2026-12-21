"""004 T012: 보관 6개월 정리가 채팅 기록도 지운다. C11, C6(지운 수를 `pii_purged`에), C1·C2.

- 그 강좌의 `identity_lookups` → `chat_moderation` → `chat_messages`를 지운다(가리키는 쪽부터).
- 다른 강좌는 그대로다. 6개월 전에는 지우지 않는다.
- 정리한 뒤에는 작성자 확인도 "찾을 수 없는 글"이다(T011 노트 3).
"""

import json
from datetime import timedelta

import pytest
from attendance_world import act, entered_student, make_classroom, make_session
from test_attendance_purge import DUE, archive, count, run
from test_chat_moderation import moderate
from test_chat_post import post
from test_identity_lookup import lookup

from app import purge

CHAT_TABLES = list(purge.CHAT_TABLES)  # 정리 코드와 같은 목록
BODY = "정리되어야 할 채팅 내용"
EXPECTED = {"identity_lookups": 1, "chat_listing": 3, "chat_moderation": 2, "chat_messages": 3}


def chatted_classroom(world, name="웹 프로그래밍", owner="kim"):
    """세 채팅 표 모두에 행이 있는 끝난 강좌: 학생 글 둘(하나는 숨겼다가 복원), 교수 글 하나, 작성자 확인 하나."""
    prof, cid = make_classroom(world, owner=owner, name=name)
    student = entered_student(world, prof, cid, f"{owner}-{len(name)}@x.kr")
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    first = post(student, cid, sid, body=BODY, key="a").json()["message"]["id"]
    world.clock.advance(seconds=5)
    post(student, cid, sid, body="둘째 글", key="b")
    post(prof, cid, sid, body="교수 글", key="p")
    moderate(prof, cid, sid, first)
    moderate(prof, cid, sid, first, "restore")
    assert lookup(prof, cid, first).status_code == 201
    assert act(prof, cid, sid, "end").status_code == 200
    ensure_listing_rows(world, cid)
    return prof, cid, first


def ensure_listing_rows(world, cid):
    """글마다 공개 순서 기록(`post`)이 하나 있게 한다. 글쓰기가 직접 쓰기 전(007 T004)에는 마이그레이션이 옛 글에 넣어 준 것과 같은 행을 넣는다.
    정리가 이 표를 먼저 지우지 않으면 글을 지울 때 외래 키에 걸린다."""
    with world.db() as db:
        db.execute(
            "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
            "SELECT m.classroom_id, m.session_id, m.id, 'post', m.author_kind, "
            "coalesce(m.membership_id, m.github_id, m.assistant_id), m.created_at FROM chat_messages m "
            "WHERE m.classroom_id = ? AND NOT EXISTS (SELECT 1 FROM chat_listing l WHERE l.message_id = m.id) "
            "ORDER BY m.id",
            (cid,),
        )


def due(world):
    world.clock.set(DUE + timedelta(days=1))  # 보관한 뒤 6개월이 지났다


def test_the_fixture_fills_all_chat_tables(world):
    _prof, cid, _ = chatted_classroom(world)
    assert {t: count(world, t, cid) for t in CHAT_TABLES} == EXPECTED


def test_tables_are_purged_in_reference_order():
    # 작성자 확인, 공개 순서, 숨김 기록이 글을 가리키므로 그 셋을 먼저 지운다
    assert CHAT_TABLES == ["identity_lookups", "chat_listing", "chat_moderation", "chat_messages"]


@pytest.mark.constitution
def test_c11_purging_deletes_the_chat_of_that_classroom_only(world):
    prof, cid, _ = chatted_classroom(world)
    _prof2, other, _ = chatted_classroom(world, "앱 프로그래밍", owner="lee")
    archive(prof, cid)
    due(world)
    run(world)
    assert {t: count(world, t, cid) for t in CHAT_TABLES} == dict.fromkeys(CHAT_TABLES, 0)
    assert {t: count(world, t, other) for t in CHAT_TABLES} == EXPECTED  # 보관하지 않은 강좌는 그대로


@pytest.mark.constitution
def test_c11_the_chat_text_is_gone_after_the_purge(world):
    prof, cid, _ = chatted_classroom(world)
    archive(prof, cid)
    due(world)
    run(world)
    db = world.db()
    try:
        assert BODY not in "\n".join(db.iterdump())
    finally:
        db.close()


@pytest.mark.constitution
def test_c6_the_deleted_chat_counts_are_in_the_pii_purged_record(world):
    prof, cid, _ = chatted_classroom(world)
    archive(prof, cid)
    due(world)
    (result,) = run(world)
    assert {t: result["counts"][t] for t in CHAT_TABLES} == EXPECTED
    with world.db() as db:
        (payload,) = [json.loads(r["payload"]) for r in db.execute(
            "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (cid,)
        )]
    assert payload == result["counts"]
    assert BODY not in json.dumps(payload, ensure_ascii=False)


def test_nothing_of_chat_is_purged_before_six_months(world):
    prof, cid, _ = chatted_classroom(world)
    archive(prof, cid)
    world.clock.set(DUE - timedelta(days=1))
    assert run(world) == []
    assert {t: count(world, t, cid) for t in CHAT_TABLES} == EXPECTED


def test_a_classroom_without_chat_records_zero_for_the_three_tables(world):
    prof, cid = make_classroom(world)
    archive(prof, cid)
    due(world)
    (result,) = run(world)
    assert {t: result["counts"][t] for t in CHAT_TABLES} == dict.fromkeys(CHAT_TABLES, 0)


def test_running_again_records_nothing_more(world):
    prof, cid, _ = chatted_classroom(world)
    archive(prof, cid)
    due(world)
    assert len(run(world)) == 1
    world.clock.advance(days=1)
    assert run(world) == []


def test_lookup_after_the_purge_finds_no_message(world):
    # T011 노트 3: 정리한 뒤에는 글 자체가 없어 "찾을 수 없는 글입니다."다. 기록도 남지 않는다
    prof, cid, first = chatted_classroom(world)
    archive(prof, cid)
    due(world)
    run(world)
    prof = world.client("kim")  # 6개월 뒤라 다시 로그인한다
    res = lookup(prof, cid, first)
    assert (res.status_code, res.json()["detail"]) == (404, "찾을 수 없는 글입니다.")
    assert count(world, "identity_lookups", cid) == 0
    history = prof.get(f"/api/classrooms/{cid}/identity-lookups").json()
    assert history == {"lookups": []}


def test_admin_list_is_empty_after_the_purge(world):
    prof, cid, _ = chatted_classroom(world)
    sid = prof.get(f"/api/classrooms/{cid}/sessions").json()["items"][0]["id"]
    archive(prof, cid)
    due(world)
    run(world)
    prof = world.client("kim")
    assert prof.get(f"/api/classrooms/{cid}/sessions/{sid}/chat/messages").json() == {"messages": []}


@pytest.mark.constitution
def test_c6_a_classroom_purged_before_chat_purge_was_added_is_purged_again_with_a_new_record(world, monkeypatch):
    # 채팅(T001~T011)이 정리보다 먼저 배포됐다. 그 사이 정리된 강좌는 채팅이 남아 있고 `pii_purged` 기록도 있다.
    # 다음 정리가 남은 채팅을 지우면 그 수를 새 기록으로 남긴다(지운 것을 기록 없이 두지 않는다)
    prof, cid, _ = chatted_classroom(world)
    archive(prof, cid)
    due(world)
    monkeypatch.setattr(purge, "CHAT_TABLES", ())  # 예전 정리: 채팅 표를 모른다
    (old,) = run(world)
    assert not any(t in old["counts"] for t in CHAT_TABLES)
    monkeypatch.undo()
    assert {t: count(world, t, cid) for t in CHAT_TABLES} == EXPECTED
    world.clock.advance(days=1)
    (result,) = run(world)
    assert {t: result["counts"][t] for t in CHAT_TABLES} == EXPECTED
    assert {t: count(world, t, cid) for t in CHAT_TABLES} == dict.fromkeys(CHAT_TABLES, 0)
    with world.db() as db:
        recorded = db.execute(
            "SELECT COUNT(*) FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (cid,)
        ).fetchone()[0]
    assert recorded == 2
