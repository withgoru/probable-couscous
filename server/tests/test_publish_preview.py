"""006 T014 공개 준비 미리보기와 snapshot(AC8~AC10, AC12, AC13, AC15, AC18, AC21). GitHub는 가짜 서버다."""

import io
import json
import zipfile
from dataclasses import replace
from datetime import datetime

import pytest
from attendance_world import entered_student
from conftest import BASE, ORIGIN, FakeProvider, World
from course_pdf_world import attach_pdf, real_pdf
from fastapi.testclient import TestClient

from app.main import create_app
from app.publish_build import PublishInputs, SentItem, build_files
from app.publish_deck import BLOCKED
from app.publish_paths import session_folder

NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
NOT_CONNECTED = "공개하려면 먼저 저장소를 연결하세요."
NOT_ENDED = "수업이 끝난 뒤 공개할 수 있습니다."
NOT_ENDED_AGAIN = "수업이 끝난 뒤 다시 공개할 수 있습니다."
PUBLISHING = "다른 화면에서 공개하는 중입니다."
ARCHIVED = "보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다."
PAGES_OFF = "저장소에서 GitHub Pages를 켜야 묶음이 열립니다."
NOW = "2026-03-01T09:00:00+00:00"
LATER = "2026-03-02T09:00:00+00:00"
NOTE = "여기서 학생들에게 지난 시간 과제를 다시 물어본다 반드시"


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


def deck_zip(**extra) -> bytes:
    entries = {
        "index.html": b'<script src="/__deck__/assets/a.js"></script>',
        "assets/a.js": b'const base="/__deck__/";',
        "assets/x.png": b"\x89PNG\x00\x01",
        "classroom-deck.json": json.dumps(
            {"format": 1, "slide_count": 1, "slides": [{"no": 1, "note": NOTE}]}
        ).encode(),
        **extra,
    }
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    return out.getvalue()


class Room:
    """종료된 회차 하나와 저장소 연결이 있는 강좌. 필요한 것만 더한다."""

    def __init__(self, pub, *, connect=True):
        self.pub = pub
        self.prof = pub.client("kim")
        self.cid = self.prof.post("/api/classrooms", json={"name": "웹"}, headers=ORIGIN).json()[
            "id"
        ]
        self.sid = self.prof.post(
            f"/api/classrooms/{self.cid}/sessions", json={"title": "1회차"}, headers=ORIGIN
        ).json()["id"]
        self.link_id = self.connect() if connect else None

    def connect(self, repo_id=4242, installation=777, name="owner/repo") -> int:
        with self.pub.db() as db:
            return db.execute(
                "INSERT INTO publish_links(classroom_id, kind, installation_id, repo_id, repo_name, created_at) "
                "VALUES (?, 'connect', ?, ?, ?, ?)",
                (self.cid, installation, repo_id, name, NOW),
            ).lastrowid

    def post(self, path, **kw):
        res = self.prof.post(
            f"/api/classrooms/{self.cid}/sessions/{self.sid}/{path}", headers=ORIGIN, **kw
        )
        assert res.status_code < 300, res.text
        return res

    def deck(self, data=None):
        res = self.prof.put(
            f"/api/classrooms/{self.cid}/sessions/{self.sid}/deck",
            params={"filename": "d.zip"},
            content=data or deck_zip(),
            headers={"Content-Type": "application/zip", **ORIGIN},
        )
        assert res.status_code == 200, res.text
        return res.json()["deck"]["id"]

    def pdf(self, data=None):
        """공개용 PDF를 연결한다. 후보 번호는 연결 번호다."""
        res = attach_pdf(self.prof, self.cid, self.sid, data or real_pdf(), "s.pdf")
        assert res.status_code == 200, res.text
        return res.json()["pdf"]["link_id"]

    def slice_size(self, link_id) -> int:
        return self.prof.app.state.pdf_store.slice_path(self.cid, link_id).stat().st_size

    def start(self):
        self.post("start")

    def end(self):
        self.post("end")

    def send(self, body=None, url=None, key=None) -> int:
        self.keys = getattr(self, "keys", 0) + 1
        key = key or f"k{self.keys}"
        res = self.post("items", json={"body": body, "url": url, "client_key": key})
        return res.json()["item"]["id"] if "item" in res.json() else res.json()["id"]

    def retract(self, item_id):
        self.post(f"items/{item_id}/retract")

    def quiz(self, state="closed", kind="choice", prompt="문제", labels=("가", "나", "다")) -> int:
        with self.pub.db() as db:
            q = db.execute(
                "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, ?, ?, ?)",
                (self.cid, self.sid, kind, prompt, NOW),
            ).lastrowid
            if kind == "choice":
                for pos, label in enumerate(labels):
                    db.execute(
                        "INSERT INTO quiz_choices(classroom_id, quiz_id, position, label, is_correct) VALUES (?, ?, ?, ?, ?)",
                        (self.cid, q, pos, label, int(pos == 1)),
                    )
            if state in ("open", "closed"):
                db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (NOW, q))
            if state == "closed":
                db.execute(
                    "UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?",
                    (NOW, q),
                )
            db.commit()
        return q

    def url(self, session=None):
        return f"/api/classrooms/{self.cid}/sessions/{session or self.sid}/publish/preview"

    def preview(self, client=None):
        return (client or self.prof).get(self.url())

    def ok(self):
        res = self.preview()
        assert res.status_code == 200, res.text
        return res.json()

    def attempt(
        self, selection, *, kind="publish", outcome="succeeded", at=NOW, token=None, link_id=None
    ):
        """공개 시도와 결과를 직접 쓴다(T015가 만들 기록의 모양)."""
        title = "1회차"
        with self.pub.db() as db:
            folder = session_folder(self.cid, self.sid, title)
            token = token or f"token-{kind}-{at}-{outcome}".ljust(16, "x")[:40]
            att = db.execute(
                "INSERT INTO publish_attempts(classroom_id, session_id, kind, link_id, folder, selection, token, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    self.cid,
                    self.sid,
                    kind,
                    link_id or self.link_id,
                    folder,
                    json.dumps(selection),
                    token,
                    at,
                ),
            ).lastrowid
            if outcome is not None:
                ok = outcome == "succeeded"
                db.execute(
                    "INSERT INTO publish_results(classroom_id, attempt_id, outcome, commit_sha, error_kind, created_at) "
                    "VALUES (?, ?, ?, ?, ?, ?)",
                    (
                        self.cid,
                        att,
                        outcome,
                        "a" * 40 if ok else None,
                        None if ok else "unknown",
                        at,
                    ),
                )
            db.commit()
        return att


