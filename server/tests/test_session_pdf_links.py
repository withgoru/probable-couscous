"""011 T010: 회차 공개용 PDF 연결(AC6, AC7, AC20, AC21, C3, C5, C13)."""

import pytest
from attendance_world import entered_student
from conftest import ORIGIN
from course_pdf_world import real_pdf, row, texts, upload_course_pdf
from test_publish_preview import deck_zip

from app.realtime import class_room

DENIED = "이 강좌에 대한 권한이 없습니다."


class Env:
    def __init__(self, world):
        self.world = world
        self.prof = world.client("kim")
        self.cid = self.classroom("웹")
        self.sid = self.session()
        self.store = world.app.state.pdf_store
        self.pdf = upload_course_pdf(self.prof, self.cid, real_pdf(5), "강의.pdf")

    def classroom(self, name) -> int:
        return self.prof.post("/api/classrooms", json={"name": name}, headers=ORIGIN).json()["id"]

    def session(self, title="1회차") -> int:
        url = f"/api/classrooms/{self.cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def url(self, sid=None):
        return f"/api/classrooms/{self.cid}/sessions/{sid or self.sid}/pdf"

    def put(self, sid=None, **body):
        return self.prof.put(self.url(sid), json={"pdf_id": self.pdf} | body, headers=ORIGIN)

    def linked(self, **body) -> dict:
        res = self.put(**body)
        assert res.status_code == 200, res.text
        return res.json()["pdf"]

    def slices(self):
        return sorted(p.name for p in self.store.root.glob("*/slices/*"))

    def row(self, table, row_id):
        with self.world.db() as db:
            return row(db, table, row_id)


@pytest.fixture
def env(world):
    return Env(world)


def test_범위를_비우면_전체를_비공개_공개용으로_연결한다(env):
    pdf = env.linked()
    assert pdf == {
        "link_id": pdf["link_id"], "pdf_id": env.pdf, "original_name": "강의.pdf", "first_page": 1,
        "last_page": 5, "page_count": 5, "as_slides": False, "public": False, "size_bytes": pdf["size_bytes"],
        "status": "ready",
    }
    assert env.store.slice_path(env.cid, pdf["link_id"]).stat().st_size == pdf["size_bytes"]
    assert env.slices() == [f"{pdf['link_id']}.pdf"]


def test_범위를_바꾸면_새_번호와_새_파일이고_이전_파일은_지운다(env):
    first = env.linked()
    second = env.linked(first_page=2, last_page=3)
    assert second["link_id"] != first["link_id"]
    assert env.slices() == [f"{second['link_id']}.pdf"]
    assert texts(env.store.slice_path(env.cid, second["link_id"])) == ["PAGE-2", "PAGE-3"]
    assert env.row("session_pdf_links", first["link_id"])["removed_at"] is not None


def test_같은_값을_다시_저장하면_번호가_그대로다(env):
    first = env.linked(first_page=2, last_page=3)
    assert env.linked(first_page=2, last_page=3) == first


@pytest.mark.parametrize(
    ("body", "field"),
    [
        ({"first_page": 0}, "first_page"),
        ({"last_page": 6}, "last_page"),
        ({"first_page": 4, "last_page": 3}, "first_page"),
        ({"first_page": "2"}, "first_page"),
        ({"last_page": True}, "last_page"),
        ({"pdf_id": None}, "pdf_id"),
        ({"as_slides": "true"}, "as_slides"),
    ],
)
def test_틀린_값은_어느_칸인지_알리고_저장하지_않는다(env, body, field):
    kept = env.linked()
    res = env.put(**body)
    assert res.status_code == 422
    assert res.json()["detail"]["field"] == field
    assert res.json()["detail"]["message"]
    assert env.slices() == [f"{kept['link_id']}.pdf"]


def test_다른_강좌의_PDF와_없는_번호는_404다(env):
    other = env.classroom("다른")
    theirs = upload_course_pdf(env.prof, other, real_pdf())
    for pdf_id in (theirs, 10**30, -1):
        assert env.put(pdf_id=pdf_id).status_code == 404
    assert env.slices() == []


