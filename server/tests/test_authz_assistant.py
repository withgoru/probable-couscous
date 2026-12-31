"""007 T015: 조교 행위자와 `authz.decide`의 허용 목록(C8, C9, AC25, AC26, AC28).

규칙
- 조교는 그 강좌의, 해제되지 않은, 진행 중(보관·삭제되지 않은) 강좌에서 허용 목록 안의 행동만 한다. 나머지는 모두
  `no_class_permission`("이 강좌에 대한 권한이 없습니다.")이고, 새 행동이 생겨도 기본 거부다.
- 해제된 조교·로그인이 끊긴 조교는 `decide`가 모른다. `resolve_actor`가 익명으로 만들어 넘기므로(T016 시험이 실제 쿠키로
  확인한다) 이 표에서는 익명이 "해제된 조교" 열이다.
- 행동을 쪼갠 새 행동은 교수·학생에게는 쪼개기 전 행동과 한 글자도 다르지 않아야 한다(동치 시험).
"""

import pytest

from app import authz
from app.authz import Action, Actor, ClassroomRef, Decision, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")
DELETED = ClassroomRef(id=1, owner_github_id=100, status="archived", deleted=True)
DELETED_ACTIVE = ClassroomRef(id=1, owner_github_id=100, status="active", deleted=True)
CLASSROOMS = {"active": OWN, "archived": ARCHIVED, "deleted": DELETED, "deleted_active": DELETED_ACTIVE}

OWNER = Actor.professor(100)
OTHER_PROFESSOR = Actor.professor(999)
ASSISTANT = Actor.assistant(assistant_id=5, classroom_id=1)
OTHER_CLASS_ASSISTANT = Actor.assistant(assistant_id=6, classroom_id=2)
MEMBER = Actor.student(membership_id=7, classroom_id=1)
MEMBER_OF_OTHER = Actor.student(membership_id=8, classroom_id=2)
NOT_ENTERED = Actor("student")
ANON = Actor.anonymous()  # 비로그인이면서, 해제·취소된 조교가 resolve_actor를 거치면 되는 모습

NO_PERMISSION = "no_class_permission"

ASSISTANT_ALLOWED = {
    Action.ATTENDANCE_CONTROL,
    Action.ATTENDANCE_OPERATE,
    Action.ITEMS_SEND,
    Action.CHAT_MODERATE,
    Action.CHAT_POST,
    Action.QUIZ_RUN,
    Action.QUIZ_READ,
    Action.CLASS_LIVE,
}
# 입장 링크 단계: 행위자와 무관하다(로그인 전에 열려야 한다). 조교 판단 밖이다
ENTER_ACTIONS = {Action.STUDENT_ENTER, Action.ASSISTANT_ENTER}
# 조교에게 거절하는 행동 전부. 새 행동을 더하면 이 표에 넣어야 한다(아래 전수 시험이 막는다)
ASSISTANT_DENIED = {
    Action.CLASSROOM_READ,
    Action.CLASSROOM_MANAGE,
    Action.CLASSROOM_CLONE,
    Action.ROSTER_MANAGE,
    Action.JOINREQUEST_DECIDE,
    Action.PENDINGAUTH_VIEW,
    Action.SESSION_MANAGE,
    Action.SESSION_PRESENT,
    Action.CLASS_VIEW,
    Action.DECK_NOTES,
    Action.ATTENDANCE_MANAGE,
    Action.ATTENDANCE_SELF,
    Action.CHAT_MANAGE,
    Action.CHAT_WORDS,
    Action.IDENTITY_LOOKUP,
    Action.QUIZ_MANAGE,
    Action.QUIZ_ANSWER,
    Action.PUBLISH_READ,
    Action.PUBLISH_RUN,
    Action.ME_READ,
    Action.CLASSROOM_CREATE,
    Action.CLASSROOM_LIST,
    Action.ASSISTANT_MANAGE,
    Action.PARTICIPATION_MANAGE,
    Action.COURSE_PDF_MANAGE,
    Action.SLIDEV_SYNC_READ,
    Action.SLIDEV_SYNC_RUN,
}

# 쪼갠 새 행동 → 쪼개기 전 행동(교수·학생의 판단이 같아야 한다)
SPLIT_FROM = {
    Action.ATTENDANCE_CONTROL: Action.SESSION_PRESENT,
    Action.ITEMS_SEND: Action.SESSION_PRESENT,
    Action.ATTENDANCE_OPERATE: Action.ATTENDANCE_MANAGE,
    Action.QUIZ_READ: Action.QUIZ_MANAGE,
    Action.CLASS_LIVE: Action.CLASS_VIEW,
    Action.ASSISTANT_MANAGE: Action.CHAT_WORDS,  # 교수 전용, 보관 강좌도(쓰기 409는 처리기)
    Action.ASSISTANT_ENTER: Action.STUDENT_ENTER,
}
NON_ASSISTANT_ACTORS = {
    "owner": OWNER,
    "other_professor": OTHER_PROFESSOR,
    "member": MEMBER,
    "member_of_other": MEMBER_OF_OTHER,
    "not_entered": NOT_ENTERED,
    "anon": ANON,
}


