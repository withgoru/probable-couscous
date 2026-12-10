"""가짜 GitHub 서버 자체의 시험(006 T004). 이후 통합 테스트가 이 도구를 믿고 쓴다."""

import base64
import urllib.error

import pytest
from fake_github import FakeGitHub, call, make_rsa_key

from app.publish_jwt import app_jwt

NOW = 1_800_000_000
REPO = "/repos/owner/repo"


@pytest.fixture(scope="module")
def key():
    return make_rsa_key()


@pytest.fixture
def gh(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW) as server:
        yield server


def token(gh, key, ids=(4242,)):
    status, body, _ = call(
        "POST", gh.url + "/app/installations/777/access_tokens", app_jwt("123456", key.private_pem, NOW),
        {"repository_ids": list(ids)} if ids else {},
    )
    assert status == 201
    return body["token"]


def blob(gh, tok, text):
    status, body, _ = call("POST", gh.url + REPO + "/git/blobs", tok, {"content": base64.b64encode(text.encode()).decode(), "encoding": "base64"})
    assert status == 201
    return body["sha"]


def commit_files(gh, tok, files, message="publish", *, base=None):
    head = call("GET", gh.url + REPO + "/git/ref/heads/main", tok)[1]["object"]["sha"]
    base = base or head
    tree_sha = call("GET", gh.url + REPO + f"/git/commits/{base}", tok)[1]["tree"]["sha"]
    entries = [
        {"path": p, "mode": "100644", "type": "blob", "sha": None if t is None else blob(gh, tok, t)}
        for p, t in files.items()
    ]
    tree = call("POST", gh.url + REPO + "/git/trees", tok, {"base_tree": tree_sha, "tree": entries})
    assert tree[0] == 201
    commit = call("POST", gh.url + REPO + "/git/commits", tok, {"message": message, "tree": tree[1]["sha"], "parents": [base]})
    assert commit[0] == 201
    return commit[1]["sha"]


def move_ref(gh, tok, sha, **extra):
    return call("PATCH", gh.url + REPO + "/git/refs/heads/main", tok, {"sha": sha, **extra})


def test_installation_token_is_limited_to_the_given_repository(gh, key):
    tok = token(gh, key)
    _status, body, _ = call("GET", gh.url + "/installation/repositories", tok)
    assert [r["full_name"] for r in body["repositories"]] == ["owner/repo"]
    assert call("GET", gh.url + "/repos/owner/other", tok)[0] == 404
    assert call("GET", gh.url + REPO, tok)[0] == 200
    assert call("GET", gh.url + REPO, "not-a-token")[0] == 401


def test_token_without_repository_ids_is_flagged(gh, key):
    token(gh, key, ids=())
    with pytest.raises(AssertionError):
        gh.assert_clean()


def test_one_commit_adds_files_and_moves_the_branch(gh, key):
    tok = token(gh, key)
    old = call("GET", gh.url + REPO + "/git/ref/heads/main", tok)[1]["object"]["sha"]
    sha = commit_files(gh, tok, {"published/c1/s2/README.md": "hello"})
    assert gh.head == old  # 커밋을 만들어도 ref는 그대로다
    assert move_ref(gh, tok, sha)[0] == 200
    assert gh.head == sha
    assert gh.head_files() == {"README.md": b"# repo\n", "published/c1/s2/README.md": b"hello"}
    gh.assert_clean()


def test_delete_uses_a_null_sha(gh, key):
    tok = token(gh, key)
    move_ref(gh, tok, commit_files(gh, tok, {"published/c1/s2/a": "1", "published/c1/s2/b": "2"}))
    move_ref(gh, tok, commit_files(gh, tok, {"published/c1/s2/a": None}))
    assert sorted(gh.head_files()) == ["README.md", "published/c1/s2/b"]
    gh.assert_clean()


def test_non_fast_forward_is_refused_and_the_branch_stays(gh, key):
    tok = token(gh, key)
    mine = commit_files(gh, tok, {"published/c1/s2/a": "1"})
    other = gh.advance_head({"notes.txt": b"x"})
    status, body, _ = move_ref(gh, tok, mine)
    assert status == 422 and "fast forward" in body["message"]
    assert gh.head == other
    assert "published/c1/s2/a" not in gh.head_files()


def test_rebuilding_on_the_new_head_succeeds(gh, key):
    tok = token(gh, key)
    gh.advance_head({"notes.txt": b"x"})
    assert move_ref(gh, tok, commit_files(gh, tok, {"published/c1/s2/a": "1"}))[0] == 200
    assert set(gh.head_files()) == {"README.md", "notes.txt", "published/c1/s2/a"}


def test_entries_outside_published_are_recorded_as_violations(gh, key):
    tok = token(gh, key)
    commit_files(gh, tok, {"README.md": "overwritten"})
    with pytest.raises(AssertionError) as err:
        gh.assert_clean()
    assert "README.md" in str(err.value)


def test_force_update_is_recorded_as_a_violation(gh, key):
    tok = token(gh, key)
    move_ref(gh, tok, commit_files(gh, tok, {"published/a": "1"}), force=True)
    with pytest.raises(AssertionError):
        gh.assert_clean()


