"""011 T009: 강좌 PDF 올리기·목록·교체·삭제(AC1, AC3~AC5)."""

import dataclasses

import pytest
from conftest import ORIGIN
from course_pdf_world import add_link, pdf_bytes, row, texts
from pypdf import PdfWriter
from pypdf.generic import ArrayObject, DictionaryObject, NameObject

from app import pdf_jobs
from app.pdf_slice import PdfError
from app.realtime import class_room


class Env:
    def __init__(self, world, tmp_path):
        self.world = world
        self.tmp = tmp_path
        self.prof = world.client("kim")
        self.cid = self.prof.post("/api/classrooms", json={"name": "웹"}, headers=ORIGIN).json()["id"]
        self.store = world.app.state.pdf_store

    def url(self, pdf_id=None):
        base = f"/api/classrooms/{self.cid}/pdfs"
        return base if pdf_id is None else f"{base}/{pdf_id}"

    def session(self, title="1회차") -> int:
        url = f"/api/classrooms/{self.cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def data(self, pages=3, marker="PAGE") -> bytes:
        return pdf_bytes(self.tmp, pages, marker)

    def upload(self, data=None, name="강의.pdf", **params):
        return self.prof.post(
            self.url(), params={"filename": name, **params}, content=self.data() if data is None else data,
            headers=ORIGIN,
        )

    def uploaded(self, data=None, name="강의.pdf") -> int:
        res = self.upload(data, name)
        assert res.status_code == 201, res.text
        return res.json()["pdf"]["id"]

    def replace(self, pdf_id, data, name="새.pdf", confirmed=True):
        params = {"filename": name} | ({"confirmed": "true"} if confirmed else {})
        return self.prof.put(self.url(pdf_id), params=params, content=data, headers=ORIGIN)

    def delete(self, pdf_id, confirmed=False):
        params = {"confirmed": "true"} if confirmed else {}
        return self.prof.delete(self.url(pdf_id), params=params, headers=ORIGIN)

    def items(self):
        return self.prof.get(self.url()).json()["items"]

    def link(self, sid, pdf_id, first=1, last=None, **extra) -> int:
        with self.world.db() as db:
            return add_link(db, self.cid, sid, pdf_id, first, last, **extra)

    def row(self, table, row_id):
        with self.world.db() as db:
            return row(db, table, row_id)

    def run_jobs(self):
        self.world.app.state.pdf_backfill.run_once()

    def files(self):
        root = self.store.root
        if not root.exists():
            return []
        return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())

    def events(self):
        with self.world.db() as db:
            return [dict(r) for r in db.execute("SELECT type, payload FROM events WHERE type LIKE 'course_pdf%'")]


@pytest.fixture
def env(world, tmp_path):
    return Env(world, tmp_path)


def test_올리면_목록에_이름_크기_쪽수가_보이고_비공개다(env):
    data = env.data(3)
    res = env.upload(data, "3주차.pdf")
    assert res.status_code == 201
    pdf = res.json()["pdf"]
    assert env.items() == [pdf]
    assert {k: pdf[k] for k in ("original_name", "size_bytes", "page_count", "status", "sessions")} == {
        "original_name": "3주차.pdf", "size_bytes": len(data), "page_count": 3, "status": "ready", "sessions": [],
    }
    assert env.store.path(env.cid, pdf["id"]).read_bytes() == data
    assert env.files() == [f"{env.cid}/{pdf['id']}.pdf"]


def hidden_layer(tmp_path) -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    layer = writer._add_object(DictionaryObject({NameObject("/Type"): NameObject("/OCG")}))
    writer._root_object[NameObject("/OCProperties")] = DictionaryObject(
        {
            NameObject("/OCGs"): ArrayObject([layer]),
            NameObject("/D"): DictionaryObject({NameObject("/OFF"): ArrayObject([layer])}),
        }
    )
    writer.write(tmp_path / "layers.pdf")
    return (tmp_path / "layers.pdf").read_bytes()


def locked(tmp_path) -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    writer.encrypt("secret", algorithm="RC4-128")
    writer.write(tmp_path / "locked.pdf")
    return (tmp_path / "locked.pdf").read_bytes()


