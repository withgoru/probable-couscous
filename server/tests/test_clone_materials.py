"""011 T011: 분반 만들기·새 학기 복제의 자료 포함·제외(AC25, C5)."""

import pytest
from conftest import ORIGIN
from course_pdf_world import NOW, add_course_pdf, add_link, pdf_bytes, row, texts, upload_course_pdf
from test_publish_preview import deck_zip


class Env:
    def __init__(self, world, tmp_path):
        self.world = world
        self.tmp = tmp_path
        self.prof = world.client("kim")
        self.store = world.app.state.pdf_store
        self.cid = self.prof.post("/api/classrooms", json={"name": "원본"}, headers=ORIGIN).json()["id"]
        self.slides, self.shared, self.plain = (self.session(t) for t in ("1", "2", "3"))
        res = self.prof.put(
            f"/api/classrooms/{self.cid}/sessions/{self.shared}/deck", params={"filename": "d.zip"},
            content=deck_zip(), headers={"Content-Type": "application/zip", **ORIGIN},
        )
        assert res.status_code == 200, res.text
        self.pdf = upload_course_pdf(self.prof, self.cid, pdf_bytes(tmp_path, 4), "강의.pdf")
        self.unused = upload_course_pdf(self.prof, self.cid, pdf_bytes(tmp_path, 1, "UNUSED"), "예비.pdf")
        res = self.prof.put(
            f"/api/classrooms/{self.cid}/sessions/{self.shared}/pdf",
            json={"pdf_id": self.pdf, "first_page": 3}, headers=ORIGIN,
        )
        assert res.status_code == 200, res.text
        with self.world.db() as db:  # 수업 슬라이드로 고른 공개 연결(T017 전에는 API가 없다)
            add_link(db, self.cid, self.slides, self.pdf, 1, 2, as_slides=1, public=1)
        self.world.app.state.pdf_backfill.run_once()
        self.prof.post(
            f"/api/classrooms/{self.cid}/sessions/{self.plain}/quizzes",
            json={"kind": "short", "prompt": "질문"}, headers=ORIGIN,
        )

    def session(self, title) -> int:
        url = f"/api/classrooms/{self.cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def clone(self, **body):
        return self.prof.post(f"/api/classrooms/{self.cid}/clone", json=body, headers=ORIGIN)

    def state(self, cid):
        with self.world.db() as db:
            def rows(table):
                sql = f"SELECT * FROM {table} WHERE classroom_id = ? ORDER BY id"
                return [dict(r) for r in db.execute(sql, (cid,))]

            return {t: rows(t) for t in ("class_sessions", "decks", "course_pdfs", "session_pdf_links", "quizzes")}

    def files(self):
        return sorted(p.relative_to(self.store.root).as_posix() for p in self.store.root.rglob("*.pdf"))


@pytest.fixture
def env(world, tmp_path):
    return Env(world, tmp_path)


@pytest.mark.parametrize("body", [{}, {"materials": "include"}])
def test_포함하면_원본과_범위와_종류를_새_번호와_파일로_복사하고_비공개다(env, body):
    before, before_files = env.state(env.cid), env.files()
    res = env.clone(**body)
    assert res.status_code == 201, res.text
    new = res.json()["id"]
    got = env.state(new)
    assert env.state(env.cid) == before

    assert [(p["original_name"], p["page_count"], p["backfill_status"]) for p in got["course_pdfs"]] == [
        ("강의.pdf", 4, "ready"), ("예비.pdf", 1, "ready"),
    ]
    assert not {p["id"] for p in got["course_pdfs"]} & {p["id"] for p in before["course_pdfs"]}
    titles = {s["id"]: s["title"] for s in got["class_sessions"]}
    links = {titles[x["session_id"]]: x for x in got["session_pdf_links"]}
    assert {k: (v["first_page"], v["last_page"], v["as_slides"], v["public"]) for k, v in links.items()} == {
        "1": (1, 2, 1, 0), "2": (3, 4, 0, 0),
    }
    assert texts(env.store.slice_path(new, links["1"]["id"])) == ["PAGE-1", "PAGE-2"]
    assert texts(env.store.path(new, got["course_pdfs"][1]["id"])) == ["UNUSED-1"]
    assert len(got["decks"]) == 1
    assert set(env.files()) >= set(before_files) and len(env.files()) == 2 * len(before_files)

    # 새 강좌에서 지워도 원본은 그대로다
    url = f"/api/classrooms/{new}/pdfs/{got['course_pdfs'][0]['id']}"
    assert env.prof.delete(url, params={"confirmed": "true"}, headers=ORIGIN).status_code == 204
    assert env.state(env.cid) == before and set(env.files()) >= set(before_files)


def test_제외하면_회차와_퀴즈와_설정만_복사한다(env):
    before_files = env.files()
    res = env.clone(materials="exclude")
    assert res.status_code == 201, res.text
    got = env.state(res.json()["id"])
    assert [s["title"] for s in got["class_sessions"]] == ["1", "2", "3"]
    assert [q["prompt"] for q in got["quizzes"]] == ["질문"]
    assert got["decks"] == got["course_pdfs"] == got["session_pdf_links"] == []
    assert env.files() == before_files


@pytest.mark.parametrize("value", ["all", "", None, 1, True])
def test_다른_값은_422이고_강좌를_만들지_않는다(env, value):
    res = env.clone(materials=value)
    assert res.status_code == 422
    assert res.json()["detail"]["field"] == "materials"
    assert len(env.prof.get("/api/classrooms").json()["classrooms"]) == 1


def test_읽을_수_없는_이전_PDF는_건너뛰고_pending은_pending으로_복사한다(env):
    with env.world.db() as db:
        bad = add_course_pdf(db, env.store, env.cid, b"%PDF-broken", name="깨짐.pdf", backfill_status="unreadable")
        add_link(db, env.cid, env.plain, bad, backfill_status="unreadable")
        waiting = add_course_pdf(db, env.store, env.cid, pdf_bytes(env.tmp, 2, "OLD"), name="대기.pdf")
        missing = add_course_pdf(db, env.store, env.cid, None, name="없음.pdf")
        db.execute("UPDATE session_pdf_links SET removed_at = ? WHERE session_id = ?", (NOW, env.shared))
        add_link(db, env.cid, env.shared, waiting)
    res = env.clone()
    assert res.status_code == 201, res.text
    new = res.json()["id"]
    env.world.app.state.pdf_backfill.wait_idle(0)
    got = env.state(new)
    assert [p["original_name"] for p in got["course_pdfs"]] == ["강의.pdf", "예비.pdf", "대기.pdf"]
    assert missing
    titles = {s["id"]: s["title"] for s in got["class_sessions"]}
    links = {titles[x["session_id"]]: x for x in got["session_pdf_links"]}
    assert sorted(links) == ["1", "2"]
    assert (links["2"]["backfill_status"], links["2"]["last_page"]) == ("pending", None)
    env.world.app.state.pdf_backfill.run_once()
    with env.world.db() as db:
        assert row(db, "session_pdf_links", links["2"]["id"])["backfill_status"] == "ready"


def test_중간에_실패하면_행도_파일도_남지_않는다(env, monkeypatch):
    before_files = env.files()

    def boom(*args, **kwargs):
        raise RuntimeError("x")

    monkeypatch.setattr("app.classrooms.copy_chat_words", boom)
    res = env.clone()
    assert res.status_code == 500
    assert len(env.prof.get("/api/classrooms").json()["classrooms"]) == 1
    assert env.files() == before_files
