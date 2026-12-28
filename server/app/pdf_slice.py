"""011 PDF 수업 슬라이드: 올린 PDF 검사(AC3).

- DB와 HTTP를 모른다. 파일 경로를 받아 결과를 돌려주거나 `PdfError`(한국어 안내 + 코드)를 낸다.
- 악성 PDF는 CPU와 메모리를 많이 쓸 수 있다. 서버에서는 직접 부르지 않고 `app.pdf_worker`를 거친다(C12).
- 읽을 수 없거나 확신할 수 없으면 거절한다(fail closed, C3).
"""

import io
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject,
    ContentStream,
    DecodedStreamObject,
    DictionaryObject,
    IndirectObject,
    NameObject,
    NullObject,
    StreamObject,
)

MAX_BYTES = 100 * 1024 * 1024
MAX_PAGES = 500
MB = 1024 * 1024
MAGIC = b"%PDF-"

NOT_PDF = (
    "PDF 파일만 올릴 수 있습니다. PowerPoint나 Google Slides는 PDF로 내보낸 뒤 올려 주세요."
)
ENCRYPTED = "암호가 걸린 PDF는 올릴 수 없습니다. 암호를 풀고 다시 올려 주세요."
DAMAGED = "PDF 파일이 손상되어 읽을 수 없습니다. 다시 내보내 올려 주세요."


