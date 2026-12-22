"""004 T030: 이전 글 경로 `GET /api/class/{id}/sessions/{s}/chat/older?before={번호}`. AC34(서버 쪽).

학생 화면은 `live`의 최근 30개 위에 '이전 글 더 보기'로 30개씩 더 받는다. 경계는 지금 목록에서 가장 작은 번호다.
보이는 글의 규칙은 `live`와 같고(본인 글 포함), 번호가 바뀌지 않으므로 그사이 새 글·숨김이 생겨도 빠지거나 겹치지 않는다
(plan "이전 글 더 보기").
"""

import json

import pytest
from attendance_world import act, entered_student, make_classroom, make_session
from test_chat_live import FORBIDDEN, ids, live_chat, moderate
from test_chat_post import ORIGIN, live_class, post
from test_chat_recent import fill_professor, fill_student


def older(client, cid, sid, before, view=None):
    query = "" if before is None else f"?before={before}"
    if view:
        query += ("&" if query else "?") + f"role={view}"
    return client.get(f"/api/class/{cid}/sessions/{sid}/chat/older{query}")


def older_ok(client, cid, sid, before, view=None):
    res = older(client, cid, sid, before, view)
    assert res.status_code == 200, res.text
    return res.json()


def follow_all(client, cid, sid, view=None):
    """`live` 뒤 '더 보기'를 끝까지 따라가 모은 목록(화면처럼 `seq` 순, 겹치는 글은 한 번)과 요청 수.

    007: `live`가 최근 30개 바깥의 본인 대기·숨김 글을 함께 줄 수 있다. 그때 '이전 글' 경계는 `window_seq`다(최근 30개의 가장 작은 `seq`).
    """
    chat = live_chat(client, cid, sid, view=view)
    gathered = list(chat["messages"])
    floor = chat.get("window_seq") or (gathered[0]["seq"] if gathered else None)
    more, pages = chat["has_more"], 0
    while more:
        page = older_ok(client, cid, sid, floor, view)
        pages += 1
        assert page["messages"], "has_more였는데 빈 쪽이 왔다"
        assert page["messages"][-1]["seq"] < floor
        known = {m["id"] for m in gathered}
        gathered = sorted([*(m for m in page["messages"] if m["id"] not in known), *gathered], key=lambda m: m["seq"])
        floor = page["messages"][0]["seq"]
        more = page["has_more"]
    return gathered, pages


# --- 따라가면 모두 모인다 ------------------------------------------------------------------


def test_following_older_pages_gathers_all_seventy_without_gaps_or_repeats(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 70)
    gathered, pages = follow_all(a, cid, sid)
    assert ids(gathered) == made
    assert pages == 2  # 30 + 30 + 10


def test_a_page_is_the_thirty_just_before_the_boundary_in_id_order(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 70)
    page = older_ok(a, cid, sid, made[40])
    assert ids(page["messages"]) == made[10:40]
    assert page["has_more"] is True
    last = older_ok(a, cid, sid, made[10])
    assert ids(last["messages"]) == made[:10]
    assert last["has_more"] is False
    assert older_ok(a, cid, sid, made[0]) == {"messages": [], "has_more": False}


def test_the_boundary_message_itself_is_not_repeated(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 5)
    assert ids(older_ok(a, cid, sid, made[3])["messages"]) == made[:3]


def test_a_boundary_past_the_newest_message_works_like_live(world):
    # 아직 없는 번호를 주어도 그 아래 글이 나온다(경계는 번호일 뿐이다)
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 40)
    page = older_ok(a, cid, sid, made[-1] + 1000)
    assert ids(page["messages"]) == made[-30:] and page["has_more"] is True


# --- 보이는 규칙은 live와 같다 ---------------------------------------------------------------