@pytest.mark.parametrize(
    ("kind", "word"),
    [("pptx", "PowerPoint"), ("text", "PowerPoint"), ("damaged", "손상"), ("locked", "암호"), ("layers", "레이어")],
)
def test_올릴_수_없는_파일은_이유를_말하고_남기지_않는다(env, kind, word):
    data, name = {
        "pptx": (b"PK\x03\x04", "a.pptx"),
        "text": (b"hello", "a.pdf"),
        "damaged": (b"%PDF-1.4 broken", "a.pdf"),
        "locked": (locked(env.tmp), "a.pdf"),
        "layers": (hidden_layer(env.tmp), "a.pdf"),
    }[kind]
    res = env.upload(data, name)
    assert res.status_code == 422
    assert word in res.json()["detail"]
    assert env.items() == [] and env.files() == [] and env.events() == []


def limited(env, **settings):
    env.world.app.state.settings = dataclasses.replace(env.world.app.state.settings, **settings)


def test_크기_상한은_받는_도중_끊는다(env):
    limited(env, pdf_max_bytes=1000)

    def chunks():
        yield b"%PDF-"
        yield b"x" * 2000

    res = env.prof.post(env.url(), params={"filename": "a.pdf"}, content=chunks(), headers=ORIGIN)
    assert res.status_code == 413
    assert res.json()["detail"] == "PDF 파일만 올릴 수 있습니다(최대 1000바이트)."
    assert env.upload(b"%PDF-" + b"x" * 2000).status_code == 413
    assert env.files() == []


def test_쪽수_상한(env):
    limited(env, pdf_max_pages=2)
    res = env.upload(env.data(3))
    assert res.status_code == 422
    assert "2쪽" in res.json()["detail"]


def test_기본_상한은_100MB_500쪽이다(env):
    settings = env.world.app.state.settings
    assert (settings.pdf_max_bytes, settings.pdf_max_pages) == (100 * 1024 * 1024, 500)


def test_교체에_실패하면_이전_파일이_그대로다(env):
    data = env.data(2)
    pdf = env.uploaded(data)
    link = env.link(env.session(), pdf, 1, 2)
    res = env.replace(pdf, b"%PDF-1.4 broken")
    assert res.status_code == 422
    assert [i["id"] for i in env.items()] == [pdf]
    assert env.row("session_pdf_links", link)["removed_at"] is None
    assert env.files() == [f"{env.cid}/{pdf}.pdf"]


def test_저장에_실패하면_새_행도_새_파일도_없다(env, monkeypatch):
    pdf = env.uploaded()
    monkeypatch.setattr("app.course_pdfs.record_event", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("x")))
    assert env.replace(pdf, env.data(1, "NEW")).status_code == 500
    assert env.upload().status_code == 500
    assert [i["id"] for i in env.items()] == [pdf]
    assert env.files() == [f"{env.cid}/{pdf}.pdf"]


@pytest.mark.parametrize("action", ["replace", "delete"])
def test_쓰는_회차가_있으면_확인해야_한다(env, action):
    pdf = env.uploaded()
    sid = env.session("3주차")
    link = env.link(sid, pdf, 1, 3)
    call = (lambda: env.replace(pdf, env.data(3, "NEW"), confirmed=False)) if action == "replace" else (lambda: env.delete(pdf))
    res = call()
    assert res.status_code == 409
    detail = res.json()["detail"]
    assert detail["code"] == "in_use"
    assert detail["sessions"] == [
        {
            "session_id": sid, "title": "3주차", "status": "scheduled", "link_id": link, "first_page": 1,
            "last_page": 3, "as_slides": False, "public": False, "link_status": "pending",
        }
    ]
    assert env.row("course_pdfs", pdf)["removed_at"] is None


@pytest.mark.parametrize("action", ["replace", "delete"])
def test_수업_중인_회차가_쓰면_바꿀_수_없다(env, action):
    pdf = env.uploaded()
    sid = env.session()
    env.link(sid, pdf, 1, 3)
    assert env.prof.post(f"/api/classrooms/{env.cid}/sessions/{sid}/start", headers=ORIGIN).status_code < 300
    res = env.replace(pdf, env.data(3, "NEW")) if action == "replace" else env.delete(pdf, confirmed=True)
    assert res.status_code == 409
    assert res.json()["detail"]["code"] == "session_live"
    assert env.files() == [f"{env.cid}/{pdf}.pdf"]


