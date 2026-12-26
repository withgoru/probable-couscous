"""008 T008: `identity.live_roster_by_membership` 대응표 시험 (C5, C7, C9)."""

import re

from attendance_world import enroll, entered_student, invite_token, make_classroom
from conftest import ORIGIN
from test_attendance_open import roster_ids

from app import identity


def _reenter(world, prof, cid, email):
    """같은 이메일의 학생이 초대 링크로 다시 입장한다(이메일 인증부터)."""
    token = invite_token(prof, cid)
    student = world.client()
    assert student.post(f"/api/join/{token}/email", json={"email": email}, headers=ORIGIN).json()["next"] == "code"
    world.app.state.mail_worker.process_due()
    mine = [m for m in world.app.state.mailer.sent if m.to == email]
    code = re.search(r"\b(\d{6})\b", mine[-1].text).group(1)
    res = student.post(f"/api/join/{token}/code", json={"email": email, "code": code}, headers=ORIGIN)
    assert res.status_code == 200, res.text
    assert student.post(f"/api/join/{token}/enter", headers=ORIGIN).status_code == 200
    return student


def test_only_current_roster_entries_are_mapped(world):
    """지금 명단 항목만 들고, 미입장 학생과 명단에서 뺀 학생은 없다(`roster_entry_of`와 같은 조건)."""
    prof, cid = make_classroom(world, name="웹")
    entered_student(world, prof, cid, "a@x.kr", no="1", name="김일")
    entered_student(world, prof, cid, "b@x.kr", no="2", name="이이")
    enroll(prof, cid, "not_entered@x.kr", no="3", name="박삼")
    ids = roster_ids(prof, cid)

    with world.db() as db:
        m_a = identity.membership_of_entry(db, cid, ids["a@x.kr"])
        m_b = identity.membership_of_entry(db, cid, ids["b@x.kr"])
        assert identity.live_roster_by_membership(db, cid) == {m_a: ids["a@x.kr"], m_b: ids["b@x.kr"]}

    assert prof.delete(f"/api/classrooms/{cid}/roster/{ids['b@x.kr']}", headers=ORIGIN).status_code == 200
    with world.db() as db:
        assert identity.live_roster_by_membership(db, cid) == {m_a: ids["a@x.kr"]}
        assert identity.roster_entry_of(db, cid, m_b) is None


def test_readded_student_links_only_after_reentry(world):
    """plan 위험 3: 빼고 다시 넣은 학생은 재입장 전엔 새 항목에 멤버십이 없고, 재입장 뒤 새 항목에 이어진다."""
    prof, cid = make_classroom(world, name="자료구조")
    entered_student(world, prof, cid, "s@x.kr", no="1", name="김일")
    old_entry = roster_ids(prof, cid)["s@x.kr"]
    with world.db() as db:
        old_member = identity.membership_of_entry(db, cid, old_entry)
        assert identity.live_roster_by_membership(db, cid) == {old_member: old_entry}

    assert prof.delete(f"/api/classrooms/{cid}/roster/{old_entry}", headers=ORIGIN).status_code == 200
    new_entry = enroll(prof, cid, "s@x.kr", no="1", name="김일")
    assert new_entry != old_entry

    # 재입장 전: 새 항목에 멤버십 없음, 대응표에도 없음
    with world.db() as db:
        assert identity.membership_of_entry(db, cid, new_entry) is None
        assert identity.live_roster_by_membership(db, cid) == {}
        assert identity.roster_entry_of(db, cid, old_member) is None

    # 재입장 뒤: 같은 멤버십이 새 명단 항목에 이어진다 (60초 재발송 대기 경과)
    world.clock.advance(seconds=61)
    _reenter(world, prof, cid, "s@x.kr")
    with world.db() as db:
        assert identity.membership_of_entry(db, cid, new_entry) == old_member
        assert identity.live_roster_by_membership(db, cid) == {old_member: new_entry}
        assert identity.roster_entry_of(db, cid, old_member) == new_entry


def test_other_classrooms_are_not_mixed_in(world):
    """C5: 같은 이메일이 두 강좌에 모두 입장해도 강좌별 대응표는 섞이지 않는다."""
    prof_a, cid_a = make_classroom(world, owner="kim", name="강좌A")
    prof_b, cid_b = make_classroom(world, owner="lee", name="강좌B")
    entered_student(world, prof_a, cid_a, "same@x.kr", no="1", name="김일")
    entered_student(world, prof_b, cid_b, "same@x.kr", no="1", name="김일")
    entry_a = roster_ids(prof_a, cid_a)["same@x.kr"]
    entry_b = roster_ids(prof_b, cid_b)["same@x.kr"]

    with world.db() as db:
        member_a = identity.membership_of_entry(db, cid_a, entry_a)
        member_b = identity.membership_of_entry(db, cid_b, entry_b)
        assert member_a != member_b
        assert identity.live_roster_by_membership(db, cid_a) == {member_a: entry_a}
        assert identity.live_roster_by_membership(db, cid_b) == {member_b: entry_b}
