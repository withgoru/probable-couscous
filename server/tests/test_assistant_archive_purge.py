"""007 T019: 강좌 보관이 조교 세션을 끊고, 보관 6개월 정리와 강좌 삭제가 조교·금칙어·공개 순서 기록을 지운다(AC22, C6, C7, C11, C13).

- `archive_classroom`: 같은 트랜잭션에서 조교 로그인을 취소하고 쓸 수 있는 조교 코드를 대체한 뒤, **커밋한 뒤에**
  `assistant_revoked{assistant_id, reason: "assistant_signed_out"}`를 발행한다(실제 열린 WebSocket을 닫는 것은 T021).
- `purge.py`: 조교 로그인·챌린지·조교(이름·이메일), 금칙어, 공개 순서(`chat_listing`)를 외래 키 순서대로 지우고 조교 입장 링크를 비운다.
  강좌 삭제도 같은 코드다. `events`는 남고 이메일이 없다. 지우는 코드는 `purge.py` 한 곳이다.
"""

import json
import re
from datetime import timedelta
from pathlib import Path

import pytest
from assistant_world import (
    assistant_link,
    enter_as_assistant,
    new_course,
    register,
    seed_assistant,
    seed_challenge,
)
from test_attendance_purge import DUE
from test_chat_post import live_class
from test_chat_purge import chatted_classroom

from app import purge

EMAIL = "ta@x.kr"
ASSISTANT_TABLES = ("assistant_logins", "assistant_challenges", "classroom_assistants")


def rows(world, sql, *params):
    with world.db() as db:
        return [tuple(r) for r in db.execute(sql, params)]


def count(world, table, cid):
    return rows(world, f"SELECT COUNT(*) FROM {table} WHERE classroom_id = ?", cid)[0][0]


def run(world):
    db = world.db()
    try:
        return purge.purge_due(db, world.clock.now())
    finally:
        db.close()


@pytest.fixture
def seen(world, monkeypatch):
    """발행을 가로챈다. 발행하는 순간 DB의 보관 상태와 살아 있는 조교 로그인 수도 함께 남긴다(커밋 뒤인지 확인하려고)."""
    out = []
    bus = world.app.state.bus
    original = bus.publish

    def spy(room, event):
        with world.db() as db:
            status = db.execute("SELECT status FROM classrooms WHERE id = ?", (int(room.split(":")[1]),)).fetchone()[0]
            live = db.execute("SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL").fetchone()[0]
        out.append({"room": room, "event": dict(event), "status": status, "live_logins": live})
        original(room, event)

    monkeypatch.setattr(bus, "publish", spy)
    return out


def revocations(seen):
    return [(p["room"], p["event"]) for p in seen if p["event"]["type"] == "assistant_revoked"]


def course_with_assistants(world):
    """조교 셋이 있는 강좌: 둘은 로그인(한 명은 기기 둘), 한 명은 코드를 받고 교수님께 알렸다. 한 명은 해제했다."""
    prof, cid = new_course(world)
    first, second = register(prof, cid, "일조교", "one@x.kr"), register(prof, cid, "이조교", "two@x.kr")
    waiting, gone = register(prof, cid, "삼조교", "three@x.kr"), register(prof, cid, "사조교", "four@x.kr")
    token = assistant_link(prof, cid)
    enter_as_assistant(world, token, "one@x.kr")
    world.clock.advance(seconds=61)
    enter_as_assistant(world, token, "one@x.kr")  # 같은 조교의 두 번째 기기
    enter_as_assistant(world, token, "two@x.kr")
    visitor = world.client()
    visitor.headers.update({"Origin": "http://localhost:8000"})
    visitor.post(f"/api/assistant/{token}/email", json={"email": "three@x.kr"})
    visitor.post(f"/api/assistant/{token}/notify-professor", json={"email": "three@x.kr"})
    prof.delete(f"/api/classrooms/{cid}/assistants/{gone}")
    return prof, cid, token, {"one": first, "two": second, "three": waiting, "gone": gone}


# --- 강좌 보관 ---------------------------------------------------------------------------------------------------


def test_archiving_ends_every_assistant_login_and_the_unused_codes(world, seen):
    prof, cid, _token, ids = course_with_assistants(world)
    assert rows(world, "SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL")[0][0] == 3
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
    assert rows(world, "SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL")[0][0] == 0
    assert rows(world, "SELECT status FROM assistant_challenges WHERE assistant_id = ?", ids["three"]) == [("superseded",)]
    assert rows(world, "SELECT COUNT(*) FROM assistant_challenges WHERE status = 'active'")[0][0] == 0