def ended(pub, **kw) -> Room:
    room = Room(pub, **kw)
    room.start()
    room.end()
    return room


def by_id(section):
    return {c["id"]: c for c in section["candidates"]}


# ---- 거절과 권한


def test_scheduled_and_live_sessions_are_refused_with_the_same_reason(pub):
    room = Room(pub)
    scheduled = room.preview()
    assert scheduled.status_code == 409
    assert scheduled.json()["detail"] == {"code": "not_ended", "message": NOT_ENDED}
    room.start()
    live = room.preview()
    assert live.status_code == 409 and live.json()["detail"]["code"] == "not_ended"


def test_without_a_link_it_is_refused_with_its_own_reason(pub):
    room = ended(pub, connect=False)
    res = room.preview()
    assert res.status_code == 409
    assert res.json()["detail"] == {"code": "not_connected", "message": NOT_CONNECTED}


def test_the_ended_check_comes_before_the_link_check(pub):
    room = Room(pub, connect=False)
    assert room.preview().json()["detail"]["code"] == "not_ended"


def test_unknown_session_is_404_and_another_classrooms_session_is_not_reachable(pub):
    room = ended(pub)
    assert room.prof.get(room.url(99999)).status_code == 404
    other = pub.client("lee")
    cid2 = other.post("/api/classrooms", json={"name": "다른"}, headers=ORIGIN).json()["id"]
    assert (
        other.get(f"/api/classrooms/{cid2}/sessions/{room.sid}/publish/preview").status_code == 404
    )


def test_another_professor_a_student_and_anonymous_are_refused(pub):
    room = ended(pub)
    student = entered_student(pub, room.prof, room.cid, "s1@u.ac.kr")
    for client in (pub.client("lee"), student, pub.client()):
        res = room.preview(client)
        assert res.status_code in (401, 403), res.text
        if res.status_code == 403:
            assert res.json()["detail"] == NO_PERMISSION


def test_not_configured_server_says_so(world):
    room = ended(world)
    res = room.preview()
    assert res.status_code == 503


