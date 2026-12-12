"""006 T013 공개 상태 계산(AC3, AC20, AC23). 상태는 저장하지 않고 기록에서 계산한다(C6)."""

from datetime import UTC, datetime

import pytest
from test_publish_schema import NOW, add_attempt, add_link, add_result, make_classroom, make_session

from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.publish_state import SessionState, Try, compute, session_states

LINK, OTHER = 5, 4


def t(id, kind="publish", outcome="succeeded", link=LINK, at=None, sha=None):
    """outcome=None은 결과가 아직 없는 시도."""
    return Try(
        id=id, kind=kind, link_id=link, folder="published/c1/s1-week-1", created_at=f"2026-03-0{id}T09:00:00Z",
        outcome=outcome, commit_sha=(sha or f"{id}" * 40)[:40] if outcome == "succeeded" else None,
        result_at=(at or f"2026-03-0{id}T09:01:00Z") if outcome else None,
    )


def state(tries, link=LINK, checking=()):
    return compute(tries, link, frozenset(checking))


def test_no_attempts_is_not_published():
    assert state([]) == SessionState("none", None, None, None)


@pytest.mark.parametrize("kind", ["publish", "republish"])
def test_a_succeeded_publish_on_the_current_link_is_published(kind):
    got = state([t(1, kind)])
    assert (got.state, got.last_published_at, got.commit_sha) == ("published", "2026-03-01T09:01:00Z", "1" * 40)
    assert got.folder == "published/c1/s1-week-1"


def test_only_failed_attempts_keep_the_previous_state():
    assert state([t(1, outcome="failed")]).state == "none"
    assert state([t(1), t(2, "republish", "failed")]).state == "published"
    assert state([t(1), t(2, "republish", "failed")]).last_published_at == "2026-03-01T09:01:00Z"
    assert state([t(1), t(2, "unpublish", "failed")]).state == "published"
    # 내리기 성공 뒤의 실패는 공개 안 함 그대로
    assert state([t(1), t(2, "unpublish"), t(3, "republish", "failed")]).state == "none"


def test_the_last_succeeded_attempt_decides_and_republish_moves_the_date_and_commit():
    got = state([t(1), t(2, "republish", at="2026-03-09T10:00:00Z", sha="b" * 40)])
    assert (got.state, got.last_published_at, got.commit_sha) == ("published", "2026-03-09T10:00:00Z", "b" * 40)


def test_a_succeeded_unpublish_is_not_published_and_a_later_publish_is_published_again():
    assert state([t(1), t(2, "unpublish")]) == SessionState("none", None, None, None)
    assert state([t(1), t(2, "unpublish"), t(3, "republish")]).state == "published"


def test_the_order_of_the_given_attempts_does_not_matter():
    tries = [t(1), t(2, "unpublish"), t(3, "republish", sha="c" * 40)]
    assert state(list(reversed(tries))) == state(tries)
    assert state(list(reversed(tries))).commit_sha == "c" * 40


def test_ac3_a_publish_on_another_link_is_not_published():
    """연결을 끊거나 바꾸면 모든 회차가 공개 안 함이다. 같은 저장소를 다시 이어도 새 연결이다."""
    assert state([t(1, link=OTHER)]).state == "none"
    assert state([t(1, link=OTHER), t(2, "republish", "failed")]).state == "none"
    assert state([t(1, link=OTHER)], link=None).state == "none"
    assert state([t(1)], link=None).state == "none"


def test_ac3_publishing_again_on_the_new_link_is_published():
    assert state([t(1, link=OTHER), t(2, "publish", link=LINK)]).state == "published"


def test_an_attempt_without_a_result_is_publishing_and_keeps_the_last_date():
    got = state([t(1), t(2, "republish", None)])
    assert (got.state, got.last_published_at, got.commit_sha) == ("publishing", "2026-03-01T09:01:00Z", "1" * 40)
    assert state([t(1, outcome=None)]) == SessionState("publishing", None, None, "published/c1/s1-week-1")


def test_an_attempt_being_checked_is_checking():
    got = state([t(1), t(2, "republish", None)], checking={2})
    assert got.state == "checking" and got.last_published_at == "2026-03-01T09:01:00Z"
    # 확인 대상이 아닌 시도 번호는 영향이 없다
    assert state([t(1, outcome=None)], checking={9}).state == "publishing"


def test_an_attempt_without_a_result_wins_even_after_a_connection_change():
    assert state([t(1, link=OTHER), t(2, "publish", None)]).state == "publishing"
    assert state([t(1), t(2, "unpublish", None)]).state == "publishing"


# --- 기록(DB)에서 읽기 ---------------------------------------------------------------------------


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    yield conn
    conn.close()


def test_every_session_of_the_classroom_is_listed_and_only_that_classroom(db):
    c, other = make_classroom(db, "가"), make_classroom(db, "나")
    s1, s2, foreign = make_session(db, c, 1), make_session(db, c, 2), make_session(db, other, 1)
    link = add_link(db, c)
    add_result(db, c, add_attempt(db, c, s1, link))
    add_result(db, other, add_attempt(db, other, foreign, add_link(db, other)))
    got = session_states(db, c, link)
    assert list(got) == [s1, s2]
    assert got[s1].state == "published" and got[s2] == SessionState("none", None, None, None)


def test_the_state_follows_the_connection_rows_without_storing_anything(db):
    c = make_classroom(db)
    s = make_session(db, c)
    first = add_link(db, c)
    add_result(db, c, add_attempt(db, c, s, first))
    assert session_states(db, c, first)[s].state == "published"
    # 연결 끊기 → 모두 공개 안 함. 같은 저장소를 다시 이어도 새 연결이라 그대로 공개 안 함
    add_link(db, c, "disconnect", reason=None)
    assert session_states(db, c, None)[s].state == "none"
    again = add_link(db, c)
    assert session_states(db, c, again)[s].state == "none"
    # 새 연결에서 공개하면 다시 공개됨
    add_result(db, c, add_attempt(db, c, s, again, "republish"), sha="c" * 40)
    assert session_states(db, c, again)[s].state == "published"


def test_ac23_going_back_to_live_does_not_change_the_state(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    add_result(db, c, add_attempt(db, c, s, link))
    db.execute("UPDATE class_sessions SET status = 'live' WHERE id = ?", (s,))
    assert session_states(db, c, link)[s].state == "published"


def test_a_pending_attempt_is_publishing_or_checking_by_the_given_ids(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    first = add_attempt(db, c, s, link)
    add_result(db, c, first)
    pending = add_attempt(db, c, s, link, "republish")
    assert session_states(db, c, link)[s].state == "publishing"
    assert session_states(db, c, link, frozenset({pending}))[s].state == "checking"
    assert session_states(db, c, link)[s].last_published_at == NOW


def test_the_folder_comes_from_the_attempts_and_a_failed_result_is_skipped(db):
    c = make_classroom(db)
    s = make_session(db, c)
    link = add_link(db, c)
    add_result(db, c, add_attempt(db, c, s, link, folder="published/c1/s1-a"), sha="d" * 40)
    add_result(db, c, add_attempt(db, c, s, link, "republish", folder="published/c1/s1-a"), outcome="failed", sha=None, error="unknown")
    got = session_states(db, c, link)[s]
    assert (got.state, got.folder, got.commit_sha) == ("published", "published/c1/s1-a", "d" * 40)
