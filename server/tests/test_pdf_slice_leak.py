"""011 T002: 회차 PDF에는 범위 밖 내용이 없다(AC17, AC21, C3).

결과 파일의 원본 바이트, 푼 스트림, 객체 표현을 모두 훑어 표식을 찾는다.
"""

import pytest
from pdf_fixtures import add_pages, all_bytes, d, name, nums, page_text, save, stream
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, NumberObject, TextStringObject

from app.pdf_slice import PdfError, slice_pdf

pytestmark = pytest.mark.constitution


def form(writer, content: bytes, resources=None):
    extra = {"Type": name("/XObject"), "Subtype": name("/Form"), "BBox": nums(0, 0, 10, 10)}
    if resources is not None:
        extra["Resources"] = resources
    return stream(writer, content, **extra)


def private(writer, marker: str) -> dict:
    """유지되는 객체에 붙는 부가 정보."""
    return {
        "Metadata": stream(writer, f"<x>{marker}-XMP</x>".encode()),
        "PieceInfo": d(App=d(Private=TextStringObject(f"{marker}-PIECE"))),
        "StructParents": NumberObject(7),
        "StructParent": NumberObject(8),
    }


def leaky_pdf(path):
    writer = PdfWriter()
    pages = add_pages(writer, 3, "SECRET-PAGE")
    one, three = pages[0], pages[2]

    # 쪽들이 함께 쓰는 리소스. 3쪽 전용 항목이 1쪽 목록에도 들어 있다
    inner = form(writer, b"% SECRET-NESTED\n")
    keep = form(writer, b"q Q % KEPT-FORM\n", d(XObject=d(Unused=inner)))
    for key, value in private(writer, "SECRET-KEPT").items():
        keep.get_object()[name("/" + key)] = value
    masked = form(writer, b"% KEPT-MASK\n", d(XObject=d(Unused=form(writer, b"% SECRET-SMASK\n"))))
    state = d(SMask=d(S=name("/Alpha"), G=masked))
    other = form(writer, b"% SECRET-SHARED\n")
    hidden_font = d(
        Type=name("/Font"), Subtype=name("/Type1"), BaseFont=name("/SECRET-FONTNAME")
    )
    font = one["/Resources"]["/Font"].raw_get("/F1")
    shared = writer._add_object(
        d(
            Font=d(F1=font, F9=writer._add_object(hidden_font)),
            XObject=d(Keep=keep, Other=other),
            ExtGState=d(GS1=writer._add_object(state)),
            Properties=d(P9=d(Note=TextStringObject("SECRET-PROPERTY"))),
        )
    )
    for page in pages:
        page[name("/Resources")] = shared
    one[name("/Contents")] = stream(
        writer, b"q /GS1 gs /Keep Do Q BT /F1 24 Tf (VISIBLE-ONE) Tj ET"
    )

    link = d(
        Type=name("/Annot"),
        Subtype=name("/Link"),
        Rect=nums(0, 0, 9, 9),
        Dest=ArrayObject([three.indirect_reference, name("/Fit")]),
    )
    note = d(
        Type=name("/Annot"),
        Subtype=name("/Text"),
        Rect=nums(0, 0, 9, 9),
        Contents=TextStringObject("SECRET-ANNOT"),
    )
    one[name("/Annots")] = ArrayObject([writer._add_object(link), writer._add_object(note)])
    one[name("/AA")] = d(O=d(S=name("/JavaScript"), JS=TextStringObject("SECRET-ACTION")))
    for key, value in private(writer, "SECRET-ONPAGE").items():
        one[name("/" + key)] = value

    writer.add_metadata({"/Title": "SECRET-TITLE", "/Author": "SECRET-AUTHOR"})
    writer.add_outline_item(title="SECRET-BOOKMARK", page_number=2)
    writer.add_attachment("SECRET-NAME.txt", b"SECRET-ATTACHMENT")
    writer.add_open_action(d(S=name("/JavaScript"), JS=TextStringObject("SECRET-JS")))
    writer._root_object[name("/Metadata")] = stream(writer, b"<x>SECRET-DOC-XMP</x>")
    return save(writer, path)


