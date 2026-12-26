"""멤버십(닉네임)과 사람(명단)을 잇는 `member_identities`를 읽고 쓰는 유일한 모듈(C9).

다른 모듈은 이 표를 직접 읽지 않는다. 필요한 사실(예: 명단의 누가 입장했는가)만 이 모듈에 물어본다.
교수 화면에 쓰는 조회는 닉네임과 이름·이메일을 함께 돌려주지 않는다. 학생 본인에게는 본인 닉네임만 알려 준다(입장 화면).
"""

import sqlite3
from dataclasses import dataclass
from datetime import datetime

from app.nicknames import new_nickname


def entered_roster_ids(db: sqlite3.Connection, classroom_id: int) -> set[int]:
    """이 강좌에서 이미 입장한(멤버십과 이어진) 명단 항목의 번호."""
    rows = db.execute(
        "SELECT roster_entry_id FROM member_identities WHERE classroom_id = ?", (classroom_id,)
    ).fetchall()
    return {r["roster_entry_id"] for r in rows}


@dataclass(frozen=True)
class Membership:
    id: int
    nickname: str
    is_new: bool


def get_or_create_account(db: sqlite3.Connection, email_norm: str, now: datetime) -> int:
    """이메일의 계정. 강좌를 넘나드는 계정층이라 이메일마다 하나다. 호출하는 쪽이 연 쓰기 트랜잭션 안에서 부른다."""
    db.execute("INSERT OR IGNORE INTO accounts(email_norm, created_at) VALUES (?, ?)", (email_norm, now.isoformat()))
    return db.execute("SELECT id FROM accounts WHERE email_norm = ?", (email_norm,)).fetchone()["id"]


def membership_for(
    db: sqlite3.Connection, classroom_id: int, account_id: int, roster_entry_id: int, now: datetime
) -> Membership:
    """이 강좌에서 이 계정의 멤버십. 있으면 그대로(닉네임도 같다), 없으면 새 닉네임으로 만들어 명단과 잇는다.

    명단에서 빼고 다시 넣어 명단 항목이 바뀌었으면 지금의 항목으로 이어 준다. 호출하는 쪽이 연 쓰기 트랜잭션 안에서 부른다.
    """
    row = db.execute(
        "SELECT i.membership_id, i.roster_entry_id, m.nickname FROM member_identities i "
        "JOIN memberships m ON m.id = i.membership_id WHERE i.classroom_id = ? AND i.account_id = ?",
        (classroom_id, account_id),
    ).fetchone()
    if row is not None:
        if row["roster_entry_id"] != roster_entry_id:
            db.execute(
                "UPDATE member_identities SET roster_entry_id = ? WHERE membership_id = ?",
                (roster_entry_id, row["membership_id"]),
            )
        return Membership(row["membership_id"], row["nickname"], False)
    nickname = new_nickname(db, classroom_id)
    membership_id = db.execute(
        "INSERT INTO memberships(classroom_id, nickname, created_at) VALUES (?, ?, ?)",
        (classroom_id, nickname, now.isoformat()),
    ).lastrowid
    db.execute(
        "INSERT INTO member_identities(membership_id, classroom_id, account_id, roster_entry_id) VALUES (?, ?, ?, ?)",
        (membership_id, classroom_id, account_id, roster_entry_id),
    )
    return Membership(membership_id, nickname, True)


@dataclass(frozen=True)
class MembershipInfo:
    id: int
    nickname: str
    reverify_after: datetime | None  # 교수가 로그인을 끊은 시각. 이 시각 뒤에 인증한 기기만 입장한다


def find_membership(db: sqlite3.Connection, classroom_id: int, account_id: int) -> MembershipInfo | None:
    """이 강좌에서 이 계정의 멤버십이 있으면 알려 준다(만들지 않는다)."""
    row = db.execute(
        "SELECT m.id, m.nickname, m.reverify_after FROM member_identities i "
        "JOIN memberships m ON m.id = i.membership_id WHERE i.classroom_id = ? AND i.account_id = ?",
        (classroom_id, account_id),
    ).fetchone()
    if row is None:
        return None
    after = datetime.fromisoformat(row["reverify_after"]) if row["reverify_after"] else None
    return MembershipInfo(row["id"], row["nickname"], after)


