"""012 T007: 2중 zip 안전 검증과 발표자 노트 유출 차단 회귀 시험(AC10, AC11, C2·C3)."""

from __future__ import annotations

import io
import json
import stat
import zipfile

import pytest

from app.slidev_source_inspect import (
    BLOCKED_NOTES,
    SourceEntry,
    SourcePlan,
    ZipSafetyError,
    inspect_artifact_zip,
    inspect_deck_zip,
)

LONG_NOTE = "교수님만 보는 발표자 노트입니다 반드시 학생 화면에서 제외하세요"


def _meta(*notes: str) -> bytes:
    return json.dumps(
        {
            "format": 1,
            "slide_count": max(1, len(notes)),
            "slides": [{"no": i + 1, "note": n} for i, n in enumerate(notes or ("",))],
        }
    ).encode("utf-8")


def _make_zip_bytes(entries: dict[str, bytes], *, symlinks: tuple[str, ...] = ()) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for name, data in entries.items():
            info = zipfile.ZipInfo(name)
            zf.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED)
        for name in symlinks:
            info = zipfile.ZipInfo(name)
            info.external_attr = (stat.S_IFLNK | 0o777) << 16
            zf.writestr(info, b"/etc/passwd")
    return buf.getvalue()


def _deck_entries(**extra: bytes) -> dict[str, bytes]:
    return {
        "index.html": b'<script src="/__deck__/assets/a.js"></script>',
        "assets/a.js": b'const noteHTML = "";',
        "classroom-deck.json": _meta(LONG_NOTE),
        **extra,
    }


@pytest.mark.constitution
def test_clean_deck_passes_and_excludes_meta_from_hash():
    first = inspect_deck_zip(_make_zip_bytes(_deck_entries(**{"classroom-deck.json": _meta("첫 번째 노트")})))
    second = inspect_deck_zip(_make_zip_bytes(_deck_entries(**{"classroom-deck.json": _meta("다른 노트 내용입니다")})))
    assert first.status == "ok"
    assert second.status == "ok"
    assert first.slide_count == 1
    # classroom-deck.json은 메타로만 읽고 서빙 대상·콘텐츠 해시에서 제외한다.
    assert first.content_hash == second.content_hash
    assert first.file_count == 2


@pytest.mark.constitution
@pytest.mark.parametrize(
    "filename,payload",
    [
        ("assets/n.js", b'noteHTML: "<p>secret</p>"'),
        ("assets/n.js", b"noteHTML: `<ul><li>quiz</li></ul>`"),
        ("assets/n.mjs", b'export const x = {noteHTML: "mjs leak"}'),
        ("assets/n.cjs", b'module.exports = {noteHTML: "cjs leak"}'),
        ("index.html", b'<script src="/__deck__/a.js"></script><script>window.__d = {noteHTML: "leaked"}</script>'),
        ("data.json", b'{"noteHTML": "json leak"}'),
        ("assets/frag.js", ("앞 " + LONG_NOTE[2:25] + " 뒤").encode("utf-8")),
        ("page.html", LONG_NOTE.encode("utf-8")),
    ],
)
def test_note_leak_in_html_js_json_blocks_deck(filename, payload):
    raw = _make_zip_bytes(_deck_entries(**{filename: payload}))
    result = inspect_deck_zip(raw)
    assert result.status == "blocked_notes"
    assert result.message == BLOCKED_NOTES


@pytest.mark.constitution
def test_binary_file_is_not_blocked_by_note_text_scan():
    raw = _make_zip_bytes(_deck_entries(**{"assets/x.png": b"\x89PNG " + LONG_NOTE.encode("utf-8")}))
    result = inspect_deck_zip(raw)
    assert result.status == "ok"


@pytest.mark.constitution
def test_note_leak_in_binary_filename_is_blocked():
    raw = _make_zip_bytes(_deck_entries(**{f"assets/{LONG_NOTE[:24]}.png": b"\x89PNG"}))
    result = inspect_deck_zip(raw)
    assert result.status == "blocked_notes"
    assert result.message == BLOCKED_NOTES


@pytest.mark.constitution
def test_duplicate_zip_entry_cannot_bypass_note_scan():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("index.html", b'<script src="/__deck__/assets/a.js"></script>')
        zf.writestr("classroom-deck.json", _meta(LONG_NOTE))
        zf.writestr("assets/a.js", b'noteHTML: "leaked secret"')
        zf.writestr("assets/a.js", b'const noteHTML = "";')
    result = inspect_deck_zip(buf.getvalue())
    assert result.status == "blocked_invalid"
    assert result.reason_code == "duplicate_entry"