def test_older_pages_follow_the_students_view(world):
    # 숨긴 남의 글은 없고, 숨긴 내 글은 내용 없는 항목, 복원한 글은 있다. 남의 대기 글은 없고 내 대기 글은 있다
    prof, cid, sid, (a, b) = live_class(world, students=2)
    a_msgs = fill_student(world, a, cid, sid, 3, "a")
    b_msgs = fill_student(world, b, cid, sid, 3, "b")
    moderate(world, cid, sid, b_msgs[0])
    moderate(world, cid, sid, a_msgs[0])
    moderate(world, cid, sid, b_msgs[1])
    moderate(world, cid, sid, b_msgs[1], action="restore")
    b_pending = post(b, cid, sid, "B 대기", key="bp").json()["message"]["id"]
    a_pending = post(a, cid, sid, "A 대기", key="ap").json()["message"]["id"]
    newest = fill_professor(prof, cid, sid, 30)

    assert live_chat(a, cid, sid)["has_more"] is True
    page = older_ok(a, cid, sid, newest[0])
    assert ids(page["messages"]) == a_msgs + [b_msgs[1], b_msgs[2], a_pending]
    assert page["messages"][0] == {"id": a_msgs[0], "seq": a_msgs[0], "hidden": True, "mine": True}
    assert page["messages"][-1]["pending_until"] and page["messages"][-1]["mine"] is True
    assert b_pending not in ids(page["messages"])
    assert page["has_more"] is False


def test_older_pages_are_the_matching_slice_of_the_full_list(world):
    # 섞인 글에서 '더 보기'로 모은 목록은 모든 글 목록(같은 보기)과 같다
    from app.chat_messages import session_messages

    prof, cid, sid, (a, b) = live_class(world, students=2)
    written = []
    for k in range(40):
        written.append(post(prof, cid, sid, f"교수 {k}", key=f"p{k}").json()["message"]["id"])
        client, tag = (a, "a") if k % 2 else (b, "b")
        written.append(post(client, cid, sid, f"{tag} {k}", key=f"{tag}{k}").json()["message"]["id"])
        world.clock.advance(seconds=1.6)
        if k % 7 == 3:
            moderate(world, cid, sid, written[-1])
        if k % 14 == 10:
            moderate(world, cid, sid, written[-1], action="restore")
    a_member = world.db().execute("SELECT membership_id FROM chat_messages WHERE id = ?", (written[3],)).fetchone()[0]
    full = session_messages(world.db(), cid, sid, "student", world.clock.now(), a_member)
    gathered, _ = follow_all(a, cid, sid)
    assert gathered == full


def test_projector_view_is_public_messages_only(world):
    prof, cid, sid, (a,) = live_class(world)
    a_msgs = fill_student(world, a, cid, sid, 2, "a")
    moderate(world, cid, sid, a_msgs[0])
    newest = fill_professor(prof, cid, sid, 30)
    page = older_ok(prof, cid, sid, newest[0], view="projector")
    assert ids(page["messages"]) == [a_msgs[1]]  # 숨긴 글은 없다
    assert page["has_more"] is False
    assert set(page["messages"][0]) == {"id", "seq", "author", "nickname", "body", "at"}  # 공개 보기(mine·대기·숨김 표시 없음)


def test_new_messages_and_hiding_meanwhile_do_not_shift_the_pages(world):
    # 번호 경계라 그사이 새 글이 생겨도 경계 아래 결과는 그대로다. 그사이 숨긴 글은 다음 요청에서 빠진다
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 70)
    chat = live_chat(a, cid, sid)
    first = older_ok(a, cid, sid, chat["messages"][0]["id"])
    fill_professor(prof, cid, sid, 20, start=100)
    assert older_ok(a, cid, sid, chat["messages"][0]["id"]) == first
    b = entered_student(world, prof, cid, "late@x.kr", name="늦은학생")
    b_msg = post(b, cid, sid, "늦은 글", key="late").json()["message"]["id"]
    assert b_msg > made[-1]
    assert older_ok(a, cid, sid, chat["messages"][0]["id"]) == first


def test_a_message_hidden_after_the_first_page_is_left_out_of_the_next(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    b_msgs = fill_student(world, b, cid, sid, 3, "b")
    made = fill_professor(prof, cid, sid, 30)
    assert ids(older_ok(a, cid, sid, made[0])["messages"]) == b_msgs
    moderate(world, cid, sid, b_msgs[1])
    assert ids(older_ok(a, cid, sid, made[0])["messages"]) == [b_msgs[0], b_msgs[2]]
    moderate(world, cid, sid, b_msgs[1], action="restore")
    assert ids(older_ok(a, cid, sid, made[0])["messages"]) == b_msgs


def test_no_identity_in_older_pages(world):
    prof, cid, sid, (a, b) = live_class(world, students=2)
    fill_student(world, b, cid, sid, 2, "b")
    made = fill_professor(prof, cid, sid, 30)
    page = older_ok(a, cid, sid, made[0])
    assert len(page["messages"]) == 2
    assert not FORBIDDEN.search(json.dumps(page, ensure_ascii=False))


# --- 거절 -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "before",
    [None, "", "0", "-3", "abc", "1.5", "1e3", "99999999999999999999999", str(2**63), "١٢", "²", "１２"],
)
def test_before_must_be_a_positive_message_number(world, before):
    _, cid, sid, (a,) = live_class(world)
    res = older(a, cid, sid, before)
    assert res.status_code == 422, res.text
    assert res.json()["detail"] == "이전 글의 기준 번호가 올바르지 않습니다."


