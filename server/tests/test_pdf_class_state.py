"""011 T017: PDF 수업 슬라이드의 서버 상태(AC6, AC13, AC14, AC16, AC20, C8, C13)."""

import contextlib
import json

import pytest
from attendance_world import entered_student
from conftest import ORIGIN
from course_pdf_world import NOW, real_pdf, row, upload_course_pdf
from fastapi.testclient import TestClient
from test_class_ws import connect, goto, hang_guard, until  # noqa: F401
from test_deck_serving import FIXTURE, ZIP
from test_session_items import RecordingBus

from app import decks, session_pdfs
from app.mail import OutboxMailer
from app.main import create_app

DENIED = "이 강좌에 대한 권한이 없습니다."
LIVE_LINK = "수업 중에는 PDF 연결을 바꿀 수 없습니다. 수업을 종료한 뒤 다시 시도해 주세요."


class Env:
    def __init__(self, world):
        self.world = world
        self.prof = world.client("kim")
        self.cid = self.prof.post("/api/classrooms", json={"name": "웹"}, headers=ORIGIN).json()["id"]
        self.sid = self.session()
        self.store = world.app.state.pdf_store
        self.pdf = upload_course_pdf(self.prof, self.cid, real_pdf(5), "강의.pdf")

    def session(self, title="1회차") -> int:
        url = f"/api/classrooms/{self.cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def url(self, what="pdf", sid=None):
        return f"/api/classrooms/{self.cid}/sessions/{sid or self.sid}/{what}"

    def put(self, sid=None, **body):
        body = {"pdf_id": self.pdf, "as_slides": True} | body
        return self.prof.put(self.url(sid=sid), json=body, headers=ORIGIN)

    def slides(self, sid=None, **body) -> dict:
        res = self.put(sid, **body)
        assert res.status_code == 200, res.text
        return res.json()["pdf"]

    def upload_deck(self, sid=None):
        return self.prof.put(
            self.url("deck", sid), params={"filename": "a.zip"}, content=FIXTURE.read_bytes(), headers=ZIP
        )

    def act(self, what, sid=None):
        assert self.prof.post(self.url(what, sid), headers=ORIGIN).status_code == 200

    def public(self, value, client=None):
        return (client or self.prof).put(self.url("deck/visibility"), json={"public": value}, headers=ORIGIN)

    def live(self, client=None, sid=None):
        return (client or self.prof).get(f"/api/class/{self.cid}/sessions/{sid or self.sid}/live")

    def listed(self, client):
        return client.get(f"/api/class/{self.cid}/sessions").json()["items"]

    def student(self, email="lee@x.kr"):
        return entered_student(self.world, self.prof, self.cid, email)

    def row(self, table, row_id):
        with self.world.db() as db:
            return row(db, table, row_id)

    def events(self, *types):
        with self.world.db() as db:
            marks = ", ".join("?" * len(types))
            rows = db.execute(f"SELECT type, payload FROM events WHERE type IN ({marks}) ORDER BY id", types)
            return [(r["type"], json.loads(r["payload"])) for r in rows]

    def position(self):
        r = self.row("class_sessions", self.sid)
        return r["current_slide"], r["current_click"]

    def move(self, slide, click):
        with self.world.db() as db:
            db.execute(
                "UPDATE class_sessions SET current_slide = ?, current_click = ? WHERE id = ?", (slide, click, self.sid)
            )


@pytest.fixture
def env(world):
    return Env(world)


# --- 고르기와 택 1(AC6) -----------------------------------------------------------------------


def test_PDF를_수업_슬라이드로_고르면_상태의_deck이_pdf다(env):
    link = env.slides(first_page=2, last_page=4)
    assert link["as_slides"] is True and link["public"] is False and link["status"] == "ready"
    deck = env.live().json()["deck"]
    assert deck == {
        "id": link["link_id"], "kind": "pdf", "slide_count": 3, "available": True, "public": False,
        "size_bytes": link["size_bytes"],
    }
    assert env.listed(env.prof)[0]["deck"] == deck
    (item,) = env.prof.get(f"/api/classrooms/{env.cid}/sessions").json()["items"]
    assert item["deck"] is None and item["pdf"]["as_slides"] is True  # 교수 회차 목록의 deck은 Slidev 묶음만


def test_Slidev_묶음의_deck은_kind가_slidev다(env):
    assert env.upload_deck().json()["deck"]["kind"] == "slidev"
    assert env.live().json()["deck"]["kind"] == "slidev"


def test_공개용_PDF는_수업_상태에_나오지_않는다(env):
    env.slides(as_slides=False)
    assert env.live().json()["deck"] is None


def test_묶음이_있으면_해제_확인_없이는_PDF를_고르지_못한다(env):
    deck = env.upload_deck().json()["deck"]
    res = env.put()
    assert res.status_code == 409
    assert res.json()["detail"]["field"] == "replace_deck"
    assert env.live().json()["deck"]["id"] == deck["id"]


