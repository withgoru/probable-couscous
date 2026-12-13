"""006 T012 저장소 연결 서버(AC2, AC3, AC4, AC6, AC18의 README 예외). GitHub는 가짜 서버다."""

from dataclasses import replace
from urllib.parse import parse_qs, urlparse

import pytest
from conftest import BASE, ORIGIN, FakeProvider, World
from fastapi.testclient import TestClient

from app.config import PUBLISH_NOT_CONFIGURED
from app.main import create_app
from app.publish_connect import (
    APP_KEY,
    EXPIRED,
    MADE_README,
    NOT_LISTED,
    RATE_LIMITED,
    README,
    UNKNOWN,
    UNREACHABLE,
)


@pytest.fixture
def pub(world, fake_github):
    """공개 설정이 있는 앱. world의 DB·시계를 그대로 쓰고 GitHub 주소만 가짜 서버로 돌린다."""
    settings = replace(
        world.settings,
        github_app_id=fake_github.app_id,
        github_app_slug="lecture-publisher",
        github_app_client_id="Iv1.app",
        github_app_client_secret="app-secret",
        github_app_private_key=fake_github.key.private_pem,
    )
    app = create_app(
        settings,
        clock=world.clock,
        auth_provider=FakeProvider(),
        start_mail_worker=False,
        github_api_url=fake_github.url,
        github_web_url=fake_github.url,
    )
    with TestClient(app, base_url=BASE):
        yield World(app=app, clock=world.clock, settings=settings)


def make_class(client, name="자료구조"):
    made = client.post("/api/classrooms", json={"name": name, "term": "2026-1"}, headers=ORIGIN)
    assert made.status_code == 201, made.text
    return made.json()["id"]


def query(response):
    return {k: v[0] for k, v in parse_qs(urlparse(response.headers["location"]).query).items()}


def start(client, classroom):
    response = client.get(f"/api/publish/github/install?classroom_id={classroom}")
    assert response.status_code == 302, response.text
    return response


def setup(client, state, **extra):
    params = {"state": state, "code": "good-code", **extra}
    joined = "&".join(f"{k}={v}" for k, v in params.items() if v is not None)
    return client.get(f"/api/publish/github/setup?{joined}")


def authorize(client, classroom, gh):
    """연결을 누르고 GitHub 인증을 마친 상태까지."""
    gh.oauth_codes.add("good-code")
    done = setup(client, query(start(client, classroom))["state"])
    assert done.headers["location"] == f"/courses/{classroom}/publish?publish=choose", done.headers["location"]


def link(client, classroom, repo_id=4242):
    return client.post(f"/api/classrooms/{classroom}/publish/link", json={"repo_id": repo_id}, headers=ORIGIN)


def card(client, classroom):
    response = client.get(f"/api/classrooms/{classroom}/publish")
    assert response.status_code == 200, response.text
    return response.json()


def rows(pub):
    db = pub.db()
    try:
        return [tuple(r) for r in db.execute("SELECT kind, repo_id, reason FROM publish_links ORDER BY id")]
    finally:
        db.close()


@pytest.fixture
def kim(pub):
    return pub.client("kim")


@pytest.fixture
def room(kim):
    return make_class(kim)


# ---- 인증과 설치 확인


def test_install_goes_to_github_authorization_with_a_signed_state_cookie(kim, room, fake_github):
    response = start(kim, room)
    target = urlparse(response.headers["location"])
    assert response.headers["location"].startswith(f"{fake_github.url}/login/oauth/authorize?")
    sent = {k: v[0] for k, v in parse_qs(target.query).items()}
    assert sent["client_id"] == "Iv1.app"
    assert sent["redirect_uri"] == f"{BASE}/api/publish/github/setup"
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and "max-age=600" in cookie


def test_after_authorization_the_card_is_ready_to_choose(kim, room, fake_github):
    authorize(kim, room, fake_github)
    listed = kim.get(f"/api/classrooms/{room}/publish/repos")
    assert listed.status_code == 200
    assert {r["name"] for r in listed.json()["repos"]} == {"owner/repo", "owner/other"}
    assert listed.json()["settings_url"].endswith("/apps/lecture-publisher/installations/new")