def test_수업_중에는_연결도_해제도_못_한다(env):
    env.linked()
    assert env.prof.post(f"/api/classrooms/{env.cid}/sessions/{env.sid}/start", headers=ORIGIN).status_code < 300
    assert env.put(first_page=2).status_code == 409
    assert env.prof.delete(env.url(), headers=ORIGIN).status_code == 409
    assert len(env.slices()) == 1


def test_슬라이드_묶음이_있어도_공개용으로_연결한다(env):
    res = env.prof.put(
        f"/api/classrooms/{env.cid}/sessions/{env.sid}/deck", params={"filename": "d.zip"}, content=deck_zip(),
        headers={"Content-Type": "application/zip", **ORIGIN},
    )
    assert res.status_code == 200, res.text
    assert env.put().status_code == 200


def test_교수는_회차_PDF만_받는다(env):
    env.linked(first_page=2, last_page=2)
    res = env.prof.get(env.url())
    assert res.status_code == 200
    assert texts(res.content) == ["PAGE-2"]
    assert res.headers["cache-control"] == "private, no-store"
    assert res.headers["content-security-policy"] == "sandbox"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["content-disposition"].startswith("inline")


def test_해제하면_파일과_연결이_없어진다(env):
    env.linked()
    assert env.prof.delete(env.url(), headers=ORIGIN).status_code == 204
    assert env.slices() == []
    assert env.prof.get(env.url()).status_code == 404
    assert env.prof.delete(env.url(), headers=ORIGIN).status_code == 404


def test_만들지_못하면_이전_연결이_그대로다(env, monkeypatch):
    from app import pdf_jobs
    from app.pdf_slice import PdfError

    kept = env.linked()

    def fail(*args, **kwargs):
        raise PdfError("timeout", "시간 초과")

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", fail)
    res = env.put(first_page=2)
    assert (res.status_code, res.json()["detail"]) == (422, "시간 초과")
    assert env.row("session_pdf_links", kept["link_id"])["removed_at"] is None
    assert env.slices() == [f"{kept['link_id']}.pdf"]


def test_회차_목록이_연결을_보여_준다(env):
    pdf = env.linked(first_page=2)
    items = env.prof.get(f"/api/classrooms/{env.cid}/sessions").json()["items"]
    assert items[0]["pdf"] == pdf


def test_화면에_알리고_기록에는_번호만_남긴다(env):
    sent = []
    bus = env.world.app.state.bus
    publish = bus.publish
    bus.publish = lambda room, event: (sent.append((room, event)), publish(room, event))
    env.linked()
    env.prof.delete(env.url(), headers=ORIGIN)
    assert [e["type"] for room, e in sent if room == class_room(env.cid)] == ["session.updated"] * 2
    with env.world.db() as db:
        rows = db.execute("SELECT type, payload FROM events WHERE type LIKE 'session_pdf%' ORDER BY id").fetchall()
    assert [r["type"] for r in rows] == ["session_pdf_linked", "session_pdf_unlinked"]
    assert not any("pdf\"" in r["payload"].replace('"pdf_id"', "") or ".pdf" in r["payload"] for r in rows)


@pytest.mark.constitution
def test_c3_c8_다른_교수_학생_비로그인은_거절한다(env):
    env.linked()
    student = entered_student(env.world, env.prof, env.cid, "a@univ.ac.kr")
    other, anonymous = env.world.client("lee"), env.world.client()
    for method in ("get", "put", "delete"):
        kwargs = {"json": {"pdf_id": env.pdf}} if method == "put" else {}
        res = other.request(method, env.url(), headers=ORIGIN, **kwargs)
        assert (res.status_code, res.json()["detail"]) == (403, DENIED)
        for outsider in (student, anonymous):
            res = outsider.request(method, env.url(), headers=ORIGIN, **kwargs)
            assert res.status_code in (401, 403)
            assert b"%PDF" not in res.content
    assert len(env.slices()) == 1
