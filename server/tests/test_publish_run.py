"""006 T015 공개하기: 시도 만들기와 올리기(AC14~AC18). GitHub는 가짜 서버다."""

import io
import json
import threading
import zipfile
from dataclasses import replace

import pytest
from attendance_world import entered_student
from conftest import BASE, ORIGIN, FakeProvider, World
from fastapi.testclient import TestClient
from test_publish_preview import NOTE, Room, deck_zip, ended

from app.main import create_app
from app.publish_build import File
from app.publish_connect import APP_KEY
from app.publish_run import MAX_BYTES, MAX_FILES, check_limits

LIMIT = "한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요."
STALE = "내용이 바뀌었습니다. 목록을 다시 확인해 주세요."
EMPTY = "공개할 항목을 하나 이상 고르세요."
PDF_NOTES = "PDF에 발표자 노트가 없는지 확인해 주세요."
PUBLISHING = "다른 화면에서 공개하는 중입니다."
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
    sleeps: list[float] = []
    app = create_app(
        settings,
        clock=world.clock,
        auth_provider=FakeProvider(),
        start_mail_worker=False,
        github_api_url=fake_github.url,
        github_web_url=fake_github.url,
        publish_sleep=sleeps.append,
    )
    with TestClient(app, base_url=BASE):
        out = World(app=app, clock=world.clock, settings=settings)
        out.sleeps = sleeps
        yield out


def sel(items=(), pdf=None, deck=None, quizzes=()):
    return {"items": list(items), "pdf": pdf, "deck": deck, "quizzes": list(quizzes)}


def ready(pub, text="오늘 과제", **kw):
    """보낸 항목 하나가 있는 종료된 회차."""
    room = Room(pub, **kw)
    room.start()
    item = room.send(text)
    room.end()
    return room, item


def snapshot(room) -> str:
    return room.ok()["snapshot"]


def body(room, selection, **over):
    base = {
        "selection": selection,
        "snapshot": snapshot(room),
        "confirmed": True,
        "pdf_notes_confirmed": False,
    }
    return {**base, **over}


def publish(room, selection, client=None, **over):
    payload = body(room, selection, **over) if "raw" not in over else over["raw"]
    return (client or room.prof).post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
    )


def attempt(room, attempt_id, client=None):
    return (client or room.prof).get(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish/attempts/{attempt_id}"
    )


def settle(pub, room, attempt_id, timeout=20):
    assert pub.app.state.publish_runner.wait(timeout), "올리는 일이 끝나지 않았다"
    return attempt(room, attempt_id).json()


def rows(pub, sql, *args):
    db = pub.db()
    try:
        return [dict(r) for r in db.execute(sql, args).fetchall()]
    finally:
        db.close()


def attempts(pub):
    return rows(pub, "SELECT * FROM publish_attempts ORDER BY id")


def results(pub):
    return rows(pub, "SELECT * FROM publish_results ORDER BY id")


def card_state(room):
    cards = room.prof.get(f"/api/classrooms/{room.cid}/publish").json()["sessions"]
    return {c["session_id"]: c for c in cards}[room.sid]


def refused(res, status, code, message=None):
    assert res.status_code == status, res.text
    detail = res.json()["detail"]
    assert detail["code"] == code
    if message is not None:
        assert detail["message"] == message


def no_github_writes(fake_github):
    assert fake_github.calls("POST", "/git/") == [] and fake_github.calls("PATCH", ".*") == []


# ---- 거절: 확인, 선택, 목록이 바뀜


def test_without_confirmation_it_is_refused_and_nothing_is_written(pub, fake_github):
    room, item = ready(pub)
    res = publish(room, sel([item]), confirmed=False)
    refused(res, 422, "not_confirmed")
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_confirmed_must_be_the_boolean_true(pub):
    room, item = ready(pub)
    for value in ("true", 1, None):
        res = publish(room, sel([item]), confirmed=value)
        assert res.status_code in (409, 422) and attempts(pub) == []


