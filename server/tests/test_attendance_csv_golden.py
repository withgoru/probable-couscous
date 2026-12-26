"""008 T019: 003 출석부 CSV 바이트 기준(골든) 시험.

`attendance.py`의 CSV 방어·파일 이름·응답 조립 코드를 공용 `csv_export.py`로 옮기기 전에(T020)
현재 코드의 응답 바이트와 헤더를 정확히 고정한다. 이전 전과 후 모두 한 바이트도 달라지지 않아야 한다(AC21, C18).
"""

from urllib.parse import quote

from attendance_world import act, enroll, entered_student, make_classroom, make_session
from test_attendance_check_in import check_in, code_at
from test_attendance_open import roster_ids
from test_attendance_table import change


def test_attendance_csv_golden_bytes_and_headers(world):
    prof, cid = make_classroom(world, name="웹/앱: 기초", section="A\u202e반")
    s1 = entered_student(world, prof, cid, "s1@x.kr", no="20240001", name="=SUM(A1)")
    enroll(prof, cid, "s2@x.kr", no="+20240002", name="+홍길동")
    enroll(prof, cid, "s3@x.kr", no="-20240003", name="-김철수")
    enroll(prof, cid, "s4@x.kr", no="@20240004", name="@이영희")
    enroll(prof, cid, "s5@x.kr", no="20240005", name="\t박탭")
    enroll(prof, cid, "s6@x.kr", no="20240006", name="\r최캐리지")
    enroll(prof, cid, "s7@x.kr", no="20240007", name='일반, "이름"')
    ids = roster_ids(prof, cid)

    session_titles = ["=1주차", "+2주차", "-3주차", "@4주차", "5주차", "6주차"]
    sids = [make_session(prof, cid, title) for title in session_titles]
    make_session(prof, cid, "수업전회차")  # 제외

    # API 입력 정리가 앞 공백(\t, \r)을 자르므로 DB에 직접 넣어 수식 문자 6종(= + - @ \t \r)을 모두 검증한다
    with world.db() as db:
        db.execute("UPDATE roster_entries SET name = ? WHERE id = ? AND classroom_id = ?", ("\t박탭", ids["s5@x.kr"], cid))
        db.execute("UPDATE roster_entries SET name = ? WHERE id = ? AND classroom_id = ?", ("\r최캐리지", ids["s6@x.kr"], cid))
        db.execute("UPDATE class_sessions SET title = ? WHERE id = ? AND classroom_id = ?", ("\t5주차", sids[4], cid))
        db.execute("UPDATE class_sessions SET title = ? WHERE id = ? AND classroom_id = ?", ("\r6주차", sids[5], cid))

    for sid in sids:
        assert act(prof, cid, sid, "start").status_code == 200
        if sid == sids[0]:
            assert check_in(s1, cid, sid, code_at(world, sid, world.clock.now())).status_code == 200
        elif sid == sids[1]:
            assert change(prof, cid, sid, ids["s2@x.kr"], "present").status_code == 200
        assert act(prof, cid, sid, "end").status_code == 200

    res = prof.get(f"/api/classrooms/{cid}/attendance.csv")
    assert res.status_code == 200
    assert res.headers["content-type"] == "text/csv; charset=utf-8"
    assert res.headers["cache-control"] == "no-store"
    expected_name = "웹_앱_ 기초 A_반 출석부.csv"
    assert res.headers["content-disposition"] == (
        f'attachment; filename="attendance.csv"; filename*=UTF-8\'\'{quote(expected_name, safe="")}'
    )

    expected_lines = [
        '학번,이름,\'=1주차,\'+2주차,\'-3주차,\'@4주차,\'\t5주차,"\'\r6주차",출석 횟수',
        "20240001,'=SUM(A1),출석,결석,결석,결석,결석,결석,1",
        "'+20240002,'+홍길동,결석,출석,결석,결석,결석,결석,1",
        "'-20240003,'-김철수,결석,결석,결석,결석,결석,결석,0",
        "'@20240004,'@이영희,결석,결석,결석,결석,결석,결석,0",
        "20240005,'\t박탭,결석,결석,결석,결석,결석,결석,0",
        '20240006,"\'\r최캐리지",결석,결석,결석,결석,결석,결석,0',
        '20240007,"일반, ""이름""",결석,결석,결석,결석,결석,결석,0',
    ]
    expected_bytes = b"\xef\xbb\xbf" + ("\r\n".join(expected_lines) + "\r\n").encode("utf-8")
    assert res.content == expected_bytes
