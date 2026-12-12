"""006 T017 다시 공개와 내리기(AC15 한도, AC17, AC21, AC22, AC23). GitHub는 가짜 서버다."""
# ruff: noqa: RUF059, F811

import json
import threading

from attendance_world import entered_student
from conftest import ORIGIN
from test_publish_run import (
    PUBLISHING,
    STALE,
    attempt,
    attempts,
    card_state,
    pub,  # noqa: F401  (픽스처)
    publish,
    ready,
    refused,
    results,
    rows,
    sel,
    settle,
    snapshot,
)

NOT_ENDED_AGAIN = "수업이 끝난 뒤 다시 공개할 수 있습니다."
NOT_ENDED = "수업이 끝난 뒤 공개할 수 있습니다."
LIMIT = "한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요."


def unpublish(room, client=None, **over):
    payload = {"confirmed": True, **over}
    return (client or room.prof).post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/unpublish", json=payload, headers=ORIGIN
    )


def info(room, client=None):
    return (client or room.prof).get(f"/api/classrooms/{room.cid}/sessions/{room.sid}/unpublish")


def go(pub, room, selection, **over):
    """공개하기(다시 공개)를 눌러 끝까지 기다린다. 성공한 시도의 응답."""
    res = publish(room, selection, **over)
    assert res.status_code == 202, res.text
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "succeeded", got
    return got


def with_pdf(room, item):
    pdf = room.pdf()
    return sel([item], pdf=pdf), {"pdf_notes_confirmed": True}


def folder_of(pub, room):
    return attempts(pub)[0]["folder"]


def mine(fake_github, folder):
    return {p for p in fake_github.head_files() if p.startswith(folder + "/")}


def reopen(room):
    room.post("resume")


# ---- 다시 공개: 뺀 항목의 파일만 지운다(AC21)


