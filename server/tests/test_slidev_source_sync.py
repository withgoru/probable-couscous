"""012 T009: 비파괴 동기화(AC3, AC7~AC9, AC11, AC15). GitHub와 산출물 저장소는 가짜다."""

import pytest
from attendance_world import act, make_session
from conftest import BASE, ORIGIN, FakeProvider, World
from course_pdf_world import add_course_pdf, add_link
from fastapi.testclient import TestClient
from slidev_sync_world import (
    actions,
    base,
    connect,
    counts,
    deck,
    preview,
    publish_artifact,
    rows,
    sync,
    use_fake_storage,
)
from test_publish_connect import make_class, pub  # noqa: F401

from app.main import create_app


@pytest.fixture
def kim(pub, fake_github):  # noqa: F811
    use_fake_storage(pub.app, fake_github)
    return pub.client("kim")


@pytest.fixture
def room(kim, fake_github):
    classroom = make_class(kim)
    connect(kim, classroom, fake_github)
    return classroom


def sessions(client, room):
    return client.get(f"/api/classrooms/{room}/sessions").json()["items"]


def publish(client, room, session_id, public=True):
    path = f"/api/classrooms/{room}/sessions/{session_id}/deck/visibility"
    assert client.put(path, json={"public": public}, headers=ORIGIN).status_code == 200


@pytest.mark.constitution  # C3
def test_new_keys_become_scheduled_sessions_with_private_decks(pub, kim, room, fake_github):  # noqa: F811
    make_session(kim, room, "손으로 만든 회차")
    publish_artifact(fake_github, {"01-intro": deck(), "02-list": deck(slides=5)})
    response = sync(kim, room)
    assert actions(response) == {"01-intro": "added", "02-list": "added"}
    assert response.json()["run"]["status"] == "ok"
    made = sessions(kim, room)
    assert [(s["title"], s["status"]) for s in made] == [
        ("손으로 만든 회차", "scheduled"), ("intro", "scheduled"), ("list", "scheduled"),
    ]
    assert [(s["deck"]["slide_count"], s["deck"]["public"], s["deck"]["available"]) for s in made[1:]] == [
        (3, False, True), (5, False, True),
    ]
    run = rows(pub, "SELECT * FROM slidev_sync_runs")[0]
    assert (run["added_count"], run["commit_sha"], run["artifact_run_id"]) == (2, fake_github.head, 6000)
    card = kim.get(base(room)).json()["runs"][0]
    assert [(i["source_key"], i["action"], i["session_id"]) for i in card["items"]] == [
        ("01-intro", "added", made[1]["id"]), ("02-list", "added", made[2]["id"]),
    ]


@pytest.mark.constitution  # C3, C6
def test_same_content_keeps_the_public_deck_and_a_change_makes_a_private_one(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})
    sync(kim, room)
    sid = sessions(kim, room)[0]["id"]
    publish(kim, room, sid)
    first = sessions(kim, room)[0]["deck"]

    publish_artifact(fake_github, {"01-a": deck()})
    assert actions(sync(kim, room)) == {"01-a": "unchanged"}
    assert sessions(kim, room)[0]["deck"] == first

    publish_artifact(fake_github, {"01-a": deck(body="v2")})
    assert actions(sync(kim, room)) == {"01-a": "updated"}
    second = sessions(kim, room)[0]["deck"]
    assert second["id"] != first["id"] and second["public"] is False
    assert not pub.app.state.deck_store.exists(room, first["id"])
    assert len(rows(pub, "SELECT * FROM decks")) == 2


def test_a_change_in_the_professor_notes_alone_is_an_update(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck(note="첫 메모")})
    sync(kim, room)
    publish_artifact(fake_github, {"01-a": deck(note="고친 메모")})
    assert actions(sync(kim, room)) == {"01-a": "updated"}
    sid = sessions(kim, room)[0]["id"]
    notes = kim.get(f"/api/classrooms/{room}/sessions/{sid}/deck/notes").json()
    assert notes["slides"][0]["note"] == "고친 메모"


