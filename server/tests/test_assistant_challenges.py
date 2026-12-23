"""007 T018: 조교 인증 챌린지(`assistant_challenges`)와 조교 코드 메일(`MailWorker._compose`의 `assistant_code` 분기).

학생 `login_challenges`와 같은 규칙을 지키는지는 **같은 시나리오를 두 모듈에 돌려** 고정한다(plan 위험 6): 10분 유효, 5회 시도,
60초 재발송 대기, 기기 불일치, 이전 코드 대체, 코드 미저장. 두 모듈은 열쇠만 다르다(이메일 / 조교 번호).
"""

import re
from datetime import UTC, datetime, timedelta

import pytest
from assistant_world import new_course

from app import assistant_challenges, challenges
from app.challenges import MAX_ATTEMPTS, Outcome, ResendTooSoon, compute_code
from app.clock import ManualClock
from app.mail import enqueue_assistant_code_mail, enqueue_code_mail

SECRET = "test-secret"
EMAIL = "ta@x.kr"
START = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
NO_DEVICE = object()


class Kit:
    """한 모듈을 같은 모양으로 부르는 도구. 열쇠(key)는 학생은 이메일, 조교는 조교 번호다."""

    def __init__(self, module, table, db, cid, key, other_key):
        self.module, self.table, self.db, self.cid = module, table, db, cid
        self.key, self.other_key = key, other_key
        self.clock = ManualClock(START)
        self.device = challenges.ensure_device(db, None, START).device_id
        self.other_device = challenges.ensure_device(db, None, START).device_id

    def issue(self, device=None, key=None):
        return self.module.issue_challenge(self.db, SECRET, self.cid, key or self.key, device or self.device, self.clock.now())

    def verify(self, code, device=None, key=None):
        who = None if device is NO_DEVICE else (device or self.device)
        return self.module.verify_code(self.db, SECRET, self.cid, key or self.key, who, code, self.clock.now())

    def wait(self, key=None):
        return self.module.resend_wait(self.db, self.cid, key or self.key, self.clock.now())

    def notify(self, device=None):
        return self.module.notify_professor(self.db, self.cid, self.key, device or self.device, self.clock.now())

    def row(self, challenge_id):
        return self.db.execute(f"SELECT * FROM {self.table} WHERE id = ?", (challenge_id,)).fetchone()

    def code(self, challenge_id):
        r = self.row(challenge_id)
        return compute_code(SECRET, r["id"], r["nonce"])


def add_assistant(db, cid, email):
    return db.execute(
        "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at) VALUES (?, '이조교', ?, '2026-03-01')",
        (cid, email),
    ).lastrowid


@pytest.fixture
def raw(world):
    _prof, cid = new_course(world)
    db = world.db()
    yield db, cid
    db.close()


@pytest.fixture(params=["student", "assistant"])
def kit(request, raw):
    db, cid = raw
    if request.param == "student":
        return Kit(challenges, "login_challenges", db, cid, EMAIL, "other@x.kr")
    first, second = add_assistant(db, cid, EMAIL), add_assistant(db, cid, "other@x.kr")
    return Kit(assistant_challenges, "assistant_challenges", db, cid, first, second)


# --- 두 모듈이 같게 동작한다 ------------------------------------------------------------------------------------


def test_the_code_is_six_digits_and_the_right_one_is_used_once(kit):
    cid = kit.issue()
    code = kit.code(cid)
    assert re.fullmatch(r"\d{6}", code)
    assert kit.verify(code).outcome is Outcome.OK
    assert kit.row(cid)["status"] == "used" and kit.row(cid)["used_at"]
    assert kit.verify(code).outcome is Outcome.USED


def test_the_code_is_not_stored_anywhere(kit):
    cid = kit.issue()
    code = kit.code(cid)
    assert code not in " ".join(str(v) for v in tuple(kit.row(cid)))
    for table in (kit.table, "mail_outbox"):
        assert code not in str([tuple(r) for r in kit.db.execute(f"SELECT * FROM {table}")])


def test_the_code_lives_ten_minutes(kit):
    cid = kit.issue()
    code = kit.code(cid)
    kit.clock.advance(seconds=599)
    assert kit.verify(code).outcome is Outcome.OK  # 만료 1초 전까지 쓸 수 있다
    kit.clock.advance(seconds=1)
    second = kit.issue()
    code2 = kit.code(second)
    kit.clock.advance(seconds=600)
    result = kit.verify(code2)  # 만료 시각 정각부터 쓸 수 없다
    assert result.outcome is Outcome.EXPIRED and kit.row(second)["status"] == "expired"