def test_without_an_installation_it_goes_to_the_install_page_then_comes_back(kim, room, fake_github):
    fake_github.user_installations = []
    first = setup(kim, query(start(kim, room))["state"])
    assert first.headers["location"].startswith(f"{fake_github.url}/apps/lecture-publisher/installations/new?state=")
    state = query(first)["state"]
    fake_github.user_installations = [fake_github.installation_id]
    fake_github.oauth_codes.add("good-code")
    done = setup(kim, state, installation_id=fake_github.installation_id, setup_action="install")
    assert done.headers["location"] == f"/courses/{room}/publish?publish=choose"


def test_returning_from_install_with_no_installation_does_not_loop(kim, room, fake_github):
    fake_github.user_installations = []
    state = query(setup(kim, query(start(kim, room))["state"]))["state"]
    fake_github.oauth_codes.add("good-code")
    done = setup(kim, state)
    assert done.headers["location"] == f"/courses/{room}/publish?publish=not_installed"


def test_forged_installation_id_is_refused(kim, room, fake_github):
    done = setup(kim, query(start(kim, room))["state"], installation_id=31337)
    assert done.headers["location"] == f"/courses/{room}/publish?publish=not_installed"
    assert kim.get(f"/api/classrooms/{room}/publish/repos").status_code == 409