class PdfError(Exception):
    """검사·잘라 내기 실패. `str()`은 화면에 그대로 보일 문구, `code`는 호출자가 나누는 값이다."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def too_big(limit: int) -> PdfError:
    size = f"{limit // MB}MB" if limit % MB == 0 else f"{limit}바이트"
    return PdfError("too_big", f"PDF 파일만 올릴 수 있습니다(최대 {size}).")


def too_many_pages(limit: int) -> PdfError:
    message = f"{limit}쪽이 넘는 PDF는 올릴 수 없습니다. 나눠서 올려 주세요."
    return PdfError("too_many_pages", message)


@contextmanager
def open_reader(path: Path) -> Iterator[PdfReader]:
    """PDF를 연다. 암호가 걸렸거나 열 수 없으면 `PdfError`. 블록을 나가면 파일을 닫는다."""
    with path.open("rb") as source:
        if source.read(len(MAGIC)) != MAGIC:
            raise PdfError("not_pdf", NOT_PDF)
        source.seek(0)
        try:
            reader = PdfReader(source)
            # 빈 암호로 열리는 문서(권한 제한만 있는 것)도 거절한다
            encrypted = reader.is_encrypted
        except MemoryError:
            raise
        except Exception as err:
            raise PdfError("damaged", DAMAGED) from err
        if encrypted:
            raise PdfError("encrypted", ENCRYPTED)
        yield reader


def count_pages(reader: PdfReader) -> int:
    try:
        count = len(reader.pages)
    except MemoryError:
        raise
    except Exception as err:
        raise PdfError("damaged", DAMAGED) from err
    if count < 1:
        raise PdfError("damaged", DAMAGED)
    return count


def inspect_pdf(
    path: Path, filename: str, *, max_bytes: int = MAX_BYTES, max_pages: int = MAX_PAGES
) -> int:
    """올린 파일을 검사하고 쪽수를 돌려준다."""
    if not filename.lower().endswith(".pdf"):
        raise PdfError("not_pdf", NOT_PDF)
    if path.stat().st_size > max_bytes:
        raise too_big(max_bytes)
    with open_reader(path) as reader:
        count = count_pages(reader)
        try:  # 잘라 낼 수 없는 것은 올릴 때 알린다
            hidden = _has_hidden_layers(reader)
        except MemoryError:
            raise
        except Exception as err:
            raise PdfError("damaged", DAMAGED) from err
        if hidden:
            raise PdfError("unsupported", HIDDEN_LAYERS)
    if count > max_pages:
        raise too_many_pages(max_pages)
    return count


# --- 회차 PDF 잘라 내기(AC17, AC21) ---------------------------------------------------------
#
# `add_page`만 하면 링크를 타고 다른 쪽이, 공유 리소스로 다른 쪽의 그림이 따라온다. 그래서 원본 객체를
# 그대로 넘기지 않고, 허용한 것만 새 문서에 옮겨 적는다(plan "회차 PDF 만들기").

BAD_RANGE = "쪽 범위가 문서 길이를 벗어났습니다. 범위를 다시 지정해 주세요."
HIDDEN_LAYERS = (
    "숨긴 레이어가 포함된 PDF는 잘라 낼 수 없습니다. "
    "레이어를 합치거나 제거한 뒤 다시 내보내 올려 주세요."
)
UNSUPPORTED = "이 PDF에서는 쪽을 안전하게 잘라 낼 수 없습니다. 다시 내보내 올려 주세요."

INHERITED = ("/Resources", "/MediaBox", "/CropBox", "/Rotate")
PAGE_KEYS = ("/MediaBox", "/CropBox", "/Rotate", "/Group")
# 남기는 객체 안에서도 지우는 키. 부가 정보이거나 문서 밖·다른 객체를 끌고 온다
DROPPED = frozenset(
    {"/Metadata", "/PieceInfo", "/StructParents", "/StructParent", "/LastModified"}
    | {"/AF", "/OPI", "/Ref", "/Alternates"}
)
# 키가 사전 항목 이름(글리프, 별색 이름)인 사전. 위의 키를 지우면 안 된다
NAME_MAPS = frozenset({"/CharProcs", "/Colorants"})
# 리소스에서 이런 객체에 닿으면 무엇이 따라올지 알 수 없으므로 만들지 않는다
FORBIDDEN_TYPES = frozenset(
    {"/Page", "/Pages", "/Catalog", "/Annot", "/Outlines", "/StructTreeRoot", "/StructElem"}
    | {"/Filespec", "/EmbeddedFile", "/Action"}
)
# `/Type`을 빠뜨려도 이 키가 있으면 쪽 트리, 동작, 주석, 첨부, 문서 구조다. `NAME_MAPS`의 키는 따지지 않는다
FORBIDDEN_KEYS = frozenset(
    {"/JS", "/JavaScript", "/EF", "/Annots", "/AA", "/OpenAction", "/EmbeddedFiles"}
    | {"/Outlines", "/StructTreeRoot", "/Kids", "/Parent"}
)
# 연산자 -> 그 이름 피연산자를 찾는 리소스 종류
OPERATORS = {
    b"Tf": "/Font",
    b"Do": "/XObject",
    b"gs": "/ExtGState",
    b"cs": "/ColorSpace",
    b"CS": "/ColorSpace",
    b"scn": "/Pattern",
    b"SCN": "/Pattern",
    b"sh": "/Shading",
    b"BDC": "/Properties",
    b"DP": "/Properties",
}
DEFAULT_SPACES = ("/DefaultGray", "/DefaultRGB", "/DefaultCMYK")

Used = dict[str, set[str]]


def _resolve(value):
    return None if value is None else value.get_object()


def _dict(value) -> DictionaryObject:
    value = _resolve(value)
    return value if isinstance(value, DictionaryObject) else DictionaryObject()


def _has_own_resources(obj) -> bool:
    return "/Resources" in obj


class _Usage:
    """내용 스트림이 이름으로 부르는 리소스. 자기 `/Resources`가 없는 자식이 쓰는 이름도 여기에 모은다."""

    def __init__(self, reader: PdfReader, resources: DictionaryObject) -> None:
        self.reader = reader
        self.resources = resources
        self.used: Used = {}
        self.seen: set[int] = set()

    def scan(self, content) -> None:
        for operands, operator in ContentStream(content, self.reader).operations:
            if operator == b"INLINE IMAGE":
                self._inline_image(operands["settings"])
                continue
            category = OPERATORS.get(operator)
            if category is None or not operands:
                continue
            operand = operands[0] if operator == b"Tf" else operands[-1]
            if isinstance(operand, NameObject):
                self._use(category, str(operand))

    def _inline_image(self, settings) -> None:
        for key in ("/CS", "/ColorSpace"):
            space = settings.get(key)
            names = space if isinstance(space, ArrayObject) else [space]
            for item in names:
                if isinstance(item, NameObject):
                    self._use("/ColorSpace", str(item))

    def _use(self, category: str, key: str) -> None:
        self.used.setdefault(category, set()).add(key)
        entry = _resolve(_dict(self.resources.get(category)).get(key))
        if entry is None or id(entry) in self.seen:
            return
        self.seen.add(id(entry))
        if category == "/ExtGState" and isinstance(entry, DictionaryObject):
            group = _resolve(_dict(entry.get("/SMask")).get("/G"))
            if group is not None:
                self._inherit(group)
        elif category == "/Font":
            if entry.get("/Subtype") == "/Type3" and not _has_own_resources(entry):
                for proc in _dict(entry.get("/CharProcs")).values():
                    self.scan(proc.get_object())
        elif isinstance(entry, StreamObject):
            self._inherit(entry)

    def _inherit(self, child) -> None:
        is_content = child.get("/Subtype") == "/Form" or child.get("/PatternType") == 1
        if is_content and not _has_own_resources(child):
            self.scan(child)


class _Copier:
    """원본 객체를 새 문서로 옮겨 적는다. 옮긴 객체 안의 리소스도 그 내용이 부르는 것만 남긴다."""

    def __init__(self, reader: PdfReader, writer: PdfWriter) -> None:
        self.reader = reader
        self.writer = writer
        self.done: dict[tuple[int, int], IndirectObject] = {}

    def copy(self, value):
        if isinstance(value, IndirectObject):
            key = (value.idnum, value.generation)
            if key not in self.done:
                target = value.get_object()
                if target is None:
                    return NullObject()
                # 자기를 다시 가리키는 구조를 위해 자리를 먼저 잡는다
                slot = self.writer._add_object(NullObject())
                self.done[key] = slot
                self.writer._replace_object(slot, self._direct(target))
            return self.done[key]
        return self._direct(value)

    def _direct(self, value):
        if isinstance(value, ArrayObject):
            return ArrayObject([self.copy(item) for item in value])
        if not isinstance(value, DictionaryObject):
            return value
        kind = value.get("/Type")
        is_forbidden_type = isinstance(kind, NameObject) and kind in FORBIDDEN_TYPES
        if is_forbidden_type or not FORBIDDEN_KEYS.isdisjoint(value):
            raise PdfError("unsupported", UNSUPPORTED)
        if isinstance(value, StreamObject):
            out = type(value)()
            out._data = value._data
        else:
            out = DictionaryObject()
        owns = self._owned_resources(value)
        for key in value:
            if key in DROPPED or key == "/Length":
                continue
            if key == "/Resources" and owns is not None:
                out[NameObject(key)] = owns
            elif key in NAME_MAPS:
                out[NameObject(key)] = self._name_map(value.raw_get(key))
            else:
                out[NameObject(key)] = self.copy(value.raw_get(key))
        return out

    def _name_map(self, value) -> DictionaryObject:
        table = _dict(value)
        return DictionaryObject({NameObject(k): self.copy(table.raw_get(k)) for k in table})

    def _owned_resources(self, value: DictionaryObject) -> DictionaryObject | None:
        """Form, 무늬, Type3 글꼴이 가진 `/Resources`를 그 내용이 부르는 것만으로 다시 만든다."""
        if not _has_own_resources(value):
            return None
        resources = _dict(value["/Resources"])
        usage = _Usage(self.reader, resources)
        if value.get("/Subtype") == "/Type3":
            for proc in _dict(value.get("/CharProcs")).values():
                usage.scan(proc.get_object())
        elif isinstance(value, StreamObject):
            usage.scan(value)
        else:
            raise PdfError("unsupported", UNSUPPORTED)
        return self.resources(resources, usage.used)

    def resources(self, source: DictionaryObject, used: Used) -> DictionaryObject:
        out = DictionaryObject()
        if "/ProcSet" in source:
            out[NameObject("/ProcSet")] = self.copy(source["/ProcSet"])
        for category in sorted(set(OPERATORS.values())):
            table = _dict(source.get(category))
            names = set(used.get(category, ()))
            if category == "/ColorSpace":
                names.update(DEFAULT_SPACES)
            kept = DictionaryObject(
                {NameObject(k): self.copy(table.raw_get(k)) for k in table if k in names}
            )
            if kept:
                out[NameObject(category)] = kept
        return out


def _inherited(page: DictionaryObject, key: str):
    """쪽에 없으면 `/Parent`를 따라 올라가 찾는다."""
    node, seen = page, set()
    while node is not None and id(node) not in seen:
        seen.add(id(node))
        if key in node:
            return node.raw_get(key)
        node = _resolve(node.get("/Parent"))
    return None


def _copy_page(reader: PdfReader, writer: PdfWriter, copier: _Copier, index: int) -> None:
    source = reader.pages[index]
    values = {key: _inherited(source, key) for key in INHERITED}
    if "/Group" in source:
        values["/Group"] = source.raw_get("/Group")
    if values["/MediaBox"] is None:
        raise PdfError("unsupported", UNSUPPORTED)
    page = writer.add_blank_page(width=1, height=1)
    for key in PAGE_KEYS:
        if values.get(key) is not None:
            page[NameObject(key)] = copier.copy(values[key])

    resources = _dict(values["/Resources"])
    content = source.get_contents()
    usage = _Usage(reader, resources)
    if content is not None:
        data = content.get_data()
        stream = DecodedStreamObject()
        stream.set_data(data)
        page[NameObject("/Contents")] = writer._add_object(stream.flate_encode())
        usage.scan(stream)
    page[NameObject("/Resources")] = copier.resources(resources, usage.used)


def _has_hidden_layers(reader: PdfReader) -> bool:
    """기본 상태에서 꺼진 레이어가 있는가. 레이어 설정은 옮기지 않으므로 숨긴 내용이 보이게 된다."""
    config = _dict(_dict(reader.trailer["/Root"].get("/OCProperties")).get("/D"))
    return bool(_resolve(config.get("/OFF"))) or _resolve(config.get("/BaseState")) == "/OFF"


def slice_pdf(source: Path, dest: Path, first: int, last: int) -> int:
    """`source`의 `first`~`last`쪽(1부터, 양끝 포함)만 담은 새 PDF를 `dest`에 쓴다. 쪽수를 돌려준다.

    만들 수 없으면 `PdfError`이고 `dest`는 생기지 않는다(fail closed). 링크와 주석은 옮기지 않는다.
    """
    if type(first) is not int or type(last) is not int:  # `True`는 1이 아니다
        raise PdfError("range", BAD_RANGE)
    with open_reader(source) as reader:
        total = count_pages(reader)
        if not 1 <= first <= last <= total:
            raise PdfError("range", BAD_RANGE)
        try:
            if _has_hidden_layers(reader):
                raise PdfError("unsupported", HIDDEN_LAYERS)
            writer = PdfWriter()
            copier = _Copier(reader, writer)
            for index in range(first - 1, last):
                _copy_page(reader, writer, copier, index)
            writer.metadata = None  # 기본 /Info(Producer)도 넣지 않는다
            buffer = io.BytesIO()
            writer.write(buffer)
        except (PdfError, MemoryError):
            raise
        except Exception as err:  # RecursionError, pypdf의 해석 실패 등
            raise PdfError("unsupported", UNSUPPORTED) from err
    try:
        dest.write_bytes(buffer.getvalue())
    except OSError:
        dest.unlink(missing_ok=True)
        raise
    return last - first + 1
