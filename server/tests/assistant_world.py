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
