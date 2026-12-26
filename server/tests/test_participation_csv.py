"""008 T021: `GET /api/classrooms/{id}/participation.csv` 통합 시험 (AC13, AC21~AC23, AC28, C1, C7, C8, C9)."""

import csv
import io
from urllib.parse import quote

from assistant_world import assistant_client, seed_assistant
from attendance_world import act, enroll, entered_student, make_classroom, make_session
from conftest import ORIGIN
from test_attendance_check_in import check_in, code_at
from test_attendance_open import roster_ids
from test_attendance_table import change
from test_quiz_answer import answer
from test_quiz_manage import SHORT, create, made
from test_quiz_run import run

BOM = b"\xef\xbb\xbf"
EXPECTED_HEADER = [
    "학번",
    "이름",
    "출석 수",
    "결석 수",
    "면제된 결석 수",
    "시작한 회차 수",
    "참여 점수",
    "오늘의 퀴즈 응답 횟수",
    "열린 오늘의 퀴즈 수",
    "응답률",
]
NO_PERMISSION = "이 강좌에 대한 권한이 없습니다."


def _download(client, cid):
    return client.get(f"/api/classrooms/{cid}/participation.csv")


def _rows(res):
    assert res.content.startswith(BOM)
    text = res.content[len(BOM):].decode("utf-8")
    return list(csv.reader(io.StringIO(text, newline="")))


def _mark_daily(world, qid):
    with world.db() as db:
        db.execute("UPDATE quizzes SET is_daily = 1 WHERE id = ?", (qid,))


def test_header_values_match_json_and_format_bom_crlf(world):
    prof, cid = make_classroom(world, name="웹 프로그래밍", section="A반")
    s1 = entered_student(world, prof, cid, "secret1@x.kr", no="20240001", name="김일")
    entered_student(world, prof, cid, "secret2@x.kr", no="20240002", name="이이")
    ids = roster_ids(prof, cid)

    sid = make_session(prof, cid, "1주차")
    q_choice_quiz = made(create(prof, cid, sid))
    q_choice = q_choice_quiz["id"]
    _mark_daily(world, q_choice)
    assert act(prof, cid, sid, "start").status_code == 200
    assert check_in(s1, cid, sid, code_at(world, sid, world.clock.now())).status_code == 200
    assert run(prof, cid, sid, q_choice, "open").status_code == 200
    choice_id = q_choice_quiz["choices"][0]["id"]
    assert answer(s1, cid, sid, q_choice, choice_id=choice_id).status_code == 201
    assert run(prof, cid, sid, q_choice, "close").status_code == 200
    assert act(prof, cid, sid, "end").status_code == 200

    # 단답 글과 채팅 글 시드 -> CSV 어디에도 없어야 함
    sid2 = make_session(prof, cid, "2주차")
    q_short = made(create(prof, cid, sid2, SHORT))["id"]
    _mark_daily(world, q_short)
    assert act(prof, cid, sid2, "start").status_code == 200
    assert run(prof, cid, sid2, q_short, "open").status_code == 200
    assert answer(s1, cid, sid2, q_short, text="비밀단답응답").status_code == 201
    assert s1.post(
        f"/api/class/{cid}/sessions/{sid2}/chat",
        json={"body": "비밀채팅내용", "client_key": "chat1"},
        headers=ORIGIN,
    ).status_code == 201
    assert act(prof, cid, sid2, "end").status_code == 200

    # E=0 으로 반올림·면제 확인
    assert prof.put(
        f"/api/classrooms/{cid}/participation/settings", json={"absence_exemption_limit": 0}, headers=ORIGIN
    ).status_code == 200

    api = prof.get(f"/api/classrooms/{cid}/participation").json()["students"]
    res = _download(prof, cid)
    assert res.status_code == 200
    assert res.headers["content-type"] == "text/csv; charset=utf-8"
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["content-disposition"] == (
        f'attachment; filename="participation.csv"; filename*=UTF-8\'\'{quote("웹 프로그래밍 A반 참여 점수.csv", safe="")}'
    )
    body = res.content[len(BOM):]
    assert body.endswith(b"\r\n")
    assert b"\n" not in body.replace(b"\r\n", b"")

    table = _rows(res)
    assert table[0] == EXPECTED_HEADER
    assert len(table) == 3
    for row, item in zip(table[1:], api, strict=True):
        assert row == [
            item["student_no"],
            item["name"],
            str(item["attended"]),
            str(item["absent"]),
            str(item["exempted"]),
            "2",
            item["score"] or "",
            str(item["daily_answered"]),
            "2",
            item["daily_rate"] or "",
        ]

    # 이메일·닉네임·채팅·단답 내용 바이트 스캔 (C1, C7, C9)
    text = res.content.decode("utf-8-sig")
    with world.db() as db:
        nicks = [r[0] for r in db.execute("SELECT nickname FROM memberships WHERE classroom_id = ?", (cid,))]
    for forbidden in ("secret1@x.kr", "secret2@x.kr", "@", "비밀단답응답", "비밀채팅내용", *nicks):
        assert forbidden not in text, forbidden

    # 받은 파일은 사본: 이후 보정·설정 변경해도 이미 받은 바이트는 그대로다
    before_bytes = res.content
    assert change(prof, cid, sid, ids["secret2@x.kr"], "present").status_code == 200
    assert prof.put(
        f"/api/classrooms/{cid}/participation/settings", json={"absence_exemption_limit": 2}, headers=ORIGIN
    ).status_code == 200
    after_res = _download(prof, cid)
    assert after_res.content != before_bytes


def test_uncomputed_cells_are_blank_and_zero_students_returns_header_only(world):
    prof, cid = make_classroom(world, name="빈강좌")
    empty = _download(prof, cid)
    assert empty.status_code == 200
    assert _rows(empty) == [EXPECTED_HEADER]

    enroll(prof, cid, "s1@x.kr", no="1", name="김일")
    table = _rows(_download(prof, cid))
    assert table == [EXPECTED_HEADER, ["1", "김일", "0", "0", "0", "0", "", "0", "0", ""]]


def test_formula_prefixes_are_guarded_and_archived_can_download(world):
    prof, cid = make_classroom(world, name="보안")
    for idx, name in enumerate(["=SUM(A1)", "+1", "-1", "@cmd", "\t탭", "\rCR"], start=1):
        entry = enroll(prof, cid, f"s{idx}@x.kr", no=f"0{idx}", name="임시")
        with world.db() as db:
            db.execute("UPDATE roster_entries SET name = ? WHERE id = ?", (name, entry))
    assert prof.post(f"/api/classrooms/{cid}/archive", headers=ORIGIN).status_code == 200
    table = _rows(_download(prof, cid))
    assert [r[1] for r in table[1:]] == ["'=SUM(A1)", "'+1", "'-1", "'@cmd", "'\t탭", "'\rCR"]


def test_permission_matrix_for_participation_csv(world):
    prof, cid = make_classroom(world, owner="kim", name="웹")
    student = entered_student(world, prof, cid, "s@x.kr", no="1", name="김일")
    _aid, token = seed_assistant(world, cid)
    assistant = assistant_client(world, cid, token)
    other_prof = world.client("lee")

    assert _download(world.client(), cid).status_code == 401
    for client in (student, assistant, other_prof):
        res = _download(client, cid)
        assert (res.status_code, res.json()["detail"]) == (403, NO_PERMISSION)
