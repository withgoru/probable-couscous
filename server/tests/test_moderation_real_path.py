"""007 T022 필수 회귀(C2, C7): 실제 경로(API)로 만든 금칙어·승인제·조교 입장·조교 글·운영 행동이 공개 결과와 DB 어디에도 새지 않는다.

T003의 회귀(`test_c7_email_scan.py`, `test_publish_build.py`)는 값을 DB에 직접 시드했다. 여기서는 같은 검사를 **실제로 요청을 보내 만든**
데이터에 다시 돈다: 학생·조교 입장(메일 코드), 승인제와 승인 대기 글, 금칙어 거절, 조교 글, 조교의 숨김·승인·출석·퀴즈·자료, 교수의 작성자 확인,
인증 메일 발송(성공·포기), 강좌 보관까지. 그 뒤 모든 표의 모든 값을 훑고, 공개 후보를 전부 골라 만든 모든 파일을 훑는다.
"""

import re

import pytest
from assistant_world import assistant_link, enter_as_assistant, new_course, register
from attendance_world import act, entered_student, make_session
from conftest import ORIGIN
from test_c7_email_scan import ALLOWED, EMAIL_SHAPE, SYSTEM
from test_publish_build import collect_inputs
from test_quiz_manage import create, made

from app.publish_build import build_files

SECRETS = {
    "hold": "승인대기비밀문장",
    "hidden": "숨긴글비밀문장",
    "assistant_chat": "조교글비밀문장",
    "word": "금칙어비밀낱말",
    "blocked": "금칙어비밀낱말이 들어간 글",
}
STUDENT_EMAILS = ("kim.secret@univ.ac.kr", "lee.secret@univ.ac.kr")
STUDENT_NAMES = ("김비밀", "이비밀")
STUDENT_NOS = ("20240001", "20240002")
ASSISTANT_EMAILS = ("ta.secret@univ.ac.kr", "waiting.secret@univ.ac.kr", "gone.secret@univ.ac.kr")
ASSISTANT_NAMES = ("조교이름비밀", "대기조교비밀", "해제조교비밀")
TEACHER_ITEM = "교수가보낸공개자료"


@pytest.fixture
def scenario(world):
    """실제 요청으로 한 수업을 치른다. (world, 교수, 강좌, 회차)."""
    prof, cid = new_course(world)
    students = [
        entered_student(world, prof, cid, email, no=no, name=name)
        for email, no, name in zip(STUDENT_EMAILS, STUDENT_NOS, STUDENT_NAMES, strict=True)
    ]
    for client in students:
        client.headers.update(ORIGIN)
    register(prof, cid, ASSISTANT_NAMES[0], ASSISTANT_EMAILS[0])
    register(prof, cid, ASSISTANT_NAMES[1], ASSISTANT_EMAILS[1])
    gone = register(prof, cid, ASSISTANT_NAMES[2], ASSISTANT_EMAILS[2])
    link = assistant_link(prof, cid)
    ta, _ = enter_as_assistant(world, link, ASSISTANT_EMAILS[0])
    world.clock.advance(seconds=2)
    # 메일이 늦어 교수님께 알린 조교, 코드를 받고 곧 해제된 조교(보내지 못한 코드 메일은 포기된다)
    waiting = world.client()
    waiting.headers.update(ORIGIN)
    assert waiting.post(f"/api/assistant/{link}/email", json={"email": ASSISTANT_EMAILS[1]}).status_code == 200
    assert waiting.post(f"/api/assistant/{link}/notify-professor", json={"email": ASSISTANT_EMAILS[1]}).status_code == 200
    removed = world.client()
    removed.headers.update(ORIGIN)
    assert removed.post(f"/api/assistant/{link}/email", json={"email": ASSISTANT_EMAILS[2]}).status_code == 200
    assert prof.delete(f"/api/classrooms/{cid}/assistants/{gone}").status_code == 200  # 아직 보내지 않은 코드 메일이 남은 채
    world.app.state.mail_worker.process_due()
    assert prof.get(f"/api/classrooms/{cid}/assistants/pending-codes").status_code == 200  # 코드 열람 기록

    assert prof.post(f"/api/classrooms/{cid}/chat-words", json={"word": SECRETS["word"]}).status_code == 201
    sid = make_session(prof, cid, "1회차")
    assert act(prof, cid, sid, "start").status_code == 200
    base, chat = f"/api/classrooms/{cid}/sessions/{sid}", f"/api/class/{cid}/sessions/{sid}/chat"
    assert ta.put(base + "/chat-settings", json={"mode": "approval", "on_projector": True}).status_code == 200
    held = students[0].post(chat, json={"body": SECRETS["hold"], "client_key": "a"}).json()["message"]
    assert students[0].post(chat, json={"body": SECRETS["blocked"], "client_key": "b"}).status_code in (422, 429)
    hidden = students[1].post(chat, json={"body": SECRETS["hidden"], "client_key": "c"}).json()["message"]
    assert ta.post(f"{base}/chat/{hidden['id']}/hide").status_code == 200
    assert ta.post(chat, json={"body": SECRETS["assistant_chat"], "client_key": "d"}).status_code == 201
    world.clock.advance(seconds=10)
    other = students[1].post(chat, json={"body": "다른 대기 글", "client_key": "e"}).json()["message"]
    assert ta.post(f"{base}/chat/{other['id']}/approve").status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/identity-lookups", json={"message_id": held["id"], "reason": "threat"}).status_code == 201
    asked = students[0].post(f"/api/class/{cid}/sessions/{sid}/attendance-requests", json={"reason": "코드를 놓쳤습니다", "client_key": "r"})
    assert asked.status_code == 201
    request = ta.get(base + "/attendance").json()["requests"][0]["id"]
    assert ta.post(f"/api/classrooms/{cid}/attendance-requests/{request}/approve").status_code == 200
    assert ta.post(base + "/items", json={"body": TEACHER_ITEM, "url": None, "client_key": "i"}).status_code == 201
    quiz = made(create(prof, cid, sid))
    assert ta.post(f"{base}/quizzes/{quiz['id']}/open").status_code == 200
    answer = students[0].post(f"/api/class/{cid}/sessions/{sid}/quizzes/{quiz['id']}/answers", json={"choice_id": quiz["choices"][1]["id"], "client_key": "q"})
    assert answer.status_code == 201
    assert ta.post(f"{base}/quizzes/{quiz['id']}/close").status_code == 200
    world.clock.advance(seconds=2)
    world.app.state.mail_worker.process_due()
    assert act(prof, cid, sid, "end").status_code == 200
    return world, prof, cid, sid