@pytest.mark.constitution
def test_every_action_is_classified_for_assistants():
    # 새 행동이 생기면 조교에게 열지 닫을지 이 표에서 정하게 한다(기본 거부가 우연이 아니도록)
    assert ASSISTANT_ALLOWED | ASSISTANT_DENIED | ENTER_ACTIONS == set(Action)
    assert not ASSISTANT_ALLOWED & ASSISTANT_DENIED
    assert not (ASSISTANT_ALLOWED | ASSISTANT_DENIED) & ENTER_ACTIONS


@pytest.mark.constitution
@pytest.mark.parametrize("action", sorted(ASSISTANT_ALLOWED))
def test_active_assistant_is_allowed_only_in_their_own_active_classroom(action):
    assert decide(ASSISTANT, action, OWN) == Decision(True)
    # 보관·삭제된 강좌, 다른 강좌의 조교, 해제·취소된 조교(익명), 강좌가 없는 판단
    assert decide(ASSISTANT, action, ARCHIVED) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, action, DELETED) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, action, DELETED_ACTIVE) == Decision(False, NO_PERMISSION)
    assert decide(OTHER_CLASS_ASSISTANT, action, OWN) == Decision(False, NO_PERMISSION)
    assert decide(ANON, action, OWN) == Decision(False, "not_logged_in")
    assert decide(ASSISTANT, action, None) == Decision(False, NO_PERMISSION)


@pytest.mark.constitution
@pytest.mark.parametrize("action", sorted(ASSISTANT_DENIED))
@pytest.mark.parametrize("name", ["active", "archived", "deleted", "deleted_active"])
def test_everything_outside_the_allow_list_is_no_class_permission_for_assistants(action, name):
    classroom = CLASSROOMS[name]
    assert decide(ASSISTANT, action, classroom) == Decision(False, NO_PERMISSION)
    assert decide(OTHER_CLASS_ASSISTANT, action, classroom) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, action, None) == Decision(False, NO_PERMISSION)  # 계정 단계 행동도 같은 문구


@pytest.mark.constitution
def test_unknown_action_stays_denied_for_assistants():
    assert decide(ASSISTANT, "classroom.delete", OWN) == Decision(False, "unknown_action")  # type: ignore[arg-type]


@pytest.mark.constitution
@pytest.mark.parametrize("action", sorted(ASSISTANT_ALLOWED, key=str))
def test_students_and_professors_never_gain_assistant_only_rights(action):
    # 허용 목록은 조교 행위자에게만 적용된다. 다른 강좌의 교수·입장하지 않은 학생·익명은 열리지 않는다
    for name in ("other_professor", "not_entered", "anon", "member_of_other"):
        assert not decide(NON_ASSISTANT_ACTORS[name], action, OWN), name


@pytest.mark.constitution
def test_identity_lookup_rejects_assistants_before_anything_else():
    # C9: 작성자 확인·조회 기록은 맨 앞 분기가 조교를 거절한다. 강좌가 활성이든 보관이든, 다른 강좌의 조교든 같다
    for classroom in (OWN, ARCHIVED, DELETED):
        assert decide(ASSISTANT, Action.IDENTITY_LOOKUP, classroom) == Decision(False, NO_PERMISSION)
        assert decide(OTHER_CLASS_ASSISTANT, Action.IDENTITY_LOOKUP, classroom) == Decision(False, NO_PERMISSION)
    assert decide(OWNER, Action.IDENTITY_LOOKUP, OWN) == Decision(True)
    assert decide(OWNER, Action.IDENTITY_LOOKUP, ARCHIVED) == Decision(True)


@pytest.mark.constitution
@pytest.mark.parametrize(
    "group", ["_ACCOUNT_LEVEL", "_OWNER_ONLY", "_SESSION_OWNER_ONLY", "_ACTIVE_ONLY", "_ASSISTANT_ALLOWED"]
)
def test_c9_identity_lookup_stays_closed_even_if_a_group_widens(monkeypatch, group):
    # 허용 목록이나 다른 묶음에 실수로 이 행동이 들어가도 조교(와 다른 사람)에게 열리지 않는다
    monkeypatch.setattr(authz, group, getattr(authz, group) | {Action.IDENTITY_LOOKUP})
    for classroom in (OWN, ARCHIVED):
        for actor in (ASSISTANT, OTHER_CLASS_ASSISTANT, OTHER_PROFESSOR, MEMBER, NOT_ENTERED):
            assert not decide(actor, Action.IDENTITY_LOOKUP, classroom), (group, actor)
        assert decide(OWNER, Action.IDENTITY_LOOKUP, classroom)


@pytest.mark.constitution
def test_professor_only_actions_are_not_widened_by_the_allow_list_being_empty_or_full(monkeypatch):
    # 허용 목록을 비우면 조교는 아무것도 못 한다(기본 거부). 교수 동작은 그대로다
    monkeypatch.setattr(authz, "_ASSISTANT_ALLOWED", frozenset())
    for action in ASSISTANT_ALLOWED:
        assert decide(ASSISTANT, action, OWN) == Decision(False, NO_PERMISSION)
    assert decide(OWNER, Action.CHAT_MODERATE, OWN)


