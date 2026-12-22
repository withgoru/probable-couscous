"""007 T013: 금칙어 필터와 관리 API. AC14·AC15·AC16·AC17, C5·C6·C8·C12·C15.

- `GET|POST /api/classrooms/{id}/chat-words`, `DELETE …/chat-words/{w}`: 교수 전용(`chat.words`).
- 저장 직전의 필터(`ChatFilter`): 부분 문자열·대소문자·NFC 동치, 등록 순서 첫 낱말, 요청마다 DB를 읽어 바로 적용한다.
"""

import json
import unicodedata

import pytest
from attendance_world import act, make_classroom, make_session
from conftest import ORIGIN
from test_chat_live import ids, live_chat
from test_chat_post import live_class, post, rows

from app.authz import Action, Actor, ClassroomRef, decide
from app.chat_filter import WordFilter

BAD_LENGTH = "금칙어는 2~50자로 입력해 주세요."
DUPLICATE = "이미 등록된 금칙어입니다."
TOO_MANY = "금칙어는 강좌당 100개까지 등록할 수 있습니다."
ARCHIVED = "보관된 강좌에서는 금칙어를 바꿀 수 없습니다. 목록만 볼 수 있습니다."
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def refused(word):
    return f"보낼 수 없는 표현('{word}')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요."


def words_url(cid, word_id=None):
    return f"/api/classrooms/{cid}/chat-words" + (f"/{word_id}" if word_id is not None else "")


def add(prof, cid, word):
    return prof.post(words_url(cid), json={"word": word}, headers=ORIGIN)


def listed(prof, cid):
    res = prof.get(words_url(cid))
    assert res.status_code == 200, res.text
    return [w["word"] for w in res.json()["words"]]


# --- 관리 API (AC14) ---------------------------------------------------------------------------


def test_owner_adds_lists_and_removes_words(world):
    prof, cid = make_classroom(world)
    assert prof.get(words_url(cid)).json() == {"words": []}
    first = add(prof, cid, "  바보  ")  # 앞뒤 공백은 뺀다
    assert first.status_code == 201, first.text
    body = first.json()["word"]
    assert body["word"] == "바보" and isinstance(body["id"], int)
    add(prof, cid, "Stupid")
    assert listed(prof, cid) == ["바보", "Stupid"]  # 등록 순서
    res = prof.delete(words_url(cid, body["id"]), headers=ORIGIN)
    assert (res.status_code, res.json()) == (200, {"id": body["id"], "removed": True})
    assert listed(prof, cid) == ["Stupid"]


@pytest.mark.parametrize("bad", ["", " ", "가", " 가 ", "가" * 51, "\u00a0\u3000", None, 12, ["가나"], {"a": 1}, "가\x00나"])
def test_length_rule_is_two_to_fifty_after_trimming(world, bad):
    prof, cid = make_classroom(world)
    res = prof.post(words_url(cid), json={"word": bad}, headers=ORIGIN)
    assert (res.status_code, res.json()["detail"]) == (422, BAD_LENGTH)
    assert prof.post(words_url(cid), json={}, headers=ORIGIN).status_code == 422
    assert listed(prof, cid) == []


@pytest.mark.parametrize("ok", ["가나", "가" * 50, "ab", "😀😀"])
def test_two_and_fifty_characters_are_accepted(world, ok):
    prof, cid = make_classroom(world)
    assert add(prof, cid, ok).status_code == 201


def test_length_counts_code_points_after_nfc(world):
    prof, cid = make_classroom(world)
    decomposed = unicodedata.normalize("NFD", "각각")  # 6 코드 포인트, NFC로는 2
    res = add(prof, cid, decomposed)
    assert res.status_code == 201
    assert res.json()["word"]["word"] == "각각"


def test_duplicates_ignore_case_nfc_and_surrounding_spaces(world):
    prof, cid = make_classroom(world)
    assert add(prof, cid, "Stupid").status_code == 201
    for same in ("stupid", " STUPID ", "StUpId"):
        res = add(prof, cid, same)
        assert (res.status_code, res.json()["detail"]) == (409, DUPLICATE)
    add(prof, cid, "각각")
    res = add(prof, cid, unicodedata.normalize("NFD", "각각"))
    assert (res.status_code, res.json()["detail"]) == (409, DUPLICATE)
    assert listed(prof, cid) == ["Stupid", "각각"]


def test_another_classroom_may_have_the_same_word(world):
    prof, a = make_classroom(world)
    _, b = make_classroom(world, name="자료구조")
    assert add(prof, a, "바보").status_code == 201
    assert add(prof, b, "바보").status_code == 201


