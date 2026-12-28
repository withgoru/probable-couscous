"""006·011: 회차 PDF의 교수 미리 보기, 공개 요청의 PDF 선택 확인(AC12), 학생 격리(C3, C5).

올리기는 `test_course_pdfs.py`, 회차 연결은 `test_session_pdf_links.py`가 본다.
"""

import os
from datetime import UTC, datetime
from pathlib import Path

import pytest
from attendance_world import act, entered_student
from conftest import BASE, ORIGIN, FakeProvider, World
from course_pdf_world import attach_pdf, real_pdf
from fastapi.testclient import TestClient

from app.authz import registered_routes
from app.clock import ManualClock
from app.config import Settings
from app.main import create_app
from app.publish_pdf import PdfChoiceError, resolve_pdf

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


def put(client, cid, sid, data=None, filename="slides.pdf"):
    """강좌 PDF를 올려 회차에 연결한 응답."""
    return attach_pdf(client, cid, sid, data, filename)


def pdf_root(world) -> Path:
    return world.settings.database_path.parent / "pdfs"


def files(world):
    return sorted(p for p in pdf_root(world).rglob("*") if p.is_file()) if pdf_root(world).exists() else []


# ---- 교수 미리 보기


def test_professor_gets_the_pdf_with_safe_headers(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid, filename="3주차.pdf")
    res = prof.get(url(cid, sid))
    assert res.status_code == 200 and res.content.startswith(b"%PDF-")
    assert res.headers["content-type"] == "application/pdf"
    assert res.headers["content-disposition"] == "inline; filename*=utf-8''3%EC%A3%BC%EC%B0%A8.pdf"
    assert res.headers["cache-control"] == "private, no-store"
    assert res.headers["x-content-type-options"] == "nosniff"
    assert res.headers["content-security-policy"] == "sandbox"


def test_missing_file_is_410_and_no_pdf_is_404(world):
    prof, cid, sid = setup(world)
    res = prof.get(url(cid, sid))
    assert res.status_code == 404 and res.json()["detail"] == "이 회차에 연결한 PDF가 없습니다."
    put(prof, cid, sid)
    [slice_file] = pdf_root(world).glob("*/slices/*.pdf")
    slice_file.unlink()
    res = prof.get(url(cid, sid))
    assert res.status_code == 410 and res.json()["detail"] == "PDF 파일을 찾을 수 없습니다. 다시 올려 주세요."


def test_a_session_of_another_classroom_is_not_found(world):
    prof, _cid, sid = setup(world)
    other = prof.post("/api/classrooms", json={"name": "다른"}, headers=ORIGIN).json()["id"]
    assert prof.put(url(other, sid), json={"pdf_id": 1}, headers=ORIGIN).status_code == 404
    assert prof.get(url(other, sid)).status_code == 404
    assert prof.delete(url(other, sid), headers=ORIGIN).status_code == 404
    assert files(world) == []


