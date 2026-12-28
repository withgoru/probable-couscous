"""006 T009: 회차의 슬라이드 PDF 올리기·바꾸기·지우기·내려받기(AC7, C3, C5, C6)."""

import dataclasses
import json
import os
from datetime import UTC, datetime
from pathlib import Path

import pytest
from attendance_world import act, entered_student
from conftest import BASE, ORIGIN, FakeProvider, World
from fastapi.testclient import TestClient

from app import publish_pdf
from app.authz import registered_routes
from app.clock import ManualClock
from app.config import Settings
from app.main import create_app
from app.publish_pdf import PdfChoiceError, resolve_pdf

PDF = b"%PDF-1.7\n%fake slides\n" + b"x" * 100
HEADERS = {"Content-Type": "application/pdf", **ORIGIN}
NOT_PDF = "PDF 파일만 올릴 수 있습니다(최대 100MB)."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


@pytest.fixture
def world(tmp_path):
    clock = ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC))
    settings = Settings(
        base_url=BASE,
        professor_github_ids=(101, 202),
        github_client_id="cid",
        github_client_secret="secret",
        server_secret="s",
        database_path=tmp_path / "app.db",
        client_dist=tmp_path / "none",
    )
    app = create_app(settings, clock=clock, auth_provider=FakeProvider(), start_mail_worker=False)
    with TestClient(app, base_url=BASE):
        yield World(app=app, clock=clock, settings=settings)


def setup(world, owner="kim"):
    prof = world.client(owner)
    cid = prof.post("/api/classrooms", json={"name": "웹"}, headers=ORIGIN).json()["id"]
    sid = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "1회차"}, headers=ORIGIN).json()["id"]
    return prof, cid, sid


def url(cid, sid):
    return f"/api/classrooms/{cid}/sessions/{sid}/pdf"


def put(client, cid, sid, data=PDF, filename="slides.pdf", headers=HEADERS):
    return client.put(url(cid, sid), params={"filename": filename}, content=data, headers=headers)


def pdf_root(world) -> Path:
    return world.settings.database_path.parent / "pdfs"


def rows(world, sid):
    with world.db() as db:
        return [dict(r) for r in db.execute("SELECT * FROM session_pdfs WHERE session_id = ? ORDER BY id", (sid,))]


def events(world, cid, kind):
    with world.db() as db:
        return [dict(r) for r in db.execute("SELECT * FROM events WHERE classroom_id = ? AND type = ?", (cid, kind))]


def files(world):
    return sorted(p for p in pdf_root(world).rglob("*") if p.is_file()) if pdf_root(world).exists() else []


# ---- 올리기


def test_upload_stores_the_file_and_the_row_and_records_numbers_only(world):
    prof, cid, sid = setup(world)
    world.clock.advance(minutes=5)
    res = put(prof, cid, sid, filename="3주차 슬라이드.pdf")
    assert res.status_code == 200, res.text
    pdf = res.json()["pdf"]
    assert pdf == {
        "id": pdf["id"],
        "original_name": "3주차 슬라이드.pdf",
        "size_bytes": len(PDF),
        "uploaded_at": "2026-03-01T09:05:00+00:00",
    }
    assert (pdf_root(world) / str(cid) / f"{pdf['id']}.pdf").read_bytes() == PDF
    [row] = rows(world, sid)
    assert row["removed_at"] is None and row["classroom_id"] == cid
    [event] = events(world, cid, "pdf_uploaded")
    assert json.loads(event["payload"]) == {"session_id": sid, "pdf_id": pdf["id"]}  # 파일 이름 없이 번호만


def test_the_smallest_valid_pdf_is_the_five_byte_header(world):
    prof, cid, sid = setup(world)
    assert put(prof, cid, sid, data=b"%PDF-").status_code == 200
    for bad in (b"%PDF", b"", b"hello", b"PK\x03\x04", b" %PDF-1.4", b"%pdf-1.4"):
        res = put(prof, cid, sid, data=bad)
        assert res.status_code == 422, bad
        assert res.json()["detail"] == NOT_PDF
    assert len(rows(world, sid)) == 1  # 처음 것 하나만