def all_values(db):
    for (table,) in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").fetchall():
        for row in db.execute(f'SELECT * FROM "{table}"'):
            for column in row.keys():  # noqa: SIM118
                if row[column] is not None:
                    yield table, column, str(row[column])


@pytest.mark.constitution
def test_c7_real_requests_leave_emails_names_and_numbers_only_in_the_allowed_tables(scenario):
    world, _prof, _cid, _sid = scenario
    db = world.db()
    tables = {t for t, _, _ in all_values(db)}
    tables - SYSTEM - ALLOWED
    # 시나리오가 실제로 이 표들을 채웠는지(빈 검사가 되지 않게)
    for table in ("chat_messages", "chat_listing", "chat_moderation", "events", "attendance_marks", "attendance_decisions",
                  "identity_lookups", "chat_filter_words", "assistant_logins", "assistant_challenges", "memberships",
                  "quiz_answers", "session_items"):  # fmt: skip
        assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] >= 1, table
    leaks = []
    secret_emails = (*STUDENT_EMAILS, *ASSISTANT_EMAILS)
    for table, column, text in all_values(db):
        if table in SYSTEM or table in ALLOWED:
            continue
        if EMAIL_SHAPE.search(text) or any(email in text.lower() for email in secret_emails):
            leaks.append((table, column))
    assert leaks == [], f"허용되지 않은 표에 이메일이 있다: {leaks}"
    # 이름·학번은 명단(과 조교 이름은 조교 표)에만 있다(C9)
    only = {name: {"roster_entries", "join_requests"} for name in (*STUDENT_NAMES, *STUDENT_NOS)}
    only |= {name: {"classroom_assistants"} for name in ASSISTANT_NAMES}
    wrong = [(table, column) for table, column, text in all_values(db) for name, ok in only.items() if name in text and table not in ok]
    assert wrong == [], wrong


@pytest.mark.constitution
def test_c7_every_finished_mail_request_has_no_address_left(scenario):
    world, *_ = scenario
    with world.db() as db:
        done = [dict(r) for r in db.execute("SELECT kind, status, to_email FROM mail_outbox WHERE status IN ('sent', 'failed')")]
    assert {(r["kind"], r["status"]) for r in done} >= {("code", "sent"), ("assistant_code", "sent"), ("assistant_code", "failed")}
    assert all(r["to_email"] is None for r in done)
    assert not [r for r in done if r["status"] == "failed" and r["kind"] == "assistant_code" and r["to_email"]]


@pytest.mark.constitution
def test_c7_the_recorded_actors_carry_numbers_never_emails_or_names(scenario):
    world, *_ = scenario
    with world.db() as db:
        events = [tuple(r) for r in db.execute("SELECT type, actor_kind, actor_ref, payload FROM events")]
    kinds = {e[0] for e in events}
    assert {"assistant_added", "assistant_removed", "assistant_code_viewed", "chat_mode_changed"} <= kinds
    assert {e[1] for e in events if e[0].startswith("assistant_")} == {"professor"}
    assert any(e[1] == "assistant" for e in events)
    blob = " ".join(str(e) for e in events)
    assert not EMAIL_SHAPE.search(blob) and not any(n in blob for n in (*ASSISTANT_NAMES, *STUDENT_NAMES))


@pytest.mark.constitution
def test_c2_nothing_from_the_real_scenario_reaches_a_published_file(scenario):
    world, _prof, cid, sid = scenario
    db = world.db()
    files = build_files(collect_inputs(db, cid, sid))
    assert len(files) == 3
    everything = b"\n".join(f.path.encode() + b"\0" + f.data for f in files)
    assert TEACHER_ITEM.encode() in everything and "퀴즈 1. 2".encode() in everything  # 교수가 낸 자료와 퀴즈는 나간다(빈 검사가 아니다)
    nicknames = [r[0] for r in db.execute("SELECT nickname FROM memberships")]
    assert len(nicknames) == 2
    leaked = [
        s for s in (*SECRETS.values(), *STUDENT_EMAILS, *STUDENT_NAMES, *STUDENT_NOS, *ASSISTANT_EMAILS, *ASSISTANT_NAMES, *nicknames)
        if s.encode() in everything
    ]
    assert leaked == []
    assert re.search(rb"[\w.+-]+@[\w-]+\.[\w.]+", everything) is None


@pytest.mark.constitution
def test_c2_the_real_scenario_filled_every_table_the_public_path_must_not_read(scenario):
    world, *_ = scenario
    with world.db() as db:
        for table in ("chat_listing", "chat_filter_words", "classroom_assistants", "assistant_challenges", "assistant_logins", "chat_moderation"):
            assert db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] >= 1, table
