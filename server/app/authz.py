"""권한 판단은 이 모듈의 `decide` 한 곳에서만 한다(C8).

화면이나 개별 라우트에 권한 판단을 흩어 놓지 않는다. 라우트는 `guard(...)` 의존성으로 이 함수를 부르고,
부르지 않는 라우트는 `PUBLIC_ROUTES`에 이름이 있어야 한다. 테스트가 라우트를 전수 검사한다.
"""

import sqlite3
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Annotated, Any, Literal

from fastapi import Depends, FastAPI, HTTPException
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIWebSocketRoute
from starlette.requests import HTTPConnection

from app.auth import SESSION_COOKIE, hash_token
from app.db import get_db


class Action(StrEnum):
    CLASSROOM_READ = "classroom.read"
    CLASSROOM_MANAGE = "classroom.manage"
    CLASSROOM_CLONE = "classroom.clone"  # 분반 만들기, 새 학기로 복제. 보관된 강좌도 복제할 수 있다
    ROSTER_MANAGE = "roster.manage"
    JOINREQUEST_DECIDE = "joinrequest.decide"
    PENDINGAUTH_VIEW = "pendingauth.view"
    STUDENT_ENTER = "student.enter"
    # 002 회차와 수업
    SESSION_MANAGE = "session.manage"  # 회차와 슬라이드 묶음 관리. 보관된 강좌도 관리는 된다
    COURSE_PDF_MANAGE = "course_pdf.manage"  # 011 강좌 PDF 올리기·교체·삭제. 소유 교수만, 보관된 강좌도 된다
    SESSION_PRESENT = "session.present"  # 시작·종료·이어서·시작 취소·넘기기. 진행 중인 강좌만(AC11). 출석 제어·자료 보내기는 007에서 뗐다(조교에게 열기 위해)
    CLASS_VIEW = "class.view"  # 슬라이드 묶음 파일, 끝난 회차 다시 보기, 이전 글 더 보기. 소유 교수 또는 입장한 학생(AC44). 조교는 거절(007 AC26)
    CLASS_LIVE = "class.live"  # 수업 상태(live), 회차 목록, 수업 WebSocket. class.view와 같은 판단에 조교가 더해진다(007)
    ITEMS_SEND = "items.send"  # 자료 보내기·거두기(007에서 session.present에서 뗌). 소유 교수·조교, 진행 중인 강좌만
    DECK_NOTES = "deck.notes"  # 발표자 노트. 소유 교수만(AC30)
    # 003 출석. 열기(수업 시작과 함께)는 session.present, 5분 연장·마감·다시 받기는 attendance.control(007)
    ATTENDANCE_MANAGE = "attendance.manage"  # 설정, CSV, 출석코드 받기(007: 현황·요청 처리·직접 바꾸기는 attendance.operate로 뗌). 교수 전용, 보관된 강좌도 된다
    ATTENDANCE_CONTROL = "attendance.control"  # 5분 연장·마감·다시 받기(007에서 session.present에서 뗌). 소유 교수·조교, 진행 중인 강좌만
    ATTENDANCE_OPERATE = "attendance.operate"  # 현황, 수기 보정, 수기 요청 처리(007에서 attendance.manage에서 뗌). 교수는 보관된 강좌도, 조교는 진행 중만
    ATTENDANCE_SELF = "attendance.self"  # 학생 본인의 코드 출석과 수기 요청. 입장한 학생만(AC27)
    # 004 채팅과 작성자 확인
    CHAT_POST = "chat.post"  # 글쓰기. 입장한 학생 또는 소유 교수, 진행 중인 강좌만(AC14, AC31)
    CHAT_MODERATE = "chat.moderate"  # 숨김·복원, 읽기 전용, 프로젝터 표시. 소유 교수, 진행 중인 강좌만(AC30)
    CHAT_MANAGE = "chat.manage"  # 채팅 시작 모드, 관리 페이지 글 목록. 소유 교수, 보관된 강좌도 된다(AC11, AC24)
    CHAT_WORDS = "chat.words"  # 채팅 금칙어 목록·추가·삭제(007). 소유 교수만. 보관된 강좌는 읽기만 되고 쓰기 409는 처리기가 거절한다(AC14)
    ASSISTANT_MANAGE = "assistant.manage"  # 조교 목록·등록·해제·로그인 끊기·링크·대기 코드(007). 소유 교수만. 보관된 강좌는 읽기만 되고 쓰기 409는 처리기가 거절한다
    ASSISTANT_ENTER = "assistant.enter"  # 조교 입장 링크 단계(007). 로그인 전에 열려야 하므로 student.enter와 같다
    IDENTITY_LOOKUP = "identity.lookup"  # 작성자 확인과 조회 기록. 소유 교수만, 따로 판단한다(C9)
    # 005 퀴즈. 학생이 퀴즈 상태를 읽는 것은 class.view를 쓴다
    QUIZ_MANAGE = "quiz.manage"  # 만들기·고치기·지우기. 소유 교수, 보관된 강좌도 된다(AC25, AC27)
    QUIZ_READ = "quiz.read"  # 준비된 퀴즈 목록(007에서 quiz.manage에서 뗌). 소유 교수(보관된 강좌도)·조교(진행 중만)
    QUIZ_RUN = "quiz.run"  # 열기·마감, 결과 보이기·내리기. 소유 교수, 진행 중인 강좌만(AC27)
    QUIZ_ANSWER = "quiz.answer"  # 답하기. 입장한 학생만, 진행 중인 강좌만. 교수는 답하지 않는다(AC28)
    # 006 수업 후 공개. PDF 올리기·바꾸기·지우기는 session.manage를 쓴다
    PUBLISH_READ = "publish.read"  # 공개 카드, 기록, 준비 화면의 목록. 소유 교수, 보관된 강좌도 된다(AC5, AC6)
    PUBLISH_RUN = "publish.run"  # 연결·끊기·바꾸기, 공개·다시 공개·내리기. 소유 교수, 진행 중인 강좌만(AC5, AC6)
    # 012 Slidev 소스 저장소 동기화. 006 공개 저장소 행동과 따로다
    SLIDEV_SYNC_READ = "slidev_sync.read"  # 연결 상태, 동기화 기록. 소유 교수, 보관된 강좌도 된다
    SLIDEV_SYNC_RUN = "slidev_sync.run"  # 연결·끊기·바꾸기, 미리 보기·동기화. 소유 교수, 진행 중인 강좌만(AC4)
    # 008 오늘의 퀴즈와 참여 점수. 지정·해제는 quiz.manage, 열기·마감은 quiz.run을 그대로 쓴다
    PARTICIPATION_MANAGE = "participation.manage"  # 참여 탭, CSV, 면제 횟수 설정. 소유 교수만, 보관된 강좌도 된다(AC23, AC26, AC28)
    # 강좌와 무관한 계정 단계 행동. 로그인한 교수만 할 수 있다
    ME_READ = "me.read"
    CLASSROOM_CREATE = "classroom.create"
    CLASSROOM_LIST = "classroom.list"