def test_nothing_chosen_is_422_with_the_ac14_message(pub, fake_github):
    room, _ = ready(pub)
    refused(publish(room, sel()), 422, "empty", EMPTY)
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_changed_list_is_409_stale(pub, fake_github):
    room, item = ready(pub)
    old = snapshot(room)
    room.post("resume")
    room.end()  # 회차 version이 바뀐다
    refused(publish(room, sel([item]), snapshot=old), 409, "stale", STALE)
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_open_and_unopened_quizzes_are_refused_even_with_a_fresh_snapshot(pub, fake_github):
    room, item = ready(pub)
    open_quiz = room.quiz("open", prompt="열린 퀴즈 비밀")
    ready_quiz = room.quiz("ready", prompt="열지 않은 퀴즈")
    for quiz in (open_quiz, ready_quiz):
        res = publish(room, sel([item], quizzes=[quiz]))
        assert res.status_code in (409, 422), res.text
        assert res.json()["detail"]["code"] in ("not_candidate", "stale")
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_items_of_another_session_or_retracted_are_refused(pub):
    room, item = ready(pub)
    room.post("resume")
    gone = room.send("거둘 것")
    room.retract(gone)
    room.end()
    other = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions", json={"title": "2회차"}, headers=ORIGIN
    ).json()["id"]
    room.sid, first = other, room.sid
    room.start()
    foreign = room.send("남의 회차")
    room.end()
    room.sid = first
    for bad in (gone, foreign, 99999):
        res = publish(room, sel([item, bad]))
        assert res.status_code in (409, 422), res.text
    assert attempts(pub) == []


def test_selection_numbers_must_be_integers(pub):
    room, item = ready(pub)
    for raw in (sel([str(item)]), sel([True]), {"items": item}):
        res = publish(room, None, raw={"selection": raw, "snapshot": snapshot(room), "confirmed": True})
        assert res.status_code == 422 and attempts(pub) == []


def test_pdf_needs_the_notes_confirmation_and_must_be_current(pub, fake_github):
    room, item = ready(pub)
    pdf = room.pdf()
    refused(publish(room, sel(pdf=pdf)), 422, "pdf_notes", PDF_NOTES)
    refused(publish(room, sel([item], pdf=pdf + 999), pdf_notes_confirmed=True), 409, "stale", STALE)
    assert attempts(pub) == []
    old = room.pdf()  # 바꾸면 이전 번호는 쓸 수 없다
    assert old != pdf
    refused(publish(room, sel(pdf=pdf), pdf_notes_confirmed=True), 409, "stale", STALE)
    no_github_writes(fake_github)


def test_a_deck_that_leaks_notes_is_refused(pub, fake_github):
    room, item = ready(pub)
    leaking = deck_zip(**{"assets/leak.js": f'const s="{NOTE}";'.encode()})
    deck = room.deck(leaking)
    res = publish(room, sel([item], deck=deck))
    refused(res, 422, "deck_blocked")
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_a_deck_that_is_not_the_live_one_is_refused(pub):
    room, item = ready(pub)
    refused(publish(room, sel([item], deck=424242)), 409, "stale", STALE)


# ---- 한도(AC15)


def fake_files(count, size=1):
    return [File(f"published/c1/s1/f{i}", b"x" * size) for i in range(count)]


def test_file_count_limit_is_300(pub):
    for count, ok in ((299, True), (300, True), (301, False)):
        assert check_limits(fake_files(count)) is ok


def test_total_size_limit_is_exactly_60_mib(pub):
    limit = 60 * 1024 * 1024
    assert MAX_BYTES == limit and MAX_FILES == 300
    half = limit // 2
    assert check_limits([File("published/a", b"x" * half), File("published/b", b"x" * half)]) is True
    assert (
        check_limits([File("published/a", b"x" * half), File("published/b", b"x" * (half + 1))])
        is False
    )