def test_size_limit_boundary_and_message(world, tmp_path):
    settings = dataclasses.replace(world.settings, pdf_max_bytes=1000)
    app = create_app(settings, clock=world.clock, auth_provider=FakeProvider(), start_mail_worker=False)
    with TestClient(app, base_url=BASE):
        small = World(app=app, clock=world.clock, settings=settings)
        prof, cid, sid = setup(small)
        exact = b"%PDF-" + b"x" * 995
        assert put(prof, cid, sid, data=exact).status_code == 200
        res = put(prof, cid, sid, data=exact + b"x")
        assert res.status_code == 413
        assert res.json()["detail"] == "PDF 파일만 올릴 수 있습니다(최대 1000바이트)."
        assert len(rows(small, sid)) == 1
        assert [p.name for p in (tmp_path / "pdfs").rglob("*") if p.is_file()] == [f"{rows(small, sid)[0]['id']}.pdf"]
        assert not (tmp_path / "pdfs" / ".uploads").exists()  # 임시 파일 폴더도 남지 않는다


def test_default_limit_is_exactly_30mb(world):
    prof, cid, sid = setup(world)
    exact = b"%PDF-" + b"x" * (100 * 1024 * 1024 - 5)
    assert put(prof, cid, sid, data=exact).status_code == 200
    res = put(prof, cid, sid, data=exact + b"x")
    assert res.status_code == 413 and res.json()["detail"] == NOT_PDF
    assert len(rows(world, sid)) == 1


def test_default_limit_is_shown_in_megabytes(world):
    prof, cid, sid = setup(world)
    assert put(prof, cid, sid, data=b"hello").json()["detail"] == NOT_PDF


def test_filename_is_kept_short_and_without_folders(world):
    prof, cid, sid = setup(world)
    name = put(prof, cid, sid, filename="C:\\Users\\kim\\강의/3주차 " + "가" * 300 + ".pdf").json()["pdf"]["original_name"]
    assert "/" not in name and "\\" not in name and name.startswith("3주차") and len(name) <= 120 and name.endswith(".pdf")
    assert put(prof, cid, sid, filename="").json()["pdf"]["original_name"] == "slides.pdf"
    assert put(prof, cid, sid, filename="a\x00b\nc.pdf").json()["pdf"]["original_name"] == "abc.pdf"


def test_upload_works_in_any_session_status(world):
    prof, cid, sid = setup(world)
    for status in ("scheduled", "live", "ended"):
        with world.db() as db:
            db.execute("UPDATE class_sessions SET status = ? WHERE id = ?", (status, sid))
        assert put(prof, cid, sid).status_code == 200, status


# ---- 바꾸기·지우기


def test_replacing_marks_the_old_row_removed_and_swaps_the_file(world):
    prof, cid, sid = setup(world)
    first = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]
    world.clock.advance(minutes=1)
    second = put(prof, cid, sid, data=PDF + b"BB", filename="new.pdf").json()["pdf"]
    assert second["id"] != first["id"]
    old, new = rows(world, sid)
    assert old["removed_at"] == "2026-03-01T09:01:00+00:00" and new["removed_at"] is None
    assert [p.name for p in files(world)] == [f"{second['id']}.pdf"]
    assert prof.get(url(cid, sid)).content == PDF + b"BB"
    assert len(events(world, cid, "pdf_uploaded")) == 2


def test_delete_removes_the_live_pdf_and_its_file(world):
    prof, cid, sid = setup(world)
    pdf = put(prof, cid, sid).json()["pdf"]
    world.clock.advance(minutes=2)
    res = prof.delete(url(cid, sid), headers=ORIGIN)
    assert res.status_code == 204
    [row] = rows(world, sid)
    assert row["removed_at"] == "2026-03-01T09:02:00+00:00"
    assert files(world) == []
    [event] = events(world, cid, "pdf_removed")
    assert json.loads(event["payload"]) == {"session_id": sid, "pdf_id": pdf["id"]}
    assert prof.get(url(cid, sid)).status_code == 404
    assert put(prof, cid, sid).status_code == 200  # 지운 뒤 다시 올릴 수 있다


def test_delete_without_a_pdf_is_404_with_a_message(world):
    prof, cid, sid = setup(world)
    res = prof.delete(url(cid, sid), headers=ORIGIN)
    assert res.status_code == 404 and res.json()["detail"] == "이 회차에 올린 PDF가 없습니다."
    assert events(world, cid, "pdf_removed") == []