# ---- 후보(AC9, AC11)


def test_four_kinds_with_default_checks(pub):
    room = Room(pub)
    deck = room.deck()
    pdf = room.pdf()
    room.start()
    sent = room.send("오늘 과제")
    room.end()
    quiz = room.quiz()
    got = room.ok()
    assert got["session"]["id"] == room.sid
    assert by_id(got["items"])[sent]["checked"] is True
    assert by_id(got["pdf"])[pdf]["checked"] is False
    assert by_id(got["deck"])[deck]["checked"] is False
    assert by_id(got["quizzes"])[quiz]["checked"] is False
    assert not any(
        s["empty_message"] for s in (got["items"], got["pdf"], got["deck"], got["quizzes"])
    )


def test_retracted_items_are_not_candidates_and_open_or_unopened_quizzes_are_not_either(pub):
    room = Room(pub)
    room.start()
    kept, gone = room.send("남김"), room.send("거둠")
    room.retract(gone)
    room.end()
    closed = room.quiz("closed", prompt="마감")
    room.quiz("open", prompt="열린 퀴즈 정답은 비밀")
    room.quiz("ready", prompt="열지 않은 퀴즈")
    got = room.ok()
    assert list(by_id(got["items"])) == [kept]
    assert list(by_id(got["quizzes"])) == [closed]
    text = json.dumps(got, ensure_ascii=False)
    assert "열린 퀴즈" not in text and "열지 않은" not in text and "거둠" not in text


def test_sections_without_candidates_say_so(pub):
    got = ended(pub).ok()
    assert got["items"]["empty_message"] == "이 회차에는 보낸 항목이 없습니다."
    assert got["pdf"]["empty_message"] == "이 회차에는 슬라이드 PDF가 없습니다."
    assert got["deck"]["empty_message"] == "이 회차에는 슬라이드 묶음이 없습니다."
    assert got["quizzes"]["empty_message"] == "이 회차에는 퀴즈 결과가 없습니다."
    assert all(got[k]["candidates"] == [] for k in ("items", "pdf", "deck", "quizzes"))


def test_other_sessions_candidates_do_not_leak_in(pub):
    room = Room(pub)
    other = room.prof.post(
        f"/api/classrooms/{room.cid}/sessions", json={"title": "2회차"}, headers=ORIGIN
    ).json()["id"]
    room.start()
    mine = room.send("내 것")
    room.end()
    room.post("resume")
    room.end()
    room.sid, first = other, room.sid
    room.start()
    room.send("남의 것")
    room.end()
    room.sid = first
    assert list(by_id(room.ok()["items"])) == [mine]


# ---- 미리보기(AC10)


def test_previews_show_what_goes_up(pub):
    room = Room(pub)
    deck, pdf = room.deck(), room.pdf()
    room.start()
    item = room.send("읽어 오세요", url="https://example.com/a")
    room.end()
    quiz = room.quiz(labels=("가", "나", "다"), prompt="무엇일까")
    short = room.quiz(kind="short", prompt="한 줄로")
    got = room.ok()
    assert by_id(got["items"])[item]["preview"] == {
        "text": "읽어 오세요",
        "url": "https://example.com/a",
    }
    assert by_id(got["pdf"])[pdf]["preview"] == {
        "name": "s.pdf", "size_bytes": room.slice_size(pdf), "first_page": 1, "last_page": 1,
    }
    assert by_id(got["deck"])[deck]["preview"]["name"] == "d.zip"
    assert by_id(got["deck"])[deck]["preview"]["file_count"] == 3
    shown = by_id(got["quizzes"])[quiz]["preview"]
    assert shown["prompt"] == "무엇일까" and shown["kind"] == "choice"
    assert [c["text"] for c in shown["choices"]] == ["가", "나", "다"]
    assert [c["correct"] for c in shown["choices"]] == [False, True, False]
    assert by_id(got["quizzes"])[short]["preview"] == {
        "kind": "short",
        "prompt": "한 줄로",
        "total": 0,
    }


# ---- 경고(AC13)