@dataclass(frozen=True)
class Actor:
    kind: Literal["anonymous", "professor", "student", "assistant"]
    github_id: int | None = None
    membership_id: int | None = None
    classroom_id: int | None = None
    assistant_id: int | None = None  # 조교는 번호로만 가리킨다(C7). 이메일·이름은 행위자에 없다

    @classmethod
    def anonymous(cls) -> "Actor":
        return cls("anonymous")

    @classmethod
    def professor(cls, github_id: int) -> "Actor":
        return cls("professor", github_id=github_id)

    @classmethod
    def student(cls, membership_id: int, classroom_id: int) -> "Actor":
        return cls("student", membership_id=membership_id, classroom_id=classroom_id)

    @classmethod
    def assistant(cls, assistant_id: int, classroom_id: int) -> "Actor":
        """이 강좌의 해제되지 않은 조교. `resolve_actor`가 쿠키를 확인한 뒤에만 만든다."""
        return cls("assistant", assistant_id=assistant_id, classroom_id=classroom_id)


def actor_ref(actor: Actor) -> tuple[str, int]:
    """운영 행동의 기록에 남길 `(actor_kind, actor_ref)`(C6, 007 AC29). 교수는 github_id, 조교는 조교 번호, 학생은 멤버십 번호다.
    기록할 수 없는 행위자(익명, 입장하지 않은 학생)는 오류다. 권한 판단을 거친 뒤에만 부른다."""
    if actor.kind == "professor" and actor.github_id is not None:
        return "professor", actor.github_id
    if actor.kind == "assistant" and actor.assistant_id is not None:
        return "assistant", actor.assistant_id
    if actor.kind == "student" and actor.membership_id is not None:
        return "student", actor.membership_id
    raise ValueError(f"기록할 수 없는 행위자입니다: {actor.kind}")