def test_five_wrong_tries_lock_the_code_and_count_down_the_messages(kit):
    cid = kit.issue()
    code = kit.code(cid)
    wrong = "000000" if code != "000000" else "111111"
    for left in range(MAX_ATTEMPTS - 1, 0, -1):
        result = kit.verify(wrong)
        assert (result.outcome, result.remaining) == (Outcome.WRONG, left)
        assert f"{left}번 더" in result.message
    locked = kit.verify(wrong)
    assert locked.outcome is Outcome.LOCKED and kit.row(cid)["attempts"] == MAX_ATTEMPTS
    assert kit.verify(code).outcome is Outcome.LOCKED  # 잠긴 뒤에는 맞는 코드도 쓸 수 없다


def test_a_malformed_code_does_not_use_up_a_try(kit):
    cid = kit.issue()
    for typed in ("12345", "1234567", "abcdef", "١٢٣٤٥٦", ""):
        assert kit.verify(typed).outcome is Outcome.BAD_FORMAT
    assert kit.row(cid)["attempts"] == 0


def test_asking_again_waits_sixty_seconds(kit):
    kit.issue()
    kit.clock.advance(seconds=59)
    with pytest.raises(ResendTooSoon) as err:
        kit.issue()
    assert err.value.seconds == 1 and kit.wait() == 1
    kit.clock.advance(seconds=1)
    assert kit.wait() == 0
    kit.issue()


def test_a_new_code_supersedes_the_old_one_and_the_old_code_is_explained(kit):
    first = kit.issue()
    old_code = kit.code(first)
    kit.clock.advance(seconds=60)
    second = kit.issue()
    assert kit.row(first)["status"] == "superseded" and kit.row(second)["status"] == "active"
    result = kit.verify(old_code)
    assert result.outcome is Outcome.SUPERSEDED and result.message == challenges.SUPERSEDED_MESSAGE
    assert kit.row(second)["attempts"] == 0  # 횟수를 깎지 않는다
    assert kit.verify(kit.code(second)).outcome is Outcome.OK


def test_only_the_device_that_asked_can_enter_the_code(kit):
    cid = kit.issue()
    code = kit.code(cid)
    for device in (kit.other_device, NO_DEVICE):
        result = kit.verify(code, device=device)
        assert result.outcome is Outcome.OTHER_DEVICE and result.message == challenges.OTHER_DEVICE_MESSAGE
    row = kit.row(cid)
    assert (row["status"], row["attempts"]) == ("active", 0)  # 요청한 기기의 코드와 횟수는 그대로다
    assert kit.verify(code).outcome is Outcome.OK


def test_without_a_challenge_nothing_changes(kit):
    result = kit.verify("123456")
    assert result.outcome is Outcome.WRONG and result.message == challenges.GENERIC_WRONG
    assert kit.db.execute(f"SELECT COUNT(*) FROM {kit.table}").fetchone()[0] == 0


def test_an_empty_secret_is_refused_before_anything_is_saved(kit):
    with pytest.raises(ValueError):
        kit.module.issue_challenge(kit.db, "", kit.cid, kit.key, kit.device, kit.clock.now())
    assert kit.db.execute(f"SELECT COUNT(*) FROM {kit.table}").fetchone()[0] == 0


def test_notifying_the_professor_follows_the_same_states(kit):
    assert kit.notify() == ("none", None)  # 알릴 코드가 없다
    cid = kit.issue()
    assert kit.notify(device=kit.other_device) == ("none", None)  # 요청한 기기만 알릴 수 있다
    assert kit.notify() == ("ok", cid)
    first_time = kit.row(cid)["professor_notified_at"]
    kit.clock.advance(seconds=5)
    assert kit.notify() == ("again", cid)
    assert kit.row(cid)["professor_notified_at"] == first_time  # 처음 알린 시각을 그대로 둔다
    assert kit.module.notified_active_ids(kit.db, kit.cid, kit.key) == [cid]
    assert kit.module.was_notified(kit.db, cid) is True
    kit.verify(kit.code(cid))
    assert kit.notify() == ("used", None)
    assert kit.module.notified_active_ids(kit.db, kit.cid, kit.key) == []


def test_notifying_an_expired_code_is_refused(kit):
    kit.issue()
    kit.clock.advance(seconds=601)
    assert kit.notify() == ("expired", None)


