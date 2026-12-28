"""011 T008: 이전한 자료의 쪽수와 회차 PDF를 배경에서 채운다(AC26, AC16, C3, C13)."""

from datetime import UTC, datetime

import pytest
from course_pdf_world import NOW, add_course_pdf, add_link, pdf_bytes, row, texts
from pdf_fixtures import add_pages, save
from pypdf import PdfReader, PdfWriter

from app import pdf_jobs
from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate
from app.pdf_jobs import PdfBackfill
from app.pdf_slice import PdfError
from app.publish_pdf import PdfStore
from app.realtime import class_room


class Bus:
    def __init__(self):
        self.sent = []

    def publish(self, room, event):
        self.sent.append((room, event))


class Env:
    def __init__(self, tmp_path):
        self.tmp = tmp_path
        self.path = tmp_path / "app.db"
        self.store = PdfStore(tmp_path / "pdfs")
        self.bus = Bus()
        clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
        self.db = connect(self.path)
        migrate(self.db, MIGRATIONS_DIR, clock)
        self.job = PdfBackfill(lambda: connect(self.path), self.store, lambda: self.bus, clock)
        self.db.execute(
            "INSERT INTO professors(github_id, login, created_at) VALUES (1, 'p', ?)", (NOW,)
        )
        self.cid = self.db.execute(
            "INSERT INTO classrooms(owner_github_id, name, invite_token, created_at) "
            "VALUES (1, 'c', 'tokentokentokentoken', ?)",
            (NOW,),
        ).lastrowid
        self.sessions = 0

    def session(self) -> int:
        self.sessions += 1
        return self.db.execute(
            "INSERT INTO class_sessions(classroom_id, title, sort_order, created_at) VALUES (?, 's', ?, ?)",
            (self.cid, self.sessions, NOW),
        ).lastrowid

    def pdf(self, data, **extra) -> int:
        return add_course_pdf(self.db, self.store, self.cid, data, **extra)

    def link(self, pdf_id, first=1, last=None, **extra) -> int:
        return add_link(self.db, self.cid, self.session(), pdf_id, first, last, **extra)

    def status(self, table, row_id):
        return row(self.db, table, row_id)["backfill_status"]

    def slice(self, link_id):
        return self.store.slice_path(self.cid, link_id)

    def files(self):
        return sorted(p.relative_to(self.store.root).as_posix() for p in self.store.root.rglob("*") if p.is_file())


@pytest.fixture
def env(tmp_path):
    e = Env(tmp_path)
    yield e
    e.db.close()


def test_쪽수와_회차_PDF를_채우고_알린다(env):
    pdf = env.pdf(pdf_bytes(env.tmp, 3))
    link = env.link(pdf)
    sid = row(env.db, "session_pdf_links", link)["session_id"]

    env.job.run_once()

    assert row(env.db, "course_pdfs", pdf)["page_count"] == 3
    assert env.status("course_pdfs", pdf) == "ready"
    done = row(env.db, "session_pdf_links", link)
    assert (done["backfill_status"], done["last_page"]) == ("ready", 3)
    assert done["slice_bytes"] == env.slice(link).stat().st_size
    assert texts(env.slice(link)) == ["PAGE-1", "PAGE-2", "PAGE-3"]
    updated = [e for room, e in env.bus.sent if room == class_room(env.cid)]
    assert {"type": "session.updated", "session_id": sid, "status": "scheduled", "version": 0} in updated


def test_범위가_있으면_그_쪽만_담는다(env):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 5)), 2, 3)
    env.job.run_once()
    assert texts(env.slice(link)) == ["PAGE-2", "PAGE-3"]


def test_문서를_넘는_범위는_만들지_않는다(env):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 2)), 1, 3)
    env.job.run_once()
    done = row(env.db, "session_pdf_links", link)
    assert (done["backfill_status"], done["slice_bytes"]) == ("pending", None)
    assert not env.slice(link).exists()


def test_상한을_넘는_이전_파일도_처리한다(env):
    writer = PdfWriter()
    add_pages(writer, 501)
    link = env.link(env.pdf(save(writer, env.tmp / "long.pdf").read_bytes()))
    env.job.run_once()
    assert row(env.db, "session_pdf_links", link)["last_page"] == 501
    assert len(PdfReader(env.slice(link)).pages) == 501


def locked(tmp_path) -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=10, height=10)
    writer.encrypt("secret", algorithm="RC4-128")
    writer.write(tmp_path / "locked.pdf")
    return (tmp_path / "locked.pdf").read_bytes()