@dataclass(frozen=True)
class ClassroomRef:
    id: int
    owner_github_id: int
    status: Literal["active", "archived"]
    deleted: bool = False  # 교수가 삭제한 강좌(001 T041). 소유 교수에게는 "삭제된 강좌입니다."로 막는다


def classroom_ref(row: sqlite3.Row) -> ClassroomRef:
    """`classrooms` 행(id, owner_github_id, status, deleted_at)에서 권한 판단용 강좌를 만든다. `ClassroomRef`를 만드는 유일한 곳이다."""
    return ClassroomRef(
        id=row["id"], owner_github_id=row["owner_github_id"], status=row["status"], deleted=row["deleted_at"] is not None
    )


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: str = "ok"

    def __bool__(self) -> bool:
        return self.allowed


_OWNER_ONLY = {
    Action.CLASSROOM_MANAGE,
    Action.CLASSROOM_CLONE,
    Action.ROSTER_MANAGE,
    Action.JOINREQUEST_DECIDE,
    Action.PENDINGAUTH_VIEW,
}


# 002·003 교수 전용 행동. 권한이 없으면 002 AC43·003 AC26 문구("이 강좌에 대한 권한이 없습니다.")를 쓴다
_SESSION_OWNER_ONLY = {
    Action.SESSION_MANAGE,
    Action.SESSION_PRESENT,
    Action.ITEMS_SEND,
    Action.DECK_NOTES,
    Action.ATTENDANCE_MANAGE,
    Action.ATTENDANCE_CONTROL,
    Action.ATTENDANCE_OPERATE,
    Action.CHAT_MODERATE,
    Action.CHAT_MANAGE,
    Action.CHAT_WORDS,
    Action.ASSISTANT_MANAGE,
    Action.QUIZ_MANAGE,
    Action.QUIZ_READ,
    Action.QUIZ_RUN,
    Action.PUBLISH_READ,
    Action.PUBLISH_RUN,
    Action.PARTICIPATION_MANAGE,
    Action.COURSE_PDF_MANAGE,
    Action.SLIDEV_SYNC_READ,
    Action.SLIDEV_SYNC_RUN,
}
# 진행 중인 강좌에서만 되는 교수 전용 행동(보관된 강좌는 수업이 없다, 002 AC11). 공개는 보관된 강좌에서 막는다(006 AC5)
_ACTIVE_ONLY = {
    Action.SESSION_PRESENT,
    Action.ITEMS_SEND,
    Action.ATTENDANCE_CONTROL,
    Action.CHAT_MODERATE,
    Action.QUIZ_RUN,
    Action.PUBLISH_RUN,
    Action.SLIDEV_SYNC_RUN,
}

