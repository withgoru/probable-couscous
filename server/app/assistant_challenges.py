"""조교 입장의 인증 코드(007 AC20, AC21, AC23, C7, C13). 학생의 `challenges.py`와 같은 규칙을 조교 번호를 열쇠로 쓴다.

- 학생 챌린지는 (강좌, 이메일)이 열쇠라 같은 이메일의 학생·조교 코드가 서로를 대체하거나 잠근다. 그래서 표를 따로 두고
  (`assistant_challenges`) 열쇠를 조교 번호로 한다(plan "조교 인증"). 코드 계산·기기·시간·횟수 상수와 결과 모양은
  `challenges`에서 가져와 같은 값을 쓴다. 두 모듈이 같게 동작하는지는 `tests/test_assistant_challenges.py`가 같은 시나리오로 고정한다.
- 함수 이름과 인자 순서는 `challenges`와 같고, 이메일 자리에 조교 번호(`assistant_id`)가 들어간다.
- 코드는 저장하지 않는다. 서버 비밀값과 챌린지 번호·난수에서 계산한다(교수 화면에 보일 때도 다시 계산한다).
- 이 모듈은 이메일을 다루지 않는다. 조교의 이메일은 `classroom_assistants`와 발송 대기 메일에만 있다(C7, C11).
"""

import hmac
import math
import secrets
import sqlite3
from datetime import datetime

from app.challenges import (
    CODE_DIGITS,
    CODE_LIFETIME,
    EARLIER_CODES_CHECKED,
    GENERIC_WRONG,
    MAX_ATTEMPTS,
    OTHER_DEVICE_MESSAGE,
    RESEND_INTERVAL,
    SUPERSEDED,
    SUPERSEDED_MESSAGE,
    Outcome,
    ResendTooSoon,
    VerifyResult,
    compute_code,
)
from app.db import transaction

__all__ = [
    "code_for",
    "issue_challenge",
    "issue_challenge_unlocked",
    "notified_active_ids",
    "notify_professor",
    "resend_wait",
    "supersede_active",
    "supersede_classroom",
    "verify_code",
    "verify_code_unlocked",
    "was_notified",
]


def _at(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _require_secret(secret: str) -> None:
    if not secret:
        raise ValueError("SERVER_SECRET이 비어 있습니다. .env에 값을 넣고 서버를 다시 시작해 주세요.")


def code_for(db: sqlite3.Connection, secret: str, challenge_id: int) -> str:
    """저장된 조교 챌린지의 코드. 메일 본문과 교수 화면이 쓴다."""
    row = db.execute("SELECT id, nonce FROM assistant_challenges WHERE id = ?", (challenge_id,)).fetchone()
    return compute_code(secret, row["id"], row["nonce"])


def resend_wait(db: sqlite3.Connection, classroom_id: int, assistant_id: int, now: datetime) -> int:
    """다시 받기까지 남은 초(올림). 지금 받을 수 있으면 0. 같은 조교의 직전 요청 기준이다."""
    last = db.execute(
        "SELECT created_at FROM assistant_challenges WHERE classroom_id = ? AND assistant_id = ? ORDER BY id DESC LIMIT 1",
        (classroom_id, assistant_id),
    ).fetchone()
    if last is None:
        return 0
    remaining = (_at(last["created_at"]) + RESEND_INTERVAL - now).total_seconds()
    return max(0, math.ceil(remaining))


def supersede_active(db: sqlite3.Connection, classroom_id: int, assistant_id: int) -> None:
    """이 조교의 쓸 수 있는 코드를 모두 쓸 수 없게 한다(새 코드, 로그인 끊기, 해제)."""
    db.execute(
        "UPDATE assistant_challenges SET status = 'superseded' "
        "WHERE classroom_id = ? AND assistant_id = ? AND status = 'active'",
        (classroom_id, assistant_id),
    )


def supersede_classroom(db: sqlite3.Connection, classroom_id: int) -> None:
    """이 강좌의 쓸 수 있는 조교 코드를 모두 쓸 수 없게 한다(강좌 보관). 보내지 않은 코드 메일도 발송 작업이 버린다."""
    db.execute(
        "UPDATE assistant_challenges SET status = 'superseded' WHERE classroom_id = ? AND status = 'active'",
        (classroom_id,),
    )


def issue_challenge_unlocked(
    db: sqlite3.Connection, secret: str, classroom_id: int, assistant_id: int, device_id: int, now: datetime
) -> int:
    """`issue_challenge`의 본체. 호출하는 쪽이 이미 연 쓰기 트랜잭션 안에서 부른다(메일 발송 요청과 함께 저장하려고)."""
    _require_secret(secret)
    wait = resend_wait(db, classroom_id, assistant_id, now)
    if wait > 0:
        raise ResendTooSoon(wait)
    supersede_active(db, classroom_id, assistant_id)
    cursor = db.execute(
        "INSERT INTO assistant_challenges(classroom_id, assistant_id, device_id, nonce, created_at, expires_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            classroom_id,
            assistant_id,
            device_id,
            secrets.token_hex(16),
            now.isoformat(),
            (now + CODE_LIFETIME).isoformat(),
        ),
    )
    return cursor.lastrowid