def test_a_removed_word_can_be_registered_again_and_stays_in_the_table(world):
    prof, cid = make_classroom(world)
    first = add(prof, cid, "바보").json()["word"]["id"]
    prof.delete(words_url(cid, first), headers=ORIGIN)
    second = add(prof, cid, "바보")
    assert second.status_code == 201 and second.json()["word"]["id"] != first
    db = world.db()
    rows_ = db.execute("SELECT id, removed_at, removed_by_ref FROM chat_filter_words ORDER BY id").fetchall()
    assert [(r["id"], r["removed_at"] is not None, r["removed_by_ref"]) for r in rows_] == [(first, True, 101), (second.json()["word"]["id"], False, None)]


def test_removing_a_missing_or_already_removed_or_foreign_word_is_404(world):
    prof, cid = make_classroom(world)
    _, other = make_classroom(world, name="자료구조")
    foreign = add(prof, other, "바보").json()["word"]["id"]
    gone = add(prof, cid, "나쁜말").json()["word"]["id"]
    prof.delete(words_url(cid, gone), headers=ORIGIN)
    for target in (999999, gone, foreign):
        res = prof.delete(words_url(cid, target), headers=ORIGIN)
        assert res.status_code == 404, target
    assert listed(prof, other) == ["바보"]


def test_one_hundred_words_at_most_and_the_trigger_backs_it_up(world):
    prof, cid = make_classroom(world)
    for n in range(100):
        assert add(prof, cid, f"낱말{n:03d}").status_code == 201
    res = add(prof, cid, "백한번째")
    assert (res.status_code, res.json()["detail"]) == (409, TOO_MANY)
    first = prof.get(words_url(cid)).json()["words"][0]["id"]
    assert prof.delete(words_url(cid, first), headers=ORIGIN).status_code == 200
    assert add(prof, cid, "백한번째").status_code == 201  # 지우면 다시 들어간다
    db = world.db()
    with pytest.raises(Exception, match="100개"):  # DB도 한 번 더 막는다
        db.execute(
            "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref) "
            "VALUES (?, 'zz', 'zz', 'x', 'professor', 101)",
            (cid,),
        )


def test_changes_are_recorded_with_the_word_number_only(world):
    prof, cid = make_classroom(world)
    word_id = add(prof, cid, "비밀낱말").json()["word"]["id"]
    prof.delete(words_url(cid, word_id), headers=ORIGIN)
    add(prof, cid, "비밀낱말")  # 다시 등록
    db = world.db()
    found = db.execute(
        "SELECT type, actor_kind, actor_ref, subject_roster_entry_id, payload FROM events "
        "WHERE classroom_id = ? AND type LIKE 'chat_word_%' ORDER BY id",
        (cid,),
    ).fetchall()
    assert [(r["type"], r["actor_kind"], r["actor_ref"], r["subject_roster_entry_id"]) for r in found] == [
        ("chat_word_added", "professor", 101, None),
        ("chat_word_removed", "professor", 101, None),
        ("chat_word_added", "professor", 101, None),
    ]
    assert json.loads(found[0]["payload"]) == {"word_id": word_id}
    assert "비밀낱말" not in "".join(r["payload"] for r in found)  # 낱말 원문은 기록하지 않는다


def test_failed_additions_leave_no_record(world):
    prof, cid = make_classroom(world)
    add(prof, cid, "바보")
    add(prof, cid, "바보")
    add(prof, cid, "가")
    count = world.db().execute("SELECT COUNT(*) FROM events WHERE type = 'chat_word_added'").fetchone()[0]
    assert count == 1


# --- 권한과 보관 강좌 (C8) -----------------------------------------------------------------------


def test_only_the_owner_professor_may_use_it(world):
    prof, cid = make_classroom(world)
    other = world.client("lee")
    _, _, _, (student,) = live_class(world)  # 다른 강좌의 학생
    anonymous = world.client()
    for client in (other, anonymous):
        for call in (
            lambda c: c.get(words_url(cid)),
            lambda c: c.post(words_url(cid), json={"word": "바보"}, headers=ORIGIN),
            lambda c: c.delete(words_url(cid, 1), headers=ORIGIN),
        ):
            assert call(client).status_code in (401, 403)
    assert student.get(words_url(cid)).status_code in (401, 403)
    assert listed(prof, cid) == []


def test_the_decision_table(world):
    own = ClassroomRef(id=1, owner_github_id=100, status="active")
    archived = ClassroomRef(id=1, owner_github_id=100, status="archived")
    assert decide(Actor.professor(100), Action.CHAT_WORDS, own).allowed
    assert decide(Actor.professor(100), Action.CHAT_WORDS, archived).allowed  # 읽기 허용. 쓰기 409는 처리기가
    assert decide(Actor.professor(999), Action.CHAT_WORDS, own).reason == "no_class_permission"
    assert decide(Actor.student(membership_id=7, classroom_id=1), Action.CHAT_WORDS, own).reason == "no_class_permission"
    assert decide(Actor.anonymous(), Action.CHAT_WORDS, own).reason == "not_logged_in"