def test_only_a_live_session_has_older_pages(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 3)
    act(prof, cid, sid, "end")
    res = older(a, cid, sid, made[-1])
    assert res.status_code == 409, res.text
    assert res.json()["detail"] == "진행 중인 수업에서만 이전 글을 불러올 수 있습니다."


def test_strangers_are_refused(world):
    # 읽기 권한은 live와 같다(class.view): 다른 강좌 학생·다른 교수는 403, 로그인 안 함은 401
    prof, cid, sid, _ = live_class(world)
    made = fill_professor(prof, cid, sid, 3)
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    stranger = entered_student(world, other_prof, other_cid, "other@x.kr")
    assert older(stranger, cid, sid, made[-1]).status_code == 403
    res = older(world.client("lee"), cid, sid, made[-1])
    assert (res.status_code, res.json()["detail"]) == (403, "이 강좌에 대한 권한이 없습니다.")
    assert older(world.client(), cid, sid, made[-1]).status_code == 401


def test_removed_or_signed_out_students_are_refused(world):
    prof, cid, sid, (s1, s2) = live_class(world, students=2)
    made = fill_professor(prof, cid, sid, 3)
    entries = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entries['s1@x.kr']}", headers=ORIGIN).status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/roster/{entries['s2@x.kr']}/revoke-login", headers=ORIGIN).status_code == 200
    assert older(s1, cid, sid, made[-1]).status_code == 403
    assert older(s2, cid, sid, made[-1]).status_code == 403
    assert s2.get(f"/api/class/{cid}/sessions/{sid}/live").status_code == 403  # live와 같다


def test_another_sessions_number_only_reads_this_session(world):
    prof, cid, sid, (a,) = live_class(world)
    mine = fill_professor(prof, cid, sid, 3)
    act(prof, cid, sid, "end")
    sid2 = make_session(prof, cid, title="2회차")
    assert act(prof, cid, sid2, "start").status_code == 200
    theirs = fill_professor(prof, cid, sid2, 2, start=10)
    page = older_ok(a, cid, sid2, mine[-1] + 1000)
    assert ids(page["messages"]) == theirs  # 1회차 글은 없다


def test_another_classrooms_session_is_not_found(world):
    _, cid, _, (a,) = live_class(world)
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    other_sid = make_session(other_prof, other_cid)
    assert older(a, cid, other_sid, 10).status_code == 404


# --- 색인 -----------------------------------------------------------------------------------


def test_the_before_query_uses_the_session_order_index(world):
    from app.chat_messages import recent_query

    plan = " | ".join(
        r["detail"] for r in world.db().execute("EXPLAIN QUERY PLAN " + recent_query(before=True), (1, 1, 10))
    )
    assert "chat_listing_by_session" in plan, plan
    assert "chat_listing_latest" in plan, plan
    assert "TEMP B-TREE" not in plan, plan


# --- 리뷰 반영 ------------------------------------------------------------------------------


def test_refusals_say_the_same_as_live(world):
    # 거절 문구는 live(class.view)와 같다: 다른 강좌 학생, 명단에서 빠진 학생, 로그인이 끊긴 학생, 다른 교수
    prof, cid, sid, (s1, s2) = live_class(world, students=2)
    made = fill_professor(prof, cid, sid, 3)
    entries = {e["email"]: e["id"] for e in prof.get(f"/api/classrooms/{cid}/roster").json()["entries"]}
    assert prof.delete(f"/api/classrooms/{cid}/roster/{entries['s1@x.kr']}", headers=ORIGIN).status_code == 200
    assert prof.post(f"/api/classrooms/{cid}/roster/{entries['s2@x.kr']}/revoke-login", headers=ORIGIN).status_code == 200
    other_prof, other_cid = make_classroom(world, owner="lee", name="다른 강좌")
    stranger = entered_student(world, other_prof, other_cid, "other@x.kr")
    for client in (s1, s2, stranger, world.client("lee")):
        res = older(client, cid, sid, made[-1])
        expected = client.get(f"/api/class/{cid}/sessions/{sid}/live")
        assert (res.status_code, res.json()["detail"]) == (expected.status_code, expected.json()["detail"])
        assert res.status_code == 403


