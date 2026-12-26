"""008 T013 필수 회귀(C1): 채팅은 참여 점수·응답률·CSV에 쓰이지 않는다 (AC13).

학생·교수·조교 글, 숨김·복원, 승인·보류, 금칙어 차단 기록을 쌓아도 `GET participation`과 `GET participation.csv`의 모든 값이
같고, 응답에 채팅 수치 키가 없으며, 참여 모듈은 채팅 표를 이름으로도 언급하지 않는다.
"""

import re
from pathlib import Path

import pytest
from participation_world import chat_counts, chat_noise, csv_bytes, participation, seed, stable

APP_DIR = Path(__file__).resolve().parent.parent / "app"
CHAT_WORDS = re.compile(r"chat|message|post|hide|hidden|approv|moderat|word|filter|assistant", re.IGNORECASE)


def keys_of(body):
    found = set(body)
    for student in body["students"]:
        found |= set(student)
    return found


@pytest.mark.constitution
def test_chat_activity_never_changes_the_score_the_rate_or_the_csv(world):
    w = seed(world)
    before_json, before_csv = stable(participation(w)), csv_bytes(w)
    counts_before = chat_counts(world)
    assert sum(counts_before.values()) == 0

    chat_noise(world, w, "a")
    chat_noise(world, w, "b")  # 더 쌓아도 같다
    counts = chat_counts(world)
    # 시험이 헛돌지 않았다: 글, 숨김·복원, 승인·보류 기록, 금칙어가 실제로 쌓였다
    assert counts["chat_messages"] >= 14 and counts["chat_moderation"] >= 4
    assert counts["chat_listing"] >= 14 and counts["chat_filter_words"] == 2
    with world.db() as db:
        kinds = {r[0] for r in db.execute("SELECT DISTINCT author_kind FROM chat_messages")}
    assert kinds == {"student", "professor", "assistant"}

    assert stable(participation(w)) == before_json
    assert csv_bytes(w) == before_csv


@pytest.mark.constitution
def test_the_response_has_no_chat_figures_and_the_csv_has_no_chat_columns(world):
    w = seed(world)
    chat_noise(world, w)
    body = participation(w)
    assert not [k for k in keys_of(body) if CHAT_WORDS.search(k)]
    header = csv_bytes(w).decode("utf-8-sig").split("\r\n")[0]
    assert not CHAT_WORDS.search(header)
    assert len(header.split(",")) == 10


@pytest.mark.constitution
def test_the_participation_modules_never_name_chat_tables():
    offenders = [
        (p.name, word)
        for p in sorted(APP_DIR.glob("participation*.py"))
        for word in ("chat_", "identity_lookups")
        if word in p.read_text()
    ]
    assert {p.name for p in APP_DIR.glob("participation*.py")} >= {"participation.py", "participation_core.py"}
    assert offenders == []