def test_roster_names_and_email_shapes_warn_and_start_unchecked(pub):
    room = Room(pub)
    entered_student(pub, room.prof, room.cid, "kim99@u.ac.kr", name="홍길동")
    room.start()
    clean = room.send("안녕하세요")
    named = room.send("홍길동 학생 잘했어요")
    mail = room.send("문의: someone@example.com")
    room.end()
    quiz = room.quiz(prompt="홍길동이 만든 것은")
    got = room.ok()
    items = by_id(got["items"])
    assert items[clean]["warning"] is None and items[clean]["checked"] is True
    for flagged in (named, mail):
        assert items[flagged]["warning"] == "학생 개인 정보로 보이는 내용이 있습니다."
        assert items[flagged]["checked"] is False
    assert by_id(got["quizzes"])[quiz]["warning"] == "학생 개인 정보로 보이는 내용이 있습니다."


def test_the_matched_word_is_not_reported_separately(pub):
    room = Room(pub)
    entered_student(pub, room.prof, room.cid, "kim99@u.ac.kr", name="홍길동")
    room.start()
    room.send("a")
    room.end()
    text = json.dumps(room.ok(), ensure_ascii=False)
    assert "홍길동" not in text and "kim99" not in text


# ---- 노트(AC12)


def test_pdf_needs_a_notes_confirmation_and_a_blocked_deck_is_not_checkable(pub):
    room = Room(pub)
    room.pdf()
    leaky = deck_zip(**{"slides.md": NOTE.encode()})
    room.deck(leaky)
    room.start()
    room.end()
    got = room.ok()
    assert got["pdf"]["candidates"][0]["needs_notes_confirmation"] is True
    blocked = got["deck"]["candidates"][0]
    assert blocked["blocked"] == BLOCKED
    assert blocked["checked"] is False
    assert blocked["file_count"] == 0 and blocked["bytes"] == 0


def test_a_clean_deck_has_no_block(pub):
    room = ended(pub)
    room.deck()
    assert room.ok()["deck"]["candidates"][0]["blocked"] is None


# ---- 크기(AC15)


def test_counts_and_sizes_per_candidate_and_a_document_that_sums_up(pub):
    room = Room(pub)
    deck, pdf = room.deck(), room.pdf()
    room.start()
    item = room.send("읽어 오세요")
    room.end()
    quiz = room.quiz()
    got = room.ok()
    assert got["limits"] == {"max_files": 300, "max_bytes": 60 * 1024 * 1024}
    assert got["document"]["file_count"] == 1
    pdf_c, deck_c = by_id(got["pdf"])[pdf], by_id(got["deck"])[deck]
    assert (pdf_c["file_count"], pdf_c["bytes"]) == (1, room.slice_size(pdf))
    assert deck_c["file_count"] == 3  # classroom-deck.json(노트)은 올리지 않는다
    assert (
        by_id(got["items"])[item]["file_count"] == 0
        and by_id(got["quizzes"])[quiz]["file_count"] == 0
    )
    # 문서 크기 + 항목이 더하는 크기 = 그 항목 하나만 고른 문서의 크기
    folder = session_folder(room.cid, room.sid, "1회차")
    started = datetime.fromisoformat(got["session"]["started_at"])
    only = build_files(
        PublishInputs(folder, "1회차", started, items=(SentItem(text="읽어 오세요"),))
    )[0]
    assert got["document"]["bytes"] + by_id(got["items"])[item]["bytes"] == len(only.data)


def test_deck_bytes_include_the_rewritten_base_path(pub, fake_github):
    fake_github.pages = {"html_url": "https://owner.github.io/repo/"}
    room = ended(pub)
    deck = room.deck()
    got = room.ok()
    folder = session_folder(room.cid, room.sid, "1회차")
    base = f"/repo/{folder}/deck/".encode()
    files = {
        "index.html": b'<script src="/__deck__/assets/a.js"></script>',
        "assets/a.js": b'const base="/__deck__/";',
        "assets/x.png": b"\x89PNG\x00\x01",
    }
    want = sum(
        len(d.replace(b"/__deck__/", base)) if n != "assets/x.png" else len(d)
        for n, d in files.items()
    )
    assert by_id(got["deck"])[deck]["bytes"] == want


# ---- 저장소와 Pages(AC15, AC18)


def test_repo_name_visibility_and_pages_state(pub, fake_github):
    room = ended(pub)
    room.deck()
    off = room.ok()
    assert off["repo"] == {
        "name": "owner/repo",
        "visibility": "private",
        "status": "connected",
        "message": None,
    }
    assert off["pages"]["state"] == "off" and off["deck"]["message"] == PAGES_OFF
    assert off["deck"]["candidates"][0]["blocked"] is None  # 꺼져 있어도 체크할 수 있다
    fake_github.pages = {"html_url": "https://owner.github.io/repo/"}
    fake_github.private = False
    on = room.ok()
    assert on["pages"]["state"] == "on" and on["deck"]["message"] is None
    assert on["repo"]["visibility"] == "public"


