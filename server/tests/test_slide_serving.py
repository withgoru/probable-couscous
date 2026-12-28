"""011 T016: 수업용 회차 PDF `GET /api/class/{강좌}/sessions/{회차}/slides/{연결}.pdf`(AC5, AC15, AC21, C3, C5, C8).

plan의 표:
- 살아 있는 `as_slides=1` 연결이고 공개: 교수·입장한 학생 200/206, `private, max-age=31536000, immutable`
- 비공개, 수업 중: 교수·입장한 학생, `private, no-store`
- 비공개, 수업 밖: 교수만, `private, no-store`
- 그 밖(다른 강좌·회차, 지운 연결, `as_slides=0`): 404 `no-store`
"""

import pytest
from assistant_world import assistant_client, seed_assistant
from attendance_world import entered_student
from conftest import ORIGIN
from course_pdf_world import NOW, add_course_pdf, add_link, real_pdf

from app import authz

LONG = "private, max-age=31536000, immutable"
NO_STORE = "private, no-store"
DATA = real_pdf(2, "SLICE")


class Env:
    def __init__(self, world):
        self.world = world
        self.prof = world.client("kim")
        self.cid = self.classroom("웹")
        self.sid = self.session(self.cid)
        self.store = world.app.state.pdf_store
        self.link = self.add(self.cid, self.sid)

    def classroom(self, name) -> int:
        return self.prof.post("/api/classrooms", json={"name": name}, headers=ORIGIN).json()["id"]

    def session(self, cid, title="1회차") -> int:
        url = f"/api/classrooms/{cid}/sessions"
        return self.prof.post(url, json={"title": title}, headers=ORIGIN).json()["id"]

    def add(self, cid, sid, as_slides=1, status="ready") -> int:
        """원본과 연결을 넣고 회차 PDF 파일을 둔다(수업 슬라이드로 고르는 API는 T017)."""
        with self.world.db() as db:
            pdf = add_course_pdf(
                db, self.store, cid, b"%PDF-ORIGINAL", page_count=2,
                backfill_status="ready",
            )
            link = add_link(
                db, cid, sid, pdf, 1, 2, as_slides=as_slides, backfill_status=status,
                slice_bytes=len(DATA) if status == "ready" else None,
            )
        path = self.store.slice_path(cid, link)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(DATA)
        return link

    def set(self, sql, *args):
        with self.world.db() as db:
            db.execute(sql, args)

    def publish(self, on=True, link=None):
        self.set("UPDATE session_pdf_links SET public = ? WHERE id = ?", int(on), link or self.link)

    def status(self, value):
        self.set("UPDATE class_sessions SET status = ? WHERE id = ?", value, self.sid)

    def student(self, email="lee@x.kr", cid=None):
        return entered_student(self.world, self.prof, cid or self.cid, email)

    def url(self, link=None, sid=None, cid=None):
        return f"/api/class/{cid or self.cid}/sessions/{sid or self.sid}/slides/{link or self.link}.pdf"


@pytest.fixture
def env(world):
    return Env(world)


def test_교수는_비공개_회차_PDF를_수업_밖에서도_받는다(env):
    res = env.prof.get(env.url())
    assert res.status_code == 200 and res.content == DATA
    assert res.headers["content-type"] == "application/pdf"
    assert res.headers["cache-control"] == NO_STORE
    assert res.headers["content-security-policy"] == "sandbox"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["accept-ranges"] == "bytes"
    assert "filename" not in res.headers.get("content-disposition", "")  # 원본 파일 이름을 내지 않는다


@pytest.mark.constitution
@pytest.mark.parametrize(
    ("public", "status", "code", "cache"),
    [
        (True, "scheduled", 200, LONG),
        (True, "live", 200, LONG),
        (True, "ended", 200, LONG),
        (False, "live", 200, NO_STORE),
        (False, "scheduled", 404, "no-store"),
        (False, "ended", 404, "no-store"),
    ],
)
def test_학생은_공개이거나_수업_중일_때만_받는다(env, public, status, code, cache):
    student = env.student()
    env.publish(public)
    env.status(status)
    res = student.get(env.url())
    assert res.status_code == code
    assert res.headers["cache-control"] == cache
    professor = env.prof.get(env.url())
    assert professor.status_code == 200
    assert professor.headers["cache-control"] == (LONG if public else NO_STORE)


def test_부분_요청을_받고_범위를_넘으면_416이다(env):
    env.publish()
    res = env.prof.get(env.url(), headers={"Range": "bytes=0-9"})
    assert res.status_code == 206 and res.content == DATA[:10]
    assert res.headers["content-range"] == f"bytes 0-9/{len(DATA)}"
    assert res.headers["cache-control"] == LONG
    assert res.headers["content-security-policy"] == "sandbox"
    assert env.prof.get(env.url(), headers={"Range": f"bytes={len(DATA)}-"}).status_code == 416