def many_files_deck(count):
    entries = {"index.html": b'<script src="/__deck__/a.js"></script>'}
    entries.update({f"assets/f{i}.bin": b"\x00" * 4 for i in range(count - 1)})
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        zf.writestr("classroom-deck.json", json.dumps({"format": 1, "slide_count": 1, "slides": [{"no": 1, "note": ""}]}))
        for name, data in entries.items():
            zf.writestr(name, data)
    return out.getvalue()


def test_a_deck_with_too_many_files_is_422_and_nothing_is_written(pub, fake_github):
    room, item = ready(pub)
    deck = room.deck(many_files_deck(300))  # 문서 1 + 묶음 300 = 301개
    res = publish(room, sel([item], deck=deck))
    refused(res, 422, "limit", LIMIT)
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_299_files_still_go_up(pub, fake_github):
    room, item = ready(pub)
    deck = room.deck(many_files_deck(299))  # 문서 1 + 묶음 299 = 300개
    res = publish(room, sel([item], deck=deck))
    assert res.status_code == 202, res.text
    assert settle(pub, room, res.json()["attempt_id"])["state"] == "succeeded"


# ---- 올리기 흐름


def committed_paths(fake_github):
    files = fake_github.head_files()
    return {p for p in files if p != "README.md"}


def test_publish_goes_up_in_one_commit_under_published_only(pub, fake_github):
    room, item = ready(pub, "오늘 과제 링크")
    head_before = fake_github.head
    res = publish(room, sel([item]))
    assert res.status_code == 202, res.text
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "succeeded"
    paths = committed_paths(fake_github)
    assert paths and all(p.startswith("published/") for p in paths)
    assert fake_github.commits[fake_github.head]["parents"] == [head_before]  # 커밋 하나
    readme = next(p for p in paths if p.endswith("/README.md"))
    assert "오늘 과제 링크" in fake_github.head_files()[readme].decode()
    row, result = attempts(pub)[0], results(pub)[0]
    assert row["kind"] == "publish" and row["link_id"] == room.link_id
    assert json.loads(row["selection"]) == sel([item])
    assert f"Publish-Attempt: {row['token']}" in fake_github.commits[fake_github.head]["message"]
    assert result["attempt_id"] == row["id"] and result["outcome"] == "succeeded"
    assert result["commit_sha"] == fake_github.head
    assert {f["path"] for f in json.loads(result["files"])} == paths
    assert got["commit_url"].endswith(f"/owner/repo/commit/{fake_github.head}")
    state = card_state(room)
    assert state["state"] == "published" and state["commit_url"] == got["commit_url"]
    fake_github.assert_clean()


def test_the_attempt_row_exists_and_status_is_running_before_the_upload_ends(pub, fake_github):
    room, item = ready(pub)
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    res = publish(room, sel([item]))
    assert res.status_code == 202
    attempt_id = res.json()["attempt_id"]
    assert reached.wait(20)
    assert [a["id"] for a in attempts(pub)] == [attempt_id] and results(pub) == []
    assert attempt(room, attempt_id).json()["state"] == "running"
    assert card_state(room)["state"] == "publishing"
    release.set()
    assert settle(pub, room, attempt_id)["state"] == "succeeded"


def test_pressing_twice_uploads_once(pub, fake_github):
    room, item = ready(pub)
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    first = publish(room, sel([item]))
    assert first.status_code == 202 and reached.wait(20)
    second = publish(room, sel([item]))
    refused(second, 409, "publishing", PUBLISHING)
    release.set()
    settle(pub, room, first.json()["attempt_id"])
    assert len(attempts(pub)) == 1 and len(fake_github.calls("PATCH", "/git/refs")) == 1


