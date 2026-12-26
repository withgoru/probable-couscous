"""007 T003 필수 회귀(C7): 학생·조교의 이메일은 허용된 표에만 있다.

학생과 조교 시나리오를 한 DB에 시드하고(명단, 계정, 입장 요청, 인증 챌린지, 발송 대기 메일, 조교 등록, 채팅, 공개 순서,
숨김, 출석, 기록), 모든 표의 모든 값을 훑는다. 허용된 표 밖에서는 시드한 이메일도, 이메일 모양의 값도 나오면 안 된다.
조교 시나리오(API)는 007 T022가 같은 검사를 실제 경로로 다시 돈다.
"""

import re
from datetime import UTC, datetime

import pytest

from app import events
from app.clock import ManualClock
from app.db import MIGRATIONS_DIR, connect, migrate

NOW = "2026-03-01T09:00:00+00:00"
LATER = "2026-03-01T09:00:05+00:00"
STUDENT_EMAIL = "student.secret@univ.ac.kr"
ASSISTANT_EMAIL = "ta.secret@univ.ac.kr"
SAME_PERSON_EMAIL = "both.roles@univ.ac.kr"  # 학생이면서 조교인 사람(스펙 AC23)
EMAIL_SHAPE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
# 이메일을 가져도 되는 표(C7, C11: 보관 6개월 정리가 비우는 대상). 발송 대기 메일은 보낸 뒤 주소를 비운다
ALLOWED = {
    "accounts",
    "roster_entries",
    "join_requests",
    "login_challenges",  # 학생 인증 챌린지의 이메일(정리 대상)
    "mail_outbox",
    "classroom_assistants",
}
SYSTEM = {"schema_migrations"}


@pytest.fixture
def db(tmp_path):
    conn = connect(tmp_path / "app.db")
    migrate(conn, MIGRATIONS_DIR, ManualClock(datetime(2026, 3, 1, 9, tzinfo=UTC)))
    conn.execute("INSERT INTO professors(github_id, login, created_at) VALUES (7, 'p', ?)", (NOW,))
    conn.execute(
        "INSERT INTO classrooms(id, owner_github_id, name, invite_token, created_at) VALUES (1, 7, '알고리즘', 't', ?)",
        (NOW,),
    )
    conn.execute(
        "INSERT INTO class_sessions(id, classroom_id, title, sort_order, status, created_at, first_started_at) "
        "VALUES (1, 1, '1회차', 1, 'live', ?, ?)",
        (NOW, NOW),
    )
    yield conn
    conn.close()


