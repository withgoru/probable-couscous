"""012 T004: 단일 콜백의 흐름 구분과 소스 저장소 연결 API(AC1, AC2, AC4). GitHub는 가짜 서버다."""

from urllib.parse import parse_qs, urlparse

import pytest
from attendance_world import entered_student, make_session
from conftest import BASE, ORIGIN
from slidev_source_rows import add_item, add_run
from test_publish_connect import authorize, link, make_class, pub, query, setup  # noqa: F401

from app.slidev_source_connect import ACTIONS_PERMISSION, UNREACHABLE

DENIED = "이 강좌에 대한 권한이 없습니다."
READ_ONLY = {"contents": "read", "actions": "read"}


@pytest.fixture
def kim(pub):  # noqa: F811
    return pub.client("kim")


@pytest.fixture
def room(kim):
    return make_class(kim)


def base(classroom):
    return f"/api/classrooms/{classroom}/slidev-source"


def start(client, classroom):
    response = client.get(f"{base(classroom)}/github/install")
    assert response.status_code == 302, response.text
    return response


def choose(client, classroom, gh):
    gh.oauth_codes.add("good-code")
    done = setup(client, query(start(client, classroom))["state"])
    assert done.headers["location"] == f"/courses/{classroom}/settings?source=choose", done.headers["location"]
    return done


def connect(client, classroom, repo_id=4242):
    return client.post(f"{base(classroom)}/link", json={"repo_id": repo_id}, headers=ORIGIN)


def status(client, classroom):
    response = client.get(base(classroom))
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def rows(world, table="slidev_source_links"):
    with world.db() as db:
        return [(r["kind"], r["repo_id"], r["reason"]) for r in db.execute(f"SELECT * FROM {table} ORDER BY id")]


def test_install_and_setup_return_to_the_screen_of_each_flow(kim, room, fake_github):
    target = start(kim, room).headers["location"]
    assert target.startswith(f"{fake_github.url}/login/oauth/authorize?")
    assert parse_qs(urlparse(target).query)["redirect_uri"] == [f"{BASE}/api/publish/github/setup"]
    choose(kim, room, fake_github)
    authorize(kim, room, fake_github)  # 공개 흐름은 그대로 공개 탭으로 돌아온다


def test_cancel_returns_to_the_source_screen(kim, room):
    state = query(start(kim, room))["state"]
    done = setup(kim, state, code=None, error="access_denied")
    assert done.headers["location"] == f"/courses/{room}/settings?source=cancelled"


def test_no_installation_goes_to_install_and_keeps_the_flow(kim, room, fake_github):
    fake_github.user_installations = []
    again = setup(kim, query(start(kim, room))["state"])
    assert "/installations/new?" in again.headers["location"]
    fake_github.oauth_codes.add("good-code")
    done = setup(kim, query(again)["state"])
    assert done.headers["location"] == f"/courses/{room}/settings?source=not_installed"


def test_each_flow_keeps_its_own_grant(kim, room, fake_github):
    choose(kim, room, fake_github)
    assert kim.get(f"/api/classrooms/{room}/publish/repos").status_code == 409
    assert link(kim, room).status_code == 409


def test_repos_lists_what_the_professor_can_choose(kim, room, fake_github):
    assert kim.get(f"{base(room)}/repos").status_code == 409  # 인증 전
    choose(kim, room, fake_github)
    listed = kim.get(f"{base(room)}/repos")
    assert listed.status_code == 200, listed.text
    assert [(r["id"], r["name"]) for r in listed.json()["repos"]] == [(4242, "owner/repo"), (9999, "owner/other")]


@pytest.mark.constitution
def test_c3_the_source_token_is_read_only_and_limited_to_one_repository(kim, room, fake_github):
    choose(kim, room, fake_github)
    before = len(fake_github.calls("POST", "access_tokens"))
    assert connect(kim, room).status_code == 200
    status(kim, room)
    bodies = fake_github.calls("POST", "access_tokens")[before:]
    scoped = [b for b in bodies if "repository_ids" in b]
    assert scoped and all(b == {"permissions": READ_ONLY, "repository_ids": [4242]} for b in scoped)
    assert all(b == {"permissions": {"metadata": "read"}} for b in bodies if "repository_ids" not in b)
    assert "write" not in repr(bodies)
    # 소스 저장소에는 아무것도 쓰지 않는다
    assert not [(m, p) for m, p, _ in fake_github.requests if m != "GET" and p.startswith("/repos/")]