def test_확인하면_묶음을_해제하고_PDF로_바꾼다(env):
    deck = env.upload_deck().json()["deck"]
    env.move(3, 2)
    link = env.slides(replace_deck=True)
    assert env.live().json()["deck"]["kind"] == "pdf"
    assert env.row("decks", deck["id"])["removed_at"] is not None
    assert not env.world.app.state.deck_store.exists(env.cid, deck["id"])
    assert env.position() == (1, 0)
    assert env.events("deck_removed") == [("deck_removed", {"session_id": env.sid, "deck_id": deck["id"]})]
    assert link["as_slides"] is True


def test_공개용_연결을_같은_범위로_수업_슬라이드로_바꾸면_번호가_그대로다(env):
    first = env.slides(as_slides=False)
    env.move(4, 1)
    second = env.slides()
    assert second["link_id"] == first["link_id"] and second["as_slides"] is True
    assert env.position() == (1, 0)


def test_묶음이_있는_회차의_공개용_연결을_수업_슬라이드로_바꿀_때도_확인한다(env):
    deck = env.upload_deck().json()["deck"]
    first = env.slides(as_slides=False)
    assert env.put().status_code == 409
    second = env.slides(replace_deck=True)
    assert second["link_id"] == first["link_id"] and second["as_slides"] is True
    assert env.row("decks", deck["id"])["removed_at"] is not None
    assert env.live().json()["deck"]["kind"] == "pdf"


def test_수업_슬라이드를_공개용으로_바꾸면_비공개다(env):
    link = env.slides()
    assert env.public(True).status_code == 200
    again = env.slides(as_slides=False)
    assert again["link_id"] == link["link_id"]
    assert again["as_slides"] is False and again["public"] is False
    assert env.live().json()["deck"] is None


def test_묶음을_올리면_PDF_슬라이드는_비공개_공개용으로_남는다(env):
    link = env.slides()
    env.public(True)
    env.move(5, 0)
    res = env.upload_deck()
    assert res.status_code == 200, res.text
    left = env.row("session_pdf_links", link["link_id"])
    assert (left["as_slides"], left["public"], left["removed_at"]) == (0, 0, None)
    assert env.live().json()["deck"]["kind"] == "slidev"
    assert env.position() == (1, 0)


def test_실패한_묶음_올리기는_PDF_슬라이드를_그대로_둔다(env):
    link = env.slides()
    res = env.prof.put(env.url("deck"), params={"filename": "a.zip"}, content=b"not a zip", headers=ZIP)
    assert res.status_code == 422
    assert env.live().json()["deck"]["id"] == link["link_id"]


@pytest.mark.parametrize("value", ["yes", 1, None])
def test_as_slides는_참과_거짓만_받는다(env, value):
    res = env.put(as_slides=value)
    assert res.status_code == 422 and res.json()["detail"]["field"] == "as_slides"


def test_수업_중에는_슬라이드를_바꾸지_못한다(env):
    env.act("start")
    res = env.put()
    assert res.status_code == 409 and res.json()["detail"] == LIVE_LINK


@pytest.mark.constitution
def test_학생과_다른_교수는_고르거나_공개하지_못한다(env):
    env.slides()
    body = {"pdf_id": env.pdf, "as_slides": True}
    for client in (env.student(), env.world.client("lee")):
        assert client.put(env.url(), json=body, headers=ORIGIN).status_code in (401, 403)
        assert env.public(True, client).status_code in (401, 403)


# --- 넘기기(AC13) -----------------------------------------------------------------------------


def test_goto는_1부터_K까지와_click_0만_받는다(env):
    env.slides(first_page=2, last_page=4)  # K=3
    env.act("start")
    with connect(env.prof, env.cid) as ws:
        for bad in ((0, 0), (4, 0), (2, 1)):
            goto(ws, env.sid, *bad, req=f"{bad}")
            assert until(ws, "error")["reason"] == "out_of_range"
        goto(ws, env.sid, 3, 0, req="ok")
        assert until(ws, "ack")["req"] == "ok"
    assert env.position() == (3, 0)


def test_회차_PDF_파일이_없으면_available이_거짓이다(env):
    link = env.slides(first_page=1, last_page=2)
    env.store.slice_path(env.cid, link["link_id"]).unlink()
    assert env.live().json()["deck"]["available"] is False


# --- 공개 전환(AC14) --------------------------------------------------------------------------


@pytest.mark.parametrize("state", ["scheduled", "live", "ended"])
def test_PDF_공개는_어느_상태에서든_바꾸고_deck_updated를_알린다(env, state):
    link = env.slides()
    if state != "scheduled":
        env.act("start")
    if state == "ended":
        env.act("end")
    bus = env.world.app.state.bus = RecordingBus(env.world.settings.database_path)
    before = env.row("class_sessions", env.sid)["version"]
    res = env.public(True)
    assert res.status_code == 200, res.text
    deck = res.json()["deck"]
    assert (deck["id"], deck["kind"], deck["public"], deck["original_name"]) == (
        link["link_id"], "pdf", True, "강의.pdf",
    )
    assert env.row("session_pdf_links", link["link_id"])["public"] == 1
    ((_, event, version),) = bus.published
    assert event["type"] == "deck.updated" and version == event["version"] == before + 1
    assert event["deck"] == {
        "id": link["link_id"], "kind": "pdf", "slide_count": 5, "available": True, "public": True,
        "size_bytes": link["size_bytes"],
    }
    assert env.public(True).status_code == 200 and len(bus.published) == 1  # 같은 값이면 알리지 않는다
    assert env.events("deck_published") == [("deck_published", {"session_id": env.sid, "link_id": link["link_id"]})]


