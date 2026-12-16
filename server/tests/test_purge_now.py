"""001 T040: 정리 함수를 바로 쓸 수 있게 공개한다(강좌 삭제가 이 함수만 부른다, C6, C7, C11, C13).

- `purge_classroom_now`는 보관 시각과 상관없이 한 강좌를 6개월 정리와 같은 범위로 지운다. 지우는 코드는 여전히
  `purge.py` 하나뿐이다(003~006의 소스 검사).
- 이벤트(`events`)와 가명(`memberships`)은 지우지 않고, 정리 결과가 `pii_purged`로 한 번 쌓인다.
- 한 트랜잭션이라 중간에 실패하면 그대로이고, 호출하는 쪽이 이미 연 트랜잭션 안에서 쓰는 `purge_classroom_unlocked`도 있다.
- PDF 폴더는 행을 지운 트랜잭션이 끝난 뒤에 지운다.
"""

import json
from datetime import UTC, datetime

import pytest
from test_purge import PII_TABLES, archive, classroom, count, enroll, enter, full_classroom

from app import events, purge
from app.db import transaction

NOW = datetime(2026, 3, 2, 9, tzinfo=UTC)


def purge_now(world, cid, pdf_root=None):
    db = world.db()
    try:
        return purge.purge_classroom_now(db, cid, world.clock.now(), pdf_root)
    finally:
        db.close()


def put_pdf_folder(world, cid):
    folder = world.settings.pdf_root / str(cid)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "a.pdf").write_bytes(b"%PDF-1.4")
    return folder


@pytest.mark.constitution
def test_c11_purge_now_clears_an_active_classroom_without_waiting_for_six_months(world):
    _prof, cid, _token, _ = full_classroom(world)  # 보관하지 않은 진행 중 강좌
    for table in PII_TABLES:
        assert count(world, table, "classroom_id = ?", (cid,)) > 0, table
    purge_now(world, cid)
    for table in PII_TABLES:
        assert count(world, table, "classroom_id = ?", (cid,)) == 0, table
    assert count(world, "accounts") == 0 and count(world, "device_logins") == 0


@pytest.mark.constitution
def test_c6_purge_now_keeps_every_event_and_the_pseudonymous_memberships(world):
    _prof, cid, _token, _ = full_classroom(world)
    db = world.db()
    with transaction(db):  # 교수가 한 일이 기록으로 쌓여 있는 강좌
        events.record_event(db, cid, "login_revoked", "professor", 1, None, {}, world.clock.now())
    db.close()
    events_before = count(world, "events", "classroom_id = ?", (cid,))
    members_before = count(world, "memberships", "classroom_id = ?", (cid,))
    assert events_before > 0 and members_before > 0
    purge_now(world, cid)
    assert count(world, "events", "classroom_id = ?", (cid,)) == events_before + 1  # pii_purged 하나만 늘었다
    assert count(world, "memberships", "classroom_id = ?", (cid,)) == members_before
    (e,) = [dict(r) for r in world.db().execute("SELECT * FROM events WHERE type = 'pii_purged'")]
    assert (e["classroom_id"], e["actor_kind"]) == (cid, "system")
    assert "@" not in e["payload"]
    assert json.loads(e["payload"])["roster_entries"] == 2


@pytest.mark.constitution
def test_c7_no_email_name_or_student_no_is_left_after_purge_now(world):
    _prof, cid, _token, _ = full_classroom(world)
    purge_now(world, cid)
    db = world.db()
    for table in ("memberships", "events"):
        text = json.dumps([dict(r) for r in db.execute(f"SELECT * FROM {table}")], ensure_ascii=False)
        for secret in ("kim@x.kr", "lee@x.kr", "new@x.kr", "김철수", "이영희", "박민수"):
            assert secret not in text, (table, secret)


