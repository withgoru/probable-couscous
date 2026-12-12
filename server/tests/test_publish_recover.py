"""006 T016 올렸는지 모를 때의 복구(AC16, 오류 표 "올렸는지 알 수 없음", C13). GitHub는 가짜 서버다."""
# ruff: noqa: RUF059

import json
import threading
import time

from conftest import BASE, FakeProvider
from fastapi.testclient import TestClient
from test_publish_run import (
    FAILED,
    PUBLISHING,
    attempt,
    attempts,
    card_state,
    pub,  # noqa: F401  (픽스처)
    publish,
    ready,
    refused,
    results,
    sel,
    settle,
)

from app.main import create_app


def lost_update(pub, fake_github, text="오늘 과제"):  # noqa: F811
    """ref 갱신이 적용된 뒤 응답이 사라진 시도 하나. (방, 항목, 시도 번호)"""
    room, item = ready(pub, text)
    fake_github.lose_response("PATCH", "/git/refs")
    before = len(results(pub))
    res = publish(room, sel([item]))
    assert res.status_code == 202
    aid = res.json()["attempt_id"]
    assert pub.app.state.publish_runner.wait(20)
    assert len(results(pub)) == before
    return room, item, aid


def restart(pub, fake_github, **kw):  # noqa: F811
    """같은 DB로 서버를 새로 만든다(서버 재시작 모사). 컨텍스트로 쓴다."""
    app = create_app(
        pub.settings,
        clock=pub.clock,
        auth_provider=FakeProvider(),
        start_mail_worker=False,
        github_api_url=fake_github.url,
        github_web_url=fake_github.url,
        publish_sleep=lambda s: None,
        **kw,
    )
    return TestClient(app, base_url=BASE), app


def wait_for(cond, timeout=20):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if cond():
            return True
        time.sleep(0.02)
    return False


# ---- 응답이 사라진 경우


