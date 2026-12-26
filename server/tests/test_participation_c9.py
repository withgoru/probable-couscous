"""008 T017 필수 회귀(C9): 참여 데이터는 작성자 확인(신원 조회)과 분리된다 (AC28, AC30, C4).

- 응답 키 집합이 정확히 정해진 것이고, 시드한 닉네임과 단답 글·선택지 글이 표·CSV 어디에도 없다.
- 학번·이름과 함께 나오는 응답 정보는 횟수(정수)와 비율 글자뿐이다: 고른 답, 쓴 글, 시각이 없다.
- 참여 모듈은 `member_identities`·`memberships`·`nicknames`·`identity_lookups`를 이름으로도 언급하지 않는다.
  학생 대응은 `identity` 함수 호출뿐이고, 작성자 확인 모듈과 서로 가리키지 않는다.
- 조교 요청은 거절된다(모든 새 라우트는 T016이 전수 확인한다).
"""

import json
import re
from pathlib import Path

import pytest
from assistant_world import assistant_client, seed_assistant
from participation_world import csv_bytes, participation, seed

APP_DIR = Path(__file__).resolve().parent.parent / "app"
TOP_KEYS = {"started", "exemption_limit", "daily_opened", "live", "students", "server_now"}
STUDENT_KEYS = {
    "roster_entry_id", "student_no", "name", "attended", "absent", "exempted", "score", "daily_answered", "daily_rate",
}
FORBIDDEN_NAMES = ("member_identities", "memberships", "nicknames", "identity_lookups", "nickname")


@pytest.mark.constitution
def test_the_response_shape_is_exactly_the_agreed_keys_with_plain_values(world):
    w = seed(world)
    body = participation(w)
    assert set(body) == TOP_KEYS
    assert [set(s) for s in body["students"]] == [STUDENT_KEYS] * 3
    for student in body["students"]:
        for key, value in student.items():
            if key in {"student_no", "name"}:
                assert isinstance(value, str)
            elif key in {"score", "daily_rate"}:
                assert value is None or re.fullmatch(r"\d{1,3}(\.\d)?", value)
            else:
                assert type(value) is int, key  # 횟수와 번호뿐: 고른 답·글·시각은 없다


@pytest.mark.constitution
def test_nicknames_and_answer_contents_appear_nowhere_in_the_table_or_the_csv(world):
    w = seed(world)
    world.clock.advance(hours=3)  # 응답 시각과 `server_now`가 같은 값이 아니게 한다
    text = json.dumps(participation(w), ensure_ascii=False)
    sheet = csv_bytes(w).decode("utf-8-sig")
    with world.db() as db:
        labels = [r[0] for r in db.execute("SELECT label FROM quiz_choices")]
        labels += [r[0] for r in db.execute("SELECT prompt FROM quizzes WHERE is_daily = 1")]
        stamps = [r[0] for r in db.execute("SELECT created_at FROM quiz_answers")]
    assert len(w.nicknames) == 3 and len(labels) >= 5 and stamps
    for blob in (text, sheet):
        assert not [n for n in w.nicknames if n in blob]
        assert w.secret_text not in blob  # 단답 글
        assert not [label for label in labels if label in blob]  # 선택지 글(문제와 선택지)
        assert not [s for s in stamps if s[:19] in blob]  # 응답 시각
    # 학번·이름과 함께 있는 응답 정보는 횟수뿐이다
    assert [s["daily_answered"] for s in participation(w)["students"]] == [1, 1, 1]


@pytest.mark.constitution
def test_the_participation_sources_do_not_touch_identity_tables_and_nothing_points_back():
    sources = {p.name: p.read_text() for p in sorted(APP_DIR.glob("participation*.py"))}
    assert set(sources) >= {"participation.py", "participation_core.py"}
    for name, source in sources.items():
        code = re.sub(r'""".*?"""', "", source, flags=re.DOTALL)
        assert not [w for w in FORBIDDEN_NAMES if w in code], name
    # 학생 대응은 identity 모듈 함수 호출뿐이다
    assert "identity.live_roster_by_membership(" in sources["participation.py"]
    # 작성자 확인 모듈은 참여 모듈을 가리키지 않고, 참여 모듈도 작성자 확인을 가리키지 않는다
    lookups = (APP_DIR / "identity_lookups.py").read_text()
    assert "participation" not in lookups
    assert "identity_lookups" not in sources["participation.py"]
    # 참여 표를 읽는 쪽이 신원 조회 기록을 만들지도 않는다: 읽기 전용 모듈에 INSERT가 없다
    assert not re.search(r"INSERT INTO identity_lookups", sources["participation.py"])


@pytest.mark.constitution
def test_an_assistant_is_refused_and_no_lookup_record_is_made_by_reading(world):
    w = seed(world)
    _aid, token = seed_assistant(world, w.cid)
    ta = assistant_client(world, w.cid, token)
    for tail in ("participation", "participation.csv"):
        res = ta.get(f"/api/classrooms/{w.cid}/{tail}")
        assert res.status_code == 403 and res.json()["detail"] == "이 강좌에 대한 권한이 없습니다."
    participation(w)
    csv_bytes(w)
    with world.db() as db:
        assert db.execute("SELECT COUNT(*) FROM identity_lookups").fetchone()[0] == 0
