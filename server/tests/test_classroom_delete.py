"""001 T042: 강좌 삭제 서버(AC59~AC62, AC64, AC65).

- 수업을 시작한 적 없는 진행 중 강좌와 보관된 강좌는 삭제된다. 시작한 적 있는 진행 중 강좌는 먼저 보관해야 한다.
- 6개월 정리와 같은 범위(`purge`)를 한 트랜잭션에서 지우고, 강좌 행은 `deleted_at`으로 숨기고, `classroom_deleted`를 쌓는다.
- 이벤트는 지우지 않고(C6), 이메일·이름·학번이 어디에도 남지 않으며(C7), 중간에 실패하면 그대로다(C13).
"""

import json

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_purge import attended_classroom
from test_chat_purge import chatted_classroom
from test_publish_connect import pub  # noqa: F401  (픽스처)
from test_publish_schema import add_attempt, add_link, add_result
from test_purge import PII_TABLES, archive, count, full_classroom
from test_quiz_purge import quizzed_classroom

from app import events, purge

NAME = "웹 프로그래밍"
STARTED = "수업을 시작한 강좌는 먼저 보관해야 삭제할 수 있습니다."
PUBLISHING = "공개가 끝난 뒤 삭제해 주세요."
DELETED = "삭제된 강좌입니다."


def delete(prof, cid, name=NAME):
    return prof.post(f"/api/classrooms/{cid}/delete", json={"name": name}, headers=ORIGIN)


def row(world, cid):
    with world.db() as db:
        return dict(db.execute("SELECT * FROM classrooms WHERE id = ?", (cid,)).fetchone())


def unstarted(world, name=NAME):
    """명단, 입장한 학생, 입장 요청, 올려 둔 회차가 있고 수업은 한 번도 하지 않은 강좌."""
    prof, cid, _token, _student = full_classroom(world, name)
    make_session(prof, cid, "1주차")
    return prof, cid


def clear_start(world, cid):
    """수업을 시작한 흔적(`first_started_at`)만 지워 다른 조건이 따로 막는지 본다."""
    with world.db() as db:
        db.execute("UPDATE class_sessions SET first_started_at = NULL, status = 'scheduled' WHERE classroom_id = ?", (cid,))


# --- 삭제된다 (AC59, AC62, AC65) ---------------------------------------------------------------------------------------


@pytest.mark.constitution
def test_c11_an_unstarted_classroom_is_deleted_right_away_and_the_personal_data_is_gone(world):
    prof, cid = unstarted(world)
    for table in PII_TABLES:
        assert count(world, table, "classroom_id = ?", (cid,)) > 0, table
    r = delete(prof, cid)
    assert r.status_code == 200, r.text
    for table in PII_TABLES:
        assert count(world, table, "classroom_id = ?", (cid,)) == 0, table
    assert row(world, cid)["deleted_at"] is not None


@pytest.mark.constitution
def test_c6_events_stay_and_one_deleted_record_without_personal_data_is_added(world):
    prof, cid = unstarted(world)
    before = count(world, "events", "classroom_id = ?", (cid,))
    assert delete(prof, cid).status_code == 200
    assert count(world, "events", "classroom_id = ?", (cid,)) == before + 2  # pii_purged와 classroom_deleted
    with world.db() as db:
        (e,) = [dict(r) for r in db.execute("SELECT * FROM events WHERE type = 'classroom_deleted'")]
    assert (e["classroom_id"], e["actor_kind"], e["actor_ref"], e["subject_roster_entry_id"]) == (cid, "professor", 101, None)
    assert json.loads(e["payload"]) == {} and e["created_at"] == world.clock.now().isoformat()


@pytest.mark.constitution
def test_c7_no_email_name_or_student_no_is_left_after_the_deletion(world):
    prof, cid = unstarted(world)
    assert delete(prof, cid).status_code == 200
    with world.db() as db:
        text = json.dumps(
            [dict(r) for t in ("memberships", "events") for r in db.execute(f"SELECT * FROM {t}")], ensure_ascii=False
        )
    for secret in ("kim@x.kr", "lee@x.kr", "new@x.kr", "김철수", "이영희", "박민수"):
        assert secret not in text, secret


def test_the_classroom_disappears_from_the_list_and_its_link_stops_working(world):
    prof, cid, token, student = full_classroom(world, NAME)
    assert delete(prof, cid).status_code == 200
    assert prof.get("/api/classrooms").json()["classrooms"] == []
    assert prof.get(f"/api/classrooms/{cid}").json()["detail"] == DELETED
    assert student.get(f"/api/join/{token}/me").status_code in (401, 403, 404)  # 로그인 유지도 이어지지 않는다