def test_a_press_from_before_a_finished_publish_is_stale_not_a_second_upload(pub, fake_github):
    """AC17: 첫 공개가 끝난 뒤에 늦게 닿은 같은 화면의 요청은 다시 공개가 아니라 낡은 화면으로 거절된다."""
    room, item = ready(pub)
    old = snapshot(room)
    first = publish(room, sel([item]), snapshot=old)
    assert first.status_code == 202
    assert settle(pub, room, first.json()["attempt_id"])["state"] == "succeeded"
    refused(publish(room, sel([item]), snapshot=old), 409, "stale", STALE)
    assert len(attempts(pub)) == 1 and len(fake_github.calls("PATCH", "/git/refs")) == 1
    again = publish(room, sel([item]))  # 새로 읽은 화면에서는 다시 공개할 수 있다
    assert again.status_code == 202, again.text


def test_simultaneous_requests_make_one_attempt(pub, fake_github):
    room, item = ready(pub)
    payload = body(room, sel([item]))
    codes, barrier = [], threading.Barrier(4)

    def press():
        client = room.pub.client("kim")
        barrier.wait(10)
        res = client.post(
            f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
        )
        codes.append((res.status_code, res.json().get("detail", {}).get("code") if res.status_code != 202 else None))

    threads = [threading.Thread(target=press) for _ in range(4)]
    [t.start() for t in threads]
    [t.join(30) for t in threads]
    print("DBG", codes, [(a["id"], a["kind"], a["created_at"]) for a in attempts(pub)])
    assert sorted(c for c, _ in codes) == [202, 409, 409, 409]
    # 첫 올리기가 끝난 뒤에 닿은 요청은 "publishing"이 아니라 낡은 화면("stale")으로 거절된다. 어느 쪽이든 한 번만 올라간다.
    assert {k for c, k in codes if c == 409} <= {"publishing", "stale"}
    assert pub.app.state.publish_runner.wait(20)
    assert len(attempts(pub)) == 1 and len(fake_github.calls("PATCH", "/git/refs")) == 1


def test_pdf_deck_and_quiz_files_are_all_in_the_folder(pub, fake_github):
    room, item = ready(pub)
    pdf, deck, quiz = room.pdf(), room.deck(), room.quiz(prompt="퀴즈 문제")
    res = publish(room, sel([item], pdf=pdf, deck=deck, quizzes=[quiz]), pdf_notes_confirmed=True)
    assert res.status_code == 202, res.text
    assert settle(pub, room, res.json()["attempt_id"])["state"] == "succeeded"
    paths = committed_paths(fake_github)
    folder = attempts(pub)[0]["folder"]
    assert {f"{folder}/README.md", f"{folder}/slides.pdf", f"{folder}/deck/index.html"} <= paths
    assert not any(p.endswith("classroom-deck.json") for p in paths)
    assert all(p.startswith(folder + "/") for p in paths)
    assert b"\xed" not in fake_github.head_files()[f"{folder}/slides.pdf"][:5]
    assert "퀴즈 문제" in fake_github.head_files()[f"{folder}/README.md"].decode()


@pytest.mark.parametrize(
    ("pages", "expected"),
    [
        ({"html_url": "https://owner.github.io/repo/"}, "/repo/"),
        (None, "/repo/"),
        ({"html_url": "https://slides.example.com/"}, "/"),
    ],
)
def test_pages_state_and_site_address_decide_the_deck_path(pub, fake_github, pages, expected):
    fake_github.pages = pages
    room, item = ready(pub)
    deck = room.deck()
    res = publish(room, sel([item], deck=deck))
    assert settle(pub, room, res.json()["attempt_id"])["state"] == "succeeded"
    folder = attempts(pub)[0]["folder"]
    index = fake_github.head_files()[f"{folder}/deck/assets/a.js"].decode()
    assert f'const base="{expected}{folder}/deck/";' in index
    dump = json.dumps(rows(pub, "SELECT * FROM publish_attempts") + rows(pub, "SELECT * FROM publish_results"))
    assert "github.io" not in dump and "example.com" not in dump  # 주소는 저장하지 않는다