def test_commit_list_is_newest_first_for_finding_the_attempt_marker(gh, key):
    tok = token(gh, key)
    move_ref(gh, tok, commit_files(gh, tok, {"published/a": "1"}, "first\n\nPublish-Attempt: aaaa"))
    move_ref(gh, tok, commit_files(gh, tok, {"published/a": "2"}, "second\n\nPublish-Attempt: bbbb"))
    status, commits, _ = call("GET", gh.url + REPO + "/commits?per_page=2", tok)
    assert status == 200
    assert [c["commit"]["message"].splitlines()[0] for c in commits] == ["second", "first"]
    assert len(call("GET", gh.url + REPO + "/commits?per_page=1", tok)[1]) == 1


def test_lost_response_applies_the_request_but_the_client_sees_a_dropped_connection(gh, key):
    tok = token(gh, key)
    sha = commit_files(gh, tok, {"published/a": "1"})
    gh.lose_response("PATCH", r"/git/refs/")
    with pytest.raises((urllib.error.URLError, ConnectionError, OSError)):
        move_ref(gh, tok, sha)
    assert gh.head == sha  # 올라갔지만 응답을 못 받았다
    assert move_ref(gh, tok, sha)[0] == 200  # 한 번만 잃는다(같은 ref로 다시 보내면 정상)


def test_rate_limit_primary_and_secondary_shapes(gh, key):
    tok = token(gh, key)
    gh.rate_limit("POST", r"/git/blobs", times=2)
    for _ in range(2):
        status, body, headers = call("POST", gh.url + REPO + "/git/blobs", tok, {"content": "x", "encoding": "utf-8"})
        assert status == 403 and "rate limit" in body["message"]
        assert headers["X-RateLimit-Remaining"] == "0" and headers["X-RateLimit-Reset"]
    assert call("POST", gh.url + REPO + "/git/blobs", tok, {"content": "x", "encoding": "utf-8"})[0] == 201
    gh.rate_limit("GET", r"/commits", secondary=True)
    status, _, headers = call("GET", gh.url + REPO + "/commits", tok)
    assert status == 403 and headers["Retry-After"] == "30"


def test_inject_status_and_times(gh, key):
    tok = token(gh, key)
    gh.inject("POST", r"/git/trees", 500, {"message": "boom"}, times=1)
    assert call("POST", gh.url + REPO + "/git/trees", tok, {"base_tree": "x", "tree": []})[0] == 500
    assert call("POST", gh.url + REPO + "/git/trees", tok, {"base_tree": "x", "tree": []})[0] == 201


def test_empty_repository_has_no_branch(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        tok = token(gh, key)
        status, body, _ = call("GET", gh.url + REPO + "/git/ref/heads/main", tok)
    assert status == 409 and "empty" in body["message"]


def test_requests_are_recorded_for_assertions(gh, key):
    tok = token(gh, key)
    commit_files(gh, tok, {"published/a": "1"})
    assert len(gh.calls("POST", r"/git/blobs")) == 1
    assert gh.calls("POST", r"/git/commits")[0]["parents"]


def test_concurrent_blob_uploads_are_safe(gh, key):
    from concurrent.futures import ThreadPoolExecutor

    tok = token(gh, key)
    with ThreadPoolExecutor(8) as pool:
        shas = list(pool.map(lambda i: blob(gh, tok, f"file {i}"), range(40)))
    assert len(set(shas)) == 40


def test_conftest_fixture_checks_cleanliness_at_teardown(fake_github):
    # 아무것도 어기지 않으면 teardown의 assert_clean이 통과한다
    assert fake_github.url.startswith("http://127.0.0.1:")


def test_prefix_lookalike_folder_is_a_violation(gh, key):
    tok = token(gh, key)
    commit_files(gh, tok, {"published-evil/x": "1"})
    with pytest.raises(AssertionError):
        gh.assert_clean()


def test_other_repository_is_hidden_even_without_a_limit(gh, key):
    tok = token(gh, key, ids=())
    assert call("GET", gh.url + "/repos/owner/other", tok)[0] == 404
    assert call("GET", gh.url + "/repos/nobody/none", tok)[0] == 404


def test_missing_objects_are_refused(gh, key):
    tok = token(gh, key)
    head = gh.head
    tree = gh.commits[head]["tree"]
    assert call("POST", gh.url + REPO + "/git/trees", tok, {"base_tree": tree, "tree": [{"path": "published/a", "mode": "100644", "type": "blob", "sha": "0" * 40}]})[0] == 422
    assert call("POST", gh.url + REPO + "/git/commits", tok, {"message": "m", "tree": tree, "parents": ["f" * 40]})[0] == 422


def test_rate_limit_reset_header_is_a_timestamp(gh, key):
    tok = token(gh, key)
    gh.rate_limit("GET", r"/commits")
    assert call("GET", gh.url + REPO + "/commits", tok)[2]["X-RateLimit-Reset"].isdigit()


def test_the_contents_pages_and_empty_checks_of_the_fake(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        tok = token(gh, key)
        content = base64.b64encode(b"x").decode()
        assert call("POST", gh.url + REPO + "/git/blobs", tok, {"content": content, "encoding": "base64"})[0] == 409
        gh.assert_clean()
        call("PUT", gh.url + REPO + "/contents/outside.md", tok, {"message": "m", "content": content})
        call("PATCH", gh.url + REPO + "/pages", tok, {})
        assert any("내용 API" in v for v in gh.violations) and any("Pages" in v for v in gh.violations)