def issue_challenge(
    db: sqlite3.Connection, secret: str, classroom_id: int, assistant_id: int, device_id: int, now: datetime
) -> int:
    """새 챌린지를 만든다. 이전 챌린지는 쓸 수 없게 하고, 60초 안의 다시 요청은 거부한다."""
    _require_secret(secret)
    with transaction(db):
        return issue_challenge_unlocked(db, secret, classroom_id, assistant_id, device_id, now)


def verify_code(
    db: sqlite3.Connection,
    secret: str,
    classroom_id: int,
    assistant_id: int,
    device_id: int | None,
    typed: str,
    now: datetime,
) -> VerifyResult:
    with transaction(db):
        return verify_code_unlocked(db, secret, classroom_id, assistant_id, device_id, typed, now)


def verify_code_unlocked(
    db: sqlite3.Connection,
    secret: str,
    classroom_id: int,
    assistant_id: int,
    device_id: int | None,
    typed: str,
    now: datetime,
) -> VerifyResult:
    """`verify_code`의 본체. 호출하는 쪽이 이미 연 쓰기 트랜잭션 안에서 부른다(맞으면 로그인 만들기와 함께 저장하려고)."""
    typed = typed.strip()
    if not (len(typed) == CODE_DIGITS and typed.isascii() and typed.isdigit()):
        return VerifyResult(Outcome.BAD_FORMAT, f"코드는 {CODE_DIGITS}자리 숫자입니다. 메일의 코드를 확인해 주세요.")
    row = db.execute(
        "SELECT * FROM assistant_challenges WHERE classroom_id = ? AND assistant_id = ? ORDER BY id DESC LIMIT 1",
        (classroom_id, assistant_id),
    ).fetchone()
    if row is None:
        return VerifyResult(Outcome.WRONG, GENERIC_WRONG)
    if row["device_id"] != device_id:
        # 다른 기기(기기 쿠키가 없는 기기 포함). 입력한 숫자는 보지 않고 아무것도 바꾸지 않는다(AC20)
        return VerifyResult(Outcome.OTHER_DEVICE, OTHER_DEVICE_MESSAGE)
    challenge_id = row["id"]
    if row["status"] == "used":
        return VerifyResult(Outcome.USED, "이미 사용된 코드입니다. 코드를 다시 받아 주세요.", challenge_id=challenge_id)
    if row["status"] == "expired":
        return _unusable(row)
    if row["status"] == "superseded":  # 새 코드 없이 대체됨: 로그인 끊기·해제·강좌 보관
        return VerifyResult(Outcome.EXPIRED, SUPERSEDED, challenge_id=challenge_id)
    if now >= _at(row["expires_at"]):
        db.execute("UPDATE assistant_challenges SET status = 'expired' WHERE id = ?", (challenge_id,))
        return VerifyResult(Outcome.EXPIRED, "코드가 만료되었습니다. 코드를 다시 받아 주세요.", challenge_id=challenge_id)
    expected = compute_code(secret, challenge_id, row["nonce"])
    if hmac.compare_digest(typed, expected):
        db.execute(
            "UPDATE assistant_challenges SET status = 'used', used_at = ? WHERE id = ?", (now.isoformat(), challenge_id)
        )
        return VerifyResult(Outcome.OK, challenge_id=challenge_id)
    if _matches_earlier_code(db, secret, row, typed, now):
        return VerifyResult(Outcome.SUPERSEDED, SUPERSEDED_MESSAGE, challenge_id=challenge_id)
    attempts = row["attempts"] + 1
    if attempts >= MAX_ATTEMPTS:
        db.execute(
            "UPDATE assistant_challenges SET attempts = ?, status = 'expired' WHERE id = ?", (attempts, challenge_id)
        )
        return VerifyResult(Outcome.LOCKED, "코드를 다시 받아 주세요.", 0, challenge_id)
    db.execute("UPDATE assistant_challenges SET attempts = ? WHERE id = ?", (attempts, challenge_id))
    left = MAX_ATTEMPTS - attempts
    return VerifyResult(Outcome.WRONG, f"{GENERIC_WRONG} {left}번 더 입력할 수 있습니다.", left, challenge_id)