def roster_entry_of(db: sqlite3.Connection, classroom_id: int, membership_id: int) -> int | None:
    """이 강좌의 멤버십이 이어진 **지금 명단의** 항목 번호(003 출석은 학생을 명단 항목으로 센다).

    명단에서 빠진 항목에 이어져 있으면 None이다(빠졌다가 다시 들어온 학생은 다시 입장할 때 새 항목에 이어진다).
    """
    row = db.execute(
        "SELECT i.roster_entry_id FROM member_identities i "
        "JOIN roster_entries r ON r.id = i.roster_entry_id AND r.classroom_id = i.classroom_id AND r.removed_at IS NULL "
        "WHERE i.classroom_id = ? AND i.membership_id = ?",
        (classroom_id, membership_id),
    ).fetchone()
    return row["roster_entry_id"] if row else None


def live_roster_by_membership(db: sqlite3.Connection, classroom_id: int) -> dict[int, int]:
    """이 강좌의 멤버십 번호 → 이어진 **지금 명단의** 항목 번호(`roster_entry_of`와 같은 조건, 008 T008).

    명단에서 빠진 항목에 이어진 멤버십은 들지 않는다. 다시 넣은 학생은 다시 입장해 새 항목에 이어질 때 들어온다.
    """
    rows = db.execute(
        "SELECT i.membership_id, i.roster_entry_id FROM member_identities i "
        "JOIN roster_entries r ON r.id = i.roster_entry_id AND r.classroom_id = i.classroom_id AND r.removed_at IS NULL "
        "WHERE i.classroom_id = ?",
        (classroom_id,),
    ).fetchall()
    return {r["membership_id"]: r["roster_entry_id"] for r in rows}


def membership_of_entry(db: sqlite3.Connection, classroom_id: int, roster_entry_id: int) -> int | None:
    """이 명단 항목에 이어진 멤버십 번호(입장한 적이 없으면 None). 출석을 바꾼 뒤 그 학생에게 알릴 때 쓴다."""
    row = db.execute(
        "SELECT membership_id FROM member_identities WHERE classroom_id = ? AND roster_entry_id = ?",
        (classroom_id, roster_entry_id),
    ).fetchone()
    return row["membership_id"] if row else None


def acknowledge_notice(db: sqlite3.Connection, membership_id: int, now: datetime) -> None:
    """채팅 이용 안내를 확인한 시각. 처음 확인한 시각을 그대로 둔다."""
    db.execute(
        "UPDATE memberships SET notice_ack_at = ? WHERE id = ? AND notice_ack_at IS NULL",
        (now.isoformat(), membership_id),
    )


def cut_login(db: sqlite3.Connection, classroom_id: int, roster_entry_id: int, now: datetime) -> int | None:
    """이 명단 항목의 학생을 이 강좌에서 로그아웃시킨다(AC19, AC20). 멤버십 번호를 돌려주고, 입장한 적이 없으면 None.

    기기 로그인은 계정 단위라 건드리지 않는다(다른 강좌 입장은 그대로). 이 시각 전에 인증한 기기는 이 강좌에
    다시 들어오려면 이메일 인증부터 해야 한다. 닉네임(멤버십)은 그대로 둔다. 호출하는 쪽이 연 쓰기 트랜잭션 안에서 부른다.
    """
    row = db.execute(
        "SELECT membership_id FROM member_identities WHERE classroom_id = ? AND roster_entry_id = ?",
        (classroom_id, roster_entry_id),
    ).fetchone()
    if row is None:
        return None
    db.execute("UPDATE memberships SET reverify_after = ? WHERE id = ?", (now.isoformat(), row["membership_id"]))
    return row["membership_id"]


def cut_all_logins(db: sqlite3.Connection, classroom_id: int, now: datetime) -> int:
    """이 강좌의 모든 멤버십을 로그아웃시킨다(강좌를 다시 열 때, AC52). 지금 전에 인증한 기기는 이메일 인증부터 다시 한다.

    다른 강좌의 멤버십과 닉네임은 그대로다. 호출하는 쪽이 연 쓰기 트랜잭션 안에서 부른다. 바꾼 줄 수를 돌려준다.
    """
    return db.execute(
        "UPDATE memberships SET reverify_after = ? WHERE classroom_id = ?", (now.isoformat(), classroom_id)
    ).rowcount