def test_archiving_announces_each_signed_in_assistant_once_after_the_commit(world, seen):
    prof, cid, _token, ids = course_with_assistants(world)
    seen.clear()
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
    hits = revocations(seen)
    assert sorted(h[1]["assistant_id"] for h in hits) == sorted([ids["one"], ids["two"]])  # 기기가 둘이어도 한 번
    assert {h[0] for h in hits} == {f"class:{cid}"}
    assert {h[1]["reason"] for h in hits} == {"assistant_signed_out"}
    assert all(set(h[1]) == {"type", "assistant_id", "reason"} for h in hits)
    assert all(p["status"] == "archived" and p["live_logins"] == 0 for p in seen if p["event"]["type"] == "assistant_revoked")
    # 교수 화면에는 사라진 대기 코드만 알린다
    updated = [(p["room"], p["event"]["type"]) for p in seen if p["event"]["type"] == "assistant_pending.updated"]
    assert updated == [(f"admin:{cid}", "assistant_pending.updated")]


def test_the_cookie_stops_working_and_reopening_does_not_bring_it_back(world):
    prof, cid, token, _ids = course_with_assistants(world)
    world.clock.advance(seconds=61)  # 같은 조교의 다시 받기 대기(60초)
    ta, _ = enter_as_assistant(world, token, "two@x.kr")
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}).json()["id"]
    quizzes = f"/api/classrooms/{cid}/sessions/{sid}/quizzes"
    assert ta.get(quizzes).status_code == 200
    prof.post(f"/api/classrooms/{cid}/archive")
    assert ta.get(quizzes).status_code == 401  # 이 기기의 조교 로그인은 끝났다
    assert ta.get(f"/api/assistant/{token}/me").status_code == 403  # 보관된 강좌의 링크는 막힌다
    prof.post(f"/api/classrooms/{cid}/unarchive")
    assert ta.get(quizzes).status_code == 401  # 다시 열어도 이메일 인증이 필요하다
    assert ta.get(f"/api/assistant/{token}/me").json() == {"state": "login"}


def test_a_code_mail_still_queued_when_archiving_is_never_sent(world):
    prof, cid, _token, _ids = course_with_assistants(world)
    assert rows(world, "SELECT COUNT(*) FROM mail_outbox WHERE status = 'pending'")[0][0] >= 1
    sent_before = len(world.app.state.mailer.sent)
    prof.post(f"/api/classrooms/{cid}/archive")
    world.app.state.mail_worker.process_due()
    assert len(world.app.state.mailer.sent) == sent_before
    assert rows(world, "SELECT status, to_email FROM mail_outbox WHERE kind = 'assistant_code' AND status = 'failed'")[0][1] is None


def test_other_classrooms_are_left_alone(world, seen):
    prof, cid, _token, _ids = course_with_assistants(world)
    _other_prof, other_cid = new_course(world, "lee", "다른 강좌")
    other_aid, _cookie = seed_assistant(world, other_cid)
    other_challenge, _ = seed_challenge(world, other_cid, other_aid)
    seen.clear()
    prof.post(f"/api/classrooms/{cid}/archive")
    assert rows(world, "SELECT revoked_at FROM assistant_logins WHERE classroom_id = ?", other_cid) == [(None,)]
    assert rows(world, "SELECT status FROM assistant_challenges WHERE id = ?", other_challenge) == [("active",)]
    assert all(p["room"] != f"class:{other_cid}" for p in seen)


def test_nothing_is_ended_or_announced_when_the_archive_is_refused(world, seen):
    prof, cid, _sid, _people = live_class(world)
    prof.headers.update({"Origin": "http://localhost:8000"})
    aid, _cookie = seed_assistant(world, cid)
    seed_challenge(world, cid, aid)
    seen.clear()
    res = prof.post(f"/api/classrooms/{cid}/archive")  # 수업 중이라 보관하지 않는다
    assert res.status_code == 409
    assert rows(world, "SELECT revoked_at FROM assistant_logins")[0] == (None,)
    assert rows(world, "SELECT status FROM assistant_challenges") == [("active",)]
    assert revocations(seen) == []
    assert rows(world, "SELECT status FROM classrooms WHERE id = ?", cid) == [("active",)]


def test_archiving_twice_announces_only_the_first_time(world, seen):
    prof, cid, _token, _ids = course_with_assistants(world)
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
    seen.clear()
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 409
    assert seen == []


def test_the_login_changes_roll_back_with_the_archive(world, monkeypatch):
    """보관과 조교 로그인 취소는 한 트랜잭션이다. 기록에 실패하면 둘 다 그대로다."""
    prof, cid, _token, _ids = course_with_assistants(world)
    from app import classrooms

    def boom(*_a, **_k):
        raise RuntimeError("기록 실패")

    monkeypatch.setattr(classrooms.events, "record_event", boom)
    with pytest.raises(RuntimeError):
        prof.post(f"/api/classrooms/{cid}/archive")
    assert rows(world, "SELECT status FROM classrooms WHERE id = ?", cid) == [("active",)]
    assert rows(world, "SELECT COUNT(*) FROM assistant_logins WHERE revoked_at IS NULL")[0][0] == 3
    assert rows(world, "SELECT COUNT(*) FROM assistant_challenges WHERE status = 'active'")[0][0] >= 1


