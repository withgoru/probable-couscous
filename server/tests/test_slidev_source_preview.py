"""012 T008: 무변경 미리 보기(AC6, AC7, AC11). GitHub와 산출물 저장소는 가짜다."""

import pytest
from attendance_world import act, make_session
from conftest import ORIGIN
from course_pdf_world import add_course_pdf, add_link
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
    zipped,
)
from test_publish_connect import make_class, pub  # noqa: F401

from app.slidev_source_connect import ACTIONS_PERMISSION, UNREACHABLE


@pytest.fixture
def kim(pub, fake_github):  # noqa: F811
    use_fake_storage(pub.app, fake_github)
    return pub.client("kim")


@pytest.fixture
def room(kim, fake_github):
    classroom = make_class(kim)
    connect(kim, classroom, fake_github)
    return classroom


def test_preview_lists_new_sessions_and_changes_nothing(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"02-list": deck(), "01-intro": deck(note="비밀 노트 " * 5, **{"x.js": "비밀 노트 " * 5})})
    before = counts(pub)
    response = preview(kim, room)
    assert actions(response) == {"01-intro": "blocked_notes", "02-list": "added"}
    body = response.json()
    assert [i["title"] for i in body["items"]] == ["intro", "list"]
    assert body["items"][0]["message"].startswith("발표자 노트가 포함된")
    assert body["counts"] == {"added": 1, "updated": 0, "deferred": 0, "blocked": 1, "unchanged": 0}
    assert body["commit_sha"] == fake_github.head
    assert response.headers["cache-control"] == "no-store"
    assert counts(pub) == before


def test_preview_tells_unchanged_updated_live_and_pdf_apart(pub, kim, room, fake_github):  # noqa: F811
    keys = ("01-a", "02-b", "03-c", "04-d")
    publish_artifact(fake_github, {k: deck() for k in keys})
    assert sync(kim, room).status_code == 200
    ids = {r["source_key"]: r["session_id"] for r in rows(pub, "SELECT * FROM slidev_session_links")}
    with pub.db() as db:
        db.execute("UPDATE decks SET removed_at = '2026-01-01' WHERE session_id = ?", (ids["04-d"],))
        add_link(db, room, ids["04-d"], add_course_pdf(db, pub.app.state.pdf_store, room, None), as_slides=1)
    assert act(kim, room, ids["03-c"], "start").status_code == 200
    publish_artifact(fake_github, {"01-a": deck(), "02-b": deck(body="v2"), "03-c": deck(body="v2"), "04-d": deck(body="v2")})
    before = counts(pub)
    assert actions(preview(kim, room)) == {
        "01-a": "unchanged", "02-b": "updated", "03-c": "deferred_live", "04-d": "deferred_pdf",
    }
    assert counts(pub) == before


def test_manifest_decides_order_title_and_exclusion(kim, room, fake_github):
    manifest = {"sessions": [{"key": "b", "title": "둘째"}, {"key": "a"}, {"key": "z", "exclude": True}]}
    publish_artifact(fake_github, {"a": deck(), "b": deck()}, manifest=manifest)
    items = preview(kim, room).json()["items"]
    assert [(i["source_key"], i["title"], i["action"]) for i in items] == [("b", "둘째", "added"), ("a", "a", "added")]


def test_only_artifacts_of_this_repositorys_default_branch_are_read(kim, room, fake_github):
    publish_artifact(fake_github, {"01-a": deck()})
    publish_artifact(fake_github, {"01-a": deck(), "02-fork": deck()}, head_repo_id=1)
    publish_artifact(fake_github, {"01-a": deck(), "03-branch": deck()}, branch="try")
    publish_artifact(fake_github, {"01-a": deck(), "04-other": deck()}, name="logs")
    assert list(actions(preview(kim, room))) == ["01-a"]


@pytest.mark.parametrize(
    ("arrange", "status", "message"),
    [
        (lambda gh: None, 422, "가져올 산출물이 없습니다"),
        (lambda gh: gh.add_artifact(zipped({}), expired=True), 422, "가져올 산출물이 없습니다"),
        (lambda gh: publish_artifact(gh, {}), 422, "회차를 찾지 못했습니다"),
        (lambda gh: publish_artifact(gh, {"a": deck()}, manifest={"sessions": [{"key": "../a"}]}), 422,
         "classroom.json.sessions[0].key"),
        (lambda gh: (publish_artifact(gh, {"a": deck()}), gh.granted.discard("actions")), 502, ACTIONS_PERMISSION),
        (lambda gh: (publish_artifact(gh, {"a": deck()}), setattr(gh, "installation_id", 1)), 502, UNREACHABLE),
        (lambda gh: (publish_artifact(gh, {"01-a": deck()}), gh.artifact_zips.update({1000: b"not a zip"})), 422,
         "zip 파일을 읽을 수 없습니다"),
    ],
)
def test_failures_are_explained_and_keep_the_sessions(pub, kim, room, fake_github, arrange, status, message):  # noqa: F811
    make_session(kim, room)
    arrange(fake_github)
    before = counts(pub)
    response = preview(kim, room)
    assert response.status_code == status, response.text
    assert message in response.json()["detail"]
    assert counts(pub) == before


def test_preview_needs_a_connection_and_an_active_classroom(kim, fake_github):
    room = make_class(kim)
    assert preview(kim, room).status_code == 409
    connect(kim, room, fake_github)
    assert kim.post(f"/api/classrooms/{room}/archive", headers=ORIGIN).status_code == 200
    assert kim.post(f"{base(room)}/preview", headers=ORIGIN).status_code == 409