def forget_classroom_people(db: sqlite3.Connection, classroom_id: int) -> dict[str, int]:
    """보관 6개월 뒤 정리(C11, T031)의 사람 쪽. 이 강좌의 멤버십과 사람의 연결, 기기 인증 기록을 지우고,
    그 결과 어느 강좌에도 이어지지 않게 된 계정과 그 계정의 기기 로그인을 지운다. 멤버십(가명)은 남긴다.

    다른 강좌(살아 있거나 아직 6개월이 안 된 강좌)에 이어진 계정은 남는다. 지운 행 수를 표 이름별로 돌려준다.
    호출하는 쪽이 연 쓰기 트랜잭션 안에서 부른다.
    """
    linked = [
        r["account_id"]
        for r in db.execute("SELECT account_id FROM member_identities WHERE classroom_id = ?", (classroom_id,))
    ]
    counts = {
        "classroom_verifications": db.execute(
            "DELETE FROM classroom_verifications WHERE classroom_id = ?", (classroom_id,)
        ).rowcount,
        "member_identities": db.execute("DELETE FROM member_identities WHERE classroom_id = ?", (classroom_id,)).rowcount,
        "device_logins": 0,
        "accounts": 0,
    }
    for account_id in linked:
        if db.execute("SELECT 1 FROM member_identities WHERE account_id = ? LIMIT 1", (account_id,)).fetchone():
            continue  # 다른 강좌가 아직 쓴다
        counts["classroom_verifications"] += db.execute(
            "DELETE FROM classroom_verifications WHERE device_login_id IN "
            "(SELECT id FROM device_logins WHERE account_id = ?)",
            (account_id,),
        ).rowcount
        counts["device_logins"] += db.execute("DELETE FROM device_logins WHERE account_id = ?", (account_id,)).rowcount
        counts["accounts"] += db.execute("DELETE FROM accounts WHERE id = ?", (account_id,)).rowcount
    return counts


@dataclass(frozen=True)
class AuthorIdentity:
    student_no: str
    name: str
    removed: bool  # 명단에서 빠진 항목이다(AC26 "명단에서 빠진 학생")


def author_of(db: sqlite3.Connection, classroom_id: int, membership_id: int) -> AuthorIdentity | None:
    """작성자 확인(004 T011)에서만 부른다. 이 멤버십이 이어진 명단 항목의 학번·이름. 이메일은 읽지 않는다.

    부르는 쪽이 같은 쓰기 트랜잭션에서 조회 기록을 먼저 쓴 뒤에 부른다(C9: 기록 없이 결과 없음).
    빠진 항목이면 같은 이메일의 지금 명단 항목을 찾는다. 다시 넣었지만 아직 다시 입장하지 않은 학생도 지금 명단의
    학생으로 알린다(다시 입장하면 `membership_for`가 지금 항목으로 이어 준다). 없으면 빠진 항목을 `removed`로 돌려준다.
    명단을 정리한 강좌(보관 6개월 뒤)면 None이다.
    """
    row = db.execute(
        "SELECT r.student_no, r.name, r.removed_at, r.email_norm FROM member_identities i "
        "JOIN roster_entries r ON r.id = i.roster_entry_id AND r.classroom_id = i.classroom_id "
        "WHERE i.classroom_id = ? AND i.membership_id = ?",
        (classroom_id, membership_id),
    ).fetchone()
    if row is None:
        return None
    if row["removed_at"] is not None:
        live = db.execute(
            "SELECT student_no, name FROM roster_entries WHERE classroom_id = ? AND email_norm = ? AND removed_at IS NULL",
            (classroom_id, row["email_norm"]),
        ).fetchone()
        if live is not None:
            return AuthorIdentity(live["student_no"], live["name"], False)
    return AuthorIdentity(row["student_no"], row["name"], row["removed_at"] is not None)