# 조교의 허용 목록(007 plan '권한 판단'). 여기에 없는 행동은 모두 기본 거부다. 조교는 그 강좌의 해제되지 않은 조교이고
# 강좌가 진행 중(보관·삭제되지 않음)일 때만 이 행동을 한다. `identity.lookup`(C9)은 여기에 들어가도 맨 앞 분기가 거절한다
_ASSISTANT_ALLOWED = frozenset(
    {
        Action.ATTENDANCE_CONTROL,
        Action.ATTENDANCE_OPERATE,
        Action.ITEMS_SEND,
        Action.CHAT_MODERATE,
        Action.CHAT_POST,
        Action.QUIZ_RUN,
        Action.QUIZ_READ,
        Action.CLASS_LIVE,
    }
)
# 입장 링크 단계는 행위자를 보지 않는다(로그인 전에 열려야 한다)
_ENTER_ACTIONS = frozenset({Action.STUDENT_ENTER, Action.ASSISTANT_ENTER})


_ACCOUNT_LEVEL = {Action.ME_READ, Action.CLASSROOM_CREATE, Action.CLASSROOM_LIST}


def decide(actor: Actor, action: Action | str, classroom: ClassroomRef | None = None) -> Decision:
    """이 행위자가 이 강좌에서 이 행동을 할 수 있는가. 기본은 거부다."""
    try:
        action = Action(action)
    except ValueError:
        return Decision(False, "unknown_action")

    if action is Action.IDENTITY_LOOKUP:
        # C9: 작성자 확인은 소유 교수만. 맨 앞에서 따로 판단해, 아래 어느 묶음의 조건이 넓어지거나(005 조교 등)
        # 실수로 이 행동이 묶음에 들어가도 넓어지지 않는다. 보관된 강좌도 된다(끝난 뒤 사안 확인)
        if actor.kind == "assistant":  # 조교는 어느 강좌의 조교든, 강좌가 없어도 같은 문구로 거절한다(AC28)
            return Decision(False, "no_class_permission")
        if classroom is None:
            return Decision(False, "unknown_action")
        if actor.kind == "anonymous":
            return Decision(False, "not_logged_in")
        if actor.kind == "professor" and actor.github_id == classroom.owner_github_id:
            return Decision(True)
        return Decision(False, "no_class_permission")  # 조교(어느 강좌의 조교든)와 학생도 여기서 거절된다

    if actor.kind == "assistant" and action not in _ENTER_ACTIONS:
        # 조교는 허용 목록 안의 행동만, 그 강좌의 진행 중인 강좌에서만 한다. 나머지(계정 단계·교수 전용·강좌 없음 포함)는 모두 같은
        # 문구로 거절한다(AC28). 해제·취소된 조교는 resolve_actor가 익명으로 만들어 여기에 오지 않는다
        if (
            classroom is not None
            and action in _ASSISTANT_ALLOWED
            and actor.classroom_id == classroom.id
            and classroom.status == "active"
            and not classroom.deleted
        ):
            return Decision(True)
        return Decision(False, "no_class_permission")

    if action in _ACCOUNT_LEVEL:  # 강좌와 무관하다
        if actor.kind == "anonymous":
            return Decision(False, "not_logged_in")
        return Decision(True) if actor.kind == "professor" else Decision(False, "forbidden")

    if classroom is None:  # 강좌 단위 행동인데 대상이 없다
        return Decision(False, "unknown_action")

    if action in _ENTER_ACTIONS:
        # 초대 링크(학생)·조교 입장 링크로 들어오는 사람은 아직 로그인하지 않았다. 보관된 강좌만 막는다
        # 삭제된 강좌의 링크는 보관·폐기와 다른 문구를 낸다(001 AC63). 가장 먼저 본다: 삭제는 status도 archived로 둔다
        if classroom.deleted:
            return Decision(False, "link_deleted")
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    if actor.kind == "anonymous":
        return Decision(False, "not_logged_in")

    if classroom.deleted and actor.kind == "professor" and actor.github_id == classroom.owner_github_id:
        return Decision(False, "deleted")  # 삭제된 강좌는 소유 교수도 열 수 없다. 다른 사람에게는 삭제 여부를 알리지 않는다(아래 판단 그대로)

    if action in _OWNER_ONLY:
        if actor.kind != "professor":
            return Decision(False, "forbidden")
        return Decision(True) if actor.github_id == classroom.owner_github_id else Decision(False, "not_owner")

    if action in _SESSION_OWNER_ONLY:
        if actor.kind != "professor" or actor.github_id != classroom.owner_github_id:
            return Decision(False, "no_class_permission")
        if action in _ACTIVE_ONLY and classroom.status != "active":
            return Decision(False, "archived_no_class")
        return Decision(True)

    if action is Action.CHAT_POST:
        # 조교 글은 위 조교 분기가 이미 판단했다. 교수는 소유한 진행 중인 강좌에서 쓴다(AC14). 학생은 입장한 강좌에서(AC31). 회차 상태·읽기 전용은 처리기가 본다
        if actor.kind == "professor":
            if actor.github_id != classroom.owner_github_id:
                return Decision(False, "no_class_permission")
            return Decision(True) if classroom.status == "active" else Decision(False, "archived_no_class")
        if actor.classroom_id != classroom.id:
            return Decision(False, "not_member_chat")
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    if action is Action.QUIZ_ANSWER:
        # 학생은 입장한 강좌에서만 답한다(AC28). 교수(와 학생이 아닌 누구)는 답하지 않는다(AC27 문구).
        # 입장하지 않은 학생에게는 다시 입장하라는 안내를 준다(사용자 결정, T002 노트). 회차·열린 퀴즈는 처리기가 본다
        if actor.kind != "student":
            return Decision(False, "no_class_permission")
        if actor.classroom_id != classroom.id:
            return Decision(False, "not_member_quiz")
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    if action in (Action.CLASS_VIEW, Action.CLASS_LIVE):
        if actor.kind == "professor":
            ok = actor.github_id == classroom.owner_github_id
            return Decision(True) if ok else Decision(False, "no_class_permission")
        if actor.classroom_id != classroom.id:
            return Decision(False, "not_member")
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    if action is Action.ATTENDANCE_SELF:
        # 교수는 학생 대신 코드로 출석하거나 요청을 보내지 않는다. 바꾸기는 attendance.manage로 한다
        if actor.kind != "student":
            return Decision(False, "forbidden")
        if actor.classroom_id != classroom.id:
            return Decision(False, "not_member_attend")  # 출석을 보내는 경로라 '볼 수'가 아닌 문구(T002 노트)
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    if action is Action.CLASSROOM_READ:
        if actor.kind == "professor":
            return Decision(True) if actor.github_id == classroom.owner_github_id else Decision(False, "not_owner")
        if actor.classroom_id != classroom.id:
            return Decision(False, "not_member")
        return Decision(True) if classroom.status == "active" else Decision(False, "archived")

    return Decision(False, "unknown_action")