def test_pages_unknown_still_lets_the_deck_be_checked(pub, fake_github):
    room = ended(pub)
    room.deck()
    fake_github.inject("GET", "/pages", 500, {"message": "boom"}, times=5)
    got = room.ok()
    assert got["pages"]["state"] == "unknown" and got["deck"]["message"] == PAGES_OFF
    assert got["deck"]["candidates"][0]["blocked"] is None and got["blocked"] is None


def test_the_preview_only_reads_from_github(pub, fake_github):
    room = ended(pub)
    room.ok()
    assert fake_github.calls("POST", "/git/") == [] and fake_github.calls("PATCH", ".*") == []
    assert fake_github.calls("PUT", ".*") == []
    fake_github.assert_clean()


def test_repository_that_cannot_be_reached_blocks_publishing_but_lists_candidates(pub):
    room = Room(pub, connect=False)
    room.connect(repo_id=31337)  # 설치에 없는 저장소
    room.start()
    room.send("a")
    room.end()
    got = room.ok()
    assert got["repo"]["status"] == "unreachable"
    assert got["blocked"] == got["repo"]["message"]
    assert len(got["items"]["candidates"]) == 1


def test_archived_classroom_shows_candidates_but_cannot_publish(pub):
    room = ended(pub)
    assert room.prof.post(f"/api/classrooms/{room.cid}/archive", headers=ORIGIN).status_code in (
        200,
        204,
    )
    got = room.ok()
    assert got["blocked"] == ARCHIVED


def test_a_publishing_attempt_blocks_a_second_one(pub):
    room = ended(pub)
    room.attempt({"items": [], "pdf": None, "deck": None, "quizzes": []}, outcome=None)
    got = room.ok()
    assert got["state"] == "publishing" and got["blocked"] == PUBLISHING


# ---- 다시 공개(AC21, AC23)


def test_first_publish_has_no_new_marks(pub):
    room = Room(pub)
    room.start()
    room.send("a")
    room.end()
    got = room.ok()
    assert got["republish"] is False and got["state"] == "none"
    assert got["items"]["candidates"][0]["is_new"] is False


def test_republish_checks_the_previous_selection_and_marks_new_items(pub):
    room = Room(pub)
    deck, pdf = room.deck(), room.pdf()
    room.start()
    old_item, unchecked_item = room.send("앞에 보냄"), room.send("앞에 빼 둠")
    room.end()
    quiz = room.quiz()
    pdf_old = pdf
    room.attempt({"items": [old_item], "pdf": pdf_old, "deck": None, "quizzes": [quiz]}, at=NOW)
    with pub.db() as db:  # 공개한 뒤에 생긴 것들
        new_item = db.execute(
            "INSERT INTO session_items(classroom_id, session_id, body, client_key, created_at) VALUES (?, ?, 'new', 'n', ?)",
            (room.cid, room.sid, LATER),
        ).lastrowid
        new_quiz = db.execute(
            "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'short', '새 퀴즈', ?)",
            (room.cid, room.sid, LATER),
        ).lastrowid
        db.execute("UPDATE quizzes SET opened_at = ? WHERE id = ?", (LATER, new_quiz))
        db.execute(
            "UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?",
            (LATER, new_quiz),
        )
        db.commit()
    got = room.ok()
    assert got["republish"] is True and got["state"] == "published"
    items = by_id(got["items"])
    assert items[old_item]["checked"] is True and items[old_item]["is_new"] is False
    assert items[unchecked_item]["checked"] is False and items[unchecked_item]["is_new"] is False
    assert items[new_item]["checked"] is False and items[new_item]["is_new"] is True
    assert by_id(got["pdf"])[pdf_old]["checked"] is True
    assert (
        by_id(got["deck"])[deck]["checked"] is False and by_id(got["deck"])[deck]["is_new"] is False
    )
    quizzes = by_id(got["quizzes"])
    assert (
        quizzes[quiz]["checked"] is True
        and quizzes[new_quiz]["is_new"] is True
        and quizzes[new_quiz]["checked"] is False
    )
    assert got["last_published_at"] == NOW


