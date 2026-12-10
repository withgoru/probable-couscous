"""006 T011: GitHub 클라이언트(AC2 첫 커밋, AC16 한 번에, AC18). 가짜 GitHub 서버만 쓴다."""

import logging
import threading
from datetime import UTC, datetime

import pytest
from fake_github import FakeGitHub, make_rsa_key

from app.clock import ManualClock
from app.publish_build import File
from app.publish_github import GitHubClient, PublishError
from app.publish_paths import UnsafePath

START = datetime(2026, 3, 1, 9, tzinfo=UTC)
NOW = int(START.timestamp())
A = "published/c1/s2/README.md"
B = "published/c1/s2/deck/index.html"
README = "published/README.md"


@pytest.fixture(scope="module")
def key():
    return make_rsa_key()


@pytest.fixture
def gh(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW) as server:
        yield server
        server.assert_clean()


class Sleeper:
    def __init__(self, clock):
        self.clock, self.waits = clock, []

    def __call__(self, seconds):
        self.waits.append(seconds)
        self.clock.advance(seconds=seconds)


def client(gh, key):
    clock = ManualClock(START)
    sleeper = Sleeper(clock)
    return GitHubClient("123456", key.private_pem, clock=clock, api_url=gh.url, sleep=sleeper), sleeper


def open_repo(gh, key):
    c, sleeper = client(gh, key)
    return c.open(777, 4242), sleeper


def files():
    return [File(A, b"hello"), File(B, b"<html>")]


def commit(repo, add=None, delete=(), attempt="tok-1"):
    return repo.commit(files() if add is None else add, list(delete), "publish: 1회차", attempt=attempt)


def fails(code, fn, *, uncertain=False):
    with pytest.raises(PublishError) as err:
        fn()
    assert (err.value.code, err.value.uncertain) == (code, uncertain)
    return err.value


# ---- 한 번의 커밋


def test_files_go_up_in_one_commit_and_other_files_stay(gh, key):
    repo, _ = open_repo(gh, key)
    before = gh.head
    done = commit(repo)
    assert gh.head == done.sha and gh.commits[done.sha]["parents"] == [before]
    assert gh.head_files() == {"README.md": b"# repo\n", A: b"hello", B: b"<html>"}
    assert gh.commits[done.sha]["message"] == "publish: 1회차\n\nPublish-Attempt: tok-1"
    tree = gh.trees[gh.commits[done.sha]["tree"]]
    assert dict(done.files) == {A: tree[A], B: tree[B]}
    assert len(gh.calls("PATCH", "/git/refs/")) == 1
    assert gh.calls("POST", "/git/trees")[0]["base_tree"] == gh.commits[before]["tree"]
    assert all(e["mode"] == "100644" and e["type"] == "blob" for e in gh.calls("POST", "/git/trees")[0]["tree"])


def test_deleting_uses_a_null_sha(gh, key):
    repo, _ = open_repo(gh, key)
    commit(repo)
    done = commit(repo, add=[File(A, b"new")], delete=[B], attempt="tok-2")
    assert gh.head_files() == {"README.md": b"# repo\n", A: b"new"}
    assert next(e for e in gh.calls("POST", "/git/trees")[-1]["tree"] if e["path"] == B)["sha"] is None
    assert [p for p, _ in done.files] == [A]


@pytest.mark.parametrize("bad", ["README.md", "published/../x", "published/.github/x"])
def test_unsafe_paths_are_refused_before_anything_is_sent(gh, key, bad):
    repo, _ = open_repo(gh, key)
    sent = len(gh.requests)
    with pytest.raises(UnsafePath):
        commit(repo, add=[File(A, b"1"), File(bad, b"2")])
    with pytest.raises(UnsafePath):
        commit(repo, delete=[bad])
    assert len(gh.requests) == sent


