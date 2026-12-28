"""011 T009: 강좌 PDF는 그 강좌의 교수만(AC20, C8)."""

import pytest
from attendance_world import entered_student
from conftest import ORIGIN

from app.authz import Action, Actor, ClassroomRef, Decision, decide

OWNER = Actor.professor(101)
OWN = ClassroomRef(id=1, owner_github_id=101, status="active")
ARCHIVED = ClassroomRef(id=1, owner_github_id=101, status="archived")
DENIED = "이 강좌에 대한 권한이 없습니다."


@pytest.mark.constitution
def test_c8_소유_교수만_관리하고_보관된_강좌도_된다():
    action = Action.COURSE_PDF_MANAGE
    assert decide(OWNER, action, OWN) == Decision(True)
    assert decide(OWNER, action, ARCHIVED) == Decision(True)
    for actor in (Actor.professor(202), Actor.assistant(1, 1), Actor.student(1, 1), Actor.anonymous()):
        assert not decide(actor, action, OWN)


@pytest.mark.constitution
def test_c8_다른_교수와_학생과_로그인하지_않은_요청은_거절한다(world):
    owner, other, anonymous = world.client("kim"), world.client("lee"), world.client()
    cid = owner.post("/api/classrooms", json={"name": "웹"}, headers=ORIGIN).json()["id"]
    student = entered_student(world, owner, cid, "a@univ.ac.kr")  # 이 강좌에 입장한 학생
    base = f"/api/classrooms/{cid}/pdfs"
    calls = [("get", base), ("post", base), ("put", f"{base}/1"), ("delete", f"{base}/1")]
    for method, url in calls:
        res = other.request(method, url, headers=ORIGIN)
        assert (res.status_code, res.json()["detail"]) == (403, DENIED), (method, url)
        assert anonymous.request(method, url, headers=ORIGIN).status_code == 401
        assert student.request(method, url, headers=ORIGIN).status_code in (401, 403), (method, url)
    assert not world.app.state.pdf_store.root.exists()