def seed(db) -> None:
    # --- 학생: 명단, 계정, 닉네임, 입장 요청, 인증 챌린지, 발송 대기 메일
    for n, email in enumerate((STUDENT_EMAIL, SAME_PERSON_EMAIL), start=1):
        db.execute("INSERT INTO accounts(id, email_norm, created_at) VALUES (?, ?, ?)", (n, email, NOW))
        db.execute(
            "INSERT INTO roster_entries(id, classroom_id, student_no, name, email_norm, created_at) "
            "VALUES (?, 1, ?, ?, ?, ?)",
            (n, f"2024{n:03d}", f"학생{n}", email, NOW),
        )
        db.execute("INSERT INTO memberships(id, classroom_id, nickname, created_at) VALUES (?, 1, ?, ?)", (n, f"수달{n}", NOW))
        db.execute(
            "INSERT INTO member_identities(membership_id, classroom_id, account_id, roster_entry_id) VALUES (?, 1, ?, ?)",
            (n, n, n),
        )
    db.execute(
        "INSERT INTO join_requests(classroom_id, email_norm, name, student_no, created_at) VALUES (1, 'new.req@univ.ac.kr', '신청', '9', ?)",
        (NOW,),
    )
    device = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES ('d', ?)", (NOW,)).lastrowid
    db.execute(
        "INSERT INTO login_challenges(classroom_id, email_norm, device_id, nonce, created_at, expires_at) "
        "VALUES (1, ?, ?, 'n', ?, ?)",
        (STUDENT_EMAIL, device, NOW, LATER),
    )
    # 발송 전(주소가 있다)과 발송 뒤(주소를 비웠다)
    db.execute(
        "INSERT INTO mail_outbox(classroom_id, kind, to_email, body_ref, status, created_at) VALUES (1, 'code', ?, 1, 'pending', ?)",
        (STUDENT_EMAIL, NOW),
    )
    db.execute(
        "INSERT INTO mail_outbox(classroom_id, kind, to_email, body_ref, status, created_at, sent_at) "
        "VALUES (1, 'assistant_code', NULL, 1, 'sent', ?, ?)",
        (NOW, LATER),
    )
    # --- 조교: 등록(이메일은 여기에만), 인증 챌린지·로그인(조교 번호만)
    for email in (ASSISTANT_EMAIL, SAME_PERSON_EMAIL):
        db.execute(
            "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at) VALUES (1, '조교', ?, ?)", (email, NOW)
        )
    db.execute(
        "INSERT INTO assistant_challenges(classroom_id, assistant_id, device_id, nonce, created_at, expires_at) "
        "VALUES (1, 1, ?, 'n', ?, ?)",
        (device, NOW, LATER),
    )
    db.execute(
        "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at) "
        "VALUES (1, 1, ?, 'h', 1, ?)",
        (device, NOW),
    )
    # --- 활동 기록: 학생·교수·조교의 글, 공개 순서, 숨김·복원, 출석, 요청 처리, 기록
    for key, kind, member, github, assistant in (
        ("s1", "student", 1, None, None),
        ("s2", "student", 2, None, None),
        ("p1", "professor", None, 7, None),
        ("t1", "assistant", None, None, 1),
    ):
        mid = db.execute(
            "INSERT INTO chat_messages(classroom_id, session_id, author_kind, membership_id, github_id, assistant_id, "
            "body, client_key, created_at, visible_at) VALUES (1, 1, ?, ?, ?, ?, '글', ?, ?, ?)",
            (kind, member, github, assistant, key, NOW, LATER),
        ).lastrowid
        db.execute(
            "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
            "VALUES (1, 1, ?, 'post', ?, ?, ?)",
            (mid, kind, member or github or assistant, NOW),
        )
    db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (1, 1, 2, 'hold', 'assistant', 1, ?)",
        (LATER,),
    )
    db.execute(
        "INSERT INTO chat_listing(classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at) "
        "VALUES (1, 1, 2, 'approve', 'assistant', 1, ?)",
        (LATER,),
    )
    db.execute(
        "INSERT INTO chat_moderation(classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at) "
        "VALUES (1, 1, 1, 'hide', 'assistant', 1, ?)",
        (NOW,),
    )
    db.execute(
        "INSERT INTO identity_lookups(classroom_id, session_id, message_id, reason, github_id, created_at) "
        "VALUES (1, 1, 1, 'threat', 7, ?)",
        (NOW,),
    )
    db.execute(
        "INSERT INTO attendance_requests(id, classroom_id, session_id, roster_entry_id, membership_id, reason, created_at) "
        "VALUES (1, 1, 1, 1, 1, '지각', ?)",
        (NOW,),
    )
    db.execute(
        "INSERT INTO attendance_decisions(request_id, classroom_id, decision, actor_kind, actor_ref, decided_at) "
        "VALUES (1, 1, 'approved', 'assistant', 1, ?)",
        (LATER,),
    )
    db.execute(
        "INSERT INTO attendance_marks(classroom_id, session_id, roster_entry_id, kind, actor_kind, actor_ref, request_id, created_at) "
        "VALUES (1, 1, 1, 'request_approved', 'assistant', 1, 1, ?)",
        (LATER,),
    )
    db.execute(
        "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref) "
        "VALUES (1, '금칙어', '금칙어', ?, 'professor', 7)",
        (NOW,),
    )
    for type_, kind, ref, payload in (
        ("assistant_added", "professor", 7, {"assistant_id": 1}),
        ("assistant_code_viewed", "professor", 7, {"assistant_id": 1}),
        ("chat_mode_changed", "assistant", 1, {"session_id": 1, "from": "free", "to": "approval"}),
        ("attendance_extended", "assistant", 1, {"session_id": 1}),
    ):
        events.record_event(db, 1, type_, kind, ref, None, payload, datetime(2026, 3, 1, 9, tzinfo=UTC))
    db.commit()


def every_value(db, table):
    for row in db.execute(f"SELECT * FROM {table}"):
        for name in row.keys():  # noqa: SIM118 (sqlite3.Row는 열 이름을 keys()로 훑는다)
            if row[name] is not None:
                yield name, str(row[name])