# --- 6개월 정리와 강좌 삭제 -----------------------------------------------------------------------------------------


def full_classroom(world):
    """채팅(공개 순서 포함)·금칙어·조교(로그인·코드·해제)가 모두 있는 끝난 강좌."""
    prof, cid, _first = chatted_classroom(world)
    prof.headers.update({"Origin": "http://localhost:8000"})
    assert prof.post(f"/api/classrooms/{cid}/chat-words", json={"word": "금칙어"}).status_code == 201
    assert prof.post(f"/api/classrooms/{cid}/chat-words", json={"word": "비속어"}).status_code == 201
    register(prof, cid, "일조교", "one@x.kr")
    register(prof, cid, "이조교", "two@x.kr")
    gone = register(prof, cid, "삼조교", "three@x.kr")
    token = assistant_link(prof, cid)
    enter_as_assistant(world, token, "one@x.kr")
    visitor = world.client()
    visitor.headers.update({"Origin": "http://localhost:8000"})
    visitor.post(f"/api/assistant/{token}/email", json={"email": "two@x.kr"})
    visitor.post(f"/api/assistant/{token}/notify-professor", json={"email": "two@x.kr"})
    prof.delete(f"/api/classrooms/{cid}/assistants/{gone}")
    return prof, cid, token


EXPECTED_ASSISTANT_COUNTS = {"assistant_logins": 1, "assistant_challenges": 2, "classroom_assistants": 3, "chat_filter_words": 2}


def test_the_fixture_fills_every_table_the_purge_must_clear(world):
    _prof, cid, _token = full_classroom(world)
    for table in (*ASSISTANT_TABLES, "chat_filter_words", "chat_listing", "chat_messages", "chat_moderation", "mail_outbox"):
        assert count(world, table, cid) > 0, table
    assert rows(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid)[0][0]


