"""011 T011: 회차 삭제, 강좌 삭제, 6개월 정리가 강좌 PDF 행과 파일을 지운다(AC22, C11)."""

from datetime import timedelta

import pytest
from conftest import ORIGIN
from course_pdf_world import attach_pdf, real_pdf
from test_attendance_purge import DUE, archive
from test_publish_schema import add_pdf

from app import purge


class Env:
    def __init__(self, world):
        self.world = world
        self.prof = world.client("kim")
        self.store = world.app.state.pdf_store

    def classroom(self, name="웹") -> int:
        return self.prof.post("/api/classrooms", json={"name": name}, headers=ORIGIN).json()["id"]

    def session(self, cid, title="1회차") -> int:
        url = f"/api/classrooms/{cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def filled(self, name="웹"):
        """회차 연결 하나와 006의 옛 행 하나가 있는 강좌."""
        cid = self.classroom(name)
        sid = self.session(cid)
        res = attach_pdf(self.prof, cid, sid, real_pdf(2))
        assert res.status_code == 200, res.text
        with self.world.db() as db:
            add_pdf(db, cid, sid)
        return cid, sid

    def count(self, table, cid) -> int:
        with self.world.db() as db:
            return db.execute(f"SELECT COUNT(*) FROM {table} WHERE classroom_id = ?", (cid,)).fetchone()[0]

    def counts(self, cid):
        return [self.count(t, cid) for t in ("course_pdfs", "session_pdf_links", "session_pdfs")]

    def files(self, cid):
        folder = self.store.root / str(cid)
        return sorted(p.relative_to(folder).parts[0] for p in folder.rglob("*.pdf")) if folder.exists() else []


@pytest.fixture
def env(world):
    return Env(world)


def test_회차를_지우면_연결과_회차_PDF만_없어지고_원본은_남는다(env):
    cid, sid = env.filled()
    other = env.filled("다른")[0]
    assert len(env.files(cid)) == 2
    res = env.prof.delete(f"/api/classrooms/{cid}/sessions/{sid}", headers=ORIGIN)
    assert res.status_code == 204, res.text
    assert env.counts(cid) == [1, 0, 0]
    assert len(env.files(cid)) == 1 and env.files(cid)[0] != "slices"
    assert env.counts(other) == [1, 1, 1] and len(env.files(other)) == 2


def test_강좌를_지우면_행과_파일이_모두_없어진다(env):
    cid, _ = env.filled()
    other = env.filled("다른")[0]
    res = env.prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹"}, headers=ORIGIN)
    assert res.status_code == 200, res.text
    assert env.counts(cid) == [0, 0, 0]
    assert not (env.store.root / str(cid)).exists()
    assert env.counts(other) == [1, 1, 1] and len(env.files(other)) == 2


def test_c11_보관_6개월_정리가_행과_파일을_지운다(env):
    cid, _ = env.filled()
    archive(env.prof, cid)
    env.world.clock.set(DUE + timedelta(days=1))
    db = env.world.db()
    try:
        purge.purge_due(db, env.world.clock.now(), env.world.settings.pdf_root)
    finally:
        db.close()
    assert env.counts(cid) == [0, 0, 0]
    assert not (env.store.root / str(cid)).exists()
