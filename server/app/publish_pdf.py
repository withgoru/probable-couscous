"""강좌·회차 PDF 파일 보관과 공개 요청의 PDF 선택 확인(006 AC12, C3, 011).

- 원본은 `DATA_DIR/pdfs/{강좌}/{번호}.pdf`, 회차 PDF는 `.../slices/{연결 번호}.pdf`다. 경로에 사용자 입력이 들어가지 않는다.
- `resolve_pdf`는 공개 요청이 고른 PDF를 확인한다. 후보 번호는 연결 번호다. 지금 살아 있는 연결이 아니면(바꾸거나 해제)
  이전 확인 상자는 쓸 수 없고, `pdf_notes_confirmed`가 참이 아니면 거절한다(AC12, C3).
"""

import contextlib
import sqlite3
from pathlib import Path

from app.pdf_links import live_link

NAME_MAX = 120
DEFAULT_NAME = "slides.pdf"
NO_PDF = "이 회차에 연결한 PDF가 없습니다."
FILE_MISSING = "PDF 파일을 찾을 수 없습니다. 다시 올려 주세요."
SAVE_FAILED = "올리지 못했습니다. 다시 올려 주세요."


def clean_filename(raw: str | None) -> str:
    """화면에 보일 파일 이름. 폴더 부분과 제어 문자를 빼고 길이를 줄인다. 저장 경로에는 쓰지 않는다."""
    name = (raw or "").replace("\\", "/").rsplit("/", 1)[-1]
    name = "".join(ch for ch in name if ch.isprintable()).strip()
    if not name:
        return DEFAULT_NAME
    if len(name) > NAME_MAX:
        suffix = ".pdf" if name.lower().endswith(".pdf") else ""
        name = name[: NAME_MAX - len(suffix)].rstrip() + suffix
    return name


class PdfStore:
    """PDF 파일 보관. 경로는 강좌 번호와 PDF 번호로만 만든다."""

    def __init__(self, root: Path) -> None:
        self.root = root

    def path(self, classroom_id: int, pdf_id: int) -> Path:
        return self.root / str(int(classroom_id)) / f"{int(pdf_id)}.pdf"

    def slice_path(self, classroom_id: int, link_id: int) -> Path:
        """회차 PDF(011). 원본 번호와 겹치지 않게 `slices` 폴더에 따로 둔다."""
        return self.root / str(int(classroom_id)) / "slices" / f"{int(link_id)}.pdf"

    def remove_slice(self, classroom_id: int, link_id: int) -> None:
        with contextlib.suppress(OSError):
            self.slice_path(classroom_id, link_id).unlink(missing_ok=True)
        self.tidy(classroom_id)

    def tidy(self, classroom_id: int) -> None:
        """빈 `slices`·강좌 폴더를 치운다."""
        folder = self.root / str(int(classroom_id))
        for empty in (folder / "slices", folder):
            with contextlib.suppress(OSError):
                empty.rmdir()

    @property
    def uploads(self) -> Path:
        return self.root / ".uploads"

    def exists(self, classroom_id: int, pdf_id: int) -> bool:
        return self.path(classroom_id, pdf_id).is_file()

    def remove(self, classroom_id: int, pdf_id: int) -> None:
        with contextlib.suppress(OSError):
            self.path(classroom_id, pdf_id).unlink(missing_ok=True)
        with contextlib.suppress(OSError):
            self.path(classroom_id, pdf_id).parent.rmdir()  # 비면 강좌 폴더도 치운다


class PdfChoiceError(Exception):
    """공개 요청이 고른 PDF를 쓸 수 없다. `kind`: `not_current`(바꾸었거나 지웠거나 이 회차의 PDF가 아님), `not_confirmed`."""

    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


def resolve_pdf(
    db: sqlite3.Connection, classroom_id: int, session_id: int, link_id: int | None, notes_confirmed: bool
) -> sqlite3.Row | None:
    """공개 요청이 고른 PDF 연결(없으면 None). 지금 살아 있는 연결이어야 하고 발표자 노트가 없다는 확인이 있어야 한다."""
    if link_id is None:
        return None
    live = live_link(db, classroom_id, session_id)
    if live is None or live["id"] != link_id:
        raise PdfChoiceError("not_current")
    if notes_confirmed is not True:
        raise PdfChoiceError("not_confirmed")
    return live
