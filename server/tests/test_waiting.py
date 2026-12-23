"""009 T002: 대기 건수 API(AC12, 서버 쪽). 개수만 주고, 코드 열람 기록을 남기지 않는다."""

from conftest import ORIGIN
from test_join_requests import approve, ask, reject
from test_join_requests import classroom as join_classroom
from test_pending_auth import notify, rows, student_with_code


def waiting(client, cid):
    return client.get(f"/api/classrooms/{cid}/waiting")


def test_empty_classroom_has_zero_of_both(world):
    prof, cid, _token = join_classroom(world)
    res = waiting(prof, cid)
    assert res.status_code == 200
    assert res.json() == {"join_requests": 0, "pending_auth": 0, "assistant_codes": 0}
    assert res.headers["cache-control"] == "no-store"


def test_counts_pending_join_requests_only(world):
    prof, cid, token = join_classroom(world)
    ask(world.client(), token, email="a@x.kr")
    ask(world.client(), token, email="b@x.kr", name="이영희", student_no="20240002")
    ask(world.client(), token, email="c@x.kr", name="최철수", student_no="20240003")
    pending = prof.get(f"/api/classrooms/{cid}/join-requests").json()["requests"]
    approve(prof, cid, pending[0]["id"])
    reject(prof, cid, pending[1]["id"])
    assert waiting(prof, cid).json()["join_requests"] == 1


def test_counts_notified_codes_that_are_still_waiting(world):
    prof, cid, token, _entry, student, _code = student_with_code(world)
    assert waiting(prof, cid).json()["pending_auth"] == 0  # 알리기 전에는 목록에 없다
    notify(student, token)
    assert waiting(prof, cid).json()["pending_auth"] == 1


def test_expired_and_used_codes_are_not_counted(world):
    prof, cid, token, _entry, student, _code = student_with_code(world)
    notify(student, token)
    world.clock.advance(minutes=11)  # 코드는 10분 뒤 만료된다
    assert waiting(prof, cid).json()["pending_auth"] == 0


def test_a_used_code_is_not_counted(world):
    prof, cid, token, _entry, student, code = student_with_code(world)
    notify(student, token)
    res = student.post(f"/api/join/{token}/code", json={"email": "kim@x.kr", "code": code}, headers=ORIGIN)
    assert res.status_code == 200
    assert waiting(prof, cid).json()["pending_auth"] == 0


def test_response_has_only_the_counts_and_no_code_or_email(world):
    prof, cid, token, _entry, student, code = student_with_code(world)
    notify(student, token)
    ask(world.client(), token, email="new@x.kr")
    res = waiting(prof, cid)
    assert set(res.json()) == {"join_requests", "pending_auth", "assistant_codes"}
    assert code not in res.text and "kim@x.kr" not in res.text and "new@x.kr" not in res.text


def test_calling_it_records_no_code_revealed_event(world):
    # 기존 pending-auth 목록은 코드를 보일 때마다 기록한다. 건수만 읽는 이 API는 기록을 늘리지 않는다
    prof, cid, token, _entry, student, _code = student_with_code(world)
    notify(student, token)
    before = len(rows(world, "events"))
    for _ in range(3):
        assert waiting(prof, cid).status_code == 200
    assert len(rows(world, "events")) == before
    assert not [e for e in rows(world, "events") if e["type"] == "code_revealed"]
    # 비교: 기존 목록은 여전히 기록을 남긴다
    prof.get(f"/api/classrooms/{cid}/pending-auth")
    assert any(e["type"] == "code_revealed" for e in rows(world, "events"))


def test_other_classrooms_are_not_counted(world):
    prof, cid, _token = join_classroom(world, "웹")
    other_prof, other, other_token = join_classroom(world, "데이터", owner="lee")
    ask(world.client(), other_token, email="o@x.kr")
    assert waiting(prof, cid).json() == {"join_requests": 0, "pending_auth": 0, "assistant_codes": 0}
    assert waiting(other_prof, other).json()["join_requests"] == 1


def test_other_professor_student_and_anonymous_are_refused(world):
    _prof, cid, token = join_classroom(world)
    ask(world.client(), token, email="a@x.kr")
    assert waiting(world.client("lee"), cid).status_code == 403
    assert waiting(world.client(), cid).status_code in (401, 403)