def test_other_classrooms_and_their_shared_accounts_are_untouched(world):
    _p1, cid, token1, student = full_classroom(world, "웹")
    p2, cid2, token2 = classroom(world, "데이터")
    enroll(p2, cid2, "7", "김철수", "kim@x.kr")
    enter(world, token2, student=student)  # 같은 학생이 다른 강좌에도 입장했다
    before = {t: count(world, t, "classroom_id = ?", (cid2,)) for t in PII_TABLES}
    accounts = count(world, "accounts")
    purge_now(world, cid)
    assert {t: count(world, t, "classroom_id = ?", (cid2,)) for t in PII_TABLES} == before
    assert count(world, "accounts") == accounts  # 다른 강좌가 쓰는 계정은 남는다
    assert count(world, "device_logins") > 0 and token1 != token2


def test_purge_now_twice_gives_the_same_result_and_records_once(world):
    _prof, cid, _token, _ = full_classroom(world)
    first = purge_now(world, cid)
    assert first is not None and first["roster_entries"] == 2
    assert purge_now(world, cid) is None  # 지울 것도 없고 이미 기록이 있다
    assert count(world, "events", "type = 'pii_purged'") == 1


def test_the_six_month_job_still_uses_the_same_purge(world):
    prof, cid, _token, _ = full_classroom(world)
    archive(prof, cid)
    world.clock.set(datetime(2026, 9, 1, 9, tzinfo=UTC))
    db = world.db()
    try:
        (result,) = purge.purge_due(db, world.clock.now())
    finally:
        db.close()
    assert result["counts"]["roster_entries"] == 2


def test_a_failure_halfway_leaves_everything_as_it_was(world, monkeypatch):
    _prof, cid, _token, _ = full_classroom(world)
    tables = PII_TABLES + ["accounts", "device_logins", "events"]
    before = {t: count(world, t) for t in tables}

    def boom(*_a, **_k):
        raise RuntimeError("디스크 오류")

    monkeypatch.setattr(purge.events, "record_event", boom)
    with pytest.raises(RuntimeError):
        purge_now(world, cid)
    assert {t: count(world, t) for t in tables} == before


def test_the_unlocked_form_joins_the_callers_transaction(world):
    """강좌 삭제는 정리와 `deleted_at`, 이벤트를 한 트랜잭션에서 한다. 호출하는 쪽이 실패하면 정리도 되돌아간다."""
    _prof, cid, _token, _ = full_classroom(world)
    before = {t: count(world, t) for t in PII_TABLES + ["events"]}
    db = world.db()
    try:
        with pytest.raises(RuntimeError), transaction(db):
            assert purge.purge_classroom_unlocked(db, cid, world.clock.now()) is not None
            raise RuntimeError("뒤 단계 실패")
    finally:
        db.close()
    assert {t: count(world, t) for t in before} == before


def test_pdf_folder_is_removed_after_the_rows_and_only_for_that_classroom(world):
    _p1, cid, _t, _ = full_classroom(world, "웹")
    _p2, cid2, _t2 = classroom(world, "데이터")
    mine, other = put_pdf_folder(world, cid), put_pdf_folder(world, cid2)
    purge_now(world, cid, world.settings.pdf_root)
    assert not mine.exists()
    assert other.exists()


def test_a_missing_pdf_folder_and_no_pdf_root_are_fine(world):
    _prof, cid, _token, _ = full_classroom(world)
    assert purge_now(world, cid, world.settings.pdf_root) is not None
    _p, cid2, _t = classroom(world, "다른")
    assert purge_now(world, cid2, None) is not None


def test_a_pdf_folder_that_cannot_be_removed_does_not_undo_the_purge(world, monkeypatch):
    _prof, cid, _token, _ = full_classroom(world)
    folder = put_pdf_folder(world, cid)

    def deny(*_a, **_k):
        raise PermissionError("denied")

    monkeypatch.setattr(purge.shutil, "rmtree", deny)
    assert purge_now(world, cid, world.settings.pdf_root) is not None
    assert count(world, "roster_entries", "classroom_id = ?", (cid,)) == 0
    assert folder.exists()  # 다음 정리 때 다시 지운다
    monkeypatch.undo()
    purge.remove_pdf_files(world.settings.pdf_root, cid)
    assert not folder.exists()