@pytest.mark.constitution
def test_c7_emails_exist_only_in_the_tables_allowed_to_hold_them(db):
    seed(db)
    names = {r["name"] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")}
    scanned = names - SYSTEM - ALLOWED
    # 시드가 허용된 표뿐 아니라 검사 대상 표에도 행을 넣었는지(빈 검사가 되지 않게)
    for table in ("memberships", "member_identities", "chat_messages", "chat_listing", "chat_moderation", "events",
                  "attendance_marks", "attendance_decisions", "attendance_requests", "identity_lookups",
                  "chat_filter_words", "assistant_challenges", "assistant_logins", "classrooms"):  # fmt: skip
        assert table in scanned
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] >= 1, table
    for table in ALLOWED:
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] >= 1, table
    seeded = (STUDENT_EMAIL, ASSISTANT_EMAIL, SAME_PERSON_EMAIL, "new.req@univ.ac.kr")
    leaks = []
    for table in sorted(scanned):
        for column, text in every_value(db, table):
            if EMAIL_SHAPE.search(text) or any(email in text.lower() for email in seeded):
                leaks.append((table, column))
    assert leaks == [], f"허용되지 않은 표에 이메일이 있다: {leaks}"


@pytest.mark.constitution
def test_c7_a_sent_mail_request_has_no_address_left(db):
    seed(db)
    sent = db.execute("SELECT to_email FROM mail_outbox WHERE status = 'sent'").fetchall()
    assert sent and all(r["to_email"] is None for r in sent)


@pytest.mark.constitution
def test_c7_the_scan_would_catch_a_leak(db):
    # 검사가 빈 검사가 아님을 보인다: 허용되지 않은 표(events)에 이메일이 들어가면 걸린다. events 자체는 이메일 값을 막으므로 SQL로 넣는다
    seed(db)
    db.execute(
        "INSERT INTO events(classroom_id, type, actor_kind, payload, created_at) VALUES (1, 'x', 'system', ?, ?)",
        (f'{{"who": "{ASSISTANT_EMAIL}"}}', NOW),
    )
    assert any(EMAIL_SHAPE.search(text) for _, text in every_value(db, "events"))
    with pytest.raises(ValueError, match="이메일"):
        events.record_event(db, 1, "x", "assistant", 1, None, {"who": ASSISTANT_EMAIL}, datetime(2026, 3, 1, 9, tzinfo=UTC))


# --- 008 T015: 참여 표·CSV·새 이벤트에 이메일과 닉네임이 없다 ----------------------------------------------------


@pytest.mark.constitution
def test_c7_participation_outputs_and_new_events_hold_no_email_or_nickname(world):
    import json

    from conftest import ORIGIN
    from participation_world import EMAILS, csv_bytes, designate, participation, seed

    w = seed(world)
    ready = w.prof.post(
        f"/api/classrooms/{w.cid}/sessions/{w.live}/quizzes", json={"kind": "short", "prompt": "새 퀴즈"}, headers=ORIGIN
    ).json()["quiz"]
    designate(w.prof, w.cid, w.live, ready["id"], True)
    designate(w.prof, w.cid, w.live, ready["id"], False)
    res = w.prof.put(f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": 4}, headers=ORIGIN)
    assert res.status_code == 200

    table = json.dumps(participation(w), ensure_ascii=False)
    sheet = csv_bytes(w).decode("utf-8-sig")
    with world.db() as db:
        events_text = [
            r["payload"]
            for r in db.execute(
                "SELECT payload FROM events WHERE type IN ('absence_exemption_changed', 'quiz_daily_changed')"
            )
        ]
        nicknames = [r[0] for r in db.execute("SELECT nickname FROM memberships")]
        assert db.execute("SELECT COUNT(DISTINCT type) FROM events WHERE type IN "
                          "('absence_exemption_changed', 'quiz_daily_changed')").fetchone()[0] == 2
    assert len(nicknames) == 3 and len(events_text) >= 3 + 1  # 시드 지정 둘, 해제·지정 둘, 면제 하나 이상
    for name, text in {"table": table, "csv": sheet, "events": "\n".join(events_text)}.items():
        assert not EMAIL_SHAPE.search(text), name
        assert not [e for e in EMAILS if e in text.lower()], name
        assert not [n for n in nicknames if n in text], name
    # 이메일을 가져도 되는 표 목록이 이 스펙으로 늘지 않았다
    assert ALLOWED == {
        "accounts", "roster_entries", "join_requests", "login_challenges", "mail_outbox", "classroom_assistants",
    }
