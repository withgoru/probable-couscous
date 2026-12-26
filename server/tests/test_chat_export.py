"""004 T012: 채팅은 출석부 CSV(003)와 그 밖의 어떤 내보내기에도 들어가지 않는다. AC32, C1, C2.

지금 앱의 내보내기는 출석부 CSV 하나다. 내보내기가 늘면(006 공개) 그 스펙에서 같은 검사를 더한다.
"""

import pytest
from attendance_world import act, entered_student, make_classroom, make_session
from test_chat_post import post

from app.authz import registered_routes

BODY = "내보내면 안 되는 채팅 내용"


@pytest.mark.constitution
def test_c1_attendance_csv_has_no_chat_or_nickname(world):
    prof, cid = make_classroom(world)
    student = entered_student(world, prof, cid, "s1@x.kr", no="1", name="김철수")
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    msg = post(student, cid, sid, body=BODY).json()["message"]
    post(prof, cid, sid, body="교수 채팅", key="p")
    res = prof.get(f"/api/classrooms/{cid}/attendance.csv")
    assert res.status_code == 200
    text = res.content.decode("utf-8-sig")
    assert "김철수" in text  # 출석부 자체는 나온다
    for leaked in (BODY, "교수 채팅", msg["nickname"]):
        assert leaked not in text


@pytest.mark.constitution
def test_c1_participation_csv_has_no_chat_or_nickname(world):
    prof, cid = make_classroom(world)
    student = entered_student(world, prof, cid, "s1@x.kr", no="1", name="김철수")
    sid = make_session(prof, cid)
    act(prof, cid, sid, "start")
    msg = post(student, cid, sid, body=BODY).json()["message"]
    post(prof, cid, sid, body="교수 채팅", key="p")
    res = prof.get(f"/api/classrooms/{cid}/participation.csv")
    assert res.status_code == 200
    text = res.content.decode("utf-8-sig")
    assert "김철수" in text
    for leaked in (BODY, "교수 채팅", msg["nickname"]):
        assert leaked not in text


def test_the_only_download_route_is_the_attendance_csv(world):
    # 새 내보내기 경로가 생기면 여기서 알린다(그 경로에도 채팅이 없는지 확인할 것)
    paths = {path for _, path in registered_routes(world.app)} - {"/api/openapi.json"}  # API 설명서는 내보내기가 아니다
    downloads = sorted(p for p in paths if p.endswith((".csv", ".json", ".zip", ".xlsx", "/export")))
    assert downloads == [
        "/api/classrooms/{classroom_id}/attendance.csv",
        "/api/classrooms/{classroom_id}/participation.csv",
    ]
