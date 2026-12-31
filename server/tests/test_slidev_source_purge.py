"""012 T003: 강좌 6개월 정리와 강좌 삭제가 소스 저장소 표를 지운다(AC9, AC15, C5, C11)."""

from datetime import timedelta

import pytest
from attendance_world import make_classroom, make_session
from conftest import ORIGIN
from slidev_source_rows import TABLES, add_item, add_run, add_source_link, map_session
from test_attendance_purge import DUE, archive, count
from test_publish_schema import add_link

from app import purge

ORDER = ("slidev_sync_items", "slidev_sync_runs", "slidev_session_links", "slidev_source_links")


def synced(world, owner="kim", name="웹 프로그래밍"):
    prof, cid = make_classroom(world, owner=owner, name=name)
    sid = make_session(prof, cid)
    with world.db() as db:
        run = add_run(db, cid, add_source_link(db, cid))
        add_item(db, cid, run, session_id=sid)
        map_session(db, cid, sid)
        add_link(db, cid)  # 006 공개 저장소 연결과 함께 있어도 된다
    return prof, cid


def counts(world, cid):
    return {t: count(world, t, cid) for t in TABLES}


def run_purge(world):
    db = world.db()
    try:
        return purge.purge_due(db, world.clock.now(), world.settings.pdf_root)
    finally:
        db.close()


def test_가리키는_표부터_지운다():
    assert purge.SLIDEV_TABLES == ORDER


@pytest.mark.parametrize("how", ["retention", "delete"])
def test_c11_그_강좌의_행만_지우고_두_번_돌려도_같다(world, how):
    prof, cid = synced(world)
    _, other = synced(world, owner="lee", name="자료구조")
    if how == "retention":
        archive(prof, cid)
        world.clock.set(DUE + timedelta(days=1))
        assert [r["classroom_id"] for r in run_purge(world)] == [cid]
    else:
        res = prof.post(f"/api/classrooms/{cid}/delete", json={"name": "웹 프로그래밍"}, headers=ORIGIN)
        assert res.status_code == 200, res.text

    assert counts(world, cid) == dict.fromkeys(TABLES, 0)
    assert count(world, "publish_links", cid) == 0
    assert counts(world, other) == dict.fromkeys(TABLES, 1)
    assert count(world, "publish_links", other) == 1
    assert run_purge(world) == []
    assert counts(world, other) == dict.fromkeys(TABLES, 1)
