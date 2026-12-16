"""001 T043: 삭제된 강좌의 초대 링크(AC63). 보관(AC10)과 다시 만든 링크(AC22)와 문구로 구분된다.

- 링크를 열기, 이메일, 코드, 입장 요청, 입장 확정, 내 상태가 모두 같은 문구로 거절되고 아무것도 저장되지 않는다.
- 로그인 유지 중이던 기기도 같다. 입장한 학생이 쓰는 강좌 경로(채팅 등)도 같은 문구를 받는다.
"""

import pytest
from conftest import ORIGIN
from test_join_code import request_code, rows, submit
from test_join_enter import ARCHIVED, classroom, enroll, enter, me, verified_student
from test_join_requests import ask

DELETED_LINK = "이 링크는 더 이상 사용할 수 없습니다. 교수님께 문의해 주세요."
REVOKED = "이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요."
NAME = "웹"


def delete(prof, cid):
    r = prof.post(f"/api/classrooms/{cid}/delete", json={"name": NAME}, headers=ORIGIN)
    assert r.status_code == 200, r.text


def detail(res):
    return res.json()["detail"]


def test_every_student_step_says_the_link_is_gone_and_stores_nothing(world):
    prof, cid, token = classroom(world)
    enroll(prof, cid)
    student = world.client()
    code = request_code(world, student, token)  # 삭제 전에 받아 둔 코드도 쓸 수 없다
    delete(prof, cid)
    before = {t: len(rows(world, t)) for t in ("memberships", "accounts", "classroom_verifications", "join_requests", "mail_outbox", "device_logins")}
    answers = [
        student.get(f"/api/join/{token}"),
        student.post(f"/api/join/{token}/email", json={"email": "kim@x.kr"}, headers=ORIGIN),
        student.post(f"/api/join/{token}/resend", json={"email": "kim@x.kr"}, headers=ORIGIN),
        student.post(f"/api/join/{token}/notify-professor", json={"email": "kim@x.kr"}, headers=ORIGIN),
        submit(student, token, code),
        ask(student, token),
        me(student, token),
        enter(student, token),
    ]
    for res in answers:
        assert (res.status_code, detail(res)) == (404, DELETED_LINK), res.request.url
    after = {t: len(rows(world, t)) for t in before}
    assert after == before


def test_a_remembered_login_is_refused_too(world):
    prof, cid, token, student, _ = verified_student(world)
    assert enter(student, token).status_code == 200
    assert me(student, token).status_code == 200
    delete(prof, cid)
    for res in (me(student, token), enter(student, token)):
        assert (res.status_code, detail(res)) == (404, DELETED_LINK)


def test_the_three_closed_link_messages_are_different(world):
    prof, cid, token = classroom(world)
    prof.post(f"/api/classrooms/{cid}/invite/regenerate", headers=ORIGIN)
    revoked = detail(world.client().get(f"/api/join/{token}"))
    prof2, cid2, token2 = classroom(world, "보관할 강좌")
    prof2.post(f"/api/classrooms/{cid2}/archive", headers=ORIGIN)
    archived = detail(world.client().get(f"/api/join/{token2}"))
    prof3, cid3, token3 = classroom(world, NAME)
    delete(prof3, cid3)
    deleted = detail(world.client().get(f"/api/join/{token3}"))
    assert (revoked, archived, deleted) == (REVOKED, ARCHIVED, DELETED_LINK)
    assert len({revoked, archived, deleted}) == 3


def test_an_archived_classroom_keeps_its_own_message_and_other_classrooms_still_work(world):
    prof, cid, token = classroom(world)
    _p2, _keep, keep_token = classroom(world, "남길 강좌")
    prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN)
    res = world.client().get(f"/api/join/{token}")
    assert (res.status_code, detail(res)) == (403, ARCHIVED)
    assert world.client().get(f"/api/join/{keep_token}").status_code == 200


def test_a_student_who_had_entered_is_no_longer_a_member_on_class_routes(world):
    # 삭제가 입장 기록(회원 정보)을 지우므로 강좌 경로는 로그인이 필요하다는 안내가 되고, 링크를 열면 AC63 문구가 보인다
    prof, cid, token, student, _ = verified_student(world)
    assert enter(student, token).status_code == 200
    assert student.get(f"/api/class/{cid}/sessions").status_code == 200
    delete(prof, cid)
    res = student.get(f"/api/class/{cid}/sessions")
    assert res.status_code in (401, 403) and detail(res) != ARCHIVED
    assert detail(student.get(f"/api/join/{token}")) == DELETED_LINK


@pytest.mark.constitution
def test_c8_the_decision_for_a_deleted_link_lives_in_authz(world):
    from app import authz

    ref = authz.ClassroomRef(id=1, owner_github_id=101, status="archived", deleted=True)
    anon = authz.Actor.anonymous()
    d = authz.decide(anon, authz.Action.STUDENT_ENTER, ref)
    assert not d and d.reason == "link_deleted"
    live = authz.ClassroomRef(id=1, owner_github_id=101, status="archived", deleted=False)
    assert authz.decide(anon, authz.Action.STUDENT_ENTER, live).reason == "archived"
