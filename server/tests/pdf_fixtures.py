"""011 PDF 시험용 인공 문서. `pypdf`로 만들고 필요한 구조를 직접 붙인다."""

import io
import re
import zlib
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
    NumberObject,
)


def name(value: str) -> NameObject:
    return NameObject(value)


def d(**entries) -> DictionaryObject:
    return DictionaryObject({name("/" + key): value for key, value in entries.items()})


def nums(*values: int) -> ArrayObject:
    return ArrayObject([NumberObject(v) for v in values])


def stream(writer: PdfWriter, data: bytes, **entries):
    """간접 객체로 넣은 압축 스트림의 참조."""
    raw = DecodedStreamObject()
    raw.set_data(data)
    packed = raw.flate_encode()
    for key, value in entries.items():
        packed[name("/" + key)] = value
    return writer._add_object(packed)


def add_pages(writer: PdfWriter, count: int, marker: str = "PAGE") -> list:
    """쪽마다 `(<marker>-<n>) Tj`가 있는 빈 쪽을 만든다."""
    pages = []
    for number in range(1, count + 1):
        page = writer.add_blank_page(width=640, height=360)
        font = d(Type=name("/Font"), Subtype=name("/Type1"), BaseFont=name("/Helvetica"))
        page[name("/Resources")] = d(Font=d(F1=writer._add_object(font)))
        page[name("/Contents")] = stream(writer, f"BT /F1 24 Tf ({marker}-{number}) Tj ET".encode())
        pages.append(page)
    return pages


def save(writer: PdfWriter, path: Path) -> Path:
    with path.open("wb") as out:
        writer.write(out)
    return path


def simple_pdf(path: Path, count: int = 3) -> Path:
    writer = PdfWriter()
    add_pages(writer, count)
    return save(writer, path)


def all_bytes(path: Path) -> bytes:
    """파일 원본 바이트 + 모든 스트림을 푼 바이트 + 모든 객체의 문자열 표현. 누출 검사에 쓴다."""
    raw = path.read_bytes()
    chunks = [raw]
    for found in re.finditer(rb"stream\r?\n(.*?)\r?\nendstream", raw, re.DOTALL):
        try:
            chunks.append(zlib.decompressobj().decompress(found.group(1)))
        except zlib.error:
            chunks.append(found.group(1))
    reader = PdfReader(io.BytesIO(raw))
    size = int(reader.trailer["/Size"])
    for number in range(1, size):
        obj = reader.get_object(number)
        chunks.append(repr(obj).encode("utf-8", "replace"))
        if hasattr(obj, "get_data"):
            chunks.append(obj.get_data())
    return b"\n".join(chunks)


def page_text(path: Path) -> list[str]:
    return [page.extract_text() for page in PdfReader(path).pages]