# --- 라우트에 거는 의존성 ---------------------------------------------------------

_DENIAL: dict[str, tuple[int, str]] = {
    "not_logged_in": (401, "로그인이 필요합니다. 로그인한 뒤 다시 시도해 주세요."),
    "not_owner": (403, "이 강좌를 볼 권한이 없습니다."),
    "forbidden": (403, "이 작업을 할 권한이 없습니다."),
    "not_member": (403, "이 강좌에 입장한 학생만 볼 수 있습니다."),
    "archived": (403, "이 강좌는 보관되었습니다. 교수님께 문의해 주세요."),
    "unknown_action": (403, "허용되지 않은 요청입니다."),
    "no_class_permission": (403, "이 강좌에 대한 권한이 없습니다."),  # 002 AC43
    "not_member_attend": (403, "이 강좌에 입장한 학생만 출석할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."),
    "not_member_chat": (403, "이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."),
    "not_member_quiz": (403, "이 강좌에 입장한 학생만 답할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요."),
    "deleted": (404, "삭제된 강좌입니다."),  # 001 AC62
    "link_deleted": (404, "이 링크는 더 이상 사용할 수 없습니다. 교수님께 문의해 주세요."),  # 001 AC63(학생에게)
    "archived_no_class": (409, "보관된 강좌는 수업을 시작할 수 없습니다."),  # 002 AC11
}
_NOT_FOUND = "찾을 수 없는 강좌입니다."


