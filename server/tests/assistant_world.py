"""007 T016: 조교 로그인을 DB에 바로 심는 시험 도구. 조교 입장 API(T018)가 생기기 전에도 권한 경로를 시험한다.

실제 입장 API와 같은 모양으로 심는다: devices → classroom_assistants → assistant_logins(토큰은 해시만), 쿠키는 `assistant_{강좌}`.
"""

import itertools
import secrets

from conftest import ORIGIN

from app import authz
from app.auth import hash_token

ASSISTANT_HEADER = {"X-Actor": "assistant"}
_numbers = itertools.count(1)
NOW = "2026-03-01T09:00:00+00:00"


def seed_assistant(world, classroom_id, *, name="조교", removed=False, revoked=False, expires_at=None, persistent=True):
    """(조교 번호, 쿠키 토큰). 해제(removed)·취소(revoked)·만료(expires_at)한 모습도 심을 수 있다."""
    n = next(_numbers)
    token = secrets.token_urlsafe(24)
    with world.db() as db:
        device = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES (?, ?)", (f"dev{n}-{token[:6]}", NOW)).lastrowid
        assistant_id = db.execute(
            "INSERT INTO classroom_assistants(classroom_id, name, email_norm, created_at, removed_at) VALUES (?, ?, ?, ?, ?)",
            (classroom_id, name, f"ta{n}@x.kr", NOW, NOW if removed else None),
        ).lastrowid
        db.execute(
            "INSERT INTO assistant_logins(classroom_id, assistant_id, device_id, token_hash, persistent, created_at, "
            "expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (classroom_id, assistant_id, device, hash_token(token), int(persistent), NOW, expires_at, NOW if revoked else None),
        )
    return assistant_id, token


def assistant_client(world, classroom_id, token, *, role=True, origin=True, cookie_for=None, base=None):
    """조교 화면처럼 요청하는 클라이언트. role=False면 역할 헤더가 없다(조교 쿠키만 있는 요청).
    `cookie_for`는 쿠키 이름에 쓸 다른 강좌 번호, `base`는 이미 로그인한 클라이언트(교수·학생)를 이어 쓸 때."""
    client = base if base is not None else world.client()
    client.cookies.set(authz.assistant_cookie(cookie_for or classroom_id), token)
    if role:
        client.headers.update(ASSISTANT_HEADER)
    if origin:
        client.headers.update(ORIGIN)
    return client


# --- 007 T017~T019: 조교 관리·입장 시험 도구 ----------------------------------------------------------------------


def new_course(world, owner="kim", name="웹"):
    """(교수 클라이언트, 강좌 번호). 교수 클라이언트는 변경 요청에 쓸 Origin을 이미 달고 있다."""
    prof = world.client(owner)
    prof.headers.update(ORIGIN)
    return prof, prof.post("/api/classrooms", json={"name": name}).json()["id"]


def register(prof, cid, name="이조교", email="ta@x.kr"):
    res = prof.post(f"/api/classrooms/{cid}/assistants", json={"name": name, "email": email})
    assert res.status_code == 201, res.text
    return res.json()["id"]


def assistant_link(prof, cid):
    """교수가 만든 조교 입장 링크의 토큰."""
    res = prof.post(f"/api/classrooms/{cid}/assistants/invite/regenerate")
    assert res.status_code == 200, res.text
    return res.json()["token"]


def mailed_code(world, since=0):
    """메일 작업자를 한 번 돌리고, `since`번째 이후에 보낸 마지막 메일의 6자리 코드."""
    import re

    world.app.state.mail_worker.process_due()
    sent = world.app.state.mailer.sent
    assert len(sent) > since, "메일이 나가지 않았습니다"
    return re.search(r"\b(\d{6})\b", sent[-1].text).group(1)


def enter_as_assistant(world, token, email="ta@x.kr", *, keep_login=True, client=None):
    """실제 입장 API로 들어온 기기(조교 쿠키를 가진 클라이언트). 이메일 → 메일 코드 → 코드 확인."""
    client = client or world.client()
    client.headers.update(ORIGIN)
    before = len(world.app.state.mailer.sent)
    res = client.post(f"/api/assistant/{token}/email", json={"email": email})
    assert res.status_code == 200, res.text
    code = mailed_code(world, before)
    done = client.post(f"/api/assistant/{token}/code", json={"email": email, "code": code, "keep_login": keep_login})
    assert done.status_code == 200, done.text
    client.headers.update(ASSISTANT_HEADER)
    return client, done.json()["classroom_id"]


def seed_challenge(world, cid, assistant_id, *, notified=True, status="active", minutes=10, device_id=None):
    """DB에 바로 심은 조교 인증 챌린지. (챌린지 번호, 6자리 코드)."""
    from datetime import timedelta

    from app import challenges

    now = world.clock.now()
    with world.db() as db:
        if device_id is None:
            device_id = db.execute("INSERT INTO devices(token_hash, first_seen_at) VALUES (?, ?)", (f"c{secrets.token_hex(4)}", NOW)).lastrowid
        cid_ = db.execute(
            "INSERT INTO assistant_challenges(classroom_id, assistant_id, device_id, nonce, created_at, expires_at, status, "
            "professor_notified_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (cid, assistant_id, device_id, secrets.token_hex(8), now.isoformat(), (now + timedelta(minutes=minutes)).isoformat(),
             status, now.isoformat() if notified else None),
        ).lastrowid
        nonce = db.execute("SELECT nonce FROM assistant_challenges WHERE id = ?", (cid_,)).fetchone()[0]
    return cid_, challenges.compute_code(world.settings.server_secret, cid_, nonce)
