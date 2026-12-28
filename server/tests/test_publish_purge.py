"""006 T019: 보관 6개월 정리가 공개 기록과 PDF를 지우고, 자료를 뺀 강좌 복제는 그것을 가져가지 않는다(C5, C6, C7).

- 정리는 그 강좌의 `publish_results` → `publish_attempts` → `publish_links` → `session_pdfs`를 같은 트랜잭션에서
  지우고(가리키는 쪽부터), 수를 `pii_purged` 기록에 더하고, PDF 파일 폴더(`DATA_DIR/pdfs/{강좌}/`)를 지운다.
- 다른 강좌의 기록과 파일은 그대로다. GitHub에는 어떤 요청도 가지 않는다(저장소에 올린 자료는 지우지 않는다).
- 복제는 PDF, 저장소 연결, 공개 시도·결과를 복사하지 않는다(스펙 범위 밖).
"""

import json
from datetime import timedelta

import pytest
from attendance_world import make_classroom, make_session
from conftest import ORIGIN
from test_attendance_purge import DUE, archive, count
from test_publish_connect import pub  # noqa: F401  (픽스처)
from test_publish_pdf import put
from test_publish_schema import add_attempt, add_link, add_pdf, add_result

from app import purge


def run(world):
    db = world.db()
    try:
        return purge.purge_due(db, world.clock.now(), world.settings.pdf_root)
    finally:
        db.close()


TABLES = list(purge.PUBLISH_TABLES)  # 정리 코드와 같은 목록
EXPECTED = {"publish_results": 2, "publish_attempts": 2, "publish_links": 3, "session_pdfs": 1}


def published_classroom(pub, owner="kim", name="웹 프로그래밍"):  # noqa: F811
    """네 표 모두에 행이 있고 PDF 파일이 있는 강좌: 연결 셋(연결, 끊기, 다시 연결), 시도 둘(결과 둘), 살아 있는 PDF 하나."""
    prof, cid = make_classroom(pub, owner=owner, name=name)
    sid = make_session(prof, cid)
    assert put(prof, cid, sid).status_code in (200, 201)
    with pub.db() as db:
        add_pdf(db, cid, sid)  # 006의 옛 표(011에서 새로 쓰지 않지만 남아 있다)
    with pub.db() as db:
        first = add_link(db, cid, "connect")
        add_link(db, cid, "disconnect", reason="change")
        second = add_link(db, cid, "connect", repo="withgoru/other", repo_id=33)
        a = add_attempt(db, cid, sid, first, token=f"t-{cid}-1-" + "x" * 16)
        b = add_attempt(db, cid, sid, second, kind="republish", token=f"t-{cid}-2-" + "x" * 16)
        add_result(db, cid, a)
        add_result(db, cid, b, outcome="failed", sha=None, error="rate_limited")
    return prof, cid, sid


def pdf_dir(pub, cid):  # noqa: F811
    return pub.settings.pdf_root / str(cid)


def due(pub):  # noqa: F811
    pub.clock.set(DUE + timedelta(days=1))


def test_the_fixture_fills_all_four_tables_and_a_file(pub):  # noqa: F811
    _prof, cid, _ = published_classroom(pub)
    assert {t: count(pub, t, cid) for t in TABLES} == EXPECTED
    assert [p.name for p in pdf_dir(pub, cid).iterdir()]


def test_tables_are_purged_in_reference_order():
    assert TABLES == ["publish_results", "publish_attempts", "publish_links", "session_pdfs"]