def test_unknown_pages_still_publishes_with_the_default_rule(pub, fake_github):
    fake_github.inject("GET", "/pages", 500, {"message": "boom"}, times=5)
    room, item = ready(pub)
    deck = room.deck()
    res = publish(room, sel([item], deck=deck))
    assert settle(pub, room, res.json()["attempt_id"])["state"] == "succeeded"
    folder = attempts(pub)[0]["folder"]
    assert f'"/repo/{folder}/deck/"' in fake_github.head_files()[f"{folder}/deck/assets/a.js"].decode()


# ---- 실패(AC16, 오류 표)


def test_a_failed_upload_leaves_nothing_and_the_choice_stays(pub, fake_github):
    room, item = ready(pub)
    head = fake_github.head
    fake_github.inject("POST", "/git/blobs", 404, {"message": "Not Found"}, times=1)
    res = publish(room, sel([item]))
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "failed" and got["error_code"] == "no_access" and got["message"] == FAILED
    assert fake_github.head == head and fake_github.calls("PATCH", "/git/refs") == []
    assert [r["outcome"] for r in results(pub)] == ["failed"] and results(pub)[0]["error_kind"] == "no_access"
    assert card_state(room)["state"] == "none"
    again = publish(room, sel([item]))  # 같은 내용으로 다시 올릴 수 있다
    assert again.status_code == 202
    assert settle(pub, room, again.json()["attempt_id"])["state"] == "succeeded"
    assert len(attempts(pub)) == 2
    assert room.ok()["items"]["candidates"][0]["id"] == item


def test_rate_limit_has_its_own_message_and_waits_with_the_injected_clock(pub, fake_github):
    room, item = ready(pub)
    head = fake_github.head
    fake_github.rate_limit("POST", "/git/blobs", times=50, secondary=True)
    res = publish(room, sel([item]))
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "failed" and got["error_code"] == "rate_limit" and got["message"] == RATE
    assert fake_github.head == head
    assert pub.sleeps and all(s <= 120 for s in pub.sleeps)


def test_a_lost_ref_update_response_stays_pending_for_recovery(pub, fake_github):
    room, item = ready(pub)
    fake_github.lose_response("PATCH", "/git/refs")
    res = publish(room, sel([item]))
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "checking"  # 실패로 쓰지 않는다(올라갔을 수 있다). 복구(T016)가 정한다
    assert results(pub) == [] and card_state(room)["state"] == "checking"
    refused(publish(room, sel([item])), 409, "publishing", PUBLISHING)


def test_unreachable_repository_is_refused_before_an_attempt_is_made(pub, fake_github):
    room, item = ready(pub)
    payload = body(room, sel([item]))
    fake_github.repo_id = 1  # 연결해 둔 저장소가 설치에서 사라졌다
    res = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
    )
    refused(res, 409, "unreachable")
    assert attempts(pub) == []


def test_unreadable_app_key_is_refused_with_the_server_setting_message(pub):
    room, item = ready(pub)
    payload = body(room, sel([item]))
    pub.app.state.publish_github._private_key = "-----BEGIN RSA PRIVATE KEY-----MIIEow-----END RSA PRIVATE KEY-----"
    res = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
    )
    refused(res, 502, "github", APP_KEY)
    assert attempts(pub) == []


def test_app_key_lost_during_an_upload_is_shown_as_a_server_setting_problem(pub):
    room, item = ready(pub)
    res = publish(room, sel([item]))
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "succeeded"
    room2, item2 = ready(pub)
    pub.app.state.publish_runner._github._private_key = "-----BEGIN RSA PRIVATE KEY-----MIIEow-----END RSA PRIVATE KEY-----"
    res2 = publish(room2, sel([item2]))
    failed = settle(pub, room2, res2.json()["attempt_id"])
    assert failed["state"] == "failed" and failed["error_code"] == "app_key" and failed["message"] == APP_KEY


# ---- 연결과 회차 상태