def test_the_six_month_purge_clears_assistants_words_and_the_listing_in_order(world):
    prof, cid, _token = full_classroom(world)
    other_prof, other = new_course(world, "lee", "다른 강좌")
    kept_assistant = register(other_prof, other, "남는 조교", "keep@x.kr")
    other_link = assistant_link(other_prof, other)
    other_prof.post(f"/api/classrooms/{other}/chat-words", json={"word": "남을낱말"})
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200
    world.clock.set(DUE + timedelta(days=1))
    (result,) = [r for r in run(world) if r["classroom_id"] == cid]
    counts = result["counts"]
    for table, expected in EXPECTED_ASSISTANT_COUNTS.items():
        assert counts[table] == expected, (table, counts)
    assert counts["chat_listing"] > 0 and counts["chat_messages"] > 0  # 외래 키 순서가 맞아 글도 함께 지워졌다
    for table in (*ASSISTANT_TABLES, "chat_filter_words", "chat_listing", "chat_messages", "mail_outbox"):
        assert count(world, table, cid) == 0, table
    assert rows(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid) == [(None,)]  # 강좌 행은 남는다
    # 다른 강좌는 그대로다
    assert count(world, "classroom_assistants", other) == 1 and kept_assistant
    assert count(world, "chat_filter_words", other) == 1
    assert rows(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", other) == [(other_link,)]


def test_the_purge_is_recorded_without_emails_and_keeps_the_event_history(world):
    prof, cid, _token = full_classroom(world)
    before = rows(world, "SELECT id, type, actor_kind, actor_ref, payload FROM events WHERE type LIKE 'assistant_%' ORDER BY id")
    assert {r[1] for r in before} >= {"assistant_added", "assistant_removed"}
    prof.post(f"/api/classrooms/{cid}/archive")
    world.clock.set(DUE + timedelta(days=1))
    run(world)
    after = rows(world, "SELECT id, type, actor_kind, actor_ref, payload FROM events WHERE type LIKE 'assistant_%' ORDER BY id")
    assert after == before  # 기록은 지우지 않는다(C6)
    (purged,) = rows(world, "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", cid)
    payload = json.loads(purged[0])
    assert {"assistant_logins", "assistant_challenges", "classroom_assistants", "chat_filter_words"} <= set(payload)
    dump = json.dumps(rows(world, "SELECT * FROM events"), ensure_ascii=False)
    assert not re.search(r"[\w.]+@[\w.]+", dump)  # C7: 어떤 기록에도 이메일이 없다
    for email in ("one@x.kr", "two@x.kr", "three@x.kr"):
        assert not [t for t in all_tables_containing(world, email)], email


def all_tables_containing(world, needle):
    """이 문자열이 들어 있는 (표, 열)."""
    found = []
    with world.db() as db:
        for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").fetchall():
            for row in db.execute(f'SELECT * FROM "{table}"'):
                if any(needle in str(v) for v in tuple(row)):
                    found.append(table)
    return found


def test_before_six_months_nothing_is_purged(world):
    prof, cid, _token = full_classroom(world)
    prof.post(f"/api/classrooms/{cid}/archive")
    world.clock.set(DUE - timedelta(days=1))
    assert run(world) == []
    assert count(world, "classroom_assistants", cid) == 3 and count(world, "chat_filter_words", cid) == 2


def test_running_the_purge_again_changes_nothing_and_records_nothing_new(world):
    prof, cid, _token = full_classroom(world)
    prof.post(f"/api/classrooms/{cid}/archive")
    world.clock.set(DUE + timedelta(days=1))
    assert [r["classroom_id"] for r in run(world)] == [cid]
    snapshot = rows(world, "SELECT COUNT(*) FROM events")
    assert run(world) == []
    assert rows(world, "SELECT COUNT(*) FROM events") == snapshot


def test_deleting_the_classroom_purges_the_same_things_at_once(world):
    prof, cid, token = full_classroom(world)
    assert prof.post(f"/api/classrooms/{cid}/archive").status_code == 200  # 수업을 시작한 강좌는 보관한 뒤에 삭제한다
    res = prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹 프로그래밍"})
    assert res.status_code == 200, res.text  # 보관한 지 6개월이 되기 전이다
    for table in (*ASSISTANT_TABLES, "chat_filter_words", "chat_listing", "chat_messages", "mail_outbox"):
        assert count(world, table, cid) == 0, table
    assert rows(world, "SELECT assistant_invite_token FROM classrooms WHERE id = ?", cid) == [(None,)]
    (purged,) = rows(world, "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", cid)
    counts = json.loads(purged[0])
    # 보관할 때 로그인이 이미 취소돼도 행은 남아 있다가 삭제 때 지워진다. 챌린지도 대체된 채 남아 있다
    assert {t: counts[t] for t in EXPECTED_ASSISTANT_COUNTS} == EXPECTED_ASSISTANT_COUNTS
    assert world.client().get(f"/api/assistant/{token}").status_code == 404  # 지워진 뒤 링크는 열리지 않는다


def test_deleting_a_classroom_that_never_started_ends_a_live_assistant_login_too(world):
    prof, cid = new_course(world)
    register(prof, cid, "일조교", "one@x.kr")
    token = assistant_link(prof, cid)
    ta, _ = enter_as_assistant(world, token, "one@x.kr")
    assert ta.get(f"/api/assistant/{token}/me").json()["state"] == "entered"
    res = prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹"})
    assert res.status_code == 200, res.text
    assert (count(world, "assistant_logins", cid), count(world, "classroom_assistants", cid)) == (0, 0)
    (purged,) = rows(world, "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", cid)
    assert json.loads(purged[0])["assistant_logins"] == 1
    # 쿠키는 어디에도 맞지 않는다: 조교 요청은 익명(401)이나 삭제된 강좌(404)로 끝난다
    assert ta.get(f"/api/classrooms/{cid}/sessions/1/quizzes").status_code in (401, 404)
    assert ta.get(f"/api/assistant/{token}/me").status_code == 404


def test_only_purge_py_deletes_these_tables():
    """지우는 코드는 purge.py 한 곳이다. 조교·금칙어·공개 순서 표를 지우는 SQL이 다른 파일에 없다."""
    app_dir = Path(__file__).resolve().parent.parent / "app"
    names = (*ASSISTANT_TABLES, "chat_filter_words", "chat_listing")
    pattern = re.compile(r"DELETE\s+FROM\s+(" + "|".join(names) + r")\b", re.IGNORECASE)
    offenders = [f.name for f in sorted(app_dir.glob("*.py")) if f.name != "purge.py" and pattern.search(f.read_text())]
    assert offenders == []
    purge_source = (app_dir / "purge.py").read_text()
    for name in names:
        assert name in purge_source, name  # purge.py가 이 표들을 정말 지운다
    migrations = [f.name for f in sorted((app_dir / "migrations").glob("*.sql")) if pattern.search(f.read_text())]
    assert migrations == []


def test_the_purge_tuples_list_every_assistant_table_after_the_chat_tables():
    assert purge.ASSISTANT_TABLES == ASSISTANT_TABLES  # 외래 키 순서: 로그인·챌린지가 조교를 가리키므로 조교가 맨 끝이다
    assert "chat_filter_words" in purge.MODERATION_TABLES
    assert "chat_listing" in purge.CHAT_TABLES and purge.CHAT_TABLES.index("chat_listing") < purge.CHAT_TABLES.index("chat_messages")