@pytest.mark.parametrize("pattern", ["/git/blobs", "/git/trees", "/git/commits$"])
def test_a_failure_before_the_ref_update_leaves_the_branch_alone(gh, key, pattern):
    repo, _ = open_repo(gh, key)
    head = gh.head
    gh.inject("POST", pattern, 500, times=99)
    fails("unknown", lambda: commit(repo))
    assert gh.head == head and not gh.calls("PATCH", "/git/refs/")


def test_a_lost_response_on_the_ref_update_is_uncertain_and_not_repeated(gh, key):
    repo, _ = open_repo(gh, key)
    gh.lose_response("PATCH", "/git/refs/")
    fails("unknown", lambda: commit(repo), uncertain=True)
    assert gh.head_files()[A] == b"hello" and len(gh.calls("PATCH", "/git/refs/")) == 1


def test_a_server_error_on_the_ref_update_is_uncertain(gh, key):
    repo, _ = open_repo(gh, key)
    gh.inject("PATCH", "/git/refs/", 502)
    fails("unknown", lambda: commit(repo), uncertain=True)


# ---- 빨리감기


def test_a_commit_by_someone_else_is_kept_and_the_commit_is_rebuilt(gh, key):
    repo, _ = open_repo(gh, key)
    gh.before_ref_update = [lambda: gh.advance_head({"notes.txt": b"x"})]
    done = commit(repo)
    assert gh.head == done.sha and gh.head_files()["notes.txt"] == b"x" and gh.head_files()[A] == b"hello"
    assert len(gh.calls("PATCH", "/git/refs/")) == 2 and len(gh.calls("POST", "/git/blobs")) == 2  # 블롭은 다시 쓴다


@pytest.mark.parametrize("times,ok", [(3, True), (4, False)])
def test_it_rebuilds_three_times_and_then_gives_up(gh, key, times, ok):
    repo, _ = open_repo(gh, key)
    gh.before_ref_update = [lambda i=i: gh.advance_head({f"n{i}": b"x"}) for i in range(times)]
    if ok:
        commit(repo)
        assert gh.head_files()[A] == b"hello"
    else:
        fails("conflict", lambda: commit(repo))
        assert A not in gh.head_files()
    assert len(gh.calls("PATCH", "/git/refs/")) == 4


# ---- 속도 제한과 일시 오류


@pytest.mark.parametrize("status", [403, 429])
def test_retry_after_is_waited_and_the_request_repeated(gh, key, status):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/blobs", status, {"message": "secondary rate limit"}, {"Retry-After": "30"})
    commit(repo)
    assert sleeper.waits == [30] and gh.head_files()[A] == b"hello"