def test_범위_밖과_문서_부가_정보가_결과에_없다(tmp_path):
    source = leaky_pdf(tmp_path / "source.pdf")
    before = all_bytes(source)
    for marker in (b"SECRET-PAGE-3", b"SECRET-ANNOT", b"SECRET-SHARED", b"SECRET-ATTACHMENT"):
        assert marker in before  # 시험 자료에 표식이 실제로 있다

    out = tmp_path / "slice.pdf"
    assert slice_pdf(source, out, 1, 1) == 1
    data = all_bytes(out)
    assert b"SECRET" not in data
    assert b"VISIBLE-ONE" in data and b"KEPT-FORM" in data and b"KEPT-MASK" in data
    for key in (b"/Annots", b"/Metadata", b"/PieceInfo", b"/StructParent", b"/Info", b"/AA"):
        assert key not in data, key
    assert b"Producer" not in data
    assert page_text(out) == ["VISIBLE-ONE"]


def test_범위의_쪽만_순서대로_담는다(tmp_path):
    writer = PdfWriter()
    add_pages(writer, 5)
    source = save(writer, tmp_path / "source.pdf")
    out = tmp_path / "slice.pdf"
    assert slice_pdf(source, out, 2, 4) == 3
    assert page_text(out) == ["PAGE-2", "PAGE-3", "PAGE-4"]
    assert b"PAGE-1" not in all_bytes(out) and b"PAGE-5" not in all_bytes(out)


def test_Pages에서_상속한_속성을_결과_쪽에_적용한다(tmp_path):
    writer = PdfWriter()
    add_pages(writer, 2)
    root = writer._root_object["/Pages"]
    resources = writer.pages[0].raw_get("/Resources")
    for page in writer.pages:
        for key in ("/Resources", "/MediaBox", "/CropBox", "/Rotate"):
            page.pop(name(key), None)
    root[name("/Resources")] = resources
    root[name("/MediaBox")] = nums(0, 0, 800, 600)
    root[name("/CropBox")] = nums(10, 20, 700, 500)
    root[name("/Rotate")] = NumberObject(90)
    source = save(writer, tmp_path / "inherited.pdf")

    out = tmp_path / "slice.pdf"
    slice_pdf(source, out, 2, 2)
    (page,) = PdfReader(out).pages
    assert list(page["/MediaBox"]) == [0, 0, 800, 600]
    assert list(page["/CropBox"]) == [10, 20, 700, 500]
    assert page["/Rotate"] == 90
    assert page_text(out) == ["PAGE-2"]


def test_자기_리소스가_없는_Form과_Type3_패턴이_쓰는_이름은_남는다(tmp_path):
    """내보내기 도구가 만드는 모양: 옛 Form, Type3 글꼴, 무늬, 인라인 그림의 색 공간."""
    writer = PdfWriter()
    (page,) = add_pages(writer, 1)
    legacy = form(writer, b"/Im1 Do")  # /Resources 없음: 쪽의 것을 쓴다
    image = stream(
        writer,
        b"\x00",
        Type=name("/XObject"),
        Subtype=name("/Image"),
        Width=NumberObject(1),
        Height=NumberObject(1),
        ColorSpace=name("/DeviceGray"),
        BitsPerComponent=NumberObject(8),
    )
    pattern = stream(
        writer,
        b"/Im2 Do",
        PatternType=NumberObject(1),
        Resources=d(XObject=d(Im2=image, Im9=form(writer, b"% SECRET-PATTERN\n"))),
    )
    glyph = stream(writer, b"/Im3 Do")
    type3 = d(
        Type=name("/Font"),
        Subtype=name("/Type3"),
        CharProcs=d(a=glyph, Ref=glyph, AA=glyph),  # 지우거나 막는 키와 같은 글리프 이름
        Resources=d(XObject=d(Im3=image, Im9=form(writer, b"% SECRET-TYPE3\n"))),
    )
    fonts = page["/Resources"]["/Font"]
    fonts[name("/T3")] = writer._add_object(type3)
    page["/Resources"][name("/XObject")] = d(
        Fm1=legacy, Im1=image, Im9=form(writer, b"% SECRET-UNUSED\n")
    )
    page["/Resources"][name("/Pattern")] = d(P1=pattern)
    page["/Resources"][name("/ColorSpace")] = d(
        CS1=ArrayObject([name("/CalGray"), d(WhitePoint=nums(1, 1, 1))]),
        CS9=ArrayObject([name("/CalGray"), d(WhitePoint=nums(1, 1, 1))]),
    )
    page[name("/Contents")] = stream(
        writer,
        b"/Fm1 Do /Pattern cs /P1 scn BT /T3 12 Tf (a) Tj ET "
        b"BI /W 1 /H 1 /CS /CS1 /BPC 8 ID \x00 EI",
    )
    source = save(writer, tmp_path / "exporter.pdf")

    out = tmp_path / "slice.pdf"
    slice_pdf(source, out, 1, 1)
    (result,) = PdfReader(out).pages
    resources = result["/Resources"]
    assert sorted(resources["/XObject"]) == ["/Fm1", "/Im1"]
    assert sorted(resources["/Pattern"]) == ["/P1"]
    assert sorted(resources["/ColorSpace"]) == ["/CS1"]
    assert sorted(resources["/Font"]) == ["/T3"]
    assert sorted(resources["/Pattern"]["/P1"]["/Resources"]["/XObject"]) == ["/Im2"]
    assert sorted(resources["/Font"]["/T3"]["/Resources"]["/XObject"]) == ["/Im3"]
    assert sorted(resources["/Font"]["/T3"]["/CharProcs"]) == ["/AA", "/Ref", "/a"]
    assert b"SECRET" not in all_bytes(out)