@dataclass(frozen=True)
class Granted:
    actor: Actor
    resource: ClassroomRef | None = None


def get_actor(request: HTTPConnection, db: Annotated[sqlite3.Connection, Depends(get_db)]) -> Actor:
    """요청한 사람이 누구인가. 유효한 교수 로그인 상태가 있으면 교수, 아니면 익명이다.

    학생의 기기 로그인은 강좌를 가리키는 초대 링크 경로(`join.py`)가 `student_login.current_login`으로 직접 확인한다.
    수업·출석·채팅처럼 입장한 학생도 쓰는 경로는 이 함수 대신 `class_access.guard_class`(학생 행위자를 만든다)를 쓴다.
    `guard`를 쓰면 학생은 모두 익명이 되어 401을 받는다.
    """
    token = request.cookies.get(SESSION_COOKIE)
    if token:
        now = request.app.state.clock.now().isoformat()
        row = db.execute(
            "SELECT github_id FROM professor_sessions "
            "WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
            (hash_token(token), now),
        ).fetchone()
        if row is not None:
            return Actor.professor(row["github_id"])
    return Actor.anonymous()


def _deny(decision: Decision) -> HTTPException:
    status, message = _DENIAL.get(decision.reason, _DENIAL["unknown_action"])
    return HTTPException(status_code=status, detail=message)


# --- 요청의 행위자(007 plan '행위자 판정') ----------------------------------------------------------------------

ACTOR_HEADER = "x-actor"  # 요청이 스스로 밝히는 역할. 사용자 정의 헤더라 다른 사이트의 요청은 사전 요청 없이 붙이지 못한다
ASSISTANT_ROLE = "assistant"


def assistant_cookie(classroom_id: int) -> str:
    """조교 로그인 쿠키 이름. 강좌마다 따로라 두 강좌의 조교가 한 기기를 써도 덮어쓰지 않고, 다른 강좌의 쿠키가 이 강좌에 쓰이지 않는다."""
    return f"assistant_{classroom_id}"


def wants_assistant(request: HTTPConnection) -> bool:
    """요청이 조교로 밝혔는가. HTTP는 헤더만, WebSocket은 질의 값(`?as=assistant`)만 본다. HTTP의 질의 값은 읽지 않는다
    (다른 사이트의 GET도 질의 값은 붙일 수 있다)."""
    if request.scope["type"] == "websocket":
        return request.query_params.get("as") == ASSISTANT_ROLE
    return request.headers.get(ACTOR_HEADER) == ASSISTANT_ROLE


def assistant_actor(request: HTTPConnection, db: sqlite3.Connection, classroom_id: int) -> Actor | None:
    """이 강좌의 조교 쿠키가 유효하면 조교 행위자. 쿠키가 없거나 로그인이 취소·만료됐거나 조교가 해제됐으면 None."""
    token = request.cookies.get(assistant_cookie(classroom_id))
    if not token:
        return None
    now = request.app.state.clock.now().isoformat()
    row = db.execute(
        "SELECT l.assistant_id FROM assistant_logins l "
        "JOIN classroom_assistants a ON a.id = l.assistant_id AND a.classroom_id = l.classroom_id "
        "WHERE l.token_hash = ? AND l.classroom_id = ? AND l.revoked_at IS NULL "
        "AND (l.expires_at IS NULL OR l.expires_at > ?) AND a.removed_at IS NULL",
        (hash_token(token), classroom_id, now),
    ).fetchone()
    return None if row is None else Actor.assistant(row["assistant_id"], classroom_id)