def test_the_status_is_closed_so_that_every_existing_closed_path_applies(world):
    prof, cid = unstarted(world)
    assert delete(prof, cid).status_code == 200
    r = row(world, cid)
    assert r["status"] == "archived" and r["archived_at"] is not None


def test_a_second_deletion_and_other_classrooms_are_handled_separately(world):
    prof, cid = unstarted(world)
    _other, keep = unstarted(world, "다른 강좌")
    assert delete(prof, cid).status_code == 200
    again = delete(prof, cid)
    assert (again.status_code, again.json()["detail"]) == (404, DELETED)
    assert row(world, keep)["deleted_at"] is None
    assert count(world, "roster_entries", "classroom_id = ?", (keep,)) == 2


def test_a_deleted_classroom_deletes_its_slide_bundles_but_keeps_the_sessions_and_sent_items(world):
    prof, cid = unstarted(world)
    store = world.app.state.deck_store
    with world.db() as db:
        sid = db.execute("SELECT id FROM class_sessions WHERE classroom_id = ?", (cid,)).fetchone()["id"]
        deck = db.execute(
            "INSERT INTO decks(classroom_id, session_id, original_name, slide_count, size_bytes, uploaded_at) "
            "VALUES (?, ?, 'a.zip', 1, 1, '2026-03-01T00:00:00+00:00')",
            (cid, sid),
        ).lastrowid
        db.execute(
            "INSERT INTO session_items(classroom_id, session_id, body, client_key, created_at) "
            "VALUES (?, ?, '보낸 글', 'k', '2026-03-01T00:00:00+00:00')",
            (cid, sid),
        )
    folder = store.path_for(cid, deck)
    folder.mkdir(parents=True)
    (folder / "index.html").write_text("x")
    assert delete(prof, cid).status_code == 200
    assert count(world, "decks", "classroom_id = ?", (cid,)) == 0 and not folder.exists()
    assert count(world, "class_sessions", "classroom_id = ?", (cid,)) == 1  # 회차와 보낸 항목은 C6 때문에 남는다
    assert count(world, "session_items", "classroom_id = ?", (cid,)) == 1


# --- 시작한 적 있는 강좌 (AC59, AC60) -----------------------------------------------------------------------------------


def test_a_started_active_classroom_cannot_be_deleted_until_it_is_archived(world):
    prof, cid = make_classroom(world, name=NAME)
    sid = make_session(prof, cid)
    assert act(prof, cid, sid, "start").status_code == 200
    assert act(prof, cid, sid, "end").status_code == 200
    r = delete(prof, cid)
    assert (r.status_code, r.json()["detail"]) == (409, STARTED)
    assert row(world, cid)["deleted_at"] is None
    archive(prof, cid)
    assert delete(prof, cid).status_code == 200  # 보관한 뒤에는 6개월을 기다리지 않는다


@pytest.mark.parametrize(
    "build",
    [attended_classroom, lambda w: chatted_classroom(w)[:2], lambda w: quizzed_classroom(w)[:2]],
    ids=["attendance", "chat", "quiz"],
)
def test_each_trace_of_a_class_alone_blocks_the_deletion_of_an_active_classroom(world, build):
    prof, cid = build(world)[:2]
    clear_start(world, cid)  # 시작 기록이 없어도 출석·채팅·퀴즈 응답 하나만으로 막힌다
    r = delete(prof, cid)
    assert (r.status_code, r.json()["detail"]) == (409, STARTED)


def test_a_publish_attempt_alone_blocks_the_deletion_of_an_active_classroom(world):
    prof, cid = make_classroom(world, name=NAME)
    sid = make_session(prof, cid)
    with world.db() as db:
        link = add_link(db, cid)
        add_result(db, cid, add_attempt(db, cid, sid, link))
    r = delete(prof, cid)
    assert (r.status_code, r.json()["detail"]) == (409, STARTED)


def test_an_archived_classroom_is_deleted_even_if_classes_were_held(world):
    prof, cid = attended_classroom(world)
    archive(prof, cid)
    assert delete(prof, cid).status_code == 200
    for table in ("attendance_marks", "attendance_windows", "attendance_requests", "attendance_decisions"):
        assert count(world, table, "classroom_id = ?", (cid,)) == 0, table


# --- 공개 진행 중 (AC64) ------------------------------------------------------------------------------------------------