def test_If_Range가_같으면_206_다르면_전체를_준다(env):
    etag = env.prof.get(env.url()).headers["etag"]
    same = env.prof.get(env.url(), headers={"Range": "bytes=0-9", "If-Range": etag})
    assert same.status_code == 206 and same.content == DATA[:10]
    other = env.prof.get(env.url(), headers={"Range": "bytes=0-9", "If-Range": '"other"'})
    assert other.status_code == 200 and other.content == DATA


def assert_gone(res):
    assert res.status_code == 404, res.text
    assert res.headers["cache-control"] == "no-store"


@pytest.mark.constitution
def test_공개용_연결과_지운_연결은_없는_것과_같다(env):
    public_only = env.add(env.cid, env.session(env.cid, "2회차"), as_slides=0)
    second = env.session(env.cid, "3회차")
    removed = env.add(env.cid, second)
    env.set("UPDATE session_pdf_links SET removed_at = ? WHERE id = ?", NOW, removed)
    with env.world.db() as db:
        sid = {r["id"]: r["session_id"] for r in db.execute("SELECT id, session_id FROM session_pdf_links")}
    assert_gone(env.prof.get(env.url(public_only, sid[public_only])))
    assert_gone(env.prof.get(env.url(removed, second)))


def test_지운_원본의_연결은_없는_것과_같다(env):
    env.set("UPDATE course_pdfs SET removed_at = ?", NOW)
    assert_gone(env.prof.get(env.url()))


@pytest.mark.constitution
def test_다른_강좌와_회차의_번호로는_받지_못한다(env):
    other_cid = env.classroom("다른 강좌")
    other_sid = env.session(other_cid)
    other = env.add(other_cid, other_sid)
    sid2 = env.session(env.cid, "2회차")
    assert_gone(env.prof.get(env.url(other)))  # 내 강좌 주소에 다른 강좌의 연결
    assert_gone(env.prof.get(env.url(other, other_sid)))
    assert_gone(env.prof.get(env.url(env.link, sid2)))  # 다른 회차의 연결
    assert_gone(env.prof.get(env.url(99999)))
    assert_gone(env.prof.get(env.url(2**70)))
    assert_gone(env.prof.get(env.url(sid=2**70)))


@pytest.mark.constitution
def test_다른_교수_다른_강좌_학생_익명은_거절한다(env):
    env.publish()
    other_cid = env.classroom("다른 강좌")
    outsider = env.student("out@x.kr", other_cid)
    assert env.world.client("lee").get(env.url()).status_code == 403
    assert outsider.get(env.url()).status_code == 403
    assert env.world.client().get(env.url()).status_code == 401


@pytest.mark.constitution
def test_조교는_공개_PDF도_받지_못한다(env):
    env.publish()
    env.status("live")
    _, token = seed_assistant(env.world, env.cid)
    res = assistant_client(env.world, env.cid, token).get(env.url())
    assert res.status_code == 403 and b"%PDF" not in res.content


@pytest.mark.constitution
def test_보관된_강좌의_학생은_공개_PDF도_받지_못한다(env):
    env.publish()
    student = env.student()
    assert student.get(env.url()).status_code == 200
    assert env.prof.post(f"/api/classrooms/{env.cid}/archive", headers=ORIGIN).status_code == 200
    res = student.get(env.url())
    assert res.status_code == 403 and b"%PDF" not in res.content
    assert env.prof.get(env.url()).status_code == 200


@pytest.mark.parametrize("status", ["pending", "unreadable"])
def test_준비되지_않은_회차_PDF는_주지_않는다(env, status):
    sid = env.session(env.cid, "2회차")
    link = env.add(env.cid, sid, status=status)
    res = env.prof.get(env.url(link, sid))
    assert res.status_code == (409 if status == "pending" else 410)
    assert res.headers["cache-control"] == "no-store"


def test_파일이_없으면_410이다(env):
    env.store.slice_path(env.cid, env.link).unlink()
    res = env.prof.get(env.url())
    assert res.status_code == 410 and res.headers["cache-control"] == "no-store"


@pytest.mark.constitution
def test_수업_경로에는_원본_PDF를_주는_길이_없다(env):
    found = (authz._path_and_dependant(r)[0] for r in authz._flatten(env.world.app.routes))
    paths = [p for p in found if p.startswith("/api/class/")]
    assert [p for p in paths if "pdf" in p] == ["/api/class/{classroom_id}/sessions/{session_id}/slides/{link_id}.pdf"]
    with env.world.db() as db:
        (pdf,) = db.execute("SELECT id FROM course_pdfs").fetchone()
    assert env.prof.get(f"/api/classrooms/{env.cid}/pdfs/{pdf}").status_code in (404, 405)  # 원본을 받는 길이 없다
