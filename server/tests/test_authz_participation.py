"""008 T007: 권한 행동 `participation.manage` 판단 표 (C8, C9, AC28)."""

import pytest

from app.authz import Action, Actor, ClassroomRef, Decision, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")
DELETED = ClassroomRef(id=1, owner_github_id=100, status="archived", deleted=True)
DELETED_ACTIVE = ClassroomRef(id=1, owner_github_id=100, status="active", deleted=True)

OWNER = Actor.professor(100)
OTHER_PROFESSOR = Actor.professor(999)
MEMBER = Actor.student(membership_id=7, classroom_id=1)
OTHER_MEMBER = Actor.student(membership_id=8, classroom_id=2)
NOT_ENTERED = Actor("student")
ASSISTANT = Actor.assistant(assistant_id=5, classroom_id=1)
OTHER_ASSISTANT = Actor.assistant(assistant_id=6, classroom_id=2)
ANON = Actor.anonymous()

NO_PERMISSION = "no_class_permission"


def test_owner_is_allowed_on_active_and_archived_and_blocked_on_deleted():
    assert decide(OWNER, Action.PARTICIPATION_MANAGE, OWN) == Decision(True)
    assert decide(OWNER, Action.PARTICIPATION_MANAGE, ARCHIVED) == Decision(True)
    assert decide(OWNER, Action.PARTICIPATION_MANAGE, DELETED) == Decision(False, "deleted")
    assert decide(OWNER, Action.PARTICIPATION_MANAGE, DELETED_ACTIVE) == Decision(False, "deleted")


@pytest.mark.parametrize(
    "actor",
    [OTHER_PROFESSOR, MEMBER, OTHER_MEMBER, NOT_ENTERED, ASSISTANT, OTHER_ASSISTANT],
)
@pytest.mark.parametrize("classroom", [OWN, ARCHIVED, DELETED, DELETED_ACTIVE])
def test_non_owners_are_denied_with_no_class_permission(actor, classroom):
    assert decide(actor, Action.PARTICIPATION_MANAGE, classroom) == Decision(False, NO_PERMISSION)


@pytest.mark.parametrize("classroom", [OWN, ARCHIVED, DELETED, DELETED_ACTIVE])
def test_anonymous_is_denied_with_not_logged_in(classroom):
    assert decide(ANON, Action.PARTICIPATION_MANAGE, classroom) == Decision(False, "not_logged_in")


def test_participation_manage_requires_a_classroom():
    assert decide(OWNER, Action.PARTICIPATION_MANAGE, None) == Decision(False, "unknown_action")
    assert decide(ASSISTANT, Action.PARTICIPATION_MANAGE, None) == Decision(False, NO_PERMISSION)