ACTIVITY = ("attendance_marks", "chat_messages", "quiz_answers", "publish_attempts", "publish_results")


def seed_activity(world, room, sid):
    """종료한 회차에 남는 기록을 표마다 한 행씩 심는다: 출석, 채팅, 퀴즈 응답, 006 공개 시도와 결과."""
    now = "2026-03-01T09:00:00+00:00"
    with world.db() as db:
        def add(table, **values):
            marks = ", ".join("?" * len(values))
            return db.execute(f"INSERT INTO {table}({', '.join(values)}) VALUES ({marks})", tuple(values.values())).lastrowid

        own = {"classroom_id": room, "session_id": sid}
        member = add("memberships", classroom_id=room, nickname="여우", created_at=now)
        entry = add("roster_entries", classroom_id=room, student_no="1", name="김철수", email_norm="a@x.kr", created_at=now)
        add("attendance_marks", **own, roster_entry_id=entry, kind="manual_present", actor_kind="professor",
            actor_ref=1, created_at=now)
        add("chat_messages", **own, author_kind="student", membership_id=member, body="질문", client_key="k1",
            created_at=now, visible_at=now)
        quiz = add("quizzes", **own, kind="short", prompt="답은?", created_at=now)  # 퀴즈는 준비됨으로 만들고 연다
        db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (now, quiz))
        add("quiz_answers", **own, quiz_id=quiz, membership_id=member, text="답", client_key="k2", created_at=now)
        link = add("publish_links", classroom_id=room, kind="connect", installation_id=777, repo_id=9999,
                   repo_name="owner/other", created_at=now)
        attempt = add("publish_attempts", **own, kind="publish", link_id=link, folder="published/1-a", selection="{}",
                      token="t" * 32, created_at=now)
        add("publish_results", classroom_id=room, attempt_id=attempt, outcome="succeeded", commit_sha="a" * 40,
            created_at=now)


def test_an_ended_session_is_updated_and_its_position_clamped(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck(slides=5)})
    sync(kim, room)
    sid = sessions(kim, room)[0]["id"]
    assert act(kim, room, sid, "start").status_code == 200
    assert act(kim, room, sid, "end").status_code == 200
    with pub.db() as db:
        db.execute("UPDATE class_sessions SET current_slide = 5, current_click = 2 WHERE id = ?", (sid,))
    seed_activity(pub, room, sid)
    kept = {t: rows(pub, f"SELECT * FROM {t}") for t in ACTIVITY}
    assert all(kept.values()), kept
    kept_events = rows(pub, "SELECT * FROM events ORDER BY id")

    publish_artifact(fake_github, {"01-a": deck(slides=2)})
    assert actions(sync(kim, room)) == {"01-a": "updated"}
    (session,) = rows(pub, "SELECT * FROM class_sessions")
    assert (session["status"], session["current_slide"], session["current_click"]) == ("ended", 2, 0)
    for table, before in kept.items():
        assert rows(pub, f"SELECT * FROM {table}") == before
    assert rows(pub, "SELECT * FROM events ORDER BY id")[: len(kept_events)] == kept_events
    # 006으로 공개한 회차를 자동으로 다시 공개하지 않는다: 어느 저장소에도 쓰지 않는다(C3)
    assert [(m, p) for m, p, _ in fake_github.requests if m != "GET" and p.startswith("/repos/")] == []