def test_user_token_is_not_stored_anywhere(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    token = next(iter(fake_github.user_tokens))
    assert all(token not in value for value in kim.cookies.values())
    for path in pub.settings.database_path.parent.glob("app.db*"):
        assert token.encode() not in path.read_bytes()


@pytest.mark.parametrize("case", ["no_cookie", "wrong_state", "expired", "other_professor", "tampered"])
def test_bad_state_is_refused(pub, kim, room, fake_github, case):
    state = query(start(kim, room))["state"]
    client = kim
    if case == "no_cookie":
        kim.cookies.delete("publish_state")
    elif case == "wrong_state":
        state = "other"
    elif case == "expired":
        pub.clock.advance(seconds=601)
    elif case == "other_professor":
        client = pub.client("lee")
        client.cookies.set("publish_state", kim.cookies["publish_state"])
    else:
        value = kim.cookies["publish_state"]
        kim.cookies.delete("publish_state")
        kim.cookies.set("publish_state", value[:-2] + ("00" if value[-2:] != "00" else "11"))
    done = setup(client, state)
    assert done.status_code == 302
    assert done.headers["location"].endswith("publish=expired")
    assert not fake_github.user_tokens


@pytest.mark.parametrize("extra, code", [({"error": "access_denied", "code": None}, "cancelled"), ({"code": "bad"}, "github")])
def test_authorization_failures_return_to_the_card(kim, room, extra, code):
    done = setup(kim, query(start(kim, room))["state"], **extra)
    assert done.headers["location"] == f"/courses/{room}/publish?publish={code}"


# ---- 연결


def test_link_connects_and_reports_visibility_without_storing_it(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    head = fake_github.head
    done = link(kim, room)
    assert done.status_code == 200, done.text
    assert done.json() == {"repo": "owner/repo", "visibility": "private", "readme_created": False, "message": None}
    assert rows(pub) == [("connect", 4242, None)]
    assert fake_github.head == head  # 커밋이 있는 저장소에는 아무것도 만들지 않는다
    assert card(kim, room)["connection"] == {
        "repo": "owner/repo", "status": "connected", "visibility": "private", "message": None
    }
    fake_github.private = False
    assert card(kim, room)["connection"]["visibility"] == "public"


def test_empty_repository_gets_the_readme_only(pub, kim, room, fake_github):
    fake_github.head = None
    authorize(kim, room, fake_github)
    done = link(kim, room)
    assert done.status_code == 200, done.text
    assert done.json()["readme_created"] is True and done.json()["message"] == MADE_README
    assert fake_github.head_files() == {"published/README.md": README.encode()}
    assert rows(pub) == [("connect", 4242, None)]


def test_readme_text():
    assert README == "# published\n\n수업 자료를 공개하는 폴더입니다.\n강의 상호작용 도구가 이 폴더에만 파일을 올립니다.\n"


def test_failed_readme_leaves_no_connection(pub, kim, room, fake_github):
    fake_github.head = None
    authorize(kim, room, fake_github)
    fake_github.inject("PUT", "/contents/", 422, {"message": "nope"})
    done = link(kim, room)
    assert done.status_code == 502 and done.json()["detail"] == UNKNOWN
    assert rows(pub) == []


def test_readme_response_lost_is_checked_before_giving_up(pub, kim, room, fake_github):
    fake_github.head = None
    authorize(kim, room, fake_github)
    fake_github.lose_response("PUT", "/contents/")
    done = link(kim, room)
    assert done.status_code == 200, done.text
    assert done.json()["readme_created"] is True
    assert rows(pub) == [("connect", 4242, None)]


def test_repository_outside_the_list_is_refused(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    done = link(kim, room, repo_id=5)
    assert done.status_code == 422 and done.json()["detail"] == NOT_LISTED
    assert rows(pub) == []


def test_link_without_or_after_authorization_expiry_is_refused(pub, kim, room, fake_github):
    assert link(kim, room).json()["detail"] == EXPIRED
    authorize(kim, room, fake_github)
    pub.clock.advance(seconds=601)
    done = link(kim, room)
    assert done.status_code == 409 and done.json()["detail"] == EXPIRED
    assert kim.get(f"/api/classrooms/{room}/publish/repos").status_code == 409
    assert rows(pub) == []


def test_authorization_is_bound_to_the_classroom_and_the_professor(pub, kim, room, fake_github):
    other = make_class(kim, "알고리즘")
    authorize(kim, room, fake_github)
    assert link(kim, other).status_code == 409
    lee = pub.client("lee")
    lees = make_class(lee)
    lee.cookies.set("publish_setup", kim.cookies["publish_setup"])
    assert link(lee, lees).status_code == 409
    assert rows(pub) == []


def test_changing_the_repository_appends_disconnect_and_connect(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    assert link(kim, room).status_code == 200
    assert link(kim, room).status_code == 200  # 같은 저장소를 다시 고르면 기록을 더하지 않는다
    assert rows(pub) == [("connect", 4242, None)]
    fake_github.repo, fake_github.other_repos = "owner/new", {"owner/repo": 4242}
    fake_github.repo_id = 5555
    authorize(kim, room, fake_github)  # 새로 쓸 수 있게 된 저장소는 다시 확인한다
    assert link(kim, room, repo_id=5555).status_code == 200
    assert rows(pub) == [("connect", 4242, None), ("disconnect", 4242, "change"), ("connect", 5555, None)]


def test_unlink_appends_disconnect_once(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    for _ in range(2):
        assert kim.delete(f"/api/classrooms/{room}/publish/link", headers=ORIGIN).status_code == 204
    assert rows(pub) == [("connect", 4242, None), ("disconnect", 4242, None)]
    assert card(kim, room)["connection"] is None


# ---- 카드 상태


def test_removed_installation_shows_unreachable(kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    fake_github.installation_id = 1
    connection = card(kim, room)["connection"]
    assert connection == {"repo": "owner/repo", "status": "unreachable", "visibility": "unknown", "message": UNREACHABLE}


def test_deleted_repository_shows_unreachable(kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    fake_github.repo_id = 1
    assert card(kim, room)["connection"]["status"] == "unreachable"


def break_app_key(pub):
    """서버 `.env`의 개인 키가 PEM이 아닌 상태(줄바꿈이 사라진 한 줄 등)."""
    pub.app.state.publish_github._private_key = "-----BEGIN RSA PRIVATE KEY-----MIIEow-----END RSA PRIVATE KEY-----"


def test_unreadable_app_key_is_reported_as_a_server_setting_not_an_access_problem(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    break_app_key(pub)
    listed = kim.get(f"/api/classrooms/{room}/publish/repos")
    assert listed.status_code == 502
    assert listed.json()["detail"] == APP_KEY != UNREACHABLE
    assert ".env" in APP_KEY and "GITHUB_APP_PRIVATE_KEY" in APP_KEY and "다시 시작" in APP_KEY


def test_unreadable_app_key_shows_on_the_connected_card(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    break_app_key(pub)
    connection = card(kim, room)["connection"]
    assert connection == {"repo": "owner/repo", "status": "unknown", "visibility": "unknown", "message": APP_KEY}


@pytest.mark.parametrize("failure", ["500", "502", "rate_limit"])
def test_github_trouble_is_not_reported_as_lost_access(pub, kim, room, fake_github, failure):
    authorize(kim, room, fake_github)
    link(kim, room)
    if failure == "rate_limit":
        fake_github.rate_limit()
    else:
        fake_github.inject("POST", "access_tokens", int(failure), {"message": "x"})
    connection = card(kim, room)["connection"]
    assert connection == {"repo": "owner/repo", "status": "unknown", "visibility": "unknown", "message": UNKNOWN}
    assert len(fake_github.calls("POST", "access_tokens")) == 3  # 목록, 연결, 카드. 카드는 다시 보내며 기다리지 않는다


def test_not_configured(world):
    client = world.client("kim")
    room = make_class(client)
    assert card(client, room) == {
        "configured": False, "message": PUBLISH_NOT_CONFIGURED, "connection": None, "settings_url": None,
        "sessions": [],
    }
    for response in (
        client.get(f"/api/publish/github/install?classroom_id={room}"),
        client.get(f"/api/classrooms/{room}/publish/repos"),
        link(client, room),
    ):
        assert response.status_code == 503 and response.json()["detail"] == PUBLISH_NOT_CONFIGURED


# ---- 권한(AC5, AC6)


def test_other_professor_and_anonymous_are_refused(pub, kim, room):
    for client, status in ((pub.client("lee"), 403), (pub.client(), 401)):
        for response in (
            client.get(f"/api/publish/github/install?classroom_id={room}"),
            client.get(f"/api/classrooms/{room}/publish"),
            client.get(f"/api/classrooms/{room}/publish/repos"),
            link(client, room),
            client.delete(f"/api/classrooms/{room}/publish/link", headers=ORIGIN),
        ):
            assert response.status_code == status, response.text


def test_archived_classroom_can_read_but_not_change(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    state = query(start(kim, room))["state"]
    assert kim.post(f"/api/classrooms/{room}/archive", headers=ORIGIN).status_code in (200, 204)
    assert card(kim, room)["connection"]["status"] == "connected"
    refused = link(kim, room)
    assert refused.status_code == 409 and "보관" in refused.json()["detail"]
    assert kim.delete(f"/api/classrooms/{room}/publish/link", headers=ORIGIN).status_code == 409
    assert setup(kim, state).headers["location"] == f"/courses/{room}/publish?publish=refused"
    assert rows(pub) == [("connect", 4242, None)]


# ---- 쓰기 권한, 경계


def test_read_only_repositories_cannot_be_chosen(pub, kim, room, fake_github):
    fake_github.read_only_repos = {"owner/other"}
    authorize(kim, room, fake_github)
    listed = kim.get(f"/api/classrooms/{room}/publish/repos").json()["repos"]
    assert [r["name"] for r in listed] == ["owner/repo"]
    assert link(kim, room, repo_id=9999).status_code == 422
    assert rows(pub) == []


def test_installation_with_nothing_writable_counts_as_none(kim, room, fake_github):
    fake_github.read_only_repos = {"owner/repo", "owner/other"}
    done = setup(kim, query(start(kim, room))["state"])
    assert "/apps/lecture-publisher/installations/new" in done.headers["location"]


def test_other_apps_installations_are_ignored(kim, room, fake_github):
    fake_github.other_installations = [{"id": fake_github.installation_id, "app_id": 1}]
    fake_github.user_installations = []
    done = setup(kim, query(start(kim, room))["state"])
    assert "/installations/new" in done.headers["location"]


def test_many_repositories_are_read_to_the_end(pub, kim, room, fake_github):
    fake_github.other_repos = {f"owner/r{n}": 10000 + n for n in range(150)}
    authorize(kim, room, fake_github)
    assert len(kim.get(f"/api/classrooms/{room}/publish/repos").json()["repos"]) == 151
    assert len(kim.cookies["publish_setup"]) < 1000


@pytest.mark.parametrize("shape", [{"repositories": None}, {"repositories": 3}, {"repositories": [None]}, {}])
def test_unexpected_repository_list_is_unknown_not_a_crash(pub, kim, room, fake_github, shape):
    authorize(kim, room, fake_github)
    link(kim, room)
    fake_github.inject("GET", "/installation/repositories", 200, shape, times=3)
    assert card(kim, room)["connection"]["status"] == "unknown"
    assert kim.get(f"/api/classrooms/{room}/publish/repos").status_code == 502
    assert link(kim, room).status_code == 502


def test_state_is_used_once_and_cookies_do_not_swap_roles(kim, room, fake_github):
    state = query(start(kim, room))["state"]
    assert setup(kim, state).headers["location"].endswith("publish=choose")
    assert setup(kim, state).headers["location"].endswith("publish=expired")
    start(kim, room)
    value = kim.cookies["publish_state"]
    kim.cookies.delete("publish_setup")
    kim.cookies.set("publish_setup", value)
    assert link(kim, room).status_code == 409


def test_server_restart_forgets_the_confirmation(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    pub.app.state.publish_grants.clear()
    assert link(kim, room).json()["detail"] == EXPIRED


def test_archived_classroom_refuses_listing_and_start(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    kim.post(f"/api/classrooms/{room}/archive", headers=ORIGIN)
    assert kim.get(f"/api/classrooms/{room}/publish/repos").status_code == 409
    assert kim.get(f"/api/publish/github/install?classroom_id={room}").status_code == 409


def test_archived_while_asking_github(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    real = pub.app.state.publish_github.open

    def open_then_archive(*args):
        repo = real(*args)
        assert kim.post(f"/api/classrooms/{room}/archive", headers=ORIGIN).status_code in (200, 204)
        return repo

    pub.app.state.publish_github.open = open_then_archive
    done = link(kim, room)
    assert done.status_code == 409 and "보관" in done.json()["detail"]
    assert rows(pub) == []


def test_reinstalled_app_on_the_same_repository_is_a_new_connection(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    fake_github.installation_id, fake_github.user_installations = 888, [888]
    authorize(kim, room, fake_github)
    assert link(kim, room).status_code == 200
    assert [r[0] for r in rows(pub)] == ["connect", "disconnect", "connect"]


def test_rate_limit_message_and_cache_headers(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    assert kim.get(f"/api/classrooms/{room}/publish").headers["cache-control"] == "no-store"
    fake_github.rate_limit()
    assert link(kim, room).json()["detail"] == RATE_LIMITED


# --- T013 회차별 공개 상태(AC3, AC20, AC23) ---------------------------------------------------------


def seed_publish(pub, classroom, kinds=("publish",), sha="a" * 40, folder="published/c1/s1-week-1"):
    """회차 하나와 그 회차의 지금 연결에서의 성공한 시도들을 DB에 직접 넣는다."""
    db = pub.db()
    try:
        link_id = db.execute(
            "SELECT id FROM publish_links WHERE classroom_id = ? ORDER BY id DESC LIMIT 1", (classroom,)
        ).fetchone()["id"]
        session = db.execute(
            "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, '1회차', 1, '2026-03-01T00:00:00Z')",
            (classroom,),
        ).lastrowid
        for n, kind in enumerate(kinds):
            attempt = db.execute(
                "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
                "VALUES (?, ?, ?, ?, ?, '[]', ?, '2026-03-02T00:00:00Z')",
                (classroom, session, kind, link_id, folder, f"token-{classroom}-{n}-" + "x" * 16),
            ).lastrowid
            db.execute(
                "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, created_at) "
                "VALUES (?, ?, 'succeeded', ?, '2026-03-03T09:30:00Z')",
                (classroom, attempt, sha),
            )
        db.commit()
        return session
    finally:
        db.close()


def only(client, classroom):
    sessions = card(client, classroom)["sessions"]
    assert len(sessions) == 1
    return sessions[0]


def test_card_lists_every_session_as_not_published_without_attempts(pub, kim, room, fake_github):
    assert card(kim, room)["sessions"] == []
    authorize(kim, room, fake_github)
    link(kim, room)
    session = seed_publish(pub, room, kinds=())
    assert only(kim, room) == {
        "session_id": session, "state": "none", "last_published_at": None, "commit_url": None, "folder_url": None,
    }


def test_ac20_published_session_has_date_and_links(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    session = seed_publish(pub, room)
    got = only(kim, room)
    repo = card(kim, room)["connection"]["repo"]
    assert got == {
        "session_id": session, "state": "published", "last_published_at": "2026-03-03T09:30:00Z",
        "commit_url": f"{fake_github.url}/{repo}/commit/{'a' * 40}",
        "folder_url": f"{fake_github.url}/{repo}/tree/{'a' * 40}/published/c1/s1-week-1",
    }


def test_ac3_disconnect_and_change_make_every_session_not_published(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    seed_publish(pub, room)
    assert only(kim, room)["state"] == "published"
    assert kim.delete(f"/api/classrooms/{room}/publish/link", headers=ORIGIN).status_code == 204
    after = card(kim, room)
    assert after["connection"] is None and only(kim, room)["state"] == "none"
    assert only(kim, room)["commit_url"] is None and only(kim, room)["folder_url"] is None
    authorize(kim, room, fake_github)
    link(kim, room)  # 같은 저장소를 다시 이어도 새 연결
    assert only(kim, room)["state"] == "none"
    # 저장소를 바꿔도 마찬가지
    fake_github.installation_id, fake_github.user_installations = 889, [889]
    authorize(kim, room, fake_github)
    assert link(kim, room).status_code == 200
    assert only(kim, room)["state"] == "none"


def test_ac23_session_back_to_live_stays_published(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    session = seed_publish(pub, room)
    db = pub.db()
    db.execute("UPDATE class_sessions SET status = 'live' WHERE id = ?", (session,))
    db.commit()
    db.close()
    assert only(kim, room)["state"] == "published"


def test_sessions_are_shown_even_when_publishing_is_not_configured(world, fake_github):
    """설정이 없어도 이미 있는 기록은 계산한다(상태는 기록의 함수다)."""
    client = world.client("kim")
    room = make_class(client)
    assert card(client, room)["sessions"] == []


def test_students_and_other_professors_cannot_read_the_states(pub, kim, room):
    assert pub.client("lee").get(f"/api/classrooms/{room}/publish").status_code in (403, 404)
    assert pub.client().get(f"/api/classrooms/{room}/publish").status_code == 401


def test_links_encode_the_folder_and_ignore_a_malformed_commit(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    seed_publish(pub, room, folder="published/c1/s1 1주차#a?x=1")
    got = only(kim, room)
    assert "#a" not in got["folder_url"] and "?x=1" not in got["folder_url"] and " " not in got["folder_url"]
    assert got["folder_url"].endswith("/published/c1/s1%201%EC%A3%BC%EC%B0%A8%23a%3Fx%3D1")


def test_a_malformed_commit_id_gets_no_links(pub, kim, room, fake_github):
    authorize(kim, room, fake_github)
    link(kim, room)
    seed_publish(pub, room, sha="not-a-sha")
    got = only(kim, room)
    assert got["state"] == "published" and got["commit_url"] is None and got["folder_url"] is None
