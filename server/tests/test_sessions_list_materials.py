"""009 T001: 회차 목록 응답의 `pdf`와 `quiz_count`(AC19, 서버 쪽)."""

from conftest import ORIGIN
from course_pdf_world import add_course_pdf, add_link

NOW = "2026-03-01T09:00:00+00:00"


def classroom(world, name="웹", owner="kim"):
    prof = world.client(owner)
    cid = prof.post("/api/classrooms", json={"name": name}, headers=ORIGIN).json()["id"]
    return prof, cid


def create(prof, cid, title="1회차"):
    return prof.post(f"/api/classrooms/{cid}/sessions", json={"title": title}, headers=ORIGIN).json()["id"]


def add_pdf(world, cid, sid, name="slides.pdf", size=1000):
    """원본(3쪽)과 회차 연결 행. 파일은 두지 않는다."""
    with world.db() as db:
        pdf = add_course_pdf(db, None, cid, None, name=name, page_count=3, backfill_status="ready")
        return add_link(db, cid, sid, pdf, 1, 3, slice_bytes=size, backfill_status="ready")


def remove_pdf(world, link_id):
    with world.db() as db:
        db.execute("UPDATE session_pdf_links SET removed_at = ? WHERE id = ?", (NOW, link_id))


def shown(item):
    return None if item["pdf"] is None else (item["pdf"]["original_name"], item["pdf"]["size_bytes"])


def add_quizzes(world, cid, sid, n):
    with world.db() as db:
        for i in range(n):
            db.execute(
                "INSERT INTO quizzes(classroom_id, session_id, kind, prompt, created_at) VALUES (?, ?, 'short', ?, ?)",
                (cid, sid, f"문제 {i}", NOW),
            )


def listed(prof, cid):
    return {i["id"]: i for i in prof.get(f"/api/classrooms/{cid}/sessions").json()["items"]}


def test_session_without_materials_has_no_pdf_and_zero_quizzes(world):
    prof, cid = classroom(world)
    sid = create(prof, cid)
    item = listed(prof, cid)[sid]
    assert item["pdf"] is None
    assert item["quiz_count"] == 0


def test_pdf_shows_name_and_size(world):
    prof, cid = classroom(world)
    sid = create(prof, cid)
    add_pdf(world, cid, sid, name="3주차.pdf", size=12345)
    assert shown(listed(prof, cid)[sid]) == ("3주차.pdf", 12345)


def test_removed_pdf_is_not_shown(world):
    prof, cid = classroom(world)
    sid = create(prof, cid)
    remove_pdf(world, add_pdf(world, cid, sid))
    assert listed(prof, cid)[sid]["pdf"] is None


def test_replaced_pdf_shows_only_the_latest(world):
    prof, cid = classroom(world)
    sid = create(prof, cid)
    remove_pdf(world, add_pdf(world, cid, sid, name="옛것.pdf"))
    add_pdf(world, cid, sid, name="새것.pdf", size=7)
    assert shown(listed(prof, cid)[sid]) == ("새것.pdf", 7)


def test_quiz_count_counts_every_quiz_of_the_session(world):
    prof, cid = classroom(world)
    a, b = create(prof, cid, "1회차"), create(prof, cid, "2회차")
    add_quizzes(world, cid, a, 3)
    items = listed(prof, cid)
    assert (items[a]["quiz_count"], items[b]["quiz_count"]) == (3, 0)


def test_pdf_and_quizzes_of_another_classroom_are_not_counted(world):
    # C5: 다른 강좌의 자료는 이 강좌의 목록에 섞이지 않는다
    prof, cid = classroom(world, "웹")
    other_prof, other = classroom(world, "데이터", owner="lee")
    mine = create(prof, cid)
    theirs = create(other_prof, other)
    add_pdf(world, other, theirs, name="남의것.pdf")
    add_quizzes(world, other, theirs, 4)
    item = listed(prof, cid)[mine]
    assert item["pdf"] is None and item["quiz_count"] == 0
    assert listed(other_prof, other)[theirs]["quiz_count"] == 4


def test_existing_fields_are_kept(world):
    prof, cid = classroom(world)
    sid = create(prof, cid, "기존")
    item = listed(prof, cid)[sid]
    for key in ("id", "title", "status", "sort_order", "created_at", "can_delete", "deck"):
        assert key in item


def test_listing_cost_does_not_grow_with_the_number_of_sessions(world, monkeypatch):
    from app import db as db_module

    prof, cid = classroom(world)
    first = create(prof, cid, "0")
    add_pdf(world, cid, first)
    add_quizzes(world, cid, first, 2)

    def count_statements() -> int:
        statements: list[str] = []
        real_connect = db_module.connect

        def tracing(*args, **kwargs):
            conn = real_connect(*args, **kwargs)
            conn.set_trace_callback(statements.append)
            return conn

        monkeypatch.setattr(db_module, "connect", tracing)
        world.app.state.db_pool.close()  # 쉬는 연결을 비워 다음 요청이 추적하는 연결을 새로 열게 한다(#518)
        try:
            assert prof.get(f"/api/classrooms/{cid}/sessions").status_code == 200
        finally:
            monkeypatch.setattr(db_module, "connect", real_connect)
        return len(statements)

    few = count_statements()
    assert few > 0
    for n in range(1, 40):
        sid = create(prof, cid, str(n))
        add_pdf(world, cid, sid)
        add_quizzes(world, cid, sid, 2)
    assert count_statements() == few