def test_a_failed_save_leaves_the_old_pdf_and_no_new_row(world, monkeypatch):
    prof, cid, sid = setup(world)
    first = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]

    def boom(*_args):
        raise OSError("disk full")

    monkeypatch.setattr(publish_pdf.os, "replace", boom)
    res = put(prof, cid, sid, data=PDF + b"B")
    assert res.status_code == 500 and res.json()["detail"] == "올리지 못했습니다. 다시 올려 주세요."
    [row] = rows(world, sid)
    assert row["id"] == first["id"] and row["removed_at"] is None
    assert [p.name for p in files(world)] == [f"{first['id']}.pdf"]
    monkeypatch.undo()
    assert prof.get(url(cid, sid)).content == PDF + b"A"


# ---- 내려받기(교수 미리보기)


def test_professor_gets_the_pdf_with_safe_headers(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid, filename="3주차.pdf")
    res = prof.get(url(cid, sid))
    assert res.status_code == 200 and res.content == PDF
    assert res.headers["content-type"] == "application/pdf"
    assert res.headers["content-disposition"].startswith("inline")
    assert res.headers["x-content-type-options"] == "nosniff"
    assert "no-store" in res.headers["cache-control"] and "private" in res.headers["cache-control"]
    assert "sandbox" in res.headers["content-security-policy"]


def test_missing_file_is_410_and_no_pdf_is_404(world):
    prof, cid, sid = setup(world)
    assert prof.get(url(cid, sid)).status_code == 404
    pdf = put(prof, cid, sid).json()["pdf"]
    (pdf_root(world) / str(cid) / f"{pdf['id']}.pdf").unlink()
    res = prof.get(url(cid, sid))
    assert res.status_code == 410 and "다시 올려" in res.json()["detail"]


def test_a_session_of_another_classroom_is_not_found(world):
    prof, _cid, sid = setup(world)
    other = prof.post("/api/classrooms", json={"name": "다른"}, headers=ORIGIN).json()["id"]
    assert put(prof, other, sid).status_code == 404
    assert prof.get(url(other, sid)).status_code == 404
    assert prof.delete(url(other, sid), headers=ORIGIN).status_code == 404
    assert rows(world, sid) == []


# ---- 권한과 학생에게 보이지 않음