def test_a_publish_in_progress_blocks_the_deletion_and_nothing_is_sent_to_github(pub, fake_github):  # noqa: F811
    prof, cid = make_classroom(pub, name=NAME)
    sid = make_session(prof, cid)
    with pub.db() as db:
        add_attempt(db, cid, sid, add_link(db, cid))  # 결과가 아직 없다
    archive(prof, cid)
    before = list(fake_github.requests)
    r = delete(prof, cid)
    assert (r.status_code, r.json()["detail"]) == (409, PUBLISHING)
    assert row(pub, cid)["deleted_at"] is None
    assert fake_github.requests == before


def test_deleting_a_published_classroom_sends_nothing_to_github_and_clears_the_app_records(pub, fake_github):  # noqa: F811
    prof, cid = make_classroom(pub, name=NAME)
    sid = make_session(prof, cid)
    with pub.db() as db:
        add_result(db, cid, add_attempt(db, cid, sid, add_link(db, cid)))
    archive(prof, cid)
    before = list(fake_github.requests)
    assert delete(prof, cid).status_code == 200
    assert fake_github.requests == before
    for table in ("publish_links", "publish_attempts", "publish_results"):
        assert count(pub, table, "classroom_id = ?", (cid,)) == 0, table


# --- 입력과 권한 -------------------------------------------------------------------------------------------------------


def test_a_wrong_name_is_refused_and_a_name_with_spaces_around_it_is_accepted(world):
    prof, cid = unstarted(world)
    r = delete(prof, cid, "다른 이름")
    assert r.status_code == 422 and "강좌 이름" in r.json()["detail"]
    assert delete(prof, cid, "").status_code == 422
    assert prof.post(f"/api/classrooms/{cid}/delete", json={}, headers=ORIGIN).status_code == 422
    assert row(world, cid)["deleted_at"] is None
    assert delete(prof, cid, f"  {NAME} ").status_code == 200


def test_only_the_owner_can_delete(world):
    _prof, cid = unstarted(world)
    other = world.client("lee")
    assert delete(other, cid).status_code == 403
    assert delete(world.client(), cid).status_code == 401
    assert row(world, cid)["deleted_at"] is None


# --- 실패하면 그대로 (C13) ----------------------------------------------------------------------------------------------


def test_a_failure_after_the_purge_undoes_everything(world, monkeypatch):
    prof, cid = unstarted(world)
    tables = [*PII_TABLES, "events", "decks", "accounts", "device_logins"]
    before = {t: count(world, t) for t in tables}
    real = events.record_event

    def fail_on_deleted(db, classroom_id, type, *a, **k):
        if type == "classroom_deleted":
            raise RuntimeError("디스크 오류")
        return real(db, classroom_id, type, *a, **k)

    monkeypatch.setattr(events, "record_event", fail_on_deleted)
    with pytest.raises(RuntimeError):
        delete(prof, cid)
    monkeypatch.undo()
    assert {t: count(world, t) for t in tables} == before
    assert row(world, cid)["deleted_at"] is None
    assert delete(prof, cid).status_code == 200  # 다시 시도하면 끝난다


def test_the_pdf_folder_is_removed_and_a_failed_removal_is_finished_by_the_daily_job(world, monkeypatch):
    prof, cid = unstarted(world)
    folder = world.settings.pdf_root / str(cid)
    folder.mkdir(parents=True)
    (folder / "a.pdf").write_bytes(b"%PDF-1.4")

    def deny(*_a, **_k):
        raise PermissionError("denied")

    monkeypatch.setattr(purge.shutil, "rmtree", deny)
    assert delete(prof, cid).status_code == 200  # 파일을 못 지워도 삭제는 끝난다
    assert folder.exists() and row(world, cid)["deleted_at"] is not None
    monkeypatch.undo()
    db = world.db()
    try:
        purge.purge_due(db, world.clock.now(), world.settings.pdf_root)
    finally:
        db.close()
    assert not folder.exists()  # 하루 정리 작업이 남은 폴더를 지운다


# --- 화면이 쓰는 목록 응답 (AC60, AC64) ---------------------------------------------------------------------------------


def reasons(prof):
    return {c["id"]: c["delete_blocked_reason"] for c in prof.get("/api/classrooms").json()["classrooms"]}


def test_the_list_says_why_a_classroom_cannot_be_deleted(world):
    prof, fresh = unstarted(world)
    held, held_id = make_classroom(world, name="시작한 강좌")[0], None
    held_id = held.get("/api/classrooms").json()["classrooms"][0]["id"]
    sid = make_session(held, held_id)
    assert act(held, held_id, sid, "start").status_code == 200
    assert act(held, held_id, sid, "end").status_code == 200
    got = reasons(prof)
    assert got[fresh] is None and got[held_id] == STARTED
    archive(prof, held_id)
    assert reasons(prof)[held_id] is None  # 보관하면 삭제할 수 있다