def _matches_earlier_code(db: sqlite3.Connection, secret: str, latest: sqlite3.Row, typed: str, now: datetime) -> bool:
    """같은 조교의 직전 대체된 챌린지(최대 3건, 10분 안)의 코드와 같은가. 코드는 저장하지 않고 계산한다."""
    earlier = db.execute(
        "SELECT id, nonce FROM assistant_challenges WHERE classroom_id = ? AND assistant_id = ? AND id < ? "
        "AND status = 'superseded' AND created_at > ? ORDER BY id DESC LIMIT ?",
        (
            latest["classroom_id"],
            latest["assistant_id"],
            latest["id"],
            (now - CODE_LIFETIME).isoformat(),
            EARLIER_CODES_CHECKED,
        ),
    ).fetchall()
    return any(hmac.compare_digest(typed, compute_code(secret, r["id"], r["nonce"])) for r in earlier)


def _unusable(row: sqlite3.Row) -> VerifyResult:
    if row["attempts"] >= MAX_ATTEMPTS:
        return VerifyResult(Outcome.LOCKED, "코드를 다시 받아 주세요.", 0, row["id"])
    return VerifyResult(Outcome.EXPIRED, "코드가 만료되었습니다. 코드를 다시 받아 주세요.", challenge_id=row["id"])


def notify_professor(
    db: sqlite3.Connection, classroom_id: int, assistant_id: int, device_id: int | None, now: datetime
) -> tuple[str, int | None]:
    """조교가 '교수님께 알리기'를 눌렀다(AC21). 알린 시각을 남기면 교수의 대기 코드 목록에 올라온다.

    코드를 요청한 기기에서만 알릴 수 있다. 결과는 학생과 같다: "ok", "again", "none", "used", "expired"와 챌린지 번호.
    """
    with transaction(db):
        row = db.execute(
            "SELECT * FROM assistant_challenges WHERE classroom_id = ? AND assistant_id = ? ORDER BY id DESC LIMIT 1",
            (classroom_id, assistant_id),
        ).fetchone()
        if row is None or row["device_id"] != device_id:
            return "none", None
        if row["status"] == "used":
            return "used", None
        if row["status"] != "active" or now >= _at(row["expires_at"]):
            return "expired", None
        if row["professor_notified_at"] is not None:
            return "again", row["id"]
        db.execute("UPDATE assistant_challenges SET professor_notified_at = ? WHERE id = ?", (now.isoformat(), row["id"]))
        return "ok", row["id"]


def notified_active_ids(db: sqlite3.Connection, classroom_id: int, assistant_id: int) -> list[int]:
    """교수에게 알린 채 아직 쓸 수 있는 챌린지 번호. 새 코드·로그인 끊기·해제로 대체되면 교수 화면에 알려야 한다."""
    rows = db.execute(
        "SELECT id FROM assistant_challenges WHERE classroom_id = ? AND assistant_id = ? AND status = 'active' "
        "AND professor_notified_at IS NOT NULL",
        (classroom_id, assistant_id),
    ).fetchall()
    return [r["id"] for r in rows]


def was_notified(db: sqlite3.Connection, challenge_id: int) -> bool:
    row = db.execute("SELECT professor_notified_at FROM assistant_challenges WHERE id = ?", (challenge_id,)).fetchone()
    return row is not None and row["professor_notified_at"] is not None


# --- 교수의 대기 코드 목록 ----------------------------------------------------------------------------------------

PENDING_SQL = """
SELECT c.id, c.status, c.expires_at, c.used_at, c.professor_notified_at, a.id AS assistant_id, a.name
  FROM assistant_challenges c
  JOIN classroom_assistants a ON a.id = c.assistant_id AND a.classroom_id = c.classroom_id AND a.removed_at IS NULL
 WHERE c.classroom_id = ? AND c.professor_notified_at IS NOT NULL AND c.status != 'superseded'
 ORDER BY c.professor_notified_at DESC, c.id DESC
"""


def pending_rows(db: sqlite3.Connection, classroom_id: int) -> list[sqlite3.Row]:
    """조교가 '교수님께 알리기'를 누른 코드. 해제한 조교와 대체된 코드는 없다."""
    return db.execute(PENDING_SQL, (classroom_id,)).fetchall()


def pending_status(row: sqlite3.Row, now: datetime) -> str:
    """waiting(쓸 수 있음), used, expired(시간이 지났거나 틀린 횟수를 다 씀)."""
    if row["status"] == "used":
        return "used"
    if row["status"] == "expired" or now >= _at(row["expires_at"]):
        return "expired"
    return "waiting"
