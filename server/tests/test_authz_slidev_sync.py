"""012 T002: 소스 저장소 동기화 권한은 그 강좌의 교수만(AC4, C8)."""

import pytest

from app import authz
from app.authz import Action, Actor, ClassroomRef, decide

OWN = ClassroomRef(id=1, owner_github_id=100, status="active")
ARCHIVED = ClassroomRef(id=1, owner_github_id=100, status="archived")
OWNER = Actor.professor(100)
OTHERS = {
    "stranger": Actor.professor(999),
    "assistant": Actor.assistant(1, 1),
    "assistant_of_other": Actor.assistant(2, 2),
    "member": Actor.student(membership_id=7, classroom_id=1),
    "member_of_other": Actor.student(membership_id=8, classroom_id=2),
    "not_entered": Actor("student"),
}
ACTIONS = (Action.SLIDEV_SYNC_READ, Action.SLIDEV_SYNC_RUN)
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def message(decision) -> str:
    return authz._DENIAL[decision.reason][1]


def test_action_names():
    assert Action.SLIDEV_SYNC_READ == "slidev_sync.read"
    assert Action.SLIDEV_SYNC_RUN == "slidev_sync.run"


@pytest.mark.constitution
def test_c8_소유_교수는_읽고_실행하며_보관된_강좌는_읽기만_한다():
    assert decide(OWNER, Action.SLIDEV_SYNC_READ, OWN)
    assert decide(OWNER, Action.SLIDEV_SYNC_RUN, OWN)
    assert decide(OWNER, Action.SLIDEV_SYNC_READ, ARCHIVED)
    assert decide(OWNER, Action.SLIDEV_SYNC_RUN, ARCHIVED).reason == "archived_no_class"


@pytest.mark.constitution
@pytest.mark.parametrize("classroom", [OWN, ARCHIVED])
@pytest.mark.parametrize("action", ACTIONS)
@pytest.mark.parametrize("name", OTHERS)
def test_c8_그_밖의_사람은_거절한다(name, action, classroom):
    decision = decide(OTHERS[name], action, classroom)
    assert not decision
    assert message(decision) == NO_PERMISSION


@pytest.mark.constitution
@pytest.mark.parametrize("action", ACTIONS)
def test_c8_로그인하지_않으면_로그인_안내다(action):
    decision = decide(Actor.anonymous(), action, OWN)
    assert decision.reason == "not_logged_in"
    assert message(decision).startswith("로그인이 필요합니다.")