def test_a_limit_without_retry_after_waits_for_the_reset(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", 403, {}, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(NOW + 45)})
    gh.inject("POST", "/git/commits", 403, {"message": "You have exceeded a secondary rate limit"})
    commit(repo)
    assert sleeper.waits == [45, 60]


def test_a_limit_that_does_not_clear_fails(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.rate_limit("POST", "/git/blobs", times=99, secondary=True)
    fails("rate_limit", lambda: commit(repo, add=[File(A, b"1")]))
    assert sleeper.waits == [30] * 5 and A not in gh.head_files()


def test_a_reset_that_is_far_away_fails_without_waiting(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/blobs", 403, {}, {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(NOW + 3600)}, 99)
    fails("rate_limit", lambda: commit(repo, add=[File(A, b"1")]))
    assert sleeper.waits == []


def test_a_rate_limited_ref_update_is_sent_again(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.rate_limit("PATCH", "/git/refs/", secondary=True)
    commit(repo)
    assert sleeper.waits == [30] and gh.head_files()[A] == b"hello"


def test_a_bad_gateway_while_building_the_tree_is_retried(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", 502, times=2)
    commit(repo)
    assert len(sleeper.waits) == 2 and gh.head_files()[A] == b"hello"


# ---- 거절의 종류


@pytest.mark.parametrize("status", [401, 403, 404])
def test_no_access(gh, key, status):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/blobs", status, {"message": "Resource not accessible by integration"}, times=99)
    fails("no_access", lambda: commit(repo))
    assert sleeper.waits == []


@pytest.mark.parametrize(
    "status,message",
    [
        (422, "Protected branch update failed for refs/heads/main."),
        (422, "Repository rule violations found for refs/heads/main."),
        (403, "Changes must be made through a pull request."),
    ],
)
def test_a_protected_branch_has_its_own_code(gh, key, status, message):
    repo, _ = open_repo(gh, key)
    gh.inject("PATCH", "/git/refs/", status, {"message": message})
    fails("protected", lambda: commit(repo))
    assert len(gh.calls("PATCH", "/git/refs/")) == 1


def test_an_unexpected_refusal_is_unknown(gh, key):
    repo, _ = open_repo(gh, key)
    gh.inject("PATCH", "/git/refs/", 422, {"message": "Object does not exist"})
    fails("unknown", lambda: commit(repo))


def test_a_repository_outside_the_installation_is_no_access(gh, key):
    c, _ = client(gh, key)
    fails("no_access", lambda: c.open(777, 1234567))
    fails("no_access", lambda: c.open(1, 4242))


def test_an_unreachable_server_is_unknown(key):
    c = GitHubClient("123456", key.private_pem, clock=ManualClock(START), api_url="http://127.0.0.1:1", sleep=lambda s: None)
    fails("unknown", lambda: c.open(777, 4242))


# ---- 토큰과 비밀


def test_a_token_is_issued_per_attempt_for_one_repository_and_not_kept(gh, key):
    c, _ = client(gh, key)
    c.open(777, 4242)
    c.open(777, 4242)
    assert list(gh.tokens.values()) == [[4242], [4242]]
    assert "ghs_fake" not in repr(vars(c))


def test_errors_and_logs_carry_no_secrets(gh, key, caplog):
    caplog.set_level(logging.DEBUG)
    repo, _ = open_repo(gh, key)
    gh.inject("POST", "/git/blobs", 403, {"message": "ghs_fake_1 not allowed"}, times=99)
    err = fails("no_access", lambda: commit(repo))
    shown = f"{err} {err!r} {err.__cause__} {repo!r} {caplog.text}"
    assert "ghs_fake" not in shown and "PRIVATE KEY" not in shown
    assert err.__suppress_context__ or err.__context__ is None


# ---- 블롭 동시 수


def test_at_most_two_blobs_are_in_flight_across_attempts(gh, key):
    gh.blob_delay = 0.05
    repos = [open_repo(gh, key)[0] for _ in range(2)]
    errors = []

    def run(repo, n):
        try:
            commit(repo, add=[File(f"published/c1/s{n}/f{i}", f"{n}-{i}".encode()) for i in range(6)])
        except Exception as err:  # noqa: BLE001
            errors.append(err)

    threads = [threading.Thread(target=run, args=(r, n)) for n, r in enumerate(repos, 1)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors and gh.blob_peak == 2
    assert len(gh.head_files()) == 13


def test_after_a_failed_blob_the_rest_are_not_sent(gh, key):
    repo, _ = open_repo(gh, key)
    gh.inject("POST", "/git/blobs", 403, {"message": "no"}, times=99)
    fails("no_access", lambda: commit(repo, add=[File(f"published/c1/s2/f{i}", b"x") for i in range(30)]))
    assert len(gh.calls("POST", "/git/blobs")) <= 4


# ---- 빈 저장소


def test_an_empty_repository_gets_one_readme_through_the_contents_api(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        repo, _ = open_repo(gh, key)
        assert repo.head() is None
        sha = repo.create_readme("안내")
        assert repo.head() == sha == gh.head
        assert gh.head_files() == {README: "안내".encode()}
        assert len(gh.calls("PUT", "/contents/")) == 1
        commit(repo)
        assert gh.head_files()[A] == b"hello"
        gh.assert_clean()


def test_committing_to_an_empty_repository_fails_cleanly(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        repo, _ = open_repo(gh, key)
        fails("unknown", lambda: commit(repo))


def test_an_existing_readme_is_not_overwritten(gh, key):
    repo, _ = open_repo(gh, key)
    gh.advance_head({README: b"mine"})
    fails("unknown", lambda: repo.create_readme("안내"))
    assert gh.head_files()[README] == b"mine"


# ---- Pages, 이름 변경


def test_pages_state(gh, key):
    repo, _ = open_repo(gh, key)
    assert (repo.pages().state, repo.pages().url) == ("off", None)
    gh.pages = {"html_url": "https://owner.github.io/repo/", "status": "built"}
    assert (repo.pages().state, repo.pages().url) == ("on", "https://owner.github.io/repo/")
    gh.inject("GET", "/pages", 403, {"message": "Resource not accessible by integration"})
    refused = repo.pages()
    assert (refused.state, refused.url) == ("unknown", None)
    gh.inject("GET", "/pages", 500, times=99)
    assert repo.pages().state == "unknown"
    assert all(m == "GET" for m, p, _ in gh.requests if p.endswith("/pages"))


def test_a_renamed_repository_and_branch_are_followed(gh, key):
    gh.repo, gh.branch = "owner/renamed", "trunk"
    repo, _ = open_repo(gh, key)
    assert (repo.full_name, repo.default_branch) == ("owner/renamed", "trunk")
    commit(repo)
    assert gh.head_files()[A] == b"hello" and gh.calls("PATCH", "/repos/owner/renamed/git/refs/heads/trunk$")


# ---- 응답 모양, 첫 커밋의 불확실, 경계


@pytest.mark.parametrize(
    "method,pattern,status",
    [("POST", "access_tokens", 201), ("POST", "/git/blobs", 201), ("GET", "/git/ref/", 200),
     ("GET", "/git/commits/", 200), ("POST", "/git/trees", 201), ("POST", "/git/commits$", 201)],
)
def test_a_success_without_the_expected_field_is_unknown(gh, key, method, pattern, status):
    c, _ = client(gh, key)
    gh.inject(method, pattern, status, {}, times=99)
    fails("unknown", lambda: commit(c.open(777, 4242)))


@pytest.mark.parametrize("status,body", [(201, {}), (500, {}), (502, {})])
def test_an_unclear_first_commit_is_uncertain_and_not_sent_again(key, status, body):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        repo, _ = open_repo(gh, key)
        gh.inject("PUT", "/contents/", status, body, times=99)
        fails("unknown", lambda: repo.create_readme("안내"), uncertain=True)
        assert len(gh.calls("PUT", "/contents/")) == 1


def test_a_lost_first_commit_response_is_uncertain(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        repo, _ = open_repo(gh, key)
        gh.lose_response("PUT", "/contents/")
        fails("unknown", lambda: repo.create_readme("안내"), uncertain=True)
        assert README in gh.head_files() and len(gh.calls("PUT", "/contents/")) == 1


def test_a_protected_first_commit(key):
    with FakeGitHub(app_id="123456", key=key, now=NOW, empty=True) as gh:
        repo, _ = open_repo(gh, key)
        gh.inject("PUT", "/contents/", 409, {"message": "Repository rule violations found"})
        fails("protected", lambda: repo.create_readme("안내"))


@pytest.mark.parametrize("status,uncertain", [(500, True), (422, False)])
def test_ref_update_failures(gh, key, status, uncertain):
    repo, _ = open_repo(gh, key)
    gh.inject("PATCH", "/git/refs/", status, {"message": "x"})
    fails("unknown", lambda: commit(repo), uncertain=uncertain)


def test_an_unreadable_success_on_the_ref_update_is_uncertain(gh, key, monkeypatch):
    repo, _ = open_repo(gh, key)
    real = GitHubClient._once

    def once(self, method, *args):
        if method == "PATCH":
            raise ValueError("not json")
        return real(self, method, *args)

    monkeypatch.setattr(GitHubClient, "_once", once)
    fails("unknown", lambda: commit(repo), uncertain=True)


def test_a_conflict_status_on_the_ref_update_rebuilds(gh, key):
    repo, _ = open_repo(gh, key)
    gh.inject("PATCH", "/git/refs/", 409, {"message": "Conflict"})
    commit(repo)
    assert gh.head_files()[A] == b"hello" and len(gh.calls("PATCH", "/git/refs/")) == 2


@pytest.mark.parametrize("status", [502, 503])
def test_a_server_that_stays_down_is_tried_four_times(gh, key, status):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", status, times=99)
    fails("unknown", lambda: commit(repo))
    assert sleeper.waits == [2, 4, 8] and len(gh.calls("POST", "/git/trees")) == 4


def test_a_500_is_not_retried(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", 500, times=99)
    fails("unknown", lambda: commit(repo))
    assert sleeper.waits == [] and len(gh.calls("POST", "/git/trees")) == 1


@pytest.mark.parametrize(
    "status,message,headers,waits",
    [
        (403, "x", {"Retry-After": "120"}, [120]),
        (403, "x", {"X-RateLimit-Remaining": "0", "X-RateLimit-Reset": str(NOW - 100)}, [1.0]),
        (403, "You have triggered an abuse detection mechanism", {}, [60]),
        (429, "slow down", {}, [60]),
    ],
)
def test_rate_limit_shapes(gh, key, status, message, headers, waits):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", status, {"message": message}, headers)
    commit(repo)
    assert sleeper.waits == waits


def test_a_wait_over_the_cap_fails_at_once(gh, key):
    repo, sleeper = open_repo(gh, key)
    gh.inject("POST", "/git/trees", 403, {}, {"Retry-After": "121"})
    fails("rate_limit", lambda: commit(repo))
    assert sleeper.waits == []


@pytest.mark.parametrize(
    "item",
    [
        {"id": 1, "full_name": "owner/repo", "default_branch": "main"},
        {"id": 4242, "full_name": "owner/repo?x", "default_branch": "main"},
        {"id": 4242, "full_name": "owner/..", "default_branch": "main"},
        {"id": 4242, "full_name": "owner/repo", "default_branch": ""},
        {"id": 4242, "default_branch": "main"},
    ],
)
def test_an_odd_repository_listing_is_not_used(gh, key, item):
    c, _ = client(gh, key)
    gh.inject("GET", "/installation/repositories", 200, {"repositories": [item]})
    fails("no_access", lambda: c.open(777, 4242))


def test_a_branch_name_is_quoted(gh, key):
    gh.branch = "a b#c"
    repo, _ = open_repo(gh, key)
    gh.inject("GET", "/git/ref/", 200, {"object": {"sha": gh.head}})
    assert repo.head() == gh.head and gh.requests[-1][1].endswith("/git/ref/heads/a%20b%23c")


@pytest.mark.parametrize("status,body", [(200, {}), (200, {"html_url": ""}), (301, {"html_url": "https://x/"})])
def test_an_odd_pages_reply_is_unknown(gh, key, status, body):
    repo, _ = open_repo(gh, key)
    gh.inject("GET", "/pages", status, body)
    assert repo.pages().state == "unknown"


def test_redirects_are_not_followed_with_the_token(gh, key):
    repo, _ = open_repo(gh, key)
    gh.inject("GET", "/git/ref/", 307, {}, {"Location": gh.url + "/elsewhere"})
    fails("unknown", repo.head)
    assert not gh.calls("GET", "/elsewhere")


def test_deleting_a_path_that_is_not_there_fails(gh, key):
    repo, _ = open_repo(gh, key)
    fails("unknown", lambda: commit(repo, add=[], delete=["published/nope"]))
