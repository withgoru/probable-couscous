# ruff: noqa: F811  (다른 시험 파일의 픽스처를 인자로 받는다)
"""011 T012: 006 공개는 회차 PDF를 올린다(AC17~AC19, AC26, C2, C3)."""

from pathlib import Path

import pytest
from attendance_world import entered_student
from conftest import ORIGIN
from course_pdf_world import (
    add_course_pdf,
    add_link,
    attach_pdf,
    pdf_bytes,
    texts,
    upload_course_pdf,
)
from test_publish_preview import by_id
from test_publish_run import (
    FAILED,
    attempts,
    no_github_writes,
    pub,  # noqa: F401  (픽스처)
    publish,
    ready,
    refused,
    results,
    sel,
    settle,
    snapshot,
)

from app import pdf_jobs, publish_run
from app.pdf_slice import PdfError


def url(room):
    return f"/api/classrooms/{room.cid}/sessions/{room.sid}/pdf"


def linked(room, tmp_path, pages=4, first=2, last=3, marker="PAGE") -> int:
    res = attach_pdf(
        room.prof, room.cid, room.sid, pdf_bytes(tmp_path, pages, marker), "강의.pdf",
        first_page=first, last_page=last,
    )
    assert res.status_code == 200, res.text
    return res.json()["pdf"]["link_id"]


def published_pdf(fake_github) -> bytes:
    [path] = [p for p in fake_github.head_files() if p.endswith("/slides.pdf")]
    return fake_github.head_files()[path]


def go(pub, room, selection, **over):
    res = publish(room, selection, pdf_notes_confirmed=True, **over)
    assert res.status_code == 202, res.text
    return settle(pub, room, res.json()["attempt_id"])


def slice_file(room, link_id):
    return room.prof.app.state.pdf_store.slice_path(room.cid, link_id)


def test_올라가는_파일은_미리_본_회차_PDF이고_범위_밖_쪽이_없다(pub, fake_github, tmp_path):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    previewed = room.prof.get(url(room)).content

    assert go(pub, room, sel(pdf=link))["state"] == "succeeded"

    assert published_pdf(fake_github) == previewed
    assert texts(published_pdf(fake_github)) == ["PAGE-2", "PAGE-3"]
    for blob in fake_github.blobs.values():
        assert b"PAGE-1" not in blob and b"PAGE-4" not in blob


def test_미리보기는_쪽_범위와_회차_PDF_크기를_보인다(pub, tmp_path):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    cand = by_id(room.ok()["pdf"])[link]
    size = slice_file(room, link).stat().st_size
    assert cand["preview"] == {"name": "강의.pdf", "size_bytes": size, "first_page": 2, "last_page": 3}
    assert (cand["bytes"], cand["blocked"], cand["needs_notes_confirmation"]) == (size, None, True)


def test_확인_상자_없이는_422다(pub, fake_github, tmp_path):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    refused(publish(room, sel(pdf=link)), 422, "pdf_notes")
    no_github_writes(fake_github)


@pytest.mark.parametrize("change", ["range", "source"])
def test_범위나_원본이_바뀌면_stale이다(pub, fake_github, tmp_path, change):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    before = snapshot(room)
    if change == "range":
        linked(room, tmp_path, first=1, last=1)
    else:
        pdf_id = room.prof.get(f"/api/classrooms/{room.cid}/pdfs").json()["items"][0]["id"]
        res = room.prof.put(
            f"/api/classrooms/{room.cid}/pdfs/{pdf_id}", params={"filename": "b.pdf", "confirmed": "true"},
            content=pdf_bytes(tmp_path, 4, "NEW"), headers=ORIGIN,
        )
        assert res.status_code == 200, res.text
    res = publish(room, sel(pdf=link), snapshot=before, pdf_notes_confirmed=True)
    refused(res, 409, "stale")
    no_github_writes(fake_github)


def test_파일이_없으면_한_번_만들어_올린다(pub, fake_github, tmp_path):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    slice_file(room, link).unlink()
    assert go(pub, room, sel(pdf=link))["state"] == "succeeded"
    assert texts(published_pdf(fake_github)) == ["PAGE-2", "PAGE-3"]


def test_c3_만들_수_없으면_GitHub에_아무것도_보내지_않고_실패를_남긴다(pub, fake_github, tmp_path, monkeypatch):
    room, item = ready(pub)
    link = linked(room, tmp_path)
    selection = sel([item], pdf=link)
    seen = snapshot(room)
    slice_file(room, link).unlink()

    def fail(*args, **kwargs):
        raise PdfError("io", "x")

    monkeypatch.setattr(pdf_jobs.pdf_worker, "slice_pdf", fail)
    requests = len(fake_github.requests)
    payload = {"selection": selection, "snapshot": seen, "confirmed": True, "pdf_notes_confirmed": True}
    res = publish(room, selection, raw=payload)  # 도우미가 미리보기(GitHub 읽기)를 다시 부르지 않게

    assert res.status_code == 202, res.text
    assert len(fake_github.requests) == requests
    got = room.prof.get(
        f"/api/classrooms/{room.cid}/sessions/{room.sid}/publish/attempts/{res.json()['attempt_id']}"
    ).json()
    assert (got["state"], got["error_code"], got["message"]) == ("failed", "pdf_slice", FAILED)
    assert [(r["outcome"], r["error_kind"]) for r in results(pub)] == [("failed", "pdf_slice")]
    assert len(attempts(pub)) == 1
    no_github_writes(fake_github)


