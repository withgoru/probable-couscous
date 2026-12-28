"""011 강좌 PDF 시험의 공용 도우미. DB에 직접 넣는 행과 파일."""

from pathlib import Path

from pypdf import PdfReader, PdfWriter

NOW = "2026-03-01T09:00:00+00:00"


def pdf_bytes(tmp_path: Path, pages: int = 3, marker: str = "PAGE") -> bytes:
    """쪽마다 `<marker>-<n>` 글자가 있는 PDF."""
    from pdf_fixtures import add_pages, save

    writer = PdfWriter()
    add_pages(writer, pages, marker)
    return save(writer, tmp_path / f"{marker}-{pages}.pdf").read_bytes()


def texts(path_or_bytes) -> list[str]:
    import io

    source = io.BytesIO(path_or_bytes) if isinstance(path_or_bytes, bytes) else path_or_bytes
    return [page.extract_text() for page in PdfReader(source).pages]


def add_course_pdf(db, store, cid: int, data: bytes | None, name="강의.pdf", **extra) -> int:
    """행을 넣고 `data`가 있으면 원본 파일을 둔다."""
    values = {"classroom_id": cid, "original_name": name, "size_bytes": len(data or b""), "uploaded_at": NOW}
    pdf_id = _insert(db, "course_pdfs", values | extra)
    if data is not None:
        path = store.path(cid, pdf_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return pdf_id


def add_link(db, cid: int, sid: int, pdf_id: int, first=1, last=None, **extra) -> int:
    values = {
        "classroom_id": cid, "session_id": sid, "course_pdf_id": pdf_id, "first_page": first,
        "last_page": last, "created_at": NOW,
    }
    return _insert(db, "session_pdf_links", values | extra)


def _insert(db, table: str, values: dict) -> int:
    marks = ", ".join("?" * len(values))
    sql = f"INSERT INTO {table}({', '.join(values)}) VALUES ({marks})"
    return db.execute(sql, tuple(values.values())).lastrowid


def row(db, table: str, row_id: int) -> dict:
    return dict(db.execute(f"SELECT * FROM {table} WHERE id = ?", (row_id,)).fetchone())