StudentResolver = Callable[[HTTPConnection, sqlite3.Connection, ClassroomRef], Actor]


def resolve_actor(
    request: HTTPConnection,
    db: sqlite3.Connection,
    classroom: ClassroomRef,
    *,
    professor: Actor | None = None,
    students: StudentResolver | None = None,
) -> Actor:
    """이 강좌 안에서 요청한 사람이 누구인가. `guard`와 `guard_class`가 모두 이것을 쓴다(C8).

    1. 요청이 조교로 밝히면(HTTP `X-Actor: assistant`, WebSocket `?as=assistant`) 이 강좌의 조교 쿠키만 본다. 유효하지 않으면 익명이다:
       교수·학생 쿠키로 떨어지지 않는다(같은 브라우저의 이중 신분이 섞이지 않게, AC23).
    2. 그 외에는 교수 세션이면 교수. 3. 아니면 학생(`students`를 준 `guard_class`만), 아니면 익명.
    """
    if wants_assistant(request):
        return assistant_actor(request, db, classroom.id) or Actor.anonymous()
    actor = professor if professor is not None else get_actor(request, db)
    if actor.kind == "professor" or students is None:
        return actor
    return students(request, db, classroom)


def _refusal(
    request: HTTPConnection, db: sqlite3.Connection, classroom: ClassroomRef, actor: Actor, decision: Decision
) -> HTTPException:
    """거절 응답. 역할을 밝히지 않은 요청이 거절될 때 이 강좌의 유효한 조교 쿠키가 있으면, 조교 화면이 받을 문구와 같게 맞춘다.
    권한은 그대로 거부다(허용으로 바꾸지 않는다)."""
    unidentified = actor.kind == "anonymous" or (actor.kind == "student" and actor.membership_id is None)
    if unidentified and not wants_assistant(request) and assistant_actor(request, db, classroom.id) is not None:
        return _deny(Decision(False, "no_class_permission"))
    return _deny(decision)


def guard(action: Action, load: Callable[..., ClassroomRef | None]) -> Callable[..., Granted]:
    """라우트에 `Depends(guard(행동, 강좌 불러오기))`로 건다. 허용되면 행위자와 강좌를 돌려준다."""

    def check(
        request: HTTPConnection,
        db: Annotated[sqlite3.Connection, Depends(get_db)],
        professor: Annotated[Actor, Depends(get_actor)],
        classroom: Annotated[ClassroomRef | None, Depends(load)],
    ) -> Granted:
        if classroom is None:
            # 로그인하지 않은 사람에게는 강좌가 있는지 없는지 알려 주지 않는다. 입장 링크 단계(로그인 전)는 404다
            anonymous = professor.kind == "anonymous" or wants_assistant(request)
            if anonymous and action not in _ENTER_ACTIONS:
                status, message = _DENIAL["not_logged_in"]
                raise HTTPException(status_code=status, detail=message)
            raise HTTPException(status_code=404, detail=_NOT_FOUND)
        actor = resolve_actor(request, db, classroom, professor=professor)
        decision = decide(actor, action, classroom)
        if not decision:
            raise _refusal(request, db, classroom, actor, decision)
        return Granted(actor=actor, resource=classroom)

    check.__authz_guard__ = True  # type: ignore[attr-defined]
    check.__authz_action__ = action  # type: ignore[attr-defined]
    return check


def guard_account(action: Action) -> Callable[..., Granted]:
    """강좌와 무관한 행동(예: 내 정보 보기)에 거는 의존성."""

    def check(actor: Annotated[Actor, Depends(get_actor)]) -> Granted:
        decision = decide(actor, action, None)
        if not decision:
            raise _deny(decision)
        return Granted(actor=actor)

    check.__authz_guard__ = True  # type: ignore[attr-defined]
    check.__authz_action__ = action  # type: ignore[attr-defined]
    return check