@pytest.mark.parametrize("state", ["unreadable", "out_of_range"])
def test_읽을_수_없거나_범위를_넘은_연결은_후보에서_막는다(pub, fake_github, tmp_path, state):
    room, _ = ready(pub)
    store = room.prof.app.state.pdf_store
    extra = {"page_count": 2, "backfill_status": "ready"} if state == "out_of_range" else {
        "backfill_status": "unreadable"
    }
    with pub.db() as db:
        pdf = add_course_pdf(db, store, room.cid, b"%PDF-broken", **extra)
        status = "pending" if state == "out_of_range" else "unreadable"
        link = add_link(db, room.cid, room.sid, pdf, 1, 3, backfill_status=status)
    cand = by_id(room.ok()["pdf"])[link]
    assert cand["blocked"] and cand["checked"] is False
    refused(publish(room, sel(pdf=link), pdf_notes_confirmed=True), 422, "pdf_blocked", cand["blocked"])
    assert attempts(pub) == []
    no_github_writes(fake_github)


def test_이전한_006_PDF는_지난번_선택이_유지되고_회차_PDF가_없으면_만들어_올린다(pub, fake_github, tmp_path):
    room, _ = ready(pub)
    store = room.prof.app.state.pdf_store
    with pub.db() as db:  # 0013이 옮긴 모양: 같은 번호, 쪽수와 회차 PDF 없음
        pdf = add_course_pdf(db, store, room.cid, pdf_bytes(tmp_path, 2, "OLD"), id=41)
        link = add_link(db, room.cid, room.sid, pdf, id=41)
    room.attempt({"items": [], "pdf": link, "deck": None, "quizzes": []}, at="2026-03-01T10:00:00+00:00")
    cand = by_id(room.ok()["pdf"])[link]
    assert (cand["checked"], cand["blocked"]) == (True, None)

    assert go(pub, room, sel(pdf=link))["state"] == "succeeded"
    assert texts(published_pdf(fake_github)) == ["OLD-1", "OLD-2"]


def test_회차_PDF가_상한을_넘으면_범위를_줄이라고_한다(pub, fake_github, tmp_path, monkeypatch):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    monkeypatch.setattr(publish_run, "MAX_BYTES", 10)
    refused(publish(room, sel(pdf=link), pdf_notes_confirmed=True), 422, "limit", publish_run.PDF_LIMIT)
    no_github_writes(fake_github)


def test_c12_상한을_넘는_회차_PDF는_읽지_않고_거절한다(pub, tmp_path, monkeypatch):
    room, _ = ready(pub)
    link = linked(room, tmp_path)
    payload = {"selection": sel(pdf=link), "snapshot": snapshot(room), "confirmed": True, "pdf_notes_confirmed": True}
    monkeypatch.setattr(publish_run, "MAX_BYTES", 10)
    real = Path.read_bytes

    def read_bytes(path):
        assert path != slice_file(room, link), "크기를 보기 전에 읽었다"
        return real(path)

    monkeypatch.setattr(Path, "read_bytes", read_bytes)
    refused(publish(room, sel(pdf=link), raw=payload), 422, "limit", publish_run.PDF_LIMIT)


@pytest.mark.constitution
def test_c2_PDF_공개물에_학생_데이터가_없다(pub, fake_github, tmp_path):
    room, item = ready(pub)
    entered_student(pub, room.prof, room.cid, "leak@univ.ac.kr")
    link = linked(room, tmp_path)
    assert go(pub, room, sel([item], pdf=link))["state"] == "succeeded"
    with pub.db() as db:
        nicknames = [r["nickname"] for r in db.execute("SELECT nickname FROM memberships")]
    assert nicknames
    for blob in fake_github.blobs.values():
        assert b"leak@univ.ac.kr" not in blob
        assert not any(n.encode() in blob for n in nicknames)


def test_묶음과_공개용_PDF를_함께_올린다(pub, fake_github, tmp_path):
    room, _ = ready(pub)
    link, deck = linked(room, tmp_path), room.deck()
    assert go(pub, room, sel(pdf=link, deck=deck))["state"] == "succeeded"
    paths = set(fake_github.head_files())
    assert any(p.endswith("/deck/index.html") for p in paths) and any(p.endswith("/slides.pdf") for p in paths)


def test_다른_강좌의_원본_번호로는_올릴_수_없다(pub, tmp_path):
    room, _ = ready(pub)
    other = room.prof.post("/api/classrooms", json={"name": "다른"}, headers=ORIGIN).json()["id"]
    assert upload_course_pdf(room.prof, other, pdf_bytes(tmp_path, 1)) > 0
    assert by_id(room.ok()["pdf"]) == {}