def test_applied_but_unanswered_update_is_found_by_its_marker_and_not_duplicated(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    landed = fake_github.head  # 갱신은 적용됐다
    commits_before = len(fake_github.commits)
    pub.app.state.publish_runner.recover_once()
    done = results(pub)
    assert [r["outcome"] for r in done] == ["succeeded"] and done[0]["commit_sha"] == landed
    assert attempt(room, aid).json()["state"] == "succeeded"
    assert card_state(room)["state"] == "published"
    assert len(fake_github.commits) == commits_before  # 중복 커밋이 없다
    assert fake_github.calls("PATCH", "/git/refs") and len(fake_github.calls("PATCH", "/git/refs")) == 1


def test_recovered_success_records_the_files_this_attempt_changed(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    pub.app.state.publish_runner.recover_once()
    files = json.loads(results(pub)[0]["files"])
    paths = {f["path"] for f in files}
    assert paths and all(p.startswith(attempts(pub)[0]["folder"] + "/") for p in paths)
    assert {p: fake_github.head_files()[p] for p in paths}  # 모두 저장소에 있다
    assert all(fake_github.trees[fake_github.commits[fake_github.head]["tree"]][f["path"]] == f["sha"] for f in files)


def test_cut_before_the_update_is_decided_as_failed(pub, fake_github):  # noqa: F811
    room, item = ready(pub)
    fake_github.inject("PATCH", "/git/refs", 500, times=1)  # 갱신 전에 끊김과 같다(적용되지 않는다)
    res = publish(room, sel([item]))
    aid = res.json()["attempt_id"]
    assert pub.app.state.publish_runner.wait(20)
    assert results(pub) == []
    head = fake_github.head
    pub.app.state.publish_runner.recover_once()
    done = results(pub)
    assert [(r["outcome"], r["error_kind"]) for r in done] == [("failed", "unknown")]
    got = attempt(room, aid).json()
    assert got["state"] == "failed" and got["message"] == FAILED
    assert fake_github.head == head and card_state(room)["state"] == "none"
    again = publish(room, sel([item]))  # 실패로 정해졌으니 다시 올릴 수 있다
    assert again.status_code == 202
    assert settle(pub, room, again.json()["attempt_id"])["state"] == "succeeded"


def test_other_commits_on_top_do_not_hide_the_marker(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    landed = fake_github.head
    fake_github.advance_head({"README.md": b"x"}, "later one")
    pub.app.state.publish_runner.recover_once()
    assert results(pub)[0]["commit_sha"] == landed


def test_a_marker_in_the_body_of_another_commit_is_not_a_match(pub, fake_github):  # noqa: F811
    room, item = ready(pub)
    fake_github.inject("PATCH", "/git/refs", 500, times=1)
    publish(room, sel([item]))
    assert pub.app.state.publish_runner.wait(20)
    token = attempts(pub)[0]["token"]
    fake_github.advance_head({"README.md": b"y"}, f"talk about Publish-Attempt: {token}x")  # 줄이 다르다
    pub.app.state.publish_runner.recover_once()
    assert results(pub)[0]["outcome"] == "failed"


# ---- 확인 중과 못 정할 때


def test_unlisted_state_is_checking_right_after_the_response_is_lost(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    assert attempt(room, aid).json()["state"] == "checking"
    assert card_state(room)["state"] == "checking"
    refused(publish(room, sel([item])), 409, "publishing", PUBLISHING)


def test_undecidable_stays_checking_and_blocks_new_publishing_until_it_can_be_decided(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    fake_github.inject("GET", r"/commits\?", 500, times=1000)
    runner = pub.app.state.publish_runner
    runner.recover_once()
    assert results(pub) == []
    assert attempt(room, aid).json()["state"] == "checking" and card_state(room)["state"] == "checking"
    refused(publish(room, sel([item])), 409, "publishing", PUBLISHING)
    fake_github._inject.clear()
    runner.recover_once()  # 다음 확인에서 정해진다
    assert results(pub)[0]["outcome"] == "succeeded" and card_state(room)["state"] == "published"


def test_a_marker_not_found_within_the_scanned_commits_stays_checking(pub, fake_github):  # noqa: F811
    room, item = ready(pub)
    fake_github.inject("PATCH", "/git/refs", 500, times=1)
    publish(room, sel([item]))
    assert pub.app.state.publish_runner.wait(20)
    for n in range(520):  # 훑는 한도(500개)를 넘게 쌓였다
        fake_github.advance_head({"README.md": str(n).encode()}, f"c{n}")
    pub.app.state.publish_runner.recover_once()
    assert results(pub) == [] and card_state(room)["state"] == "checking"


def test_an_unreachable_repository_cannot_be_decided_and_stays_checking(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    fake_github.repo_id = 1  # 설치에서 사라졌다
    pub.app.state.publish_runner.recover_once()
    assert results(pub) == [] and attempt(room, aid).json()["state"] == "checking"


def test_recovery_decides_with_the_link_written_on_the_attempt_not_the_current_one(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    gone = room.prof.delete(f"/api/classrooms/{room.cid}/publish/link", headers={"Origin": BASE})
    assert gone.status_code == 204
    pub.app.state.publish_runner.recover_once()
    assert results(pub)[0]["outcome"] == "succeeded"
    assert card_state(room)["state"] == "none"  # 이전 연결이라 공개 안 함(AC3)


# ---- 서버 재시작과 1분 확인


def test_restart_decides_pending_attempts_at_startup(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    client, app = restart(pub, fake_github, start_publish_recovery=True, publish_recovery_interval=3600)
    with client:
        assert wait_for(lambda: len(results(pub)) == 1)
        assert results(pub)[0]["outcome"] == "succeeded"
        assert len(fake_github.calls("PATCH", "/git/refs")) == 1


def test_restart_shows_checking_before_the_first_pass_finishes(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    fake_github.inject("GET", r"/commits\?", 500, times=1000)  # 못 정한다
    client, app = restart(pub, fake_github, start_publish_recovery=True, publish_recovery_interval=3600)
    with client:
        assert wait_for(lambda: app.state.publish_runner.checking == {aid})
        assert card_state(room)["state"] == "checking"
        assert attempt(room, aid).json()["state"] == "checking"
        assert results(pub) == []


def test_pending_attempts_of_a_disconnected_link_are_closed_too(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    room.prof.delete(f"/api/classrooms/{room.cid}/publish/link", headers={"Origin": BASE})
    client, app = restart(pub, fake_github, start_publish_recovery=True, publish_recovery_interval=3600)
    with client:
        assert wait_for(lambda: len(results(pub)) == 1)
    assert [r["attempt_id"] for r in results(pub)] == [aid]


def test_the_every_minute_check_picks_up_attempts_made_after_startup(pub, fake_github):  # noqa: F811
    # 같은 러너로 확인한다. 러너가 둘이면 다른 러너가 올리는 중인 시도를 알 수 없어 시험이 타이밍에 기댄다
    runner = pub.app.state.publish_runner
    runner._recovery_interval = 0.05
    runner.start_recovery()
    try:
        _room, _item, _aid = lost_update(pub, fake_github)
        assert wait_for(lambda: len(results(pub)) == 1)
        assert results(pub)[0]["outcome"] == "succeeded"
    finally:
        runner.shutdown()


def test_an_attempt_the_runner_is_uploading_is_left_out_of_the_check(pub, fake_github):  # noqa: F811
    room, item = ready(pub)
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    res = publish(room, sel([item]))
    aid = res.json()["attempt_id"]
    assert reached.wait(20)
    runner = pub.app.state.publish_runner
    assert aid in runner.in_flight
    runner.recover_once()  # 올리는 중이다. 건드리지 않는다
    assert fake_github.calls("GET", r"/commits\?") == [] and results(pub) == []
    assert attempt(room, aid).json()["state"] == "running" and aid not in runner.checking
    assert card_state(room)["state"] == "publishing"
    release.set()
    assert settle(pub, room, aid)["state"] == "succeeded"
    assert len(results(pub)) == 1


def test_a_second_pass_does_not_write_a_second_result(pub, fake_github):  # noqa: F811
    room, item, aid = lost_update(pub, fake_github)
    runner = pub.app.state.publish_runner
    runner.recover_once()
    runner.recover_once()
    assert len(results(pub)) == 1 and len(fake_github.calls("GET", r"/commits\?")) >= 1


def test_every_pending_attempt_is_closed(pub, fake_github):  # noqa: F811
    room, item, first = lost_update(pub, fake_github)
    runner = pub.app.state.publish_runner
    runner.recover_once()
    second_room, second_item, second = lost_update(pub, fake_github, "다른 과제")
    runner.recover_once()
    assert {r["attempt_id"] for r in results(pub)} == {first, second}
    assert runner.checking == frozenset()