def test_superseding_one_key_leaves_the_other_alone(kit):
    mine = kit.issue()
    theirs = kit.issue(key=kit.other_key)
    kit.module.supersede_active(kit.db, kit.cid, kit.key)
    assert (kit.row(mine)["status"], kit.row(theirs)["status"]) == ("superseded", "active")


def test_superseding_the_classroom_ends_every_active_code(kit):
    mine = kit.issue()
    theirs = kit.issue(key=kit.other_key)
    kit.module.supersede_classroom(kit.db, kit.cid)
    assert {kit.row(mine)["status"], kit.row(theirs)["status"]} == {"superseded"}


# --- 조교 모듈만의 규칙 --------------------------------------------------------------------------------------------


def test_a_student_and_an_assistant_with_the_same_email_never_touch_each_others_codes(raw):
    db, cid = raw
    clock = ManualClock(START)
    device = challenges.ensure_device(db, None, START).device_id
    aid = add_assistant(db, cid, EMAIL)
    student = challenges.issue_challenge(db, SECRET, cid, EMAIL, device, clock.now())
    assistant = assistant_challenges.issue_challenge(db, SECRET, cid, aid, device, clock.now())
    # 서로를 대체하지 않고, 60초 대기도 따로 센다
    assert db.execute("SELECT status FROM login_challenges WHERE id = ?", (student,)).fetchone()[0] == "active"
    assert db.execute("SELECT status FROM assistant_challenges WHERE id = ?", (assistant,)).fetchone()[0] == "active"
    assert challenges.resend_wait(db, cid, EMAIL, clock.now()) == 60
    assert assistant_challenges.resend_wait(db, cid, aid, clock.now()) == 60
    challenges.supersede_active(db, cid, EMAIL)
    assert db.execute("SELECT status FROM assistant_challenges WHERE id = ?", (assistant,)).fetchone()[0] == "active"
    assistant_challenges.supersede_active(db, cid, aid)
    db.execute("UPDATE login_challenges SET status = 'active' WHERE id = ?", (student,))
    # 같은 번호여도 같은 코드가 아니다(난수가 다르다)
    s = db.execute("SELECT id, nonce FROM login_challenges WHERE id = ?", (student,)).fetchone()
    a = db.execute("SELECT id, nonce FROM assistant_challenges WHERE id = ?", (assistant,)).fetchone()
    assert s["nonce"] != a["nonce"]


def test_a_code_for_another_assistant_is_not_accepted(raw):
    db, cid = raw
    clock = ManualClock(START)
    device = challenges.ensure_device(db, None, START).device_id
    one, two = add_assistant(db, cid, "a@x.kr"), add_assistant(db, cid, "b@x.kr")
    first = assistant_challenges.issue_challenge(db, SECRET, cid, one, device, clock.now())
    code = assistant_challenges.code_for(db, SECRET, first)
    result = assistant_challenges.verify_code(db, SECRET, cid, two, device, code, clock.now())
    assert result.outcome is Outcome.WRONG  # 두 번째 조교는 요청한 적이 없다


def test_a_challenge_must_point_at_an_assistant_of_the_same_classroom(world, raw):
    import sqlite3

    db, cid = raw
    _other_prof, other_cid = new_course(world, "lee", "다른 강좌")
    foreign = add_assistant(db, other_cid, EMAIL)
    device = challenges.ensure_device(db, None, START).device_id
    with pytest.raises(sqlite3.IntegrityError):
        assistant_challenges.issue_challenge(db, SECRET, cid, foreign, device, START)  # (조교, 강좌) 복합 외래 키


def test_code_for_matches_the_mail_helper_inputs(raw):
    db, cid = raw
    device = challenges.ensure_device(db, None, START).device_id
    aid = add_assistant(db, cid, EMAIL)
    cid_ = assistant_challenges.issue_challenge(db, SECRET, cid, aid, device, START)
    row = db.execute("SELECT * FROM assistant_challenges WHERE id = ?", (cid_,)).fetchone()
    assert assistant_challenges.code_for(db, SECRET, cid_) == compute_code(SECRET, cid_, row["nonce"])


# --- 메일: kind='assistant_code' (plan 위험 6) -----------------------------------------------------------------------


def outbox(world):
    with world.db() as db:
        return [dict(r) for r in db.execute("SELECT * FROM mail_outbox ORDER BY id")]


