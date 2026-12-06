"""005 T002: 퀴즈 행동의 권한 판단 표(C8, C9, AC27, AC28).

행동
- quiz.manage   만들기·고치기·지우기, 목록과 실제 숫자 결과 보기. 004 chat.manage와 같다(소유 교수, 보관된 강좌도.
                보관된 강좌에서 무엇을 막을지는 처리기가 정한다)
- quiz.run      열기·마감, 결과 보이기·내리기. 004 chat.moderate와 같다(소유 교수, 진행 중인 강좌만)
- quiz.answer   답하기. 그 강좌에 입장한 학생만, 진행 중인 강좌만. 교수는 답하지 않는다.
                진행 중인 회차·열린 퀴즈인지는 처리기가 409로 답한다(여기서 보지 않는다)
- 학생이 퀴즈 상태를 읽는 것은 002 class.view를 쓴다(이 파일에서 다루지 않는다)

행위자
- 명단에서 빠졌거나 교수가 로그인을 끊은 학생은 `class_access.guard_class`가 입장하지 않은 학생(`NOT_ENTERED`)으로
  만든다. 기기 로그인이 만료·폐기됐거나 없으면 익명(`ANON`, 401)이 된다(004 test_authz_chat와 같다).
- 프로젝터 화면은 교수 로그인으로 열리므로 HTTP 판단에서는 소유 교수(`OWNER`)와 같다. 프로젝터는 WebSocket에서만
  따로 구분한다(T010 SCREENS_ONLY).
"""

import pytest

from app.authz import Action, Actor, ClassroomRef, _deny, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
OWN_ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")

OWNER = Actor.professor(100)
PROJECTOR = Actor.professor(100)  # 프로젝터는 소유 교수의 로그인으로 열린다
STRANGER = Actor.professor(999)
MEMBER = Actor.student(membership_id=7, classroom_id=1)
# 명단에서 빠진 학생과 교수가 로그인을 끊은 학생은 guard_class가 같은 행위자로 만든다. 실제 경로의 구분은 T009 통합 테스트
NOT_ENTERED = Actor("student")
MEMBER_OF_OTHER = Actor.student(membership_id=8, classroom_id=2)
ANON = Actor.anonymous()  # 로그인 안 함, 기기 로그인 만료

NO_PERMISSION = "no_class_permission"
NOT_MEMBER = "not_member_quiz"
QUIZ_ACTIONS = [Action.QUIZ_MANAGE, Action.QUIZ_RUN, Action.QUIZ_ANSWER]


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


@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_quiz_manage_is_for_the_owner_even_when_archived(classroom):
    # AC27: 만들기·고치기·지우기, 실제 숫자 결과는 그 강좌의 교수만. AC25: 끝난 뒤·보관된 강좌에서도 결과를 본다
    assert reasons(Action.QUIZ_MANAGE, classroom) == {
        "owner": "ok",
        "projector": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "anon": "not_logged_in",
    }


def test_quiz_run_is_for_the_owner_of_an_active_classroom():
    # AC27: 열기·마감, 결과 보이기·내리기는 그 강좌의 교수만
    assert reasons(Action.QUIZ_RUN, OWN) == {
        "owner": "ok",
        "projector": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "anon": "not_logged_in",
    }
    # 보관된 강좌에는 수업이 없다(002 AC11)
    assert reasons(Action.QUIZ_RUN, OWN_ARCHIVED) == {
        "owner": "archived_no_class",
        "projector": "archived_no_class",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "anon": "not_logged_in",
    }