def test_not_ended_and_not_connected_are_refused(pub):
    room = Room(pub)
    refused(publish(room, None, raw={"selection": sel([1]), "snapshot": "x", "confirmed": True}), 409, "not_ended")
    room.start()
    room.end()
    room2 = ended(pub, connect=False)
    refused(
        publish(room2, None, raw={"selection": sel([1]), "snapshot": "x", "confirmed": True}),
        409,
        "not_connected",
    )


def test_disconnecting_while_publishing_lets_the_attempt_finish_on_the_old_link(pub, fake_github):
    room, item = ready(pub)
    reached, release = threading.Event(), threading.Event()
    fake_github.before_ref_update = [lambda: (reached.set(), release.wait(20))]
    res = publish(room, sel([item]))
    assert reached.wait(20)
    gone = room.prof.delete(f"/api/classrooms/{room.cid}/publish/link", headers=ORIGIN)
    assert gone.status_code == 204
    release.set()
    got = settle(pub, room, res.json()["attempt_id"])
    assert got["state"] == "succeeded"
    assert attempts(pub)[0]["link_id"] == room.link_id
    assert card_state(room)["state"] == "none"  # 연결이 끊겼으니 공개 안 함(AC3)


def test_republish_of_a_published_session_is_a_republish_attempt(pub, fake_github):
    room, item = ready(pub)
    first = publish(room, sel([item]))
    settle(pub, room, first.json()["attempt_id"])
    folder = attempts(pub)[0]["folder"]
    second = publish(room, sel([item]))
    assert second.status_code == 202, second.text
    assert settle(pub, room, second.json()["attempt_id"])["state"] == "succeeded"
    rows_ = attempts(pub)
    assert [a["kind"] for a in rows_] == ["publish", "republish"] and rows_[1]["folder"] == folder


# ---- 권한(C8)


def test_only_the_owner_can_publish_and_read_an_attempt(pub, fake_github):
    room, item = ready(pub)
    student = entered_student(pub, room.prof, room.cid, "s1@u.ac.kr")
    payload = body(room, sel([item]))
    for client in (pub.client("lee"), student, pub.client()):
        res = client.post(
            f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
        )
        assert res.status_code in (401, 403), res.text
        if res.status_code == 403:
            assert res.json()["detail"] == NO_PERMISSION
    assert attempts(pub) == []
    made = publish(room, sel([item])).json()["attempt_id"]
    settle(pub, room, made)
    for client in (pub.client("lee"), student, pub.client()):
        assert attempt(room, made, client).status_code in (401, 403)


def test_archived_classroom_refuses_publishing_but_still_reads(pub, fake_github):
    room, item = ready(pub)
    made = publish(room, sel([item])).json()["attempt_id"]
    settle(pub, room, made)
    payload = body(room, sel([item]))
    assert room.prof.post(f"/api/classrooms/{room.cid}/archive", headers=ORIGIN).status_code == 200
    res = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish", json=payload, headers=ORIGIN
    )
    assert res.status_code == 409 and "보관" in res.json()["detail"]
    assert len(attempts(pub)) == 1
    assert attempt(room, made).json()["state"] == "succeeded"


def test_unknown_attempts_and_other_sessions_attempts_are_404(pub, fake_github):
    room, item = ready(pub)
    made = publish(room, sel([item])).json()["attempt_id"]
    settle(pub, room, made)
    assert attempt(room, 99999).status_code == 404
    other = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions", json={"title": "2회차"}, headers=ORIGIN
    ).json()["id"]
    res = room.prof.get(f"/api/classrooms/{room.cid}/sessions/{other}/publish/attempts/{made}")
    assert res.status_code == 404


def test_not_configured_server_says_so(world):
    room, _ = ready(world)
    res = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish",
        json={"selection": sel([1]), "snapshot": "x", "confirmed": True},
        headers=ORIGIN,
    )
    assert res.status_code == 503