def test_c11_purge_deletes_the_rows_and_the_files_of_that_classroom_only(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    _, other, _ = published_classroom(pub, owner="lee", name="자료구조")
    archive(prof, cid)
    due(pub)
    assert [r["classroom_id"] for r in run(pub)] == [cid]
    assert {t: count(pub, t, cid) for t in TABLES} == dict.fromkeys(TABLES, 0)
    assert not pdf_dir(pub, cid).exists()
    assert {t: count(pub, t, other) for t in TABLES} == EXPECTED
    assert any(pdf_dir(pub, other).iterdir())


def test_c6_the_counts_are_added_to_the_pii_purged_record(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    due(pub)
    run(pub)
    with pub.db() as db:
        payload = db.execute(
            "SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (cid,)
        ).fetchone()["payload"]
    counts = json.loads(payload)
    assert {t: counts[t] for t in TABLES} == EXPECTED


def test_a_classroom_without_publish_rows_records_zero_for_the_four_tables(pub):  # noqa: F811
    prof, cid = make_classroom(pub)
    archive(prof, cid)
    due(pub)
    run(pub)
    with pub.db() as db:
        counts = json.loads(
            db.execute("SELECT payload FROM events WHERE classroom_id = ? AND type = 'pii_purged'", (cid,)).fetchone()[
                "payload"
            ]
        )
    assert {t: counts[t] for t in TABLES} == dict.fromkeys(TABLES, 0)


def test_nothing_is_sent_to_github_and_the_repository_is_untouched(pub, fake_github):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    due(pub)
    before = list(fake_github.requests)
    run(pub)
    assert fake_github.requests == before


def test_nothing_is_purged_before_six_months(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    pub.clock.set(DUE - timedelta(days=1))
    run(pub)
    assert {t: count(pub, t, cid) for t in TABLES} == EXPECTED
    assert any(pdf_dir(pub, cid).iterdir())


def test_running_again_records_nothing_more(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    due(pub)
    assert run(pub)
    assert run(pub) == []


def test_files_left_by_a_failed_earlier_run_are_removed_on_the_next_run(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    due(pub)
    run(pub)
    pdf_dir(pub, cid).mkdir(parents=True)
    (pdf_dir(pub, cid) / "9.pdf").write_bytes(b"%PDF-1.4")
    assert run(pub) == []
    assert not pdf_dir(pub, cid).exists()


def test_a_failure_in_the_transaction_keeps_rows_and_files(pub, monkeypatch):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    archive(prof, cid)
    due(pub)

    def boom(*_args, **_kwargs):
        raise RuntimeError("기록 실패")

    monkeypatch.setattr(purge.events, "record_event", boom)
    with pytest.raises(RuntimeError):
        run(pub)
    assert {t: count(pub, t, cid) for t in TABLES} == EXPECTED
    assert any(pdf_dir(pub, cid).iterdir())


def test_a_removed_pdf_row_is_purged_too(pub):  # noqa: F811
    prof, cid, sid = published_classroom(pub)
    assert prof.delete(f"/api/classrooms/{cid}/sessions/{sid}/pdf", headers=ORIGIN).status_code == 204
    with pub.db() as db:
        db.execute("UPDATE session_pdfs SET removed_at = '2026-01-01T00:00:00+00:00' WHERE classroom_id = ?", (cid,))
        add_pdf(db, cid, sid)
    archive(prof, cid)
    due(pub)
    run(pub)
    assert count(pub, "session_pdfs", cid) == 0


# --- 복제 -------------------------------------------------------------------------------------


def test_cloning_does_not_copy_pdfs_links_or_publish_records(pub):  # noqa: F811
    prof, cid, _ = published_classroom(pub)
    res = prof.post(f"/api/classrooms/{cid}/clone", json={"materials": "exclude"}, headers=ORIGIN)
    assert res.status_code == 201, res.text
    new_id = res.json()["id"]
    assert count(pub, "class_sessions", new_id) == 1  # 회차는 복사된다
    assert {t: count(pub, t, new_id) for t in TABLES} == dict.fromkeys(TABLES, 0)
    assert not pdf_dir(pub, new_id).exists()
    assert count(pub, "course_pdfs", new_id) == count(pub, "session_pdf_links", new_id) == 0
    assert {t: count(pub, t, cid) for t in TABLES} == EXPECTED  # 원본은 그대로