def test_live_and_pdf_sessions_are_left_alone(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-live": deck(), "02-pdf": deck()})
    sync(kim, room)
    live_id, pdf_id = (s["id"] for s in sessions(kim, room))
    with pub.db() as db:
        db.execute("UPDATE decks SET removed_at = '2026-01-01' WHERE session_id = ?", (pdf_id,))
        add_link(db, room, pdf_id, add_course_pdf(db, pub.app.state.pdf_store, room, None), as_slides=1)
    assert act(kim, room, live_id, "start").status_code == 200
    before = rows(pub, "SELECT * FROM decks"), rows(pub, "SELECT * FROM session_pdf_links")

    publish_artifact(fake_github, {"01-live": deck(body="v2"), "02-pdf": deck(body="v2")})
    response = sync(kim, room)
    assert actions(response) == {"01-live": "deferred_live", "02-pdf": "deferred_pdf"}
    assert response.json()["items"][0]["message"] == "수업 중인 회차라 갱신을 보류했습니다."
    assert (rows(pub, "SELECT * FROM decks"), rows(pub, "SELECT * FROM session_pdf_links")) == before
    assert rows(pub, "SELECT deferred_count FROM slidev_sync_runs ORDER BY id DESC")[0] == {"deferred_count": 2}


def test_a_removed_folder_deletes_nothing(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck(), "02-b": deck()})
    sync(kim, room)
    publish_artifact(fake_github, {"01-a": deck()})
    assert actions(sync(kim, room)) == {"01-a": "unchanged"}
    assert len(sessions(kim, room)) == 2


@pytest.mark.constitution  # C2, C12
def test_one_blocked_session_does_not_stop_the_others(pub, kim, room, fake_github):  # noqa: F811
    leaking = deck(**{"x.html": '<div class="noteHTML">x</div>', "y.js": 'noteHTML:"<p>x</p>"'})
    publish_artifact(fake_github, {"01-leak": leaking, "02-ok": deck()})
    response = sync(kim, room)
    assert actions(response) == {"01-leak": "blocked_notes", "02-ok": "added"}
    assert response.json()["run"]["status"] == "partial"
    assert [s["title"] for s in sessions(kim, room)] == ["ok"]
    items = rows(pub, "SELECT source_key, action, reason_kind, session_id FROM slidev_sync_items ORDER BY id")
    assert (items[0]["reason_kind"], items[0]["session_id"]) == ("notes_detected", None)


def test_a_run_that_cannot_read_the_source_is_recorded_as_failed(pub, kim, room, fake_github):  # noqa: F811
    fake_github.granted.discard("actions")
    assert sync(kim, room).status_code == 502
    fake_github.granted.add("actions")
    assert sync(kim, room).status_code == 422
    assert [(r["status"], r["error_kind"]) for r in rows(pub, "SELECT * FROM slidev_sync_runs ORDER BY id")] == [
        ("failed", "actions_permission"), ("failed", "no_artifact"),
    ]
    assert sessions(kim, room) == []


def test_a_failed_install_leaves_no_half_made_session(pub, kim, room, fake_github, monkeypatch):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})

    def broken(*args):
        raise OSError("disk full")

    monkeypatch.setattr(pub.app.state.deck_store, "install", broken)
    response = sync(kim, room)
    assert actions(response) == {"01-a": "blocked_invalid"}
    assert response.json()["run"]["status"] == "failed"
    assert counts(pub)["class_sessions"] == counts(pub)["decks"] == counts(pub)["slidev_session_links"] == 0


def test_a_session_that_went_live_during_the_download_is_not_touched(pub, kim, room, fake_github, monkeypatch):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})
    sync(kim, room)
    sid = sessions(kim, room)[0]["id"]
    publish_artifact(fake_github, {"01-a": deck(body="v2")})
    store = pub.app.state.deck_store
    install = store.install

    def then_start(*args):
        meta = install(*args)
        assert act(kim, room, sid, "start").status_code == 200
        return meta

    monkeypatch.setattr(store, "install", then_start)
    assert actions(sync(kim, room)) == {"01-a": "deferred_live"}
    assert len(rows(pub, "SELECT * FROM decks")) == 1