def after_commit(monkeypatch, module, action):
    """`module`의 다음 쓰기 트랜잭션이 커밋된 직후에 `action(db)`가 끼어든 것처럼 한다."""
    real = module.transaction

    @contextlib.contextmanager
    def interleaved(db):
        with real(db):
            yield
        monkeypatch.setattr(module, "transaction", real)
        action(db)

    monkeypatch.setattr(module, "transaction", interleaved)


def test_공개를_바꾼_직후_연결이_해제돼도_응답하고_알린다(env, monkeypatch):
    link = env.slides()
    bus = env.world.app.state.bus = RecordingBus(env.world.settings.database_path)

    def unlink(db):
        db.execute("UPDATE session_pdf_links SET removed_at = ? WHERE id = ?", (NOW, link["link_id"]))

    after_commit(monkeypatch, decks, unlink)
    res = env.public(True)
    assert res.status_code == 200, res.text
    assert res.json()["deck"]["public"] is True
    ((_, event, _),) = bus.published
    assert event["type"] == "deck.updated" and event["deck"]["id"] == link["link_id"]


def test_같은_범위_전환이_먼저_끝났으면_위치를_되돌리지_않는다(env, monkeypatch):
    link = env.slides(as_slides=False)
    real = session_pdfs.transaction

    @contextlib.contextmanager
    def other_request_first(db):
        monkeypatch.setattr(session_pdfs, "transaction", real)
        db.execute("UPDATE session_pdf_links SET as_slides = 1, public = 1 WHERE id = ?", (link["link_id"],))
        env.move(3, 0)
        with real(db):
            yield

    monkeypatch.setattr(session_pdfs, "transaction", other_request_first)
    again = env.slides()
    assert (again["link_id"], again["as_slides"], again["public"]) == (link["link_id"], True, True)
    assert env.position() == (3, 0)


def test_공개용_PDF만_있으면_공개할_것이_없다(env):
    env.slides(as_slides=False)
    assert env.public(True).status_code == 404


# --- 학생의 예정 회차(AC14, AC49) --------------------------------------------------------------


@pytest.mark.constitution
def test_학생은_공개_PDF가_있는_예정_회차만_본다(env):
    student = env.student()
    env.slides()
    assert env.listed(student) == [] and env.live(student).status_code == 404
    env.public(True)
    (item,) = env.listed(student)
    assert item["id"] == env.sid and item["deck"]["kind"] == "pdf"
    assert env.live(student).json()["deck"]["public"] is True
    env.public(False)
    assert env.listed(student) == [] and env.live(student).status_code == 404


def test_학생은_수업_중에_비공개_PDF_상태를_받는다(env):
    student = env.student()
    env.slides()
    env.act("start")
    assert env.live(student).json()["deck"]["kind"] == "pdf"


# --- 교체와 다시 시작(AC16, C13) ----------------------------------------------------------------


def test_원본을_바꿔도_수업_슬라이드로_남고_비공개다(env):
    env.slides()
    env.public(True)
    res = env.prof.put(
        f"/api/classrooms/{env.cid}/pdfs/{env.pdf}",
        params={"filename": "새.pdf", "confirmed": True}, content=real_pdf(5, "NEW"), headers=ORIGIN,
    )
    assert res.status_code == 200, res.text
    deck = env.live().json()["deck"]
    assert deck["kind"] == "pdf" and deck["public"] is False


def test_서버를_다시_시작해도_PDF_슬라이드의_위치와_공개가_남는다(env):
    link = env.slides(first_page=1, last_page=4)
    env.public(True)
    env.act("start")
    with connect(env.prof, env.cid) as ws:
        goto(ws, env.sid, 3)
        until(ws, "ack")
    settings = env.world.settings
    app = create_app(settings, clock=env.world.clock, mailer=OutboxMailer(), start_mail_worker=False)
    with TestClient(app, base_url="http://localhost:8000") as again:
        again.cookies = env.prof.cookies
        state = again.get(f"/api/class/{env.cid}/sessions/{env.sid}/live").json()
        assert state["current"] == {"slide": 3, "click": 0}
        assert (state["deck"]["id"], state["deck"]["kind"], state["deck"]["public"]) == (link["link_id"], "pdf", True)
        assert again.get(f"/api/class/{env.cid}/sessions/{env.sid}/slides/{link['link_id']}.pdf").status_code == 200
