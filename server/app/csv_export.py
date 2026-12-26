"""공용 CSV 내보내기 도우미(008 T020). 003 출석부 CSV와 008 참여 점수 CSV가 같은 방어와 응답 형식을 쓴다.

- 엑셀이 수식으로 읽는 첫 글자(`=`, `+`, `-`, `@`, `\\t`, `\\r`) 앞에 `'`를 붙인다.
- 파일 이름의 금지 문자·제어·방향 문자(U+202E 등)를 `_`로 바꾸고 강좌 제목을 60자로 자른다.
- UTF-8 BOM과 CRLF, `Cache-Control: no-store`로 응답한다.
"""

import csv
import io
import sqlite3
import unicodedata
from collections.abc import Iterable, Sequence
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import Response

from app.class_access import NOT_FOUND

# 엑셀이 수식으로 읽는 첫 글자. 앞에 '를 붙여 글자로 남긴다(수식 주입 막기, plan 'CSV')
FORMULA_START = ("=", "+", "-", "@", "\t", "\r")
# 파일 이름에 쓸 수 없는 글자(윈도우 기준). 제어·서식 문자(줄바꿈, 방향 바꾸기 U+202E 등)는 아래에서 따로 바꾼다
BAD_FILE_CHARS = frozenset('\\/:*?"<>|')
TITLE_MAX = 60  # 브라우저와 파일 시스템(255바이트)이 자르지 않게, 한글 60자 + " 출석부.csv"
BOM = b"\xef\xbb\xbf"


def cell(value: str) -> str:
    return "'" + value if value.startswith(FORMULA_START) else value


def safe_char(ch: str) -> str:
    return "_" if ch in BAD_FILE_CHARS or unicodedata.category(ch).startswith("C") else ch


def classroom_file_name(db: sqlite3.Connection, classroom_id: int, suffix: str) -> str:
    row = db.execute("SELECT name, section_name FROM classrooms WHERE id = ?", (classroom_id,)).fetchone()
    if row is None:  # 권한 판단 뒤 정리로 지워진 강좌
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    title = " ".join(part for part in (row["name"], row["section_name"]) if part)
    return f"{''.join(safe_char(ch) for ch in title[:TITLE_MAX])} {suffix}"


def csv_response(
    headers: Sequence[str],
    rows: Iterable[Sequence[str]],
    *,
    file_name: str,
    fallback_name: str,
) -> Response:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow([cell(h) for h in headers])
    for row in rows:
        writer.writerow([cell(v) for v in row])
    disposition = f"attachment; filename=\"{fallback_name}\"; filename*=UTF-8''{quote(file_name, safe='')}"
    return Response(
        content=BOM + out.getvalue().encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": disposition, "Cache-Control": "no-store"},
    )