def test_connect_change_disconnect_only_appends_and_keeps_publish_and_sessions(pub, kim, room, fake_github):  # noqa: F811
    sid = make_session(kim, room)
    authorize(kim, room, fake_github)
    assert link(kim, room).status_code == 200
    published = rows(pub, "publish_links")
    choose(kim, room, fake_github)

    assert connect(kim, room).json() == {"repo": "owner/repo"}
    assert connect(kim, room).status_code == 200  # 같은 저장소는 다시 적지 않는다
    assert rows(pub) == [("connect", 4242, None)]
    with pub.db() as db:
        run = add_run(db, room, db.execute("SELECT id FROM slidev_source_links").fetchone()[0])
        add_item(db, room, run, session_id=sid)

    assert connect(kim, room, 9999).status_code == 200
    assert kim.delete(f"{base(room)}/link", headers=ORIGIN).status_code == 204
    assert kim.delete(f"{base(room)}/link", headers=ORIGIN).status_code == 204
    assert rows(pub) == [
        ("connect", 4242, None), ("disconnect", 4242, "change"),
        ("connect", 9999, None), ("disconnect", 9999, None),
    ]
    assert rows(pub, "publish_links") == published
    body = status(kim, room)
    assert body["connection"] is None
    assert [r["status"] for r in body["runs"]] == ["ok"]
    with pub.db() as db:
        assert db.execute("SELECT COUNT(*) FROM class_sessions WHERE classroom_id = ?", (room,)).fetchone()[0] == 1


def test_the_connection_is_shown_with_its_state(kim, room, fake_github):
    assert status(kim, room)["connection"] is None
    choose(kim, room, fake_github)
    connect(kim, room)
    assert status(kim, room)["connection"] == {"repo": "owner/repo", "status": "connected", "message": None}
    fake_github.granted.discard("actions")
    assert status(kim, room)["connection"] == {
        "repo": "owner/repo", "status": "permission", "message": ACTIONS_PERMISSION,
    }
    fake_github.granted.add("actions")
    fake_github.installation_id = 1  # 설치를 지웠다
    assert status(kim, room)["connection"] == {"repo": "owner/repo", "status": "unreachable", "message": UNREACHABLE}


def test_missing_actions_permission_is_explained_and_nothing_is_recorded(pub, kim, room, fake_github):  # noqa: F811
    choose(kim, room, fake_github)
    fake_github.granted.discard("actions")
    refused = connect(kim, room)
    assert (refused.status_code, refused.json()["detail"]) == (502, "GitHub 앱에서 Actions 읽기 권한을 승인해 주세요.")
    assert rows(pub) == []


def test_a_repository_outside_the_grant_is_refused(pub, kim, room, fake_github):  # noqa: F811
    choose(kim, room, fake_github)
    assert connect(kim, room, 1).status_code == 422
    assert rows(pub) == []


@pytest.mark.constitution
def test_c8_c5_only_the_owner_may_use_the_routes(pub, kim, room, fake_github):  # noqa: F811
    choose(kim, room, fake_github)
    other, anonymous = pub.client("lee"), pub.client()
    student = entered_student(pub, kim, room, "a@univ.ac.kr")
    calls = [("get", ""), ("get", "/github/install"), ("get", "/repos"), ("post", "/link"), ("delete", "/link")]
    for method, path in calls:
        res = other.request(method, base(room) + path, json={"repo_id": 4242}, headers=ORIGIN)
        assert (res.status_code, res.json()["detail"]) == (403, DENIED), (method, path)
        assert anonymous.request(method, base(room) + path, json={"repo_id": 4242}, headers=ORIGIN).status_code == 401
        res = student.request(method, base(room) + path, json={"repo_id": 4242}, headers=ORIGIN)
        assert res.status_code in (401, 403), (method, path)
    second = make_class(kim, "다른 강좌")
    assert connect(kim, second).status_code == 409  # 다른 강좌의 인증은 쓰지 못한다
    assert rows(pub) == []


def test_an_archived_classroom_can_only_read(kim, room, fake_github):
    choose(kim, room, fake_github)
    connect(kim, room)
    assert kim.post(f"/api/classrooms/{room}/archive", headers=ORIGIN).status_code == 200
    assert status(kim, room)["connection"]["repo"] == "owner/repo"
    assert kim.get(f"{base(room)}/github/install").status_code == 409
    assert connect(kim, room).status_code == 409
    assert kim.delete(f"{base(room)}/link", headers=ORIGIN).status_code == 409


def test_without_app_settings_the_card_still_opens(world):
    client = world.client("kim")
    room = make_class(client)
    assert status(client, room)["configured"] is False
    assert client.get(f"{base(room)}/github/install").status_code == 503