def test_double_zip_shares_cumulative_budget_and_deduplicates_artifact_ref():
    deck_a = _make_zip_bytes(_deck_entries(**{"assets/a.txt": b"x" * 400}))
    deck_b = _make_zip_bytes(_deck_entries(**{"assets/b.txt": b"y" * 400}))
    plan = SourcePlan(
        entries=(
            SourceEntry(source_key="01-a", title="A", artifact="deck-a.zip"),
            SourceEntry(source_key="01-a-copy", title="A copy", artifact="deck-a.zip"),
            SourceEntry(source_key="02-b", title="B", artifact="deck-b.zip"),
        ),
        used_manifest=True,
    )
    outer = _make_zip_bytes({"deck-a.zip": deck_a, "deck-b.zip": deck_b})
    # 같은 artifact를 두 번 참조해도 중복 해제하지 않고, 누적 예산 초과 시 두 번째 deck은 차단된다.
    report = inspect_artifact_zip(outer, plan=plan, max_unzipped_bytes=len(deck_a) + len(deck_b) + 700)
    assert report.results["01-a"].status == "ok"
    assert report.results["01-a-copy"].status == "ok"
    assert report.results["01-a-copy"].content_hash == report.results["01-a"].content_hash
    assert report.results["02-b"].status == "blocked_invalid"
    assert report.results["02-b"].reason_code == "too_large"


@pytest.mark.constitution
def test_unreadable_note_metadata_blocks_as_notes():
    raw = _make_zip_bytes(
        _deck_entries(**{"classroom-deck.json": json.dumps({"format": 1, "slide_count": 1, "slides": [{"no": 1, "note": 123}]}).encode()})
    )
    result = inspect_deck_zip(raw)
    assert result.status == "blocked_notes"
    assert result.message == BLOCKED_NOTES


def test_single_deck_zip_safety_limits():
    traversal = _make_zip_bytes({"../evil.txt": b"x"})
    assert inspect_deck_zip(traversal).reason_code == "path_traversal"

    symlink = _make_zip_bytes(_deck_entries(), symlinks=("assets/link",))
    assert inspect_deck_zip(symlink).reason_code == "symlink"

    too_many = _make_zip_bytes(_deck_entries(**{f"assets/f{i}.txt": b"1" for i in range(5)}))
    assert inspect_deck_zip(too_many, max_files=4).reason_code == "too_many_files"

    too_large_zip = _make_zip_bytes(_deck_entries())
    assert inspect_deck_zip(too_large_zip, max_zip_bytes=10).reason_code == "too_large"

    too_large_unzipped = _make_zip_bytes(_deck_entries(**{"assets/big.js": b"a" * 2000}))
    assert inspect_deck_zip(too_large_unzipped, max_unzipped_bytes=500).reason_code == "too_large"

    bomb = _make_zip_bytes(_deck_entries(**{"assets/bomb.js": b"0" * (2 * 1024 * 1024)}))
    assert inspect_deck_zip(bomb, max_ratio=20.0).reason_code == "compression_ratio"


@pytest.mark.constitution
def test_double_zip_artifact_isolates_blocked_session_from_clean_session():
    clean_inner = _make_zip_bytes(_deck_entries())
    leaked_inner = _make_zip_bytes(_deck_entries(**{"assets/leak.js": b'noteHTML: "secret"'}))
    manifest = json.dumps(
        {
            "version": 1,
            "sessions": [
                {"key": "01-clean", "title": "정상 회차", "artifact": "deck-01-clean.zip"},
                {"key": "02-leaked", "title": "노트 유출", "artifact": "deck-02-leaked.zip"},
                {"key": "03-missing", "title": "누락", "artifact": "deck-03-missing.zip"},
            ],
        }
    ).encode("utf-8")
    outer = _make_zip_bytes(
        {
            "classroom.json": manifest,
            "deck-01-clean.zip": clean_inner,
            "deck-02-leaked.zip": leaked_inner,
        }
    )

    report = inspect_artifact_zip(outer)
    assert report.results["01-clean"].status == "ok"
    assert report.results["02-leaked"].status == "blocked_notes"
    assert report.results["02-leaked"].message == BLOCKED_NOTES
    assert report.results["03-missing"].status == "blocked_invalid"
    assert report.results["03-missing"].reason_code == "artifact_missing"


def test_outer_artifact_zip_rejects_traversal_and_symlink():
    traversal = _make_zip_bytes({"../deck.zip": b"x"})
    with pytest.raises(ZipSafetyError) as exc:
        inspect_artifact_zip(traversal)
    assert exc.value.reason_code == "path_traversal"

    symlink = _make_zip_bytes({"classroom.json": b'{"version":1,"sessions":[]}'}, symlinks=("deck.zip",))
    with pytest.raises(ZipSafetyError) as exc:
        inspect_artifact_zip(symlink)
    assert exc.value.reason_code == "symlink"