@pytest.mark.parametrize("kind", ["damaged", "locked", "missing"])
def test_읽을_수_없는_원본은_unreadable이고_다른_항목은_계속한다(env, kind):
    data = {"damaged": b"%PDF-1.4 broken", "locked": locked(env.tmp), "missing": None}[kind]
    bad = env.pdf(data)
    bad_link = env.link(bad)
    good_link = env.link(env.pdf(pdf_bytes(env.tmp, 1)))

    env.job.run_once()

    assert env.status("course_pdfs", bad) == "unreadable"
    assert env.status("session_pdf_links", bad_link) == "unreadable"
    assert not env.slice(bad_link).exists()
    assert env.status("session_pdf_links", good_link) == "ready"


def test_unreadable은_다시_시도하지_않고_한_번만_만든다(env, monkeypatch):
    bad = env.link(env.pdf(b"%PDF-1.4 broken"))
    good = env.link(env.pdf(pdf_bytes(env.tmp, 1)))
    env.job.run_once()

    def never(*args, **kwargs):
        raise AssertionError("다시 만들면 안 된다")

    monkeypatch.setattr(pdf_jobs.pdf_worker, "inspect_pdf", never)
    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", never)
    env.job.run_once()
    assert env.status("session_pdf_links", bad) == "unreadable"
    assert env.status("session_pdf_links", good) == "ready"


@pytest.mark.parametrize(
    ("code", "status"),
    [("io", "pending"), ("timeout", "unreadable"), ("memory", "unreadable"), ("unsupported", "unreadable")],
)
def test_일시_오류만_pending으로_남긴다(env, monkeypatch, code, status):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 1)))
    real = pdf_jobs.pdf_worker.slice_pdf

    def fail(*args, **kwargs):
        raise PdfError(code, "x")

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", fail)
    env.job.run_once()
    assert env.status("session_pdf_links", link) == status
    assert not [f for f in env.files() if "slices" in f]
    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", real)
    env.job.run_once()
    assert env.status("session_pdf_links", link) == ("ready" if code == "io" else status)


@pytest.mark.parametrize("table", ["session_pdf_links", "course_pdfs"])
def test_만드는_동안_연결이나_원본이_지워지면_옮기지_않는다(env, monkeypatch, table):
    pdf = env.pdf(pdf_bytes(env.tmp, 1))
    link = env.link(pdf)
    real = pdf_jobs.pdf_worker.slice_pdf

    def slice_then_remove(*args, **kwargs):
        result = real(*args, **kwargs)
        target = link if table == "session_pdf_links" else pdf
        env.db.execute(f"UPDATE {table} SET removed_at = ? WHERE id = ?", (NOW, target))
        return result

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", slice_then_remove)
    env.job.run_once()
    assert env.status("session_pdf_links", link) == "pending"
    assert not env.slice(link).exists()
    assert not [f for f in env.files() if "slices" in f]


def test_시작할_때_남은_임시_파일을_지우고_배경에서_만든다(env):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 1)))
    stale = env.slice(link).parent / ".dead.part"
    stale.parent.mkdir(parents=True)
    stale.write_bytes(b"half")
    env.job.start()
    try:
        assert env.job.wait_idle(20)
    finally:
        env.job.stop()
    assert not stale.exists()
    assert env.status("session_pdf_links", link) == "ready"


def test_서버를_시작하면_배경_생성이_함께_돈다(tmp_path):
    from conftest import BASE, FakeProvider
    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app

    settings = Settings(
        base_url=BASE, server_secret="s", database_path=tmp_path / "app.db", client_dist=tmp_path / "none"
    )
    app = create_app(settings, auth_provider=FakeProvider(), start_mail_worker=False, start_pdf_backfill=True)
    with TestClient(app, base_url=BASE):
        assert app.state.pdf_backfill.is_running()
    assert not app.state.pdf_backfill.is_running()


def test_만드는_동안_빈_폴더_정리가_돌아도_만든다(env, monkeypatch):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 1)))
    real = pdf_jobs.pdf_worker.slice_pdf

    def tidy_then_slice(*args, **kwargs):
        env.store.tidy(env.cid)  # 다른 요청이 해제·삭제 뒤에 빈 폴더를 치운다
        return real(*args, **kwargs)

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", tidy_then_slice)
    env.job.run_once()
    assert env.status("session_pdf_links", link) == "ready"


def test_기록에_실패하면_회차_PDF_파일을_남기지_않는다(env):
    link = env.link(env.pdf(pdf_bytes(env.tmp, 1)))
    env.db.execute(
        "CREATE TRIGGER fail_ready BEFORE UPDATE OF slice_bytes ON session_pdf_links "
        "BEGIN SELECT RAISE(ABORT, 'x'); END"
    )
    env.job.run_once()
    assert env.status("session_pdf_links", link) == "pending"
    assert not [f for f in env.files() if "slices" in f]