def test_a_replaced_pdf_is_new_and_unchecked_and_the_notes_box_is_still_off(pub):
    room = Room(pub)
    first = room.pdf()
    room.start()
    room.end()
    room.attempt({"items": [], "pdf": first, "deck": None, "quizzes": []}, at=NOW)
    pub.clock.set(datetime.fromisoformat(LATER))
    second = room.pdf(real_pdf(1, "Y"))
    cand = by_id(room.ok()["pdf"])
    assert list(cand) == [second]
    assert cand[second]["is_new"] is True and cand[second]["checked"] is False
    assert cand[second]["needs_notes_confirmation"] is True


def test_a_failed_attempt_is_not_the_previous_selection(pub):
    room = Room(pub)
    room.start()
    item = room.send("a")
    room.end()
    room.attempt(
        {"items": [item], "pdf": None, "deck": None, "quizzes": []}, at=NOW, outcome="failed"
    )
    got = room.ok()
    assert got["republish"] is False and got["items"]["candidates"][0]["is_new"] is False


def test_unpublished_session_is_a_first_publish_again(pub):
    room = Room(pub)
    room.start()
    item = room.send("a")
    room.end()
    room.attempt({"items": [item], "pdf": None, "deck": None, "quizzes": []}, at=NOW)
    room.attempt({}, kind="unpublish", at=LATER, token="unpublish-token-xxxxxxxx")
    got = room.ok()
    assert got["state"] == "none" and got["republish"] is False


def test_republish_after_resume_waits_for_the_class_to_end(pub):
    room = Room(pub)
    room.start()
    room.end()
    room.attempt({"items": [], "pdf": None, "deck": None, "quizzes": []}, at=NOW)
    room.post("resume")
    res = room.preview()
    assert res.status_code == 409
    assert res.json()["detail"] == {"code": "not_ended", "message": NOT_ENDED_AGAIN}


def test_a_warning_wins_over_the_previous_selection(pub):
    room = Room(pub)
    room.start()
    item = room.send("연락처 a@b.kr")
    room.end()
    room.attempt({"items": [item], "pdf": None, "deck": None, "quizzes": []}, at=NOW)
    cand = room.ok()["items"]["candidates"][0]
    assert cand["warning"] and cand["checked"] is False


# ---- snapshot


def snap(room):
    return room.ok()["snapshot"]


def test_snapshot_is_stable_when_nothing_changes(pub):
    room = ended(pub)
    room.deck()
    assert snap(room) == snap(room)


def test_snapshot_changes_when_an_item_is_retracted_or_added(pub):
    room = Room(pub)
    room.start()
    gone = room.send("a")
    room.end()
    before = snap(room)
    room.post("resume")
    room.retract(gone)
    room.end()
    assert snap(room) != before


def test_snapshot_changes_when_a_quiz_closes(pub):
    room = ended(pub)
    q = room.quiz("open")
    before = snap(room)
    with pub.db() as db:
        db.execute(
            "UPDATE quizzes SET closed_at = ?, closed_by = 'professor' WHERE id = ?", (NOW, q)
        )
        db.commit()
    assert snap(room) != before


def test_snapshot_changes_when_the_pdf_or_deck_is_replaced(pub):
    room = Room(pub)
    room.pdf()
    room.deck()
    room.start()
    room.end()
    before = snap(room)
    room.pdf(real_pdf(1, "Z"))
    after_pdf = snap(room)
    assert after_pdf != before
    room.deck(deck_zip(**{"assets/y.png": b"y"}))
    assert snap(room) != after_pdf


def test_snapshot_changes_when_the_session_version_changes(pub):
    room = Room(pub)
    room.start()
    room.end()
    before = snap(room)
    room.post("resume")
    room.end()  # 항목은 그대로지만 회차 version이 올랐다
    assert snap(room) != before


def test_snapshot_changes_when_the_link_changes_and_is_pure(pub):
    from app.publish_preview import compute_snapshot

    room = ended(pub)
    with pub.db() as db:
        one = compute_snapshot(db, room.cid, room.sid, room.link_id)
        assert one == compute_snapshot(db, room.cid, room.sid, room.link_id)
        assert one != compute_snapshot(db, room.cid, room.sid, room.link_id + 1)
        assert len(one) == 64 and set(one) <= set("0123456789abcdef")
