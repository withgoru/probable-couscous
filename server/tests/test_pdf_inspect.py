"""011 T001: 올린 PDF 검사(AC3, C3). 형식·손상·암호·크기·쪽수."""

import pytest
from pdf_fixtures import simple_pdf
from pypdf import PdfReader, PdfWriter

from app.pdf_slice import PdfError, inspect_pdf

NOT_PDF = "PDF 파일만 올릴 수 있습니다. PowerPoint나 Google Slides는 PDF로 내보낸 뒤 올려 주세요."
ENCRYPTED = "암호가 걸린 PDF는 올릴 수 없습니다. 암호를 풀고 다시 올려 주세요."
DAMAGED = "PDF 파일이 손상되어 읽을 수 없습니다. 다시 내보내 올려 주세요."
TOO_MANY = "500쪽이 넘는 PDF는 올릴 수 없습니다. 나눠서 올려 주세요."


def refused(path, **kwargs) -> PdfError:
    with pytest.raises(PdfError) as caught:
        inspect_pdf(path, kwargs.pop("filename", path.name), **kwargs)
    return caught.value


def test_정상_PDF는_쪽수를_돌려준다(tmp_path):
    assert inspect_pdf(simple_pdf(tmp_path / "a.pdf", 3), "강의.PDF") == 3


@pytest.mark.parametrize(
    ("filename", "data"),
    [
        ("deck.pptx", b"PK\x03\x04 pptx"),
        ("renamed.pdf", b"PK\x03\x04 pptx"),
        ("empty.pdf", b""),
    ],
)
def test_PDF가_아니면_거절한다(tmp_path, filename, data):
    path = tmp_path / filename
    path.write_bytes(data)
    error = refused(path)
    assert (error.code, str(error)) == ("not_pdf", NOT_PDF)


def test_내용이_PDF여도_확장자가_다르면_거절한다(tmp_path):
    path = simple_pdf(tmp_path / "a.pdf")
    assert refused(path, filename="a.pptx").code == "not_pdf"


@pytest.mark.parametrize("data", [b"%PDF-1.7\n", b"%PDF-1.7\n" + b"\x00garbage" * 50])
def test_손상된_파일은_거절한다(tmp_path, data):
    path = tmp_path / "broken.pdf"
    path.write_bytes(data)
    error = refused(path)
    assert (error.code, str(error)) == ("damaged", DAMAGED)


@pytest.mark.parametrize("password", ["secret", ""])
def test_암호가_걸리면_빈_암호여도_거절한다(tmp_path, password):
    writer = PdfWriter(clone_from=PdfReader(simple_pdf(tmp_path / "plain.pdf")))
    writer.encrypt(user_password=password, owner_password="owner", algorithm="RC4-128")
    path = tmp_path / "locked.pdf"
    writer.write(path)
    error = refused(path)
    assert (error.code, str(error)) == ("encrypted", ENCRYPTED)


def test_500쪽은_받고_501쪽은_거절한다(tmp_path):
    writer = PdfWriter()
    for _ in range(500):
        writer.add_blank_page(width=64, height=36)
    path = tmp_path / "long.pdf"
    writer.write(path)
    assert inspect_pdf(path, path.name) == 500
    writer.add_blank_page(width=64, height=36)
    writer.write(path)
    error = refused(path)
    assert (error.code, str(error)) == ("too_many_pages", TOO_MANY)


def test_크기_상한을_넘으면_읽지_않고_거절한다(tmp_path):
    path = simple_pdf(tmp_path / "a.pdf")
    error = refused(path, max_bytes=path.stat().st_size - 1)
    assert error.code == "too_big"
    assert str(error).startswith("PDF 파일만 올릴 수 있습니다(최대 ")
    assert inspect_pdf(path, path.name, max_bytes=path.stat().st_size) == 3


def test_기본_상한은_100MB_500쪽이다():
    from app import pdf_slice

    assert pdf_slice.MAX_BYTES == 100 * 1024 * 1024
    assert pdf_slice.MAX_PAGES == 500


def test_메모리_부족은_손상으로_바꾸지_않는다(tmp_path, monkeypatch):
    from app import pdf_slice

    def exhausted(*args, **kwargs):
        raise MemoryError

    monkeypatch.setattr(pdf_slice, "PdfReader", exhausted)
    with pytest.raises(MemoryError):
        inspect_pdf(simple_pdf(tmp_path / "a.pdf"), "a.pdf")


@pytest.mark.parametrize("password", [None, "secret"])
def test_검사_뒤에는_파일을_닫는다(tmp_path, monkeypatch, password):
    from pathlib import Path

    path = simple_pdf(tmp_path / "a.pdf")
    if password:
        writer = PdfWriter(clone_from=PdfReader(path))
        writer.encrypt(user_password=password, algorithm="RC4-128")
        writer.write(path)
    opened = []
    real = Path.open

    def track(self, *args, **kwargs):
        handle = real(self, *args, **kwargs)
        opened.append(handle)
        return handle

    monkeypatch.setattr(Path, "open", track)
    if password:
        refused(path)
    else:
        inspect_pdf(path, path.name)
    assert opened and all(handle.closed for handle in opened)