def during_install(world, monkeypatch, action):
    """묶음을 푸는 사이(두 번째 트랜잭션 앞)에 다른 요청이 끼어든다."""
    store = world.app.state.deck_store
    install = store.install

    def interrupted(*args):
        meta = install(*args)
        action()
        return meta

    monkeypatch.setattr(store, "install", interrupted)


@pytest.mark.parametrize(
    ("interrupt", "kind"),
    [
        (lambda client, room: client.post(f"/api/classrooms/{room}/archive", headers=ORIGIN), "archived"),
        (lambda client, room: client.delete(f"{base(room)}/link", headers=ORIGIN), "link_changed"),
    ],
)
def test_archiving_or_disconnecting_during_an_install_keeps_nothing_of_it(
    pub, kim, room, fake_github, monkeypatch, interrupt, kind  # noqa: F811
):
    publish_artifact(fake_github, {"01-a": deck(), "02-b": deck()})
    during_install(pub, monkeypatch, lambda: interrupt(kim, room))
    response = sync(kim, room)
    assert actions(response) == {}
    assert (response.json()["run"]["status"], response.json()["run"]["error_kind"]) == ("failed", kind)
    assert counts(pub)["class_sessions"] == counts(pub)["decks"] == counts(pub)["slidev_session_links"] == 0


def test_a_new_session_started_during_the_install_is_kept_and_reported(pub, kim, room, fake_github, monkeypatch):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})
    during_install(pub, monkeypatch, lambda: act(kim, room, sessions(kim, room)[0]["id"], "start"))
    response = sync(kim, room)
    assert actions(response) == {"01-a": "deferred_live"}
    (session,) = sessions(kim, room)
    assert (session["status"], response.json()["items"][0]["session_id"]) == ("live", session["id"])
    assert rows(pub, "SELECT session_id FROM slidev_sync_items") == [{"session_id": session["id"]}]


def test_one_sync_at_a_time_per_classroom(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})
    pub.app.state.slidev_sync_busy.add(room)
    assert sync(kim, room).status_code == 409
    assert preview(kim, room).status_code == 200


def test_restart_keeps_the_connection_history_and_decks(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"01-a": deck()})
    sync(kim, room)
    before = sessions(kim, room), kim.get(base(room)).json()
    app = create_app(
        pub.settings, clock=pub.clock, auth_provider=FakeProvider(), start_mail_worker=False,
        github_api_url=fake_github.url, github_web_url=fake_github.url,
    )
    use_fake_storage(app, fake_github)
    with TestClient(app, base_url=BASE):
        again = World(app=app, clock=pub.clock, settings=pub.settings).client("kim")
        assert (sessions(again, room), again.get(base(room)).json()) == before
        assert actions(sync(again, room)) == {"01-a": "unchanged"}


def encrypted(data: bytes) -> bytes:
    """모든 항목에 '암호화됨' 표시를 켠다. zipfile은 읽을 때 RuntimeError를 낸다."""
    raw = bytearray(data)
    for signature, offset in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        at = raw.find(signature)
        while at >= 0:
            raw[at + offset] |= 1
            at = raw.find(signature, at + 4)
    return bytes(raw)


def test_an_unreadable_inner_zip_blocks_only_that_session(kim, room, fake_github):
    publish_artifact(fake_github, {"01-locked": encrypted(deck()), "02-ok": deck()})
    assert actions(sync(kim, room)) == {"01-locked": "blocked_invalid", "02-ok": "added"}


def test_an_unreadable_outer_zip_is_refused_not_a_server_error(pub, kim, room, fake_github):  # noqa: F811
    number = publish_artifact(fake_github, {"01-a": deck()})
    fake_github.artifact_zips[number] = encrypted(fake_github.artifact_zips[number])
    response = sync(kim, room)
    assert response.status_code == 422, response.text
    assert "zip 파일을 읽을 수 없습니다" in response.json()["detail"]
    assert rows(pub, "SELECT status, error_kind FROM slidev_sync_runs") == [{"status": "failed", "error_kind": "bad_zip"}]
