"""008 T016 필수 회귀(C8): 참여 데이터·CSV·면제 설정·오늘의 퀴즈 지정은 그 강좌의 소유 교수만 (AC28, AC23, AC26).

조교(그 강좌, 다른 강좌), 입장한 학생, 입장하지 않은 학생, 다른 교수, 비로그인이 요청하면 AC28 문구(비로그인은 로그인 안내)로
거절되고 `absence_exemption_limit`·`is_daily`·`events`가 바뀌지 않으며 응답 본문에 점수·이름이 없다.
판단은 `authz.decide` 한 곳이고, 새 라우트는 모두 `guard`로 걸려 있다.
"""

import re
from pathlib import Path

import pytest
from assistant_world import assistant_client, seed_assistant
from attendance_world import entered_student, make_classroom
from conftest import ORIGIN
from participation_world import csv_bytes, participation, seed
from test_quiz_manage import SHORT, create, made

from app.authz import routes_without_authz

APP_DIR = Path(__file__).resolve().parent.parent / "app"
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."
ARCHIVED_MESSAGE = "보관된 강좌의 퀴즈는 볼 수만 있습니다."
LOGIN_NEEDED = "로그인이 필요합니다. 로그인한 뒤 다시 시도해 주세요."
UNIDENTIFIED = {"anonymous", "assistant of another classroom"}
# 강좌 항목(`GET /api/classrooms/{id}`, 001의 `guard`): 학생을 알아보지 못해 401이고, 다른 교수는 001의 다른 문구다
ITEM_REFUSALS = {
    "assistant": (403, NO_PERMISSION),
    "assistant of another classroom": (401, LOGIN_NEEDED),
    "entered student": (401, LOGIN_NEEDED),
    "student who has not entered": (401, LOGIN_NEEDED),
    "another professor": (403, "이 강좌를 볼 권한이 없습니다."),
    "anonymous": (401, LOGIN_NEEDED),
}


def actors(world, w):
    """(이름, 클라이언트). 모두 Origin 헤더를 단다."""
    _aid, token = seed_assistant(world, w.cid, name="이 강좌 조교")
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    _oid, other_token = seed_assistant(world, other_cid, name="다른 강좌 조교")
    outsider = entered_student(world, other_prof, other_cid, "outsider@x.kr", no="9", name="외부학생")
    other_prof.headers.update(ORIGIN)
    w.kids["s1@x.kr"].headers.update(ORIGIN)
    outsider.headers.update(ORIGIN)
    anonymous = world.client()
    anonymous.headers.update(ORIGIN)
    return {
        "assistant": assistant_client(world, w.cid, token),
        "assistant of another classroom": assistant_client(world, w.cid, other_token, cookie_for=other_cid),
        "entered student": w.kids["s1@x.kr"],
        "student who has not entered": outsider,
        "another professor": other_prof,
        "anonymous": anonymous,
    }


def requests_for(w, quiz_id):
    base = f"/api/classrooms/{w.cid}"
    return {
        "GET participation": ("get", f"{base}/participation", None),
        "GET participation.csv": ("get", f"{base}/participation.csv", None),
        "PUT settings": ("put", f"{base}/participation/settings", {"absence_exemption_limit": 9}),
        "PUT daily": ("put", f"{base}/sessions/{w.live}/quizzes/{quiz_id}/daily", {"daily": True}),
    }


def state(world, w):
    with world.db() as db:
        return (
            db.execute("SELECT absence_exemption_limit FROM classrooms WHERE id = ?", (w.cid,)).fetchone()[0],
            [tuple(r) for r in db.execute("SELECT id, is_daily FROM quizzes ORDER BY id")],
            db.execute("SELECT COUNT(*) FROM events").fetchone()[0],
        )


def send(client, method, url, body):
    kwargs = {} if body is None else {"json": body}
    return getattr(client, method)(url, **kwargs)


@pytest.mark.constitution
def test_everyone_but_the_owning_professor_is_refused_and_nothing_changes(world):
    w = seed(world)
    ready = made(create(w.prof, w.cid, w.live, SHORT))
    before = state(world, w)
    secrets = [*(f"학생{n}씨" for n in (1, 2, 3)), *(f"2024000{n}" for n in (1, 2, 3)), "참여 점수", w.secret_text]
    for who, client in actors(world, w).items():
        for name, (method, url, body) in requests_for(w, ready["id"]).items():
            res = send(client, method, url, body)
            # 다른 강좌의 조교는 이 강좌의 조교 쿠키가 없어 로그인하지 않은 것과 같다(조교 쿠키는 강좌마다 따로, 007)
            if who in UNIDENTIFIED:
                assert (res.status_code, res.json()["detail"]) == (401, LOGIN_NEEDED), (who, name, res.text)
            else:
                assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION), (who, name, res.text)
            assert not [s for s in secrets if s in res.text], (who, name)  # 점수·이름이 응답에 없다
            assert state(world, w) == before, (who, name)


@pytest.mark.constitution
def test_the_classroom_item_does_not_hand_the_exemption_limit_to_anyone_else(world):
    w = seed(world)
    assert w.prof.get(f"/api/classrooms/{w.cid}").json()["absence_exemption_limit"] == 2
    for who, client in actors(world, w).items():
        res = client.get(f"/api/classrooms/{w.cid}")
        assert (res.status_code, res.json()["detail"]) == ITEM_REFUSALS[who], who
        assert "absence_exemption_limit" not in res.text, who


@pytest.mark.constitution
def test_every_participation_route_is_guarded_and_the_module_has_no_role_checks(world):
    assert routes_without_authz(world.app) == []
    source = (APP_DIR / "participation.py").read_text()
    code = re.sub(r'""".*?"""', "", source, flags=re.DOTALL)
    # 역할·소유자 비교가 라우트 파일에 흩어지지 않는다(C8): 판단은 authz.decide 한 곳
    assert not re.search(r"\.kind\b|owner_github_id|github_id|Actor\b|decide\(", code)
    assert "guard_class(Action.PARTICIPATION_MANAGE" in code


@pytest.mark.constitution
def test_an_archived_classroom_still_serves_its_owner_but_refuses_designation(world):
    w = seed(world)
    ready = made(create(w.prof, w.cid, w.live, SHORT))
    from attendance_world import act

    assert act(w.prof, w.cid, w.live, "end").status_code == 200
    assert w.prof.post(f"/api/classrooms/{w.cid}/archive", headers=ORIGIN).status_code == 200
    assert participation(w)["started"] == 3
    assert csv_bytes(w).startswith("\ufeff학번".encode())
    res = w.prof.put(f"/api/classrooms/{w.cid}/participation/settings", json={"absence_exemption_limit": 4}, headers=ORIGIN)
    assert (res.status_code, res.json()) == (200, {"absence_exemption_limit": 4})
    assert participation(w)["exemption_limit"] == 4
    before = state(world, w)
    for value in (True, False):
        res = w.prof.put(
            f"/api/classrooms/{w.cid}/sessions/{w.live}/quizzes/{ready['id']}/daily", json={"daily": value}, headers=ORIGIN
        )
        assert (res.status_code, res.json()["detail"]["message"]) == (409, ARCHIVED_MESSAGE), res.text
    assert state(world, w) == before
    # 보관된 강좌도 다른 사람에게는 열리지 않는다
    for who, client in actors(world, w).items():
        assert client.get(f"/api/classrooms/{w.cid}/participation").status_code in (401, 403), who