def test_quiz_answer_is_for_entered_students_of_an_active_classroom():
    # AC28: 자기가 입장한 강좌에서만 답한다. 명단에서 빠졌거나 로그인이 끊긴 학생은 답할 수 없다.
    # 교수(프로젝터 포함)는 답하지 않는다. 입장하지 않은 학생에게는 다시 입장하라는 안내(사용자 결정, T002 노트)
    assert reasons(Action.QUIZ_ANSWER, OWN) == {
        "owner": NO_PERMISSION,
        "projector": NO_PERMISSION,
        "stranger": NO_PERMISSION,
        "member": "ok",
        "not_entered": NOT_MEMBER,
        "member_of_other": NOT_MEMBER,
        "anon": "not_logged_in",
    }
    # 보관된 강좌: 입장했던 학생에게는 보관 문구(002·004와 같다)
    assert reasons(Action.QUIZ_ANSWER, OWN_ARCHIVED) == {
        "owner": NO_PERMISSION,
        "projector": NO_PERMISSION,
        "stranger": NO_PERMISSION,
        "member": "archived",
        "not_entered": NOT_MEMBER,
        "member_of_other": NOT_MEMBER,
        "anon": "not_logged_in",
    }


def test_quiz_answer_is_for_students_only_even_with_a_matching_classroom():
    # 학생이 아닌 행위자(예: 뒤 스펙의 조교)는 강좌 번호가 맞아도 답하지 않는다
    assert decide(Actor("professor", github_id=100, classroom_id=1), Action.QUIZ_ANSWER, OWN).reason == NO_PERMISSION
    assert decide(Actor("assistant", classroom_id=1), Action.QUIZ_ANSWER, OWN).reason == NO_PERMISSION


@pytest.mark.constitution
@pytest.mark.parametrize("classroom", [OWN, OWN_ARCHIVED])
def test_c9_identity_lookup_is_unchanged_by_quiz_actions(classroom):
    # C9: 퀴즈 행동을 더한 뒤에도 작성자 확인은 소유 교수만이다(묶음에 끼워 넣는 검사는 test_authz_chat)
    assert reasons(Action.IDENTITY_LOOKUP, classroom) == {
        "owner": "ok",
        "projector": "ok",
        "stranger": NO_PERMISSION,
        "member": NO_PERMISSION,
        "not_entered": NO_PERMISSION,
        "member_of_other": NO_PERMISSION,
        "anon": "not_logged_in",
    }


@pytest.mark.parametrize("action", QUIZ_ACTIONS)
def test_quiz_actions_need_a_classroom(action):
    for actor in (OWNER, MEMBER):
        assert decide(actor, action, None).reason == "unknown_action"


def test_quiz_actions_have_stable_names():
    # 라우트와 화면이 문자열로 부를 수 있다
    assert decide(OWNER, "quiz.manage", OWN).allowed
    assert decide(OWNER, "quiz.run", OWN).allowed
    assert decide(MEMBER, "quiz.answer", OWN).allowed


@pytest.mark.parametrize("action", QUIZ_ACTIONS)
def test_quiz_denial_text_for_professors_is_the_class_permission_message(action):
    # AC27: 다른 교수가 시도하면 "이 강좌에 대한 권한이 없습니다."
    res = _deny(decide(STRANGER, action, OWN))
    assert (res.status_code, res.detail) == (403, "이 강좌에 대한 권한이 없습니다.")


def test_quiz_denial_text_for_students_and_the_owner():
    # 학생이 관리·진행을 시도하면 AC27 문구, 교수가 답하려 하면 같은 문구
    for actor, action in [(MEMBER, Action.QUIZ_MANAGE), (MEMBER, Action.QUIZ_RUN), (OWNER, Action.QUIZ_ANSWER)]:
        res = _deny(decide(actor, action, OWN))
        assert (res.status_code, res.detail) == (403, "이 강좌에 대한 권한이 없습니다.")
    # 입장하지 않은 학생이 답하려 하면 어떻게 고치는지 말한다(CLAUDE.md 4)
    for actor in (NOT_ENTERED, MEMBER_OF_OTHER):
        res = _deny(decide(actor, Action.QUIZ_ANSWER, OWN))
        assert (res.status_code, res.detail) == (
            403, "이 강좌에 입장한 학생만 답할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."
        )
    assert _deny(decide(OWNER, Action.QUIZ_RUN, OWN_ARCHIVED)).status_code == 409