def test_republish_removes_files_of_deselected_items_and_keeps_the_rest(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    folder = folder_of(pub, room)
    first = mine(fake_github, folder)
    pdf_path = next(p for p in first if p.endswith(".pdf"))
    fake_github.advance_head({f"{folder}/직접-올린.txt": b"mine", "published/다른회차/a.md": b"other"})
    root_before = {p: v for p, v in fake_github.head_files().items() if not p.startswith(folder)}

    go(pub, room, sel([item]))  # PDF를 뺀다

    after = fake_github.head_files()
    assert pdf_path not in after
    assert f"{folder}/직접-올린.txt" in after  # 이 도구가 올리지 않은 파일은 그대로
    assert {p: v for p, v in after.items() if not p.startswith(folder)} == root_before
    assert first - {pdf_path} <= set(after)  # 문서는 새 내용으로 남는다
    assert [a["kind"] for a in attempts(pub)] == ["publish", "republish"]
    second = json.loads(results(pub)[1]["files"])
    assert pdf_path not in {f["path"] for f in second}
    fake_github.assert_clean()


def test_republish_is_one_commit_with_adds_and_deletes_together(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    head_before = fake_github.head
    go(pub, room, sel([item]))
    assert fake_github.commits[fake_github.head]["parents"] == [head_before]
    tree = fake_github.calls("POST", "/git/trees")[-1]["tree"]
    assert any(e["sha"] is None for e in tree) and any(e["sha"] for e in tree)
    assert all(e["path"].startswith("published/") for e in tree)


def test_republish_that_drops_nothing_deletes_nothing(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    go(pub, room, sel([item]))
    tree = fake_github.calls("POST", "/git/trees")[-1]["tree"]
    assert all(e["sha"] is not None for e in tree)


def test_the_folder_name_is_the_first_one_even_if_the_session_is_renamed(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    folder = folder_of(pub, room)
    with pub.db() as db:
        db.execute("UPDATE class_sessions SET title = '완전히 다른 이름' WHERE id = ?", (room.sid,))
        db.commit()
    go(pub, room, sel([item]))
    assert [a["folder"] for a in attempts(pub)] == [folder, folder]
    assert {p.split("/")[1] for p in fake_github.head_files() if p.startswith("published/")} == {
        folder.split("/")[1]
    }


def test_files_the_professor_edited_or_deleted_do_not_break_or_get_removed(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    folder = folder_of(pub, room)
    owned = json.loads(results(pub)[0]["files"])
    pdf_path = next(f["path"] for f in owned if f["path"].endswith(".pdf"))
    # 교수가 PDF를 직접 고쳤다. 다시 공개가 PDF를 뺀 선택이어도 고친 파일은 지우지 않는다
    fake_github.advance_head({pdf_path: b"professor's own edit"})
    go(pub, room, sel([item]))
    assert fake_github.head_files()[pdf_path] == b"professor's own edit"
    # 교수가 문서를 직접 지웠다. 다음 다시 공개가 이미 없는 파일 때문에 실패하지 않는다
    readme = next(f["path"] for f in owned if f["path"].endswith("README.md"))
    fake_github.advance_head({readme: None})
    go(pub, room, sel([item]))
    assert readme in fake_github.head_files()
    assert mine(fake_github, folder)


def test_a_file_deleted_by_the_professor_does_not_fail_a_republish_that_drops_it(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    owned = json.loads(results(pub)[0]["files"])
    pdf_path = next(f["path"] for f in owned if f["path"].endswith(".pdf"))
    fake_github.advance_head({pdf_path: None})
    go(pub, room, sel([item]))
    assert pdf_path not in fake_github.head_files()


def test_republish_deletes_race_with_another_commit_are_rebuilt(pub, fake_github):
    """올리는 사이 다른 사람이 같은 파일을 지워도(머리가 앞서 나감) 다시 읽어 맞춰 올린다."""
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    owned = json.loads(results(pub)[0]["files"])
    pdf_path = next(f["path"] for f in owned if f["path"].endswith(".pdf"))
    fake_github.before_ref_update = [lambda: fake_github.advance_head({pdf_path: None, "x.txt": b"x"})]
    go(pub, room, sel([item]))
    assert pdf_path not in fake_github.head_files() and "x.txt" in fake_github.head_files()
    fake_github.assert_clean()


# ---- 다시 공개: 한도(AC15)


def test_republish_limit_counts_only_files_to_upload_not_files_to_delete(pub, fake_github, monkeypatch):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    monkeypatch.setattr("app.publish_run.MAX_FILES", 2)
    go(pub, room, selection, **extra)  # 문서 + PDF = 2개
    monkeypatch.setattr("app.publish_run.MAX_FILES", 1)
    go(pub, room, sel([item]))  # 올릴 것은 1개, 지우는 1개는 세지 않는다
    assert len(mine(fake_github, folder_of(pub, room))) == 1


def test_republish_over_the_limit_is_422_and_nothing_is_written(pub, fake_github, monkeypatch):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    selection, extra = with_pdf(room, item)
    monkeypatch.setattr("app.publish_run.MAX_FILES", 1)
    head = fake_github.head
    refused(publish(room, selection, **extra), 422, "limit", LIMIT)
    assert fake_github.head == head and len(attempts(pub)) == 1


# ---- 다시 공개: 진행 중으로 되돌린 회차(AC23)


def test_republish_of_a_reopened_session_waits_until_it_ends_again(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    reopen(room)
    refused(room.prof.get(room.url()), 409, "not_ended", NOT_ENDED_AGAIN)
    stale = {"selection": sel([item]), "snapshot": "x", "confirmed": True, "pdf_notes_confirmed": False}
    res = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=stale, headers=ORIGIN
    )
    refused(res, 409, "not_ended", NOT_ENDED_AGAIN)
    assert len(attempts(pub)) == 1
    assert card_state(room)["state"] == "published"  # 표시는 그대로
    room.end()
    go(pub, room, sel([item]))
    assert [a["kind"] for a in attempts(pub)] == ["publish", "republish"]


# ---- 내리기(AC22, AC23)


def test_unpublish_deletes_only_the_files_this_tool_uploaded(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    folder = folder_of(pub, room)
    uploaded = {f["path"] for f in json.loads(results(pub)[0]["files"])}
    fake_github.advance_head(
        {
            f"{folder}/직접-올린.txt": b"mine",
            "published/README.md": "안내".encode(),
            "published/다른회차/a.md": b"other",
            "docs/x.md": b"x",
        }
    )
    others = {p: v for p, v in fake_github.head_files().items() if p not in uploaded}
    head = fake_github.head

    res = unpublish(room)
    assert res.status_code == 202, res.text
    got = settle(pub, room, res.json()["attempt_id"])

    after = fake_github.head_files()
    assert not (uploaded & set(after))
    assert after == others  # 나머지는 하나도 달라지지 않았다
    assert fake_github.commits[fake_github.head]["parents"] == [head]
    row, result = attempts(pub)[-1], results(pub)[-1]
    assert row["kind"] == "unpublish" and row["folder"] == folder
    assert result["outcome"] == "succeeded" and result["commit_sha"] == fake_github.head
    assert f"Publish-Attempt: {row['token']}" in fake_github.commits[fake_github.head]["message"]
    assert got["state"] == "succeeded" and got["commit_url"].endswith(f"/commit/{fake_github.head}")
    assert got["folder_url"] is None  # 지운 폴더로 가는 링크는 없다
    state = card_state(room)
    assert state["state"] == "none" and state["commit_url"] is None
    fake_github.assert_clean()


def test_unpublish_never_deletes_the_connection_readme(pub, fake_github):
    room, _ = ready(pub)
    fake_github.advance_head({"published/README.md": "안내".encode()})
    blob = fake_github.trees[fake_github.commits[fake_github.head]["tree"]]["published/README.md"]
    # 어떤 이유로 올린 목록에 안내 파일이 들어 있어도 지우지 않는다
    with pub.db() as db:
        att = db.execute(
            "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
            "VALUES (?, ?, 'publish', ?, 'published/1', '{}', 'tok-readme-0000000000', ?)",
            (room.cid, room.sid, room.link_id, "2026-03-01T09:00:00+00:00"),
        ).lastrowid
        db.execute(
            "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, files, created_at) "
            "VALUES (?, ?, 'succeeded', ?, ?, ?)",
            (room.cid, att, "a" * 40, json.dumps([{"path": "published/README.md", "sha": blob}]),
             "2026-03-01T09:00:00+00:00"),
        )
        db.commit()
    assert card_state(room)["state"] == "published"
    settle(pub, room, unpublish(room).json()["attempt_id"])
    assert "published/README.md" in fake_github.head_files()


def test_unpublish_needs_confirmation_and_makes_no_attempt_without_it(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    head = fake_github.head
    for value in (False, "true", 1, None):
        res = unpublish(room, confirmed=value)
        assert res.status_code in (409, 422), res.text
    refused(unpublish(room, confirmed=False), 422, "not_confirmed")
    assert fake_github.head == head and len(attempts(pub)) == 1


def test_unpublish_of_an_unpublished_session_is_refused(pub, fake_github):
    room, item = ready(pub)
    refused(unpublish(room), 409, "not_published")
    go(pub, room, sel([item]))
    settle(pub, room, unpublish(room).json()["attempt_id"])
    refused(unpublish(room), 409, "not_published")  # 이미 내렸다
    assert [a["kind"] for a in attempts(pub)] == ["publish", "unpublish"]


def test_unpublish_works_on_a_reopened_session_and_republish_then_waits(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    reopen(room)
    assert card_state(room)["state"] == "published"
    res = unpublish(room)
    assert res.status_code == 202, res.text
    settle(pub, room, res.json()["attempt_id"])
    assert card_state(room)["state"] == "none"
    assert not mine(fake_github, folder_of(pub, room))


def test_unpublish_after_a_republish_removes_what_the_republish_uploaded(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    go(pub, room, sel([item]))  # PDF는 이미 없다
    folder = folder_of(pub, room)
    settle(pub, room, unpublish(room).json()["attempt_id"])
    assert not mine(fake_github, folder)


def test_unpublish_with_files_already_gone_still_succeeds_without_a_new_commit(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    for f in json.loads(results(pub)[0]["files"]):
        fake_github.advance_head({f["path"]: None})
    head = fake_github.head
    got = settle(pub, room, unpublish(room).json()["attempt_id"])
    assert got["state"] == "succeeded" and fake_github.head == head
    assert card_state(room)["state"] == "none"


def test_a_professors_edit_of_an_uploaded_file_survives_unpublish(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    path = json.loads(results(pub)[0]["files"])[0]["path"]
    fake_github.advance_head({path: b"professor's own edit"})
    settle(pub, room, unpublish(room).json()["attempt_id"])
    assert fake_github.head_files()[path] == b"professor's own edit"


def test_publishing_again_after_unpublish_is_a_first_publish_in_the_same_folder(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    settle(pub, room, unpublish(room).json()["attempt_id"])
    folder = folder_of(pub, room)
    go(pub, room, sel([item]))
    assert [a["kind"] for a in attempts(pub)] == ["publish", "unpublish", "publish"]
    assert attempts(pub)[2]["folder"] == folder and mine(fake_github, folder)


def test_a_rejected_tree_makes_unpublish_fail_and_stay_published(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    before = fake_github.head_files()
    fake_github.inject("POST", "/git/trees", 422, {"message": "GitRPC::BadObjectState"})
    got = settle(pub, room, unpublish(room).json()["attempt_id"])
    assert got["state"] == "failed" and fake_github.head_files() == before
    assert card_state(room)["state"] == "published"
    assert results(pub)[-1]["outcome"] == "failed"
    again = settle(pub, room, unpublish(room).json()["attempt_id"])  # 다시 누르면 된다
    assert again["state"] == "succeeded" and card_state(room)["state"] == "none"


def test_a_lost_unpublish_response_is_settled_by_recovery(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    fake_github.lose_response("PATCH", "/git/refs")
    made = unpublish(room).json()["attempt_id"]
    assert pub.app.state.publish_runner.wait(20)
    assert attempt(room, made).json()["state"] == "checking"
    refused(unpublish(room), 409, "publishing", PUBLISHING)
    pub.app.state.publish_runner.recover_once()
    assert attempt(room, made).json()["state"] == "succeeded"
    assert card_state(room)["state"] == "none"
    assert not mine(fake_github, folder_of(pub, room))


# ---- 동시 요청과 낡은 화면(AC17)


def test_pressing_unpublish_twice_unpublishes_once(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    first = unpublish(room)
    assert first.status_code == 202 and reached.wait(20)
    refused(unpublish(room), 409, "publishing", PUBLISHING)
    release.set()
    settle(pub, room, first.json()["attempt_id"])
    assert [a["kind"] for a in attempts(pub)] == ["publish", "unpublish"]
    assert len(fake_github.calls("PATCH", "/git/refs")) == 2


def test_republish_is_refused_while_unpublishing_and_vice_versa(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    first = unpublish(room)
    assert reached.wait(20)
    refused(publish(room, sel([item])), 409, "publishing", PUBLISHING)
    release.set()
    settle(pub, room, first.json()["attempt_id"])
    # 다시 공개하는 동안에는 내릴 수 없다
    reached.clear()
    release.clear()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    second = publish(room, sel([item]))
    assert reached.wait(20)
    refused(unpublish(room), 409, "publishing", PUBLISHING)
    release.set()
    settle(pub, room, second.json()["attempt_id"])


def test_a_republish_press_from_before_an_unpublish_is_stale(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    old = snapshot(room)
    settle(pub, room, unpublish(room).json()["attempt_id"])
    refused(publish(room, sel([item]), snapshot=old), 409, "stale", STALE)
    assert [a["kind"] for a in attempts(pub)] == ["publish", "unpublish"]


def test_a_republish_press_from_before_a_finished_republish_is_stale(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    old = snapshot(room)
    go(pub, room, sel([item]), snapshot=old)
    refused(publish(room, sel([item]), snapshot=old), 409, "stale", STALE)
    assert len(attempts(pub)) == 2 and len(fake_github.calls("PATCH", "/git/refs")) == 2


def test_two_screens_unpublishing_at_once_make_one_attempt(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    out: list = []
    barrier = threading.Barrier(2)

    def press():
        barrier.wait()
        out.append(unpublish(room).status_code)

    threads = [threading.Thread(target=press) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert pub.app.state.publish_runner.wait(20)
    assert min(out) == 202 and all(c in (202, 409) for c in out)
    assert [a["kind"] for a in attempts(pub)].count("unpublish") == 1


# ---- 권한, 보관, 연결


def test_only_the_owner_can_unpublish_or_read_the_info(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    student = entered_student(pub, room.prof, room.cid, "s1@u.ac.kr")
    for client in (pub.client("lee"), student, pub.client()):
        assert unpublish(room, client).status_code in (401, 403)
        assert info(room, client).status_code in (401, 403)
    assert [a["kind"] for a in attempts(pub)] == ["publish"]
    assert card_state(room)["state"] == "published"


def test_archived_classroom_refuses_unpublish_but_still_reads_the_info(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    assert room.prof.post(f"/api/classrooms/{room.cid}/archive", headers=ORIGIN).status_code == 200
    res = unpublish(room)
    assert res.status_code == 409 and "보관" in res.json()["detail"]
    assert len(attempts(pub)) == 1
    got = info(room)
    assert got.status_code == 200 and "보관" in got.json()["blocked"]


def test_after_the_connection_changes_there_is_nothing_to_unpublish(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    assert room.prof.delete(f"/api/classrooms/{room.cid}/publish/link", headers=ORIGIN).status_code == 204
    refused(unpublish(room), 409, "not_published")
    assert rows(pub, "SELECT COUNT(*) AS n FROM publish_attempts WHERE kind = 'unpublish'")[0]["n"] == 0


# ---- 확인 문구에 필요한 값


def test_info_gives_the_values_for_the_confirmation(pub, fake_github):
    room, item = ready(pub)
    selection, extra = with_pdf(room, item)
    go(pub, room, selection, **extra)
    folder = folder_of(pub, room)
    got = info(room)
    assert got.status_code == 200, got.text
    data = got.json()
    assert data["repo"] == "owner/repo" and data["folder"] == folder
    assert data["file_count"] == len(json.loads(results(pub)[0]["files"])) == 2
    assert data["last_published_at"] and data["blocked"] is None
    assert data["folder_url"].endswith(f"/owner/repo/tree/{fake_github.head}/{folder}")
    reopen(room)
    assert info(room).json()["blocked"] is None  # 진행 중으로 되돌려도 내릴 수 있다


def test_info_of_an_unpublished_session_is_409(pub, fake_github):
    room, item = ready(pub)
    refused(info(room), 409, "not_published")


def test_preview_tells_a_republish_screen_what_was_published(pub, fake_github):
    room, item = ready(pub)
    go(pub, room, sel([item]))
    data = room.ok()
    assert data["republish"] is True and data["last_published_at"]
    assert data["items"]["candidates"][0]["checked"] is True