def test_리소스_없는_투명_그룹과_Type3이_쓰는_이름은_쪽에_남는다(tmp_path):
    writer = PdfWriter()
    (page,) = add_pages(writer, 1)
    group = form(writer, b"/FmMask Do")  # ExtGState의 SMask 그룹, /Resources 없음
    glyph = stream(writer, b"/FmGlyph Do")  # Type3 글리프, 글꼴에 /Resources 없음
    page["/Resources"]["/Font"][name("/T3")] = writer._add_object(
        d(Type=name("/Font"), Subtype=name("/Type3"), CharProcs=d(a=glyph))
    )
    page["/Resources"][name("/ExtGState")] = d(GS1=d(SMask=d(S=name("/Alpha"), G=group)))
    page["/Resources"][name("/XObject")] = d(
        FmMask=form(writer, b"% KEPT-BY-MASK\n"),
        FmGlyph=form(writer, b"% KEPT-BY-GLYPH\n"),
        FmNone=form(writer, b"% SECRET-UNUSED\n"),
    )
    page[name("/Contents")] = stream(writer, b"/GS1 gs BT /T3 12 Tf (a) Tj ET")
    source = save(writer, tmp_path / "source.pdf")

    out = tmp_path / "slice.pdf"
    slice_pdf(source, out, 1, 1)
    (result,) = PdfReader(out).pages
    assert sorted(result["/Resources"]["/XObject"]) == ["/FmGlyph", "/FmMask"]
    assert b"SECRET" not in all_bytes(out)


def test_유지_객체가_쪽을_가리키면_결과_없이_실패한다(tmp_path):
    writer = PdfWriter()
    pages = add_pages(writer, 3, "SECRET-PAGE")
    state = d(Back=pages[2].indirect_reference)
    pages[0]["/Resources"][name("/ExtGState")] = d(GS1=writer._add_object(state))
    pages[0][name("/Contents")] = stream(writer, b"/GS1 gs")
    source = save(writer, tmp_path / "source.pdf")
    refuses(source, tmp_path / "slice.pdf")


def test_Type이_없는_쪽_객체도_따라가지_않는다(tmp_path):
    writer = PdfWriter()
    pages = add_pages(writer, 3, "SECRET-PAGE")
    del pages[2][name("/Type")]
    state = d(Back=pages[2].indirect_reference)
    pages[0]["/Resources"][name("/ExtGState")] = d(GS1=writer._add_object(state))
    pages[0][name("/Contents")] = stream(writer, b"/GS1 gs")
    source = save(writer, tmp_path / "source.pdf")
    refuses(source, tmp_path / "slice.pdf")


@pytest.mark.parametrize("target", ["page", "file"])
def test_리소스_없는_쪽이나_첨부를_가리켜도_옮기지_않는다(tmp_path, target):
    writer = PdfWriter()
    pages = add_pages(writer, 3, "SECRET-PAGE")
    if target == "page":
        del pages[2][name("/Resources")]
        ref = pages[2].indirect_reference
    else:
        attached = stream(writer, b"SECRET-FILE", Type=name("/EmbeddedFile"))
        ref = writer._add_object(d(Type=name("/Filespec"), EF=d(F=attached)))
    pages[0]["/Resources"][name("/ExtGState")] = d(GS1=writer._add_object(d(Back=ref)))
    pages[0][name("/Contents")] = stream(writer, b"/GS1 gs")
    source = save(writer, tmp_path / "source.pdf")
    refuses(source, tmp_path / "slice.pdf")


