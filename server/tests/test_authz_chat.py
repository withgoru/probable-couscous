"""004 T002: 채팅 행동의 권한 판단 표(C8, C9, AC30, AC31).

행동
- chat.post       글쓰기. 그 강좌에 입장한 학생(진행 중인 강좌), 또는 소유 교수(진행 중인 강좌).
                  진행 중인 회차·읽기 전용 여부는 처리기가 409로 답한다(여기서 보지 않는다)
- chat.moderate   숨김·복원, 읽기 전용, 프로젝터 표시. 002 session.present와 같다(소유 교수, 진행 중인 강좌)
- chat.manage     채팅 시작 모드, 관리 페이지의 회차 글 목록. 003 attendance.manage와 같다(소유 교수, 보관된 강좌도)
- identity.lookup 작성자 확인과 조회 기록. 소유 교수만, 보관된 강좌도 된다. 다른 행동의 조건을 넓혀도
                  이 행동은 따로 판단한다(C9)

행위자
- 명단에서 빠졌거나 교수가 로그인을 끊은 학생은, 채팅 경로가 쓰는 `class_access.guard_class`가 행위자를 만들 때
  입장하지 않은 학생(`NOT_ENTERED`)이 된다. 기기 로그인이 만료·폐기됐거나 없으면 익명(`ANON`, 401)이 된다.
  실제 경로로는 T005가 확인한다. `authz.guard`를 쓰면 학생이 모두 익명이 되므로 채팅 경로는 쓰지 않는다.
- 프로젝터 화면은 교수 로그인으로 열리므로 HTTP 판단에서는 소유 교수(`OWNER`)와 같다. 프로젝터는 WebSocket에서만
  따로 구분한다(ws_class). 작성자 확인 경로는 관리 페이지에만 있다(T011).
"""

import pytest

from app.authz import Action, Actor, ClassroomRef, Decision, _deny, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
OWN_ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")

OWNER = Actor.professor(100)
STRANGER = Actor.professor(999)
MEMBER = Actor.student(membership_id=7, classroom_id=1)
MEMBER_OF_OTHER = Actor.student(membership_id=8, classroom_id=2)
NOT_ENTERED = Actor("student")
ANON = Actor.anonymous()

NO_PERMISSION = "no_class_permission"
CHAT_ACTIONS = [Action.CHAT_POST, Action.CHAT_MODERATE, Action.CHAT_MANAGE, Action.IDENTITY_LOOKUP]


def reasons(action, classroom):
    return {
        name: decide(actor, action, classroom).reason
        for name, actor in [
            ("owner", OWNER),
            ("stranger", STRANGER),
            ("member", MEMBER),
            ("member_of_other", MEMBER_OF_OTHER),
            ("not_entered", NOT_ENTERED),
            ("anon", ANON),
        ]
    }


def test_chat_post_is_for_entered_students_and_the_owner_in_an_active_classroom():
    # AC31: 입장한 학생만 쓴다. AC14: 교수도 쓴다. 다른 사람에게는 AC30 문구
    assert reasons(Action.CHAT_POST, OWN) == {
        "owner": "ok",
        "stranger": NO_PERMISSION,
        "member": "ok",
        "member_of_other": "not_member_chat",
        "not_entered": "not_member_chat",
        "anon": "not_logged_in",
    }
    # 보관된 강좌에는 수업이 없다(002 AC11). 교수에게는 수업 문구, 학생에게는 보관 문구
    assert reasons(Action.CHAT_POST, OWN_ARCHIVED) == {
        "owner": "archived_no_class",
        "stranger": NO_PERMISSION,
        "member": "archived",
        "member_of_other": "not_member_chat",
        "not_entered": "not_member_chat",
        "anon": "not_logged_in",
    }


def test_chat_moderate_is_for_the_owner_of_an_active_classroom():
    # AC30: 숨김·복원, 읽기 전용, 프로젝터 표시는 그 강좌의 교수만. 학생 화면에는 이런 조작이 없다
    assert reasons(Action.CHAT_MODERATE, OWN) == {
        "owner": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "anon": "not_logged_in",
    }
    assert reasons(Action.CHAT_MODERATE, OWN_ARCHIVED)["owner"] == "archived_no_class"


@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_chat_manage_is_for_the_owner_even_when_archived(classroom):
    # AC11 시작 모드, AC24 관리 페이지의 글 목록은 끝난 뒤·보관된 강좌에서도 된다
    assert reasons(Action.CHAT_MANAGE, classroom) == {
        "owner": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "anon": "not_logged_in",
    }


@pytest.mark.constitution
@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_c9_identity_lookup_is_for_the_owning_professor_only(classroom):
    # C9: 작성자 확인은 교수만. 다른 교수, 학생(이 강좌에 입장한 학생 포함), 로그인 안 함은 모두 거부
    assert reasons(Action.IDENTITY_LOOKUP, classroom) == {
        "owner": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "anon": "not_logged_in",
    }


@pytest.mark.constitution
@pytest.mark.parametrize("group", ["_ACCOUNT_LEVEL", "_OWNER_ONLY", "_SESSION_OWNER_ONLY", "_ACTIVE_ONLY"])
def test_c9_identity_lookup_is_decided_on_its_own(monkeypatch, group):
    # C9: 다른 묶음의 조건이 넓어지거나(예: 005 조교) 실수로 이 행동이 묶음에 들어가도 작성자 확인은 넓어지지 않는다.
    # 로그인한 교수 누구에게나 열린 계정 묶음(_ACCOUNT_LEVEL)에 넣어 보아도 소유 교수만 된다
    from app import authz

    monkeypatch.setattr(authz, group, getattr(authz, group) | {Action.IDENTITY_LOOKUP})
    for classroom in (OWN, OWN_ARCHIVED):
        assert reasons(Action.IDENTITY_LOOKUP, classroom) == {
            "owner": "ok",
            "stranger": NO_PERMISSION,
            "member": NO_PERMISSION,
            "member_of_other": NO_PERMISSION,
            "not_entered": NO_PERMISSION,
            "anon": "not_logged_in",
        }
    assert decide(OWNER, Action.IDENTITY_LOOKUP, None).reason == "unknown_action"


@pytest.mark.parametrize("action", CHAT_ACTIONS)
def test_chat_actions_need_a_classroom(action):
    for actor in (OWNER, MEMBER):
        assert decide(actor, action, None).reason == "unknown_action"


def test_chat_actions_have_stable_names():
    # 라우트와 화면이 문자열로 부를 수 있다
    assert decide(MEMBER, "chat.post", OWN).allowed
    assert decide(OWNER, "chat.moderate", OWN).allowed
    assert decide(OWNER, "chat.manage", OWN).allowed
    assert decide(OWNER, "identity.lookup", OWN).allowed


def test_chat_post_denial_speaks_about_writing():
    res = _deny(Decision(False, "not_member_chat"))
    assert (res.status_code, res.detail) == (
        403, "이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."
    )


def test_chat_denials_use_the_spec_wording():
    assert _deny(Decision(False, NO_PERMISSION)).detail == "이 강좌에 대한 권한이 없습니다."  # AC30