def test_students_other_professors_and_anonymous_are_refused(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    student = entered_student(world, prof, cid, "a@univ.ac.kr")
    other_prof = world.client("lee")
    anonymous = world.client()
    body = {"pdf_id": 1}
    for who in (other_prof, student, anonymous):
        results = (
            who.put(url(cid, sid), json=body, headers=ORIGIN),
            who.delete(url(cid, sid), headers=ORIGIN),
            who.get(url(cid, sid)),
        )
        for res in results:
            assert res.status_code in (401, 403), res.text
    assert other_prof.get(url(cid, sid)).json()["detail"] == NO_PERMISSION
    assert anonymous.get(url(cid, sid)).status_code == 401
    assert len(files(world)) == 2  # 원본과 회차 PDF가 그대로다


def test_the_owner_can_still_read_the_pdf_of_an_archived_classroom(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid)
    with world.db() as db:
        db.execute("UPDATE classrooms SET status = 'archived' WHERE id = ?", (cid,))
    assert prof.get(url(cid, sid)).content.startswith(b"%PDF-")  # 공개 기록 보기와 같은 읽기 권한(publish.read)
    assert world.client("lee").get(url(cid, sid)).status_code == 403


@pytest.mark.constitution
def test_c3_an_uploaded_pdf_reaches_no_student_before_publishing(world):
    prof, cid, sid = setup(world)
    pdf = put(prof, cid, sid, filename="비밀슬라이드.pdf").json()["pdf"]
    secret = prof.get(url(cid, sid)).content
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
        f"/decks/{pdf['link_id']}/",
        f"/decks/../pdfs/{cid}/{pdf['pdf_id']}.pdf",
        f"/pdfs/{cid}/{pdf['pdf_id']}.pdf",
        f"/api/classrooms/{cid}/pdfs/{pdf['pdf_id']}",
        f"/api/class/{cid}/sessions/{sid}/slides/{pdf['link_id']}.pdf",  # 공개용 연결은 수업 경로에 없다(011)
    ):
        res = student.get(path)
        assert secret not in res.content and b"%PDF" not in res.content, path
    # PDF를 내보내는 경로는 이 라우트들뿐이다. 수업 슬라이드 경로(`/api/class/…`)만 학생도 쓰고 `as_slides` 연결만 준다
    pdf_routes = sorted(route for route in registered_routes(world.app) if "pdf" in route[1].lower())
    assert pdf_routes == [
        ("DELETE", "/api/classrooms/{classroom_id}/pdfs/{pdf_id}"),
        ("DELETE", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
        ("GET", "/api/class/{classroom_id}/sessions/{session_id}/slides/{link_id}.pdf"),
        ("GET", "/api/classrooms/{classroom_id}/pdfs"),
        ("GET", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
        ("POST", "/api/classrooms/{classroom_id}/pdfs"),
        ("PUT", "/api/classrooms/{classroom_id}/pdfs/{pdf_id}"),
        ("PUT", "/api/classrooms/{classroom_id}/sessions/{session_id}/pdf"),
    ]


# ---- 공개 요청의 PDF 선택(서버 쪽 확인 상자, AC12). 후보 번호는 연결 번호다


def linked(prof, cid, sid, marker="A") -> int:
    return put(prof, cid, sid, data=real_pdf(1, marker)).json()["pdf"]["link_id"]


def kind_of(world, *args) -> str:
    with world.db() as db, pytest.raises(PdfChoiceError) as err:
        resolve_pdf(db, *args)
    return err.value.kind


def test_choosing_a_pdf_needs_the_notes_confirmation_and_the_current_link(world):
    prof, cid, sid = setup(world)
    first = linked(prof, cid, sid)
    with world.db() as db:
        assert resolve_pdf(db, cid, sid, None, False) is None  # PDF를 고르지 않으면 확인이 필요 없다
        assert resolve_pdf(db, cid, sid, None, True) is None
        assert resolve_pdf(db, cid, sid, first, True)["id"] == first
    assert kind_of(world, cid, sid, first, False) == "not_confirmed"
    second = linked(prof, cid, sid, "B")  # 바꾸면 이전 확인은 쓸 수 없다
    assert kind_of(world, cid, sid, first, True) == "not_current"
    assert kind_of(world, cid, sid, first, False) == "not_current"  # 확인이 없어도 먼저 "지금 PDF가 아님"
    assert kind_of(world, cid, sid, second, False) == "not_confirmed"
    assert kind_of(world, cid, sid, second, 1) == "not_confirmed"  # 참이어야만 한다
    prof.delete(url(cid, sid), headers=ORIGIN)
    for bad in (second, 999_999, 0, -1):
        assert kind_of(world, cid, sid, bad, True) == "not_current"


def test_choosing_a_pdf_of_another_session_or_classroom_is_not_current(world):
    prof, cid, sid = setup(world)
    sid2 = prof.post(f"/api/classrooms/{cid}/sessions", json={"title": "2회차"}, headers=ORIGIN).json()["id"]
    mine = linked(prof, cid, sid)
    assert kind_of(world, cid, sid2, mine, True) == "not_current"
    assert kind_of(world, cid + 1, sid, mine, True) == "not_current"


# ---- 파일 이름과 경로


def test_the_store_uses_no_path_made_of_user_input(world):
    prof, cid, sid = setup(world)
    put(prof, cid, sid, filename="../../etc/passwd.pdf")
    assert {p.relative_to(pdf_root(world)).parts[0] for p in files(world)} == {str(cid)}
    assert len(files(world)) == 2 and all(p.suffix == ".pdf" and p.stem.isdigit() for p in files(world))
    assert os.listdir(pdf_root(world)) == [str(cid)]


def test_filename_edges(world):
    prof, cid, sid = setup(world)

    def name(raw):
        return put(prof, cid, sid, filename=raw).json()["pdf"]["original_name"]

    assert name("a\\b.pdf") == "b.pdf"
    assert name("  a.pdf  ") == "a.pdf"
    assert name("   ") == "slides.pdf"
    assert name("") == "slides.pdf"
    assert name("a\x00b\nc.pdf") == "abc.pdf"
    long = name("C:\\Users\\kim\\강의/3주차 " + "가" * 300 + ".pdf")
    assert long.startswith("3주차") and len(long) == 120 and long.endswith(".pdf")
    assert name("x" * 116 + ".pdf") == "x" * 116 + ".pdf"
    assert name("y" * 117 + ".pdf") == "y" * 116 + ".pdf"
    assert name("가" * 130 + ".PDF") == "가" * 116 + ".pdf"  # 대문자 접미사도 PDF 이름으로 남는다


def test_cut_name_does_not_end_with_a_space(world):
    prof, cid, sid = setup(world)
    raw = "a" * 115 + " " + "b" * 30 + ".pdf"  # 116번째 글자(공백)에서 잘린다
    name = put(prof, cid, sid, filename=raw).json()["pdf"]["original_name"]
    assert name == "a" * 115 + ".pdf" and not name.endswith(" ")


def test_pdf_root_follows_data_dir(tmp_path):
    assert Settings(data_dir=tmp_path / "d").pdf_root == tmp_path / "d" / "pdfs"
    assert Settings(database_path=tmp_path / "x" / "app.db").pdf_root == tmp_path / "x" / "pdfs"


def test_a_missing_session_gets_the_session_message(world):
    prof, cid, _ = setup(world)
    assert prof.get(url(cid, 999_999)).json()["detail"] == "찾을 수 없는 회차입니다."
