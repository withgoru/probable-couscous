"""001 T041: 삭제된 강좌(`deleted_at`)는 목록, 마이페이지, 강좌 경로에서 한 규칙으로 가려진다(AC62, C5, C8).

- 목록(진행 중, 보관됨)과 마이페이지의 강좌 수·수강생 합계에서 빠진다.
- 소유 교수가 열면 404 "삭제된 강좌입니다."이고, 다른 교수와 로그인하지 않은 사람은 삭제 여부를 알 수 없다.
- 삭제를 만드는 경로는 T042다. 여기서는 시험이 `deleted_at`을 직접 채운다.
- 강좌를 불러오는 곳이 이 규칙을 건너뛰지 않는지 소스로 검사한다(plan 위험 13).
"""

import re
from pathlib import Path

import pytest
from conftest import ORIGIN
from test_purge import classroom, enroll

DELETED = "삭제된 강좌입니다."


def mark_deleted(world, cid):
    """T042가 하는 일의 겉모습: `deleted_at`을 채우고 닫힌 상태(archived)로 둔다."""
    db = world.db()
    db.execute(
        "UPDATE classrooms SET deleted_at = ?, status = 'archived', archived_at = ? WHERE id = ?",
        (world.clock.now().isoformat(), world.clock.now().isoformat(), cid),
    )
    db.close()


def test_the_column_exists_and_starts_empty(world):
    _prof, cid, _token = classroom(world)
    row = world.db().execute("SELECT deleted_at FROM classrooms WHERE id = ?", (cid,)).fetchone()
    assert row["deleted_at"] is None


def test_a_deleted_classroom_is_gone_from_both_list_tabs_and_their_counts(world):
    prof, cid, _ = classroom(world, "지울 강좌")
    _p2, keep, _ = classroom(world, "남길 강좌")
    mark_deleted(world, cid)
    body = prof.get("/api/classrooms").json()
    assert [c["id"] for c in body["classrooms"]] == [keep]
    assert body["counts"] == {"active": 1, "archived": 0}


def test_a_deleted_classroom_is_not_counted_on_my_page(world):
    prof, cid, _ = classroom(world, "지울 강좌")
    enroll(prof, cid)
    _p2, keep, _ = classroom(world, "남길 강좌")
    enroll(prof, keep, "9", "이영희", "lee@x.kr")
    before = prof.get("/api/me/summary").json()
    assert before["active_students"] == 2
    mark_deleted(world, cid)
    body = prof.get("/api/me/summary").json()
    assert body["counts"] == {"active": 1, "archived": 0}
    assert body["active_students"] == 1
    assert [c["id"] for c in body["active_classrooms"]] == [keep]


def test_the_owner_opening_a_deleted_classroom_is_told_it_was_deleted(world):
    prof, cid, _ = classroom(world)
    mark_deleted(world, cid)
    r = prof.get(f"/api/classrooms/{cid}")
    assert (r.status_code, r.json()["detail"]) == (404, DELETED)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/api/classrooms/{id}/invite"),
        ("post", "/api/classrooms/{id}/invite/regenerate"),
        ("get", "/api/classrooms/{id}/roster"),
        ("post", "/api/classrooms/{id}/archive"),
        ("post", "/api/classrooms/{id}/unarchive"),
        ("post", "/api/classrooms/{id}/clone"),
        ("get", "/api/classrooms/{id}/join-requests"),
        ("get", "/api/classrooms/{id}/pending-auth"),
    ],
)
def test_every_classroom_route_treats_a_deleted_classroom_the_same_way(world, method, path):
    prof, cid, _ = classroom(world)
    mark_deleted(world, cid)
    r = getattr(prof, method)(path.format(id=cid), headers=ORIGIN)
    assert (r.status_code, r.json()["detail"]) == (404, DELETED), path


def test_other_people_cannot_learn_that_a_classroom_was_deleted(world):
    prof, cid, _ = classroom(world)
    mark_deleted(world, cid)
    other = world.client("lee").get(f"/api/classrooms/{cid}")
    assert (other.status_code, other.json()["detail"]) == (403, "이 강좌를 볼 권한이 없습니다.")
    anon = world.client().get(f"/api/classrooms/{cid}")
    assert anon.status_code == 401 and DELETED not in anon.text
    assert prof.get("/api/classrooms").status_code == 200


def test_a_classroom_that_is_not_deleted_is_unchanged(world):
    prof, cid, _ = classroom(world)
    assert prof.get(f"/api/classrooms/{cid}").status_code == 200
    assert prof.get(f"/api/classrooms/{cid}/invite").status_code == 200


# --- 소스 검사: 강좌를 불러오는 곳이 삭제 규칙을 건너뛰지 않는다(plan 위험 13) -----------------------------------------

APP = Path(__file__).resolve().parents[1] / "app"


def test_classroom_refs_are_only_built_by_the_one_function_that_knows_about_deletion():
    for path in APP.rglob("*.py"):
        if path.name == "authz.py":
            continue
        assert "ClassroomRef(" not in path.read_text(encoding="utf-8"), path.name


def test_every_statement_that_picks_classrooms_by_owner_or_loads_a_ref_mentions_deleted_at():
    for path in APP.rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        for m in re.finditer(r"FROM classrooms|JOIN classrooms", text):
            window = text[max(0, m.start() - 160) : m.end() + 200]
            if "owner_github_id" in window and "INSERT" not in window.split("FROM")[0]:
                assert "deleted_at" in window, (path.name, window)
    assert "deleted_at IS NULL" in (APP / "classrooms.py").read_text(encoding="utf-8")