def test_해석할_수_없는_내용이면_결과_없이_실패한다(tmp_path):
    writer = PdfWriter()
    (page,) = add_pages(writer, 1)
    page["/Contents"].get_object()[name("/Filter")] = name("/NoSuchFilter")
    source = save(writer, tmp_path / "source.pdf")
    refuses(source, tmp_path / "slice.pdf")


def refuses(source, out):
    with pytest.raises(PdfError) as caught:
        slice_pdf(source, out, 1, 1)
    assert caught.value.code == "unsupported"
    assert not out.exists()


@pytest.mark.parametrize(("first", "last"), [(0, 1), (2, 1), (1, 4), (4, 4)])
def test_문서를_벗어난_범위는_거절한다(tmp_path, first, last):
    writer = PdfWriter()
    add_pages(writer, 3)
    source = save(writer, tmp_path / "source.pdf")
    with pytest.raises(PdfError) as caught:
        slice_pdf(source, tmp_path / "slice.pdf", first, last)
    assert caught.value.code == "range"
    assert not (tmp_path / "slice.pdf").exists()


@pytest.mark.parametrize(
    "key",
    ["JS", "JavaScript", "EF", "Annots", "AA", "OpenAction", "EmbeddedFiles", "Outlines"]
    + ["StructTreeRoot", "Kids", "Parent"],
)
def test_Type이_없어도_동작_주석_첨부를_담은_사전은_거절한다(tmp_path, key):
    writer = PdfWriter()
    (page,) = add_pages(writer, 1)
    hidden = d(**{key: TextStringObject("SECRET-UNTYPED")})
    page["/Resources"][name("/ExtGState")] = d(GS1=writer._add_object(d(Extra=hidden)))
    page[name("/Contents")] = stream(writer, b"/GS1 gs")
    source = save(writer, tmp_path / "source.pdf")
    refuses(source, tmp_path / "slice.pdf")


def layered_pdf(path, **default):
    """OCG 하나가 있는 PDF. `default`는 `/OCProperties /D`의 항목(값 "layer"는 그 레이어 목록)."""
    writer = PdfWriter()
    add_pages(writer, 1)
    layer = writer._add_object(d(Type=name("/OCG"), Name=TextStringObject("answer")))
    config = d(
        **{k: ArrayObject([layer]) if v == "layer" else v for k, v in default.items()}
    )
    writer._root_object[name("/OCProperties")] = d(OCGs=ArrayObject([layer]), D=config)
    return save(writer, path)


@pytest.mark.parametrize("default", [{"OFF": "layer"}, {"BaseState": name("/OFF")}])
def test_숨긴_레이어가_있으면_거절한다(tmp_path, default):
    source = layered_pdf(tmp_path / "source.pdf", **default)
    out = tmp_path / "slice.pdf"
    with pytest.raises(PdfError) as caught:
        slice_pdf(source, out, 1, 1)
    assert caught.value.code == "unsupported"
    assert str(caught.value) == (
        "숨긴 레이어가 포함된 PDF는 잘라 낼 수 없습니다. "
        "레이어를 합치거나 제거한 뒤 다시 내보내 올려 주세요."
    )
    assert not out.exists()


@pytest.mark.parametrize(
    "default", [{}, {"OFF": ArrayObject()}, {"BaseState": name("/ON"), "ON": "layer"}]
)
def test_모두_보이는_레이어는_통과한다(tmp_path, default):
    source = layered_pdf(tmp_path / "source.pdf", **default)
    assert slice_pdf(source, tmp_path / "slice.pdf", 1, 1) == 1


@pytest.mark.parametrize(("first", "last"), [(True, 1), (1, True), (1.0, 1), ("1", 1)])
def test_정수가_아닌_범위는_거절한다(tmp_path, first, last):
    writer = PdfWriter()
    add_pages(writer, 1)
    source = save(writer, tmp_path / "source.pdf")
    with pytest.raises(PdfError) as caught:
        slice_pdf(source, tmp_path / "slice.pdf", first, last)
    assert caught.value.code == "range"
