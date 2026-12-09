"""006 T002: 공개 행동의 권한 판단 표(C8, C9, AC5, AC6).

행동
- publish.read  공개 카드, 공개 기록, 공개 준비 화면의 목록 읽기. 소유 교수, 보관된 강좌도 된다(AC5: 기록은 본다)
- publish.run   연결·끊기·바꾸기, 공개·다시 공개·내리기. 소유 교수, 진행 중인 강좌만(AC5)
- PDF 올리기·바꾸기·지우기는 002 session.manage를 쓴다(이 파일에서 다루지 않는다)

학생에게는 이 기능의 경로가 없다. 입장한 학생도 다른 교수와 같은 문구("이 강좌에 대한 권한이 없습니다.")로 거절한다.
"""

import pytest

from app.authz import Action, Actor, ClassroomRef, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
OWN_ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")

OWNER = Actor.professor(100)
PROJECTOR = Actor.professor(100)  # 프로젝터는 소유 교수의 로그인으로 열린다
STRANGER = Actor.professor(999)
MEMBER = Actor.student(membership_id=7, classroom_id=1)
NOT_ENTERED = Actor("student")  # 명단에서 빠졌거나 로그인이 끊긴 학생(guard_class가 만드는 행위자)
MEMBER_OF_OTHER = Actor.student(membership_id=8, classroom_id=2)
ANON = Actor.anonymous()

NO_PERMISSION = "no_class_permission"
PUBLISH_ACTIONS = [Action.PUBLISH_READ, Action.PUBLISH_RUN]


def reasons(action, classroom):
    return {
        name: decide(actor, action, classroom).reason
        for name, actor in [
            ("owner", OWNER),
            ("projector", PROJECTOR),
            ("stranger", STRANGER),
            ("member", MEMBER),
            ("not_entered", NOT_ENTERED),
            ("member_of_other", MEMBER_OF_OTHER),
            ("anon", ANON),
        ]
    }


def only_owner(owner_reason):
    return {
        "owner": owner_reason,
        "projector": owner_reason,
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "anon": "not_logged_in",
    }


def test_action_names():
    assert Action.PUBLISH_READ == "publish.read"
    assert Action.PUBLISH_RUN == "publish.run"


@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_publish_read_is_for_the_owner_even_when_archived(classroom):
    # AC5: 보관된 강좌에서도 연결 상태와 공개 기록은 본다. AC6: 그 강좌의 교수만
    assert reasons(Action.PUBLISH_READ, classroom) == only_owner("ok")


def test_publish_run_is_for_the_owner_of_an_active_classroom():
    # AC6: 연결·공개·다시 공개·내리기는 그 강좌의 교수만
    assert reasons(Action.PUBLISH_RUN, OWN) == only_owner("ok")
    # AC5: 보관된 강좌에서는 공개할 수 없다. 교수에게만 보관 문구, 그 밖은 권한 없음이 먼저다
    assert reasons(Action.PUBLISH_RUN, OWN_ARCHIVED) == only_owner("archived_no_class")


@pytest.mark.parametrize("action", PUBLISH_ACTIONS)
def test_non_professor_actors_are_refused_even_with_a_matching_classroom(action):
    # 학생이 아닌 행위자(뒤 스펙의 조교)도 007이 넓히기 전에는 거부한다
    assert decide(Actor("assistant", classroom_id=1), action, OWN).reason == NO_PERMISSION
    assert decide(Actor("student", membership_id=7, classroom_id=1), action, OWN).reason == NO_PERMISSION


@pytest.mark.parametrize("action", PUBLISH_ACTIONS)
def test_publish_actions_need_a_classroom(action):
    for actor in (OWNER, MEMBER):
        assert decide(actor, action, None).reason == "unknown_action"


@pytest.mark.parametrize("action", PUBLISH_ACTIONS)
def test_a_professor_of_another_classroom_is_refused(action):
    other = ClassroomRef(id=2, owner_github_id=200, status="active")
    assert decide(OWNER, action, other).reason == NO_PERMISSION


@pytest.mark.constitution
@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_c9_identity_lookup_is_unchanged_by_publish_actions(classroom):
    # C9: 공개 행동을 더한 뒤에도 작성자 확인은 소유 교수만이다
    assert reasons(Action.IDENTITY_LOOKUP, classroom) == only_owner("ok")


def test_publish_actions_do_not_widen_other_actions():
    # 공개 행동을 더하며 기존 행동의 표가 바뀌지 않았다: 학생은 여전히 session.manage·quiz.manage를 못 한다
    for action in (Action.SESSION_MANAGE, Action.QUIZ_MANAGE, Action.ATTENDANCE_MANAGE):
        assert decide(MEMBER, action, OWN).reason == NO_PERMISSION