# 권한 판단 없이 열려 있는 라우트. 로그인 전에도 열려야 하는 것만 여기에 이름을 올린다.
# 라우트를 추가할 때 이 목록을 고치게 되므로 리뷰에서 보인다.
PUBLIC_ROUTES: frozenset[tuple[str, str]] = frozenset(
    {
        ("GET", "/api/health"),
        ("GET", "/api/auth/github/login"),  # 로그인 전에 열려야 한다
        ("GET", "/api/auth/github/callback"),
        ("POST", "/api/auth/logout"),  # 자기 로그인 상태를 지울 뿐이라 별도 판단이 없다
        ("GET", "/api/docs"),
        ("GET", "/api/openapi.json"),
        ("GET", "/{full_path:path}"),  # 클라이언트 화면(SPA)과 정적 파일
    }
)


def _has_guard(dependant: Dependant) -> bool:
    for dep in dependant.dependencies:
        if getattr(dep.call, "__authz_guard__", False) or _has_guard(dep):
            return True
    return False


def _flatten(routes: Any) -> Any:
    """include_router로 붙인 라우터를 풀어 라우트를 하나씩 돌려준다.

    FastAPI는 포함된 라우터를 app.routes에 풀어 두지 않고 `effective_route_contexts()`로만 보여 준다.
    풀린 항목도 path, methods, dependant를 가져서 같은 방식으로 검사할 수 있다.
    """
    for route in routes:
        expand = getattr(route, "effective_route_contexts", None)
        if callable(expand):
            yield from expand()
        else:
            yield route


def _methods_of(route: Any) -> set[str]:
    original = getattr(route, "original_route", route)
    if isinstance(original, APIWebSocketRoute):
        return {"WEBSOCKET"}
    return set(getattr(route, "methods", None) or {"GET"}) - {"HEAD", "OPTIONS"}


def _path_and_dependant(route: Any) -> tuple[str | None, Dependant | None]:
    """라우트의 경로와 의존성 정보. include_router로 붙인 WebSocket 라우트는 풀어 낸 항목에 경로와 의존성이 비어 있어
    원본 라우트에서 읽는다(포함할 때 붙인 접두사는 반영되지 않으니 WebSocket 라우터는 접두사 없이 포함한다)."""
    original = getattr(route, "original_route", None)
    if isinstance(original, APIWebSocketRoute):
        return original.path, original.dependant
    return getattr(route, "path", None), getattr(route, "dependant", None)


def registered_routes(app: FastAPI) -> list[tuple[str, str]]:
    """앱에 등록된 모든 (메서드, 경로). 모르는 종류의 라우트는 ("UNKNOWN", 종류)로 보인다."""
    found: list[tuple[str, str]] = []
    for route in _flatten(app.routes):
        path, _ = _path_and_dependant(route)
        if path is None:
            found.append(("UNKNOWN", type(route).__name__))
            continue
        found.extend((method, path) for method in sorted(_methods_of(route)))
    return found


def routes_without_authz(app: FastAPI) -> list[tuple[str, str]]:
    """`guard`도 없고 `PUBLIC_ROUTES`에도 없는 라우트를 (메서드, 경로)로 돌려준다.

    모르는 종류의 라우트는 통과시키지 않고 ("UNKNOWN", 종류)로 돌려준다(fail closed).
    """
    missing: list[tuple[str, str]] = []
    for route in _flatten(app.routes):
        path, dependant = _path_and_dependant(route)
        if path is None:
            missing.append(("UNKNOWN", type(route).__name__))
            continue
        guarded = dependant is not None and _has_guard(dependant)
        for method in sorted(_methods_of(route)):
            if not guarded and (method, path) not in PUBLIC_ROUTES:
                missing.append((method, path))
    return missing
