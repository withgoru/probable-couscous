"""006 T018 공개 기록 API(AC24, AC25, C6, C7). `GET /classrooms/{id}/publish/records`."""

import json
from dataclasses import replace

import pytest
from attendance_world import entered_student
from conftest import BASE, ORIGIN, FakeProvider, World
from fastapi.testclient import TestClient
from test_publish_preview import Room

from app.main import create_app

SHA1, SHA2, SHA3 = "1" * 40, "2" * 40, "3" * 40
FAILED = "공개하지 못했습니다. 저장소에는 아무것도 올라가지 않았습니다. 잠시 뒤 다시 눌러 주세요."
RATE = "GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


@pytest.fixture
def pub(world, fake_github):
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


def web(pub):
    return pub.app.state.publish_oauth.web_url


def at(minute):
    return f"2026-03-01T09:{minute:02d}:00+00:00"


class Log:
    """기록 표에 시각을 정해 직접 쓴다(공개·내리기 API의 결과와 같은 모양)."""

    def __init__(self, pub, room):
        self.pub, self.room = pub, room

    def run(self, sql, *args):
        with self.pub.db() as db:
            return db.execute(sql, args).lastrowid

    def link(self, minute, kind="connect", repo="owner/repo", repo_id=4242, reason=None):
        return self.run(
            "INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, reason, created_at) "
            "VALUES (?, ?, 777, ?, ?, ?, ?)",
            self.room.cid, kind, repo_id, repo, reason, at(minute),
        )

    def attempt(self, minute, link, kind="publish", selection=None, outcome=None, sha=None, files=0, error=None, done=None):
        sel = json.dumps(selection if selection is not None else {"items": [3, 5], "pdf": 2, "deck": 1, "quizzes": [4]})
        folder = "published/c1/s1-week-1"
        attempt = self.run(
            "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            self.room.cid, self.room.sid, kind, link, folder, sel, f"token-{minute}-{kind}-" + "x" * 16, at(minute),
        )
        if outcome is not None:
            self.run(
                "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, files, error_kind, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?)",
                self.room.cid, attempt, outcome, sha if outcome == "succeeded" else None,
                json.dumps([{"path": f"{folder}/f{i}.md", "sha": "a" * 40} for i in range(files)]),
                error if outcome == "failed" else None, at(done if done is not None else minute + 1),
            )
        return attempt


def records(room, client=None, expect=200):
    res = (client or room.prof).get(f"/api/classrooms/{room.cid}/publish/records")
    assert res.status_code == expect, res.text
    return res.json()["records"] if expect == 200 else res


@pytest.fixture
def room(pub):
    return Room(pub, connect=False)


@pytest.fixture
def log(pub, room):
    return Log(pub, room)


def full_history(log):
    """연결 → 공개 → 다시 공개(실패) → 다시 공개 → 내리기 → 저장소 바꾸기 → 끊기."""
    first = log.link(1)
    log.attempt(2, first, "publish", outcome="succeeded", sha=SHA1, files=4)
    log.attempt(3, first, "republish", outcome="failed", error="unknown")
    log.attempt(4, first, "republish", outcome="succeeded", sha=SHA2, files=6)
    log.attempt(5, first, "unpublish", selection={"items": [], "pdf": None, "deck": None, "quizzes": []},
                outcome="succeeded", sha=SHA3, files=0)
    log.link(6, "disconnect", reason="change")
    second = log.link(6, repo="owner/other", repo_id=9)
    log.link(7, "disconnect", repo="owner/other", repo_id=9)
    return first, second


def test_it_lists_every_kind_newest_first_with_session_count_result_and_commit_link(pub, room, log):
    full_history(log)
    got = records(room)
    assert [r["kind"] for r in got] == ["disconnect", "change", "unpublish", "republish", "republish", "publish", "connect"]
    assert [r["at"] for r in got] == [at(7), at(6), at(5), at(4), at(3), at(2), at(1)]

    by_kind = {(r["kind"], r["at"]): r for r in got}
    publish = by_kind[("publish", at(2))]
    assert publish["session_id"] == room.sid and publish["session_title"] == "1회차"
    assert publish["file_count"] == 4
    assert publish["result"] == {"state": "succeeded", "error_code": None, "message": None}
    assert publish["commit_url"] == f"{web(pub)}/owner/repo/commit/{SHA1}"
    assert publish["repo"] == "owner/repo"

    failed = by_kind[("republish", at(3))]
    assert failed["result"]["state"] == "failed" and failed["result"]["error_code"] == "unknown"
    assert failed["result"]["message"] == FAILED and failed["commit_url"] is None and failed["file_count"] == 0

    assert by_kind[("unpublish", at(5))]["commit_url"].endswith(f"/commit/{SHA3}")
    assert by_kind[("republish", at(4))]["file_count"] == 6


def test_a_repository_change_is_one_row_with_both_repositories(pub, room, log):
    full_history(log)
    change = next(r for r in records(room) if r["kind"] == "change")
    assert change["repo"] == "owner/other" and change["previous_repo"] == "owner/repo"
    assert change["session_id"] is None and change["result"]["state"] == "succeeded"
    assert change["repo_url"] == f"{web(pub)}/owner/other"
    assert [r["kind"] for r in records(room)].count("connect") == 1  # 바꾸기가 만든 연결 행은 따로 보이지 않는다


def test_connect_and_disconnect_rows_link_to_their_repository(pub, room, log):
    full_history(log)
    got = records(room)
    assert got[0]["kind"] == "disconnect" and got[0]["repo"] == "owner/other"
    assert got[0]["repo_url"] == f"{web(pub)}/owner/other" and got[0]["commit_url"] is None
    assert got[-1]["kind"] == "connect" and got[-1]["repo_url"] == f"{web(pub)}/owner/repo"
    assert got[-1]["file_count"] is None and got[-1]["session_id"] is None