def test_archived_classroom_can_be_read_but_not_changed(world):
    prof, cid = make_classroom(world)
    word_id = add(prof, cid, "바보").json()["word"]["id"]
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    assert listed(prof, cid) == ["바보"]
    for res in (add(prof, cid, "나쁜말"), prof.delete(words_url(cid, word_id), headers=ORIGIN)):
        assert (res.status_code, res.json()["detail"]) == (409, ARCHIVED)
    assert listed(prof, cid) == ["바보"]


# --- 저장 직전의 필터 (AC16, C15) ----------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    ["이건 바보 같아요", "바보", "정말바보야", "Stupid question", "what a STUPID idea", "StUpId"],
)
def test_a_student_message_with_a_word_is_refused_and_not_stored(world, body):
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "바보")
    add(prof, cid, "stupid")
    res = post(s1, cid, sid, body=body, key="a")
    assert res.status_code == 422
    assert res.json()["detail"] in (refused("바보"), refused("stupid"))
    assert rows(world, sid) == []


def test_the_first_registered_word_that_matches_is_shown_in_its_original_form(world):
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "Second")
    add(prof, cid, "나쁜말")
    add(prof, cid, "first")
    res = post(s1, cid, sid, body="first 와 나쁜말 그리고 SECOND", key="a")
    assert res.json()["detail"] == refused("Second")  # 본문 순서가 아니라 등록 순서
    assert refused("Second") == "보낼 수 없는 표현('Second')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요."


def test_nfc_equivalent_text_matches(world):
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "각각")
    decomposed = unicodedata.normalize("NFD", "이건 각각 입니다")
    assert post(s1, cid, sid, body=decomposed, key="a").status_code == 422
    add(prof, cid, unicodedata.normalize("NFD", "한글낱말"))
    assert post(s1, cid, sid, body="그냥 한글낱말 입니다", key="b").status_code == 422


def test_a_refusal_neither_stores_nor_uses_up_the_three_seconds(world):
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "바보")
    assert post(s1, cid, sid, body="바보", key="a").status_code == 422
    assert post(s1, cid, sid, body="바보 또", key="b").status_code == 422  # 시간이 지나지 않았는데도 3초 제한이 아니다
    ok = post(s1, cid, sid, body="괜찮은 질문", key="c")
    assert ok.status_code == 201, ok.text  # 거절은 3초를 쓰지 않았다
    assert [r["body"] for r in rows(world, sid)] == ["괜찮은 질문"]


def test_the_filter_comes_after_the_length_rule(world):
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "바보")
    assert post(s1, cid, sid, body="", key="a").json()["detail"] == "글은 1~200자로 써 주세요."


def test_additions_and_removals_apply_to_the_next_message_immediately(world):
    prof, cid, sid, (s1,) = live_class(world)
    assert post(s1, cid, sid, body="바보", key="a").status_code == 201
    world.clock.advance(seconds=3)
    word_id = add(prof, cid, "바보").json()["word"]["id"]
    assert post(s1, cid, sid, body="바보 또", key="b").status_code == 422
    prof.delete(words_url(cid, word_id), headers=ORIGIN)
    assert post(s1, cid, sid, body="바보 또", key="c").status_code == 201  # 삭제도 바로 풀린다


def test_old_messages_are_not_hit_retroactively(world):
    prof, cid, sid, (s1, s2) = live_class(world, students=2)
    kept = post(s1, cid, sid, body="바보 같은 질문", key="a").json()["message"]["id"]
    world.clock.advance(seconds=6)
    world.app.state.chat_releaser.release_due()
    add(prof, cid, "바보")
    assert kept in ids(live_chat(s2, cid, sid)["messages"])  # 이미 공개된 글은 그대로
    assert [r["id"] for r in rows(world, sid)] == [kept]


def test_a_message_held_before_the_word_is_still_published_when_approved(world):
    prof, cid, sid, (s1, s2) = live_class(world, students=2)
    assert prof.put(f"/api/classrooms/{cid}/sessions/{sid}/chat-settings", json={"mode": "approval"}, headers=ORIGIN).status_code == 200
    held = post(s1, cid, sid, body="바보 같은 질문", key="a").json()["message"]["id"]
    add(prof, cid, "바보")
    res = prof.post(f"/api/classrooms/{cid}/sessions/{sid}/chat/{held}/approve", headers=ORIGIN)
    assert res.status_code == 200, res.text
    assert held in ids(live_chat(s2, cid, sid)["messages"])


def test_the_professor_is_exempt(world):
    prof, cid, sid, _ = live_class(world)
    add(prof, cid, "공지")
    assert post(prof, cid, sid, body="공지 입니다", key="p").status_code == 201