def test_students_other_professors_and_anonymous_are_refused(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    student = entered_student(world, prof, cid, "a@univ.ac.kr")
    other_prof = world.client("lee")
    anonymous = world.client()
    for res in (put(other_prof, cid, sid), other_prof.delete(url(cid, sid), headers=ORIGIN), other_prof.get(url(cid, sid))):
        assert res.status_code == 403, res.text
        assert res.json()["detail"] == NO_PERMISSION
    # 학생은 교수 로그인이 아니라서 로그인 안내로 거절된다(묶음 올리기와 같다)
    for res in (put(student, cid, sid), student.delete(url(cid, sid), headers=ORIGIN), student.get(url(cid, sid))):
        assert res.status_code in (401, 403), res.text
    assert put(anonymous, cid, sid).status_code == 401
    assert anonymous.get(url(cid, sid)).status_code == 401
    assert len(rows(world, sid)) == 1


def test_the_owner_can_still_read_the_pdf_of_an_archived_classroom(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    with world.db() as db:
        db.execute("UPDATE classrooms SET status = 'archived' WHERE id = ?", (cid,))
    assert prof.get(url(cid, sid)).content == PDF  # 공개 기록 보기와 같은 읽기 권한(publish.read)
    assert world.client("lee").get(url(cid, sid)).status_code == 403


@pytest.mark.constitution
def test_c3_an_uploaded_pdf_reaches_no_student_before_publishing(world):
    prof, cid, sid = setup(world)
    pdf = put(prof, cid, sid, filename="비밀슬라이드.pdf").json()["pdf"]
    student = entered_student(world, prof, cid, "b@univ.ac.kr")
    assert act(prof, cid, sid, "start").status_code == 200  # 수업 중에도 학생에게 PDF는 보이지 않는다
    # 학생이 받는 회차·수업 상태 어디에도 PDF의 흔적이 없다
    seen = [
        student.get(f"/api/class/{cid}/sessions"),
        student.get(f"/api/class/{cid}/sessions/{sid}/live"),
    ]
    assert [res.status_code for res in seen] == [200, 200]  # 학생이 실제로 받는 회차 목록과 수업 상태
    for res in seen:
        assert "비밀슬라이드" not in res.text and "pdf" not in res.text.lower(), res.request.url
    # 학생에게 열린 묶음 경로로도, 저장 경로를 흉내 내도 받을 수 없다
    for path in (
        f"/decks/{pdf['id']}/",
        f"/decks/../pdfs/{cid}/{pdf['id']}.pdf",
        f"/pdfs/{cid}/{pdf['id']}.pdf",
        f"/api/classrooms/{cid}/pdfs/{pdf['id']}",
    ):
        res = student.get(path)
        assert PDF not in res.content, path
    # PDF를 내보내는 경로는 이 라우트들뿐이고, 모두 교수 권한을 건다
    pdf_routes = sorted(route for route in registered_routes(world.app) if "pdf" in route[1].lower())
    assert pdf_routes == [
        ("DELETE", "/api/classrooms/{classroom_id}/pdfs/{pdf_id}"),
        ("DELETE", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
        ("GET", "/api/classrooms/{classroom_id}/pdfs"),
        ("GET", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
        ("POST", "/api/classrooms/{classroom_id}/pdfs"),
        ("PUT", "/api/classrooms/{classroom_id}/pdfs/{pdf_id}"),
        ("PUT", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
    ]


# ---- 공개 요청의 PDF 선택(서버 쪽 확인 상자, AC12)


def test_choosing_a_pdf_needs_the_notes_confirmation_and_the_current_pdf(world):
    prof, cid, sid = setup(world)
    first = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]
    with world.db() as db:
        assert resolve_pdf(db, cid, sid, None, False) is None  # PDF를 고르지 않으면 확인이 필요 없다
        assert resolve_pdf(db, cid, sid, None, True) is None
        assert resolve_pdf(db, cid, sid, first["id"], True)["id"] == first["id"]
        with pytest.raises(PdfChoiceError) as err:
            resolve_pdf(db, cid, sid, first["id"], False)
        assert err.value.kind == "not_confirmed"
    second = put(prof, cid, sid, data=PDF + b"B").json()["pdf"]  # 바꾸면 이전 확인은 쓸 수 없다
    with world.db() as db:
        with pytest.raises(PdfChoiceError) as err:
            resolve_pdf(db, cid, sid, first["id"], True)
        assert err.value.kind == "not_current"
        with pytest.raises(PdfChoiceError) as err:
            resolve_pdf(db, cid, sid, second["id"], False)
        assert err.value.kind == "not_confirmed"
        assert resolve_pdf(db, cid, sid, second["id"], True)["id"] == second["id"]
    prof.delete(url(cid, sid), headers=ORIGIN)
    with world.db() as db:
        for bad in (second["id"], 999_999, 0, -1):
            with pytest.raises(PdfChoiceError) as err:
                resolve_pdf(db, cid, sid, bad, True)
            assert err.value.kind == "not_current"


def test_choosing_a_pdf_of_another_session_or_classroom_is_not_current(world):
    prof, cid, sid = setup(world)
    sid2 = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "2회차"}, headers=ORIGIN).json()["id"]
    mine = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]
    with world.db() as db:
        with pytest.raises(PdfChoiceError):
            resolve_pdf(db, cid, sid2, mine["id"], True)
        with pytest.raises(PdfChoiceError):
            resolve_pdf(db, cid + 1, sid, mine["id"], True)


def test_the_store_uses_no_path_made_of_user_input(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid, filename="../../etc/passwd.pdf")
    assert [p.relative_to(pdf_root(world)).parts[0] for p in files(world)] == [str(cid)]
    assert all(p.suffix == ".pdf" and p.stem.isdigit() for p in files(world))
    assert os.listdir(pdf_root(world)) == [str(cid)]


# ---- 변형 검사에서 드러난 경계


def test_filename_edges(world):
    prof, cid, sid = setup(world)

    def name(raw):
        return put(prof, cid, sid, filename=raw).json()["pdf"]["original_name"]

    assert name("a\\b.pdf") == "b.pdf"
    assert name("  a.pdf  ") == "a.pdf"
    assert name("   ") == "slides.pdf"
    assert put(prof, cid, sid, filename=None).json()["pdf"]["original_name"] == "slides.pdf"
    assert name("x" * 120) == "x" * 120
    cut = name("y" * 121)
    assert cut == "y" * 120
    assert name("가" * 130 + ".PDF") == "가" * 116 + ".pdf"  # 대문자 접미사도 PDF 이름으로 남는다
    assert name("나" * 130 + ".txt") == "나" * 120  # 다른 접미사는 붙이지 않는다


def test_cut_name_does_not_end_with_a_space(world):
    prof, cid, sid = setup(world)
    raw = "a" * 115 + " " + "b" * 30 + ".pdf"  # 116번째 글자(공백)에서 잘린다
    name = put(prof, cid, sid, filename=raw).json()["pdf"]["original_name"]
    assert name == "a" * 115 + ".pdf" and not name.endswith(" ")


def test_chunked_upload_without_a_length_is_stopped_at_the_limit(world, tmp_path):
    settings = dataclasses.replace(world.settings, pdf_max_bytes=1000)
    app = create_app(settings, clock=world.clock, auth_provider=FakeProvider(), start_mail_worker=False)
    with TestClient(app, base_url=BASE):
        small = World(app=app, clock=world.clock, settings=settings)
        prof, cid, sid = setup(small)

        def chunks(total):
            yield b"%PDF-"
            for _ in range(total // 100):
                yield b"x" * 100

        res = prof.put(url(cid, sid), content=chunks(2000), headers=HEADERS)
        assert res.status_code == 413
        assert res.json()["detail"] == "PDF 파일만 올릴 수 있습니다(최대 1000바이트)."
        assert rows(small, sid) == [] and files(small) == [] and not (tmp_path / "pdfs" / ".uploads").exists()
        ok = prof.put(url(cid, sid), content=chunks(800), headers=HEADERS)
        assert ok.status_code == 200


def test_delete_removes_the_empty_classroom_folder(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    prof.delete(url(cid, sid), headers=ORIGIN)
    assert not (pdf_root(world) / str(cid)).exists()


def test_a_failure_after_the_file_was_moved_leaves_no_file_and_keeps_the_old_pdf(world, monkeypatch):
    prof, cid, sid = setup(world)
    first = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]

    def boom(*_args, **_kw):
        raise RuntimeError("event failed")

    monkeypatch.setattr(publish_pdf, "record_event", boom)
    res = put(prof, cid, sid, data=PDF + b"B")
    assert res.status_code == 500
    [row] = rows(world, sid)
    assert row["id"] == first["id"] and row["removed_at"] is None
    assert [p.name for p in files(world)] == [f"{first['id']}.pdf"]  # 옮겨 둔 새 파일은 지워졌다


def test_events_name_the_professor(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    prof.delete(url(cid, sid), headers=ORIGIN)
    for kind in ("pdf_uploaded", "pdf_removed"):
        [event] = events(world, cid, kind)
        assert (event["actor_kind"], event["actor_ref"]) == ("professor", 101)


def test_confirmation_must_be_exactly_true_and_current_is_checked_first(world):
    prof, cid, sid = setup(world)
    old = put(prof, cid, sid, data=PDF + b"A").json()["pdf"]
    new = put(prof, cid, sid, data=PDF + b"B").json()["pdf"]
    with world.db() as db:
        with pytest.raises(PdfChoiceError) as err:
            resolve_pdf(db, cid, sid, new["id"], 1)  # type: ignore[arg-type]
        assert err.value.kind == "not_confirmed"
        with pytest.raises(PdfChoiceError) as err:
            resolve_pdf(db, cid, sid, old["id"], False)  # 바뀐 PDF이고 확인도 없으면 먼저 "지금 PDF가 아님"
        assert err.value.kind == "not_current"


def test_pdf_root_follows_data_dir(tmp_path):
    assert Settings(data_dir=tmp_path / "d").pdf_root == tmp_path / "d" / "pdfs"
    assert Settings(database_path=tmp_path / "x" / "app.db").pdf_root == tmp_path / "x" / "pdfs"


def test_a_missing_session_gets_the_session_message(world):
    prof, cid, _ = setup(world)
    assert prof.get(url(cid, 999_999)).json()["detail"] == "찾을 수 없는 회차입니다."