def test_a_scheduled_session_is_409_for_the_professor_and_hidden_from_students(world):
    prof, cid, _, (a,) = live_class(world)
    scheduled = make_session(prof, cid, title="다음 회차")
    res = older(prof, cid, scheduled, 10)
    assert (res.status_code, res.json()["detail"]) == (409, "진행 중인 수업에서만 이전 글을 불러올 수 있습니다.")
    assert older(a, cid, scheduled, 10).status_code == 404  # 학생에게 보이지 않는 예정 회차(C5)


def test_a_student_cannot_pick_another_view(world):
    # 학생이 role=projector를 붙여도 학생 보기다(내 대기 글이 그대로 있다)
    _, cid, sid, (a,) = live_class(world)
    mine = post(a, cid, sid, "내 대기", key="mine").json()["message"]["id"]
    page = older_ok(a, cid, sid, mine + 1, view="projector")
    assert ids(page["messages"]) == [mine]
    assert page["messages"][0]["mine"] is True and page["messages"][0]["pending_until"]


def test_professor_view_keeps_hidden_messages_with_their_text(world):
    prof, cid, sid, (a,) = live_class(world)
    msg = fill_student(world, a, cid, sid, 1, "a")[0]
    moderate(world, cid, sid, msg)
    page = older_ok(prof, cid, sid, msg + 1)
    assert page["messages"][0]["hidden"] is True and page["messages"][0]["body"] == "a 0"


def test_changes_between_pages_still_gather_the_full_list(world):
    # 글 70개에서 live → 첫 쪽 → (남의 글 숨김, 내 글 숨김, 복원, 새 글) → 다음 쪽. 모은 목록은 그 시점의 모든 글 목록과 같다
    from app.chat_messages import session_messages

    prof, cid, sid, (a, b) = live_class(world, students=2)
    a_msgs = fill_student(world, a, cid, sid, 3, "a")
    b_msgs = fill_student(world, b, cid, sid, 3, "b")
    fill_professor(prof, cid, sid, 64)
    moderate(world, cid, sid, b_msgs[2])
    chat = live_chat(a, cid, sid)
    gathered = list(chat["messages"])
    first = older_ok(a, cid, sid, gathered[0]["id"])
    gathered = first["messages"] + gathered
    assert first["has_more"] is True
    moderate(world, cid, sid, b_msgs[0])
    moderate(world, cid, sid, a_msgs[0])
    moderate(world, cid, sid, b_msgs[2], action="restore")
    fill_professor(prof, cid, sid, 3, start=200)
    last = older_ok(a, cid, sid, gathered[0]["id"])
    assert last["has_more"] is False
    gathered = last["messages"] + gathered
    a_member = world.db().execute("SELECT membership_id FROM chat_messages WHERE id = ?", (a_msgs[0],)).fetchone()[0]
    full = session_messages(world.db(), cid, sid, "student", world.clock.now(), a_member)
    # 마지막 쪽(경계 아래)은 요청 시점의 상태다. 이미 받은 위쪽은 화면이 실시간 알림으로 맞춘다(T031)
    boundary = first["messages"][0]["id"]
    assert [m for m in gathered if m["id"] < boundary] == [m for m in full if m["id"] < boundary]
    assert {"id": a_msgs[0], "seq": a_msgs[0], "hidden": True, "mine": True} in last["messages"]
    assert b_msgs[0] not in ids(last["messages"])


def test_the_largest_number_is_accepted_and_responses_are_not_cached(world):
    prof, cid, sid, (a,) = live_class(world)
    made = fill_professor(prof, cid, sid, 40)
    res = older(a, cid, sid, str(2**63 - 1))
    assert res.status_code == 200, res.text
    assert ids(res.json()["messages"]) == made[-30:]
    assert res.headers["cache-control"] == "no-store"