# --- 행동 쪼개기: 교수·학생 동작은 그대로다 --------------------------------------------------------------


@pytest.mark.constitution
@pytest.mark.parametrize("new", sorted(SPLIT_FROM, key=str))
@pytest.mark.parametrize("name", sorted(CLASSROOMS))
def test_split_actions_decide_exactly_like_the_action_they_came_from(new, name):
    old = SPLIT_FROM[new]
    classroom = CLASSROOMS[name]
    for who, actor in NON_ASSISTANT_ACTORS.items():
        assert decide(actor, new, classroom) == decide(actor, old, classroom), (who, name)
    assert decide(OWNER, new, None) == decide(OWNER, old, None)


def test_split_actions_keep_their_active_only_and_archived_rules():
    # 출석 제어·자료 보내기: 소유 교수, 진행 중인 강좌만(002 AC11 그대로)
    for action in (Action.ATTENDANCE_CONTROL, Action.ITEMS_SEND):
        assert decide(OWNER, action, OWN) == Decision(True)
        assert decide(OWNER, action, ARCHIVED) == Decision(False, "archived_no_class")
        assert decide(MEMBER, action, OWN) == Decision(False, NO_PERMISSION)
    # 출석 운영·퀴즈 목록: 소유 교수는 보관된 강좌도(003 AC25, 005 AC25 그대로)
    for action in (Action.ATTENDANCE_OPERATE, Action.QUIZ_READ):
        assert decide(OWNER, action, ARCHIVED) == Decision(True)
        assert decide(OTHER_PROFESSOR, action, OWN) == Decision(False, NO_PERMISSION)
    # 설정·CSV·출석코드(attendance.manage)와 회차 진행(session.present)은 교수 전용으로 남는다
    assert decide(ASSISTANT, Action.ATTENDANCE_MANAGE, OWN) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, Action.SESSION_PRESENT, OWN) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, Action.QUIZ_MANAGE, OWN) == Decision(False, NO_PERMISSION)
    # class.view(슬라이드 파일·다시 보기·이전 글 더 보기)는 조교 거부, class.live(상태·회차 목록·WebSocket)는 허용(AC26)
    assert decide(ASSISTANT, Action.CLASS_VIEW, OWN) == Decision(False, NO_PERMISSION)
    assert decide(ASSISTANT, Action.CLASS_LIVE, OWN) == Decision(True)
    assert decide(MEMBER, Action.CLASS_LIVE, OWN) == Decision(True)
    assert decide(OWNER, Action.CLASS_LIVE, ARCHIVED) == Decision(True)


def test_assistant_enter_is_open_to_everyone_like_student_enter():
    for actor in [*NON_ASSISTANT_ACTORS.values(), ASSISTANT, OTHER_CLASS_ASSISTANT]:
        assert decide(actor, Action.ASSISTANT_ENTER, OWN) == Decision(True)
        assert decide(actor, Action.ASSISTANT_ENTER, ARCHIVED) == Decision(False, "archived")
        assert decide(actor, Action.ASSISTANT_ENTER, DELETED) == Decision(False, "link_deleted")
        assert decide(actor, Action.ASSISTANT_ENTER, DELETED_ACTIVE) == Decision(False, "link_deleted")
    # 계정 단계가 아니라 강좌 단계다: 강좌 없이는 거절
    assert decide(ANON, Action.ASSISTANT_ENTER, None) == Decision(False, "unknown_action")


def test_assistant_manage_is_for_the_owning_professor_even_when_archived():
    for classroom in (OWN, ARCHIVED):
        assert decide(OWNER, Action.ASSISTANT_MANAGE, classroom) == Decision(True)
        assert decide(OTHER_PROFESSOR, Action.ASSISTANT_MANAGE, classroom) == Decision(False, NO_PERMISSION)
        assert decide(MEMBER, Action.ASSISTANT_MANAGE, classroom) == Decision(False, NO_PERMISSION)
        assert decide(ASSISTANT, Action.ASSISTANT_MANAGE, classroom) == Decision(False, NO_PERMISSION)
    assert decide(OWNER, Action.ASSISTANT_MANAGE, DELETED) == Decision(False, "deleted")


# --- 행위자 ----------------------------------------------------------------------------------------


def test_actor_assistant_carries_only_numbers():
    actor = Actor.assistant(assistant_id=5, classroom_id=1)
    assert (actor.kind, actor.assistant_id, actor.classroom_id) == ("assistant", 5, 1)
    assert actor.github_id is None and actor.membership_id is None


def test_actor_ref_names_who_acted_by_number():
    assert authz.actor_ref(OWNER) == ("professor", 100)
    assert authz.actor_ref(ASSISTANT) == ("assistant", 5)
    assert authz.actor_ref(MEMBER) == ("student", 7)


@pytest.mark.parametrize("actor", [ANON, NOT_ENTERED])
def test_actor_ref_refuses_actors_that_cannot_act(actor):
    with pytest.raises(ValueError):
        authz.actor_ref(actor)
