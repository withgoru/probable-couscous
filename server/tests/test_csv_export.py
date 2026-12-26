"""008 T020: 공용 `csv_export.py` 단독 단위 시험."""

from urllib.parse import quote

import pytest
from attendance_world import make_classroom
from fastapi import HTTPException

from app import csv_export


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("=SUM(A1)", "'=SUM(A1)"),
        ("+1+2", "'+1+2"),
        ("-10", "'-10"),
        ("@cmd", "'@cmd"),
        ("\tvalue", "'\tvalue"),
        ("\rvalue", "'\rvalue"),
        ("일반 텍스트", "일반 텍스트"),
        ('김 =철수, "별명"', '김 =철수, "별명"'),
        ("", ""),
    ],
)
def test_cell_guards_only_formula_prefixes(raw, expected):
    assert csv_export.cell(raw) == expected


@pytest.mark.parametrize(
    ("ch", "expected"),
    [
        ("\\", "_"),
        ("/", "_"),
        (":", "_"),
        ("*", "_"),
        ("?", "_"),
        ('"', "_"),
        ("<", "_"),
        (">", "_"),
        ("|", "_"),
        ("\r", "_"),
        ("\n", "_"),
        ("\t", "_"),
        ("\x00", "_"),
        ("\u202e", "_"),
        ("가", "가"),
        ("A", "A"),
        (" ", " "),
    ],
)
def test_safe_char_replaces_forbidden_and_control_chars(ch, expected):
    assert csv_export.safe_char(ch) == expected


def test_classroom_file_name_formats_truncates_and_checks_existence(world):
    _prof, cid = make_classroom(world, name="웹 프로그래밍", section="B반")
    with world.db() as db:
        assert csv_export.classroom_file_name(db, cid, "출석부.csv") == "웹 프로그래밍 B반 출석부.csv"
        assert csv_export.classroom_file_name(db, cid, "참여 점수.csv") == "웹 프로그래밍 B반 참여 점수.csv"
        db.execute("UPDATE classrooms SET section_name = NULL WHERE id = ?", (cid,))
        assert csv_export.classroom_file_name(db, cid, "출석부.csv") == "웹 프로그래밍 출석부.csv"
        db.execute("UPDATE classrooms SET name = ?, section_name = ? WHERE id = ?", ("a\tb\nc\u202ed/e", None, cid))
        assert csv_export.classroom_file_name(db, cid, "출석부.csv") == "a_b_c_d_e 출석부.csv"
        db.execute("UPDATE classrooms SET name = ?, section_name = ? WHERE id = ?", ("가" * 80, "나" * 20, cid))
        assert csv_export.classroom_file_name(db, cid, "출석부.csv") == "가" * 60 + " 출석부.csv"
        with pytest.raises(HTTPException) as exc:
            csv_export.classroom_file_name(db, 999_999, "출석부.csv")
        assert (exc.value.status_code, exc.value.detail) == (404, "찾을 수 없습니다.")


def test_csv_response_uses_bom_crlf_headers_and_formula_guard():
    res = csv_export.csv_response(
        ["학번", "=머리"],
        [["20240001", '+값, "따옴"']],
        file_name="웹 프로그래밍 참여 점수.csv",
        fallback_name="participation.csv",
    )
    assert res.status_code == 200
    assert res.media_type == "text/csv; charset=utf-8"
    assert res.headers["content-type"] == "text/csv; charset=utf-8"
    assert res.headers["cache-control"] == "no-store"
    assert res.headers["content-disposition"] == (
        f'attachment; filename="participation.csv"; filename*=UTF-8\'\'{quote("웹 프로그래밍 참여 점수.csv", safe="")}'
    )
    expected = b"\xef\xbb\xbf" + '학번,\'=머리\r\n20240001,"\'+값, ""따옴"""\r\n'.encode()
    assert res.body == expected