@pytest.fixture
def mailroom(world):
    """학생 챌린지 1번과 조교 챌린지 1번이 같은 번호로 겹치는 DB. 잘못 고르면 다른 사람의 코드가 나간다."""
    _prof, cid = new_course(world)
    db = world.db()
    now = world.clock.now()
    device = challenges.ensure_device(db, None, now).device_id
    aid = add_assistant(db, cid, EMAIL)
    student_challenge = challenges.issue_challenge(db, world.settings.server_secret, cid, "student@x.kr", device, now)
    assistant_challenge = assistant_challenges.issue_challenge(db, world.settings.server_secret, cid, aid, device, now)
    assert student_challenge == assistant_challenge == 1  # 번호가 겹친다
    yield db, cid, aid, assistant_challenge
    db.close()


def test_the_assistant_mail_carries_the_assistants_own_code_even_when_ids_collide(world, mailroom):
    db, cid, _aid, challenge = mailroom
    with db:
        enqueue_assistant_code_mail(db, cid, challenge, EMAIL, world.clock.now())
    world.app.state.mail_worker.process_due()
    (mail,) = world.app.state.mailer.sent
    secret = world.settings.server_secret
    nonce = db.execute("SELECT nonce FROM assistant_challenges WHERE id = 1").fetchone()[0]
    student_nonce = db.execute("SELECT nonce FROM login_challenges WHERE id = 1").fetchone()[0]
    mine, theirs = compute_code(secret, 1, nonce), compute_code(secret, 1, student_nonce)
    assert mine != theirs
    assert mine in mail.text and mine in mail.subject and theirs not in mail.text + mail.subject
    assert mail.to == EMAIL
    assert "조교 입장 인증 코드" in mail.subject and "조교 입장 인증 코드" in mail.text
    assert "10분" in mail.text and "직접 요청하지 않았다면" in mail.text
    assert mail.idempotency_key == "mail-outbox/1"


def test_after_sending_the_assistants_address_is_cleared(world, mailroom):
    db, cid, _aid, challenge = mailroom
    with db:
        enqueue_assistant_code_mail(db, cid, challenge, EMAIL, world.clock.now())
    world.app.state.mail_worker.process_due()
    (row,) = outbox(world)
    assert (row["kind"], row["status"], row["to_email"], row["body_ref"]) == ("assistant_code", "sent", None, challenge)


def test_the_student_mail_is_unchanged(world, mailroom):
    db, cid, _aid, _challenge = mailroom
    with db:
        enqueue_code_mail(db, cid, 1, "student@x.kr", world.clock.now())
    world.app.state.mail_worker.process_due()
    (mail,) = world.app.state.mailer.sent
    assert "조교" not in mail.subject + mail.text and "입장 인증 코드" in mail.text
    assert mail.to == "student@x.kr"


@pytest.mark.parametrize("how", ["superseded", "used", "expired", "missing"])
def test_a_stale_assistant_code_is_dropped_without_sending(world, mailroom, how):
    db, cid, _aid, challenge = mailroom
    with db:
        enqueue_assistant_code_mail(db, cid, challenge, EMAIL, world.clock.now())
        if how == "missing":
            db.execute("UPDATE mail_outbox SET body_ref = 999")
        elif how == "expired":
            db.execute("UPDATE assistant_challenges SET expires_at = ? WHERE id = ?", ((world.clock.now() - timedelta(seconds=1)).isoformat(), challenge))
        else:
            db.execute("UPDATE assistant_challenges SET status = ? WHERE id = ?", (how, challenge))
    world.app.state.mail_worker.process_due()
    assert world.app.state.mailer.sent == []
    (row,) = outbox(world)
    assert (row["status"], row["to_email"]) == ("failed", None)  # 포기하면 주소를 비운다(C11)


def test_an_unknown_mail_kind_is_dropped_instead_of_crashing_the_worker(world, mailroom):
    db, cid, _aid, _challenge = mailroom
    with db:
        db.execute(
            "INSERT INTO mail_outbox(classroom_id, kind, to_email, body_ref, next_try_at, created_at) VALUES (?, 'mystery', 'x@y.kr', 1, ?, ?)",
            (cid, world.clock.now().isoformat(), world.clock.now().isoformat()),
        )
    world.app.state.mail_worker.process_due()
    assert world.app.state.mailer.sent == []
    (row,) = outbox(world)
    assert (row["status"], row["to_email"]) == ("failed", None)