def test_삭제하면_연결이_풀리고_파일이_지워진다(env):
    pdf = env.uploaded()
    link = env.link(env.session(), pdf, 1, 3)
    env.run_jobs()
    assert len(env.files()) == 2
    assert env.delete(pdf, confirmed=True).status_code == 204
    assert env.items() == [] and env.files() == []
    assert env.row("session_pdf_links", link)["removed_at"] is not None
    assert env.delete(pdf, confirmed=True).status_code == 404


def test_교체하면_회차마다_새_비공개_연결이_생기고_배경에서_다시_만든다(env):
    pdf = env.uploaded(env.data(4))
    slides, shared = env.session("1"), env.session("2")
    first = env.link(slides, pdf, 1, 2, as_slides=1, public=1)
    second = env.link(shared, pdf, 3, 4)
    env.run_jobs()
    with env.world.db() as db:
        db.execute("UPDATE class_sessions SET current_slide = 2 WHERE id = ?", (slides,))

    res = env.replace(pdf, env.data(3, "NEW"))

    assert res.status_code == 200
    new = res.json()["pdf"]
    assert new["id"] != pdf
    states = {s["session_id"]: s for s in res.json()["sessions"]}
    assert states[slides]["link_id"] not in (first, second)
    assert (states[slides]["link_status"], states[slides]["public"], states[slides]["as_slides"]) == (
        "pending", False, True,
    )
    assert states[shared]["link_status"] == "out_of_range"
    assert env.files() == [f"{env.cid}/{new['id']}.pdf"]  # 이전 원본과 회차 PDF는 지웠다
    with env.world.db() as db:
        position = db.execute("SELECT current_slide, current_click FROM class_sessions WHERE id = ?", (slides,)).fetchone()
    assert tuple(position) == (1, 0)

    env.run_jobs()

    assert env.row("session_pdf_links", states[slides]["link_id"])["backfill_status"] == "ready"
    assert texts(env.store.slice_path(env.cid, states[slides]["link_id"])) == ["NEW-1", "NEW-2"]
    out = env.row("session_pdf_links", states[shared]["link_id"])
    assert (out["backfill_status"], out["slice_bytes"]) == ("pending", None)


def test_회차_하나가_시간을_넘으면_그_회차만_unreadable이다(env, monkeypatch):
    pdf = env.uploaded()
    one, two = env.session("1"), env.session("2")
    env.link(one, pdf, 1, 1)
    env.link(two, pdf, 2, 2)
    res = env.replace(pdf, env.data(3, "NEW"))
    links = {s["session_id"]: s["link_id"] for s in res.json()["sessions"]}
    real = pdf_jobs.pdf_worker.slice_pdf

    def slow_first(source, dest, first, last, **kwargs):
        if first == 1:
            raise PdfError("timeout", "x")
        return real(source, dest, first, last, **kwargs)

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", slow_first)
    env.run_jobs()
    assert env.row("session_pdf_links", links[one])["backfill_status"] == "unreadable"
    assert env.row("session_pdf_links", links[two])["backfill_status"] == "ready"


def test_기록에는_번호만_남고_화면에_알린다(env):
    sent = []
    bus = env.world.app.state.bus
    publish = bus.publish
    bus.publish = lambda room, event: (sent.append((room, event)), publish(room, event))
    pdf = env.uploaded(name="비밀-이름.pdf")
    sid = env.session()
    env.link(sid, pdf, 1, 1)
    new = env.replace(pdf, env.data(1, "NEW")).json()["pdf"]["id"]
    env.delete(new, confirmed=True)
    events = env.events()
    assert [e["type"] for e in events] == ["course_pdf_uploaded", "course_pdf_replaced", "course_pdf_removed"]
    assert not any(".pdf" in e["payload"] for e in events)
    assert [e["type"] for room, e in sent if room == class_room(env.cid) and e.get("session_id") == sid].count(
        "session.updated"
    ) >= 2


def test_다른_강좌의_PDF_번호는_404다(env):
    pdf = env.uploaded()
    other = env.prof.post("/api/classrooms", json={"name": "다른"}, headers=ORIGIN).json()["id"]
    url = f"/api/classrooms/{other}/pdfs/{pdf}"
    assert env.prof.delete(url, headers=ORIGIN).status_code == 404
    assert env.prof.put(url, content=env.data(), headers=ORIGIN).status_code == 404
    assert env.prof.get(f"/api/classrooms/{other}/pdfs").json() == {"items": []}