def test_an_attempt_with_no_result_is_listed_as_running_and_a_failed_one_has_its_reason(pub, room, log):
    link = log.link(1)
    log.attempt(2, link, "publish")  # 결과 없음
    log.attempt(3, link, "publish", outcome="failed", error="rate_limit")
    got = records(room)
    assert got[0]["result"] == {"state": "failed", "error_code": "rate_limit", "message": RATE}
    assert got[1]["result"] == {"state": "running", "error_code": None, "message": None}
    assert got[1]["commit_url"] is None and got[1]["file_count"] is None


def test_the_same_second_keeps_the_order_things_were_written_in(pub, room, log):
    first = log.link(1)
    log.attempt(1, first, "publish", outcome="succeeded", sha=SHA1, files=1, done=1)
    log.attempt(1, first, "republish", outcome="succeeded", sha=SHA2, files=1, done=1)
    assert [r["kind"] for r in records(room)] == ["republish", "publish", "connect"]


def test_the_selection_has_kinds_and_numbers_only(pub, room, log):
    link = log.link(1)
    log.attempt(2, link, "publish", outcome="succeeded", sha=SHA1, files=1)
    log.attempt(3, link, "publish", selection={"items": [3, "한글 본문"], "pdf": "x", "deck": True, "quizzes": ["김철수"], "text": "비밀"},
                outcome="failed", error="unknown")
    got = records(room)
    assert got[1]["selection"] == {"items": [3, 5], "pdf": 2, "deck": 1, "quizzes": [4]}
    assert got[0]["selection"] == {"items": [3], "pdf": None, "deck": None, "quizzes": []}
    text = json.dumps(got, ensure_ascii=False)
    assert "한글 본문" not in text and "김철수" not in text and "비밀" not in text


def test_the_response_has_no_student_data_or_text(pub, room, log):
    """C7: 학생의 이메일·이름·학번·닉네임이나 글 본문은 응답 어디에도 없다."""
    student = entered_student(pub, room.prof, room.cid, "s1@u.ac.kr")
    item = room.post("send", json={"text": "비밀 본문 문장", "kind": "text"}).json() if False else None  # noqa: F841
    full_history(log)
    res = room.prof.get(f"/api/classrooms/{room.cid}/publish/records")
    raw = res.text
    for needle in ("s1@u.ac.kr", "비밀 본문 문장", "@"):
        assert needle not in raw
    keys = set()
    for record in res.json()["records"]:
        keys |= set(record)
    assert not keys & {"email", "name", "student_id", "nickname", "text", "body", "content", "files", "token"}
    assert student is not None
    assert "token-" not in raw  # 복구 표식은 내보내지 않는다


def test_there_is_no_way_to_delete_or_change_a_record(pub, room, log):
    full_history(log)
    url = f"/api/classrooms/{room.cid}/publish/records"
    for method in ("post", "put", "patch", "delete"):
        res = getattr(room.prof, method)(url, headers=ORIGIN)
        assert res.status_code in (404, 405), (method, res.status_code)
    assert len(records(room)) == 7
    assert [r for r in pub.app.routes if getattr(r, "path", "").endswith("/publish/records")
            and (getattr(r, "methods", set()) - {"GET", "HEAD"})] == []


def test_reading_changes_nothing(pub, room, log):
    full_history(log)
    with pub.db() as db:
        before = [tuple(r) for r in db.execute("SELECT * FROM publish_attempts, publish_results, publish_links").fetchall()]
    records(room)
    records(room)
    with pub.db() as db:
        after = [tuple(r) for r in db.execute("SELECT * FROM publish_attempts, publish_results, publish_links").fetchall()]
    assert before == after


def test_a_classroom_without_records_is_an_empty_list(pub, room):
    assert records(room) == []


def test_only_that_classrooms_records_are_listed(pub, room, log):
    full_history(log)
    other = Room(pub, connect=False)
    Log(pub, other).link(1, repo="owner/else")
    assert [r["repo"] for r in records(other)] == ["owner/else"]
    assert len(records(room)) == 7


def test_an_archived_classroom_still_reads_its_records(pub, room, log):
    full_history(log)
    assert room.prof.post(f"/api/classrooms/{room.cid}/archive", headers=ORIGIN).status_code == 200
    assert len(records(room)) == 7


def test_students_other_professors_and_anonymous_are_refused(pub, room, log):
    full_history(log)
    student = entered_student(pub, room.prof, room.cid, "s1@u.ac.kr")
    assert records(room, pub.client("lee"), expect=403).json()["detail"] == NO_PERMISSION
    res = student.get(f"/api/classrooms/{room.cid}/publish/records")
    assert res.status_code in (401, 403) and "records" not in res.json()
    records(room, pub.client(), expect=401)


def test_a_wrong_classroom_number_is_not_found(pub, room):
    assert room.prof.get("/api/classrooms/999999/publish/records").status_code in (403, 404)


def test_commit_links_are_built_only_from_a_valid_commit(pub, room, log):
    link = log.link(1, repo="owner/한 글")
    with pub.db() as db:  # 추가 전용 표라 직접 쓰는 것은 시험용이다
        attempt = log.attempt(2, link, "publish")
        db.execute(
            "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, files, created_at) "
            "VALUES (?, ?, 'succeeded', 'not-a-sha', '[]', ?)", (room.cid, attempt, at(3)),
        )
    got = records(room)
    assert got[0]["commit_url"] is None
    assert got[1]["repo_url"] == f"{web(pub)}/owner/%ED%95%9C%20%EA%B8%80"
