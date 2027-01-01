"""012 T010: 헌법 원칙 통합 회귀(AC2~AC4, AC10, AC12). 연결·동기화 전체 흐름을 가짜 GitHub로 지난다."""

import pytest
from assistant_world import assistant_client, seed_assistant
from attendance_world import entered_student, make_session
from conftest import ORIGIN
from slidev_sync_world import (
    actions,
    base,
    connect,
    counts,
    deck,
    publish_artifact,
    rows,
    sync,
    use_fake_storage,
)
from test_publish_connect import make_class, pub  # noqa: F401

pytestmark = pytest.mark.constitution

ROUTES = [("get", ""), ("get", "/github/install"), ("get", "/repos"), ("post", "/link"), ("delete", "/link"),
          ("post", "/preview"), ("post", "/sync")]


@pytest.fixture
def kim(pub, fake_github):  # noqa: F811
    use_fake_storage(pub.app, fake_github)
    return pub.client("kim")


@pytest.fixture
def room(kim, fake_github):
    classroom = make_class(kim)
    connect(kim, classroom, fake_github)
    publish_artifact(fake_github, {"01-a": deck()})
    return classroom


def test_c2_c3_private_source_is_read_only_and_decks_stay_private(pub, kim, room, fake_github):  # noqa: F811
    assert fake_github.private
    assert sync(kim, room).status_code == 200
    bodies = fake_github.calls("POST", "access_tokens")
    assert "write" not in repr(bodies)
    assert not [(m, p) for m, p, _ in fake_github.requests if m != "GET" and p.startswith("/repos/")]
    assert {r["public"] for r in rows(pub, "SELECT public FROM decks")} == {0}


def test_c2_c3_a_deck_with_note_html_is_never_stored(pub, kim, room, fake_github):  # noqa: F811
    publish_artifact(fake_github, {"02-leak": deck(**{"n.js": 'const n = {noteHTML: "<p>답</p>"}'})})
    assert actions(sync(kim, room)) == {"02-leak": "blocked_notes"}
    assert rows(pub, "SELECT * FROM decks") == []
    assert not [p for p in pub.app.state.deck_store.root.rglob("n.js")]


def test_c5_c6_another_classroom_sees_and_changes_nothing(pub, kim, room, fake_github):  # noqa: F811
    sync(kim, room)
    other = make_class(kim, "다른 강좌")
    assert kim.get(base(other)).json()["connection"] is None
    assert sync(kim, other).status_code == 409
    connect(kim, other, fake_github)
    assert kim.get(base(other)).json()["runs"] == []
    assert actions(sync(kim, other)) == {"01-a": "added"}  # 앞 강좌의 매핑을 쓰지 않는다
    for table in ("class_sessions", "decks", "slidev_sync_runs", "slidev_sync_items", "slidev_session_links"):
        assert sorted(r["classroom_id"] for r in rows(pub, f"SELECT classroom_id FROM {table}")) == [room, other]


def test_c8_only_the_owner_may_use_any_route(pub, kim, room, fake_github):  # noqa: F811
    assistant = assistant_client(pub, room, seed_assistant(pub, room)[1])
    student = entered_student(pub, kim, room, "a@univ.ac.kr")
    others = {"교수": pub.client("lee"), "조교": assistant, "학생": student, "비로그인": pub.client()}
    before = counts(pub)
    for who, client in others.items():
        for method, path in ROUTES:
            response = client.request(method, base(room) + path, json={"repo_id": 4242}, headers=ORIGIN)
            assert response.status_code in (401, 403), (who, method, path, response.text)
    assert counts(pub) == before


@pytest.mark.parametrize("broken", [False, True])
def test_c12_direct_zip_upload_keeps_working(pub, kim, room, fake_github, broken):  # noqa: F811
    if broken:
        fake_github.installation_id = 1
        assert sync(kim, room).status_code == 502
    else:
        assert sync(kim, room).status_code == 200
    sid = make_session(kim, room, "직접")
    response = kim.put(
        f"/api/classrooms/{room}/sessions/{sid}/deck?filename=deck.zip", content=deck(),
        headers={**ORIGIN, "Content-Type": "application/zip"},
    )
    assert response.status_code == 200, response.text