def test_words_of_another_classroom_do_not_apply(world):
    prof, cid, sid, (s1,) = live_class(world)
    _, other = make_classroom(world, name="자료구조")
    add(prof, other, "바보")
    assert post(s1, cid, sid, body="바보", key="a").status_code == 201


def test_a_resend_with_the_same_key_returns_the_stored_message_even_if_a_word_was_added(world):
    prof, cid, sid, (s1,) = live_class(world)
    first = post(s1, cid, sid, body="바보 질문", key="same")
    assert first.status_code == 201
    add(prof, cid, "바보")
    again = post(s1, cid, sid, body="바보 질문", key="same")
    assert (again.status_code, again.json()["message"]["id"]) == (201, first.json()["message"]["id"])


def test_recorded_limits_spaces_and_jamo_get_through(world):
    # plan 위험 13: 단순 부분 일치라 공백·자모 분리·비슷한 글자 우회는 막지 못한다(스펙이 범위 밖으로 확정). 한계를 기록해 둔다
    prof, cid, sid, (s1,) = live_class(world)
    add(prof, cid, "바보")
    for n, body in enumerate(["바 보", "ㅂㅏㅂㅗ", "바·보", "b a b o", "바ㅂ보"]):
        world.clock.advance(seconds=3)
        assert post(s1, cid, sid, body=body, key=f"k{n}").status_code == 201, body
    world.clock.advance(seconds=3)
    assert post(s1, cid, sid, body="오탐: 바보스러운", key="fp").status_code == 422  # 부분 일치라 오탐도 난다


# --- 필터 단위 (C15) ----------------------------------------------------------------------------


def test_word_filter_unit():
    words = [("Bad", "bad"), ("나쁜", "나쁜")]
    f = WordFilter(words)
    assert f.refuse("this is BAD") == refused("Bad")
    assert f.refuse("나쁜 말") == refused("나쁜")
    assert f.refuse("good") is None
    assert WordFilter([]).refuse("anything") is None
    assert f.refuse("straße") is None


def test_casefold_handles_special_cases():
    assert WordFilter([("Strasse", "strasse")]).refuse("Die STRAßE ist lang") == refused("Strasse")


# --- 복제 (AC15) -------------------------------------------------------------------------------


def test_clone_copies_only_live_words_in_order(world):
    prof, cid = make_classroom(world, section="월수반")
    add(prof, cid, "하나")
    gone = add(prof, cid, "지움").json()["word"]["id"]
    add(prof, cid, "셋째")
    prof.delete(words_url(cid, gone), headers=ORIGIN)
    res = prof.post(f"/api/classrooms/{cid}/clone", json={"section_name": "화목반"}, headers=ORIGIN)
    assert res.status_code == 201, res.text
    new_id = res.json()["id"]
    assert listed(prof, new_id) == ["하나", "셋째"]
    assert listed(prof, cid) == ["하나", "셋째"]  # 원래 강좌는 그대로
    add(prof, new_id, "새것")
    assert listed(prof, cid) == ["하나", "셋째"]  # 서로 따로
    db = world.db()
    created = db.execute("SELECT created_by_kind, created_by_ref FROM chat_filter_words WHERE classroom_id = ?", (new_id,)).fetchall()
    assert {(r["created_by_kind"], r["created_by_ref"]) for r in created} == {("professor", 101)}


def test_clone_of_an_archived_classroom_copies_words_too(world):
    prof, cid = make_classroom(world)
    add(prof, cid, "하나")
    prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN)
    res = prof.post(f"/api/classrooms/{cid}/clone", json={}, headers=ORIGIN)
    assert res.status_code == 201, res.text
    assert listed(prof, res.json()["id"]) == ["하나"]


def test_a_failed_clone_leaves_no_words_behind(world, monkeypatch):
    prof, cid = make_classroom(world)
    add(prof, cid, "하나")
    import app.classrooms as module

    def boom(*_a, **_k):
        raise RuntimeError("복사 중 실패")

    monkeypatch.setattr(module, "copy_chat_words", boom)
    before = world.db().execute("SELECT COUNT(*) FROM classrooms").fetchone()[0]
    res = prof.post(f"/api/classrooms/{cid}/clone", json={}, headers=ORIGIN)
    assert res.status_code == 500
    assert world.db().execute("SELECT COUNT(*) FROM classrooms").fetchone()[0] == before
    assert world.db().execute("SELECT COUNT(*) FROM chat_filter_words").fetchone()[0] == 1


def test_make_session_helper_still_available(world):
    # 시험 도우미가 쓰는 이름이 바뀌지 않았는지(위 import의 사용 확인)
    prof, cid = make_classroom(world)
    assert make_session(prof, cid)
    assert act
