"""006 T008: 슬라이드 묶음 준비(AC12 묶음, AC18). 노트는 빼고, 믿을 수 없으면 막고, 경로는 Pages 경로로 바꾼다."""

import html
import json
import unicodedata
import zipfile
from pathlib import Path

import pytest

from app import publish_deck
from app.deck_store import DeckStore
from app.publish_build import DeckFile, PublishInputs, build_files
from app.publish_deck import BLOCKED, deck_base_path, prepare_deck
from app.publish_paths import UnsafePath, safe_base, session_folder

FOLDER = session_folder(1, 2, "week one")
BASE = f"/slides/{FOLDER}/deck/"
FIXTURE = Path(__file__).parent / "fixtures" / "deck-small.zip"
NOTE = "여기서 학생들에게 지난 시간 과제를 다시 물어본다 반드시"  # 20자가 넘는 노트


def meta(*notes):
    return json.dumps(
        {"format": 1, "slide_count": len(notes) or 1, "slides": [{"no": i + 1, "note": n} for i, n in enumerate(notes or ("",))]}
    ).encode()


def store(tmp_path):
    return DeckStore(tmp_path / "decks", max_unzipped_bytes=10_000_000, max_files=1000)


def install(tmp_path, entries, deck_id=7):
    zip_path = tmp_path / "deck.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        for name, data in entries.items():
            zf.writestr(name, data)
    s = store(tmp_path)
    s.install(1, deck_id, zip_path)
    return s


def deck(**extra):
    return {
        "index.html": b'<script src="/__deck__/assets/a.js"></script>',
        "assets/a.js": b'const base="/__deck__/";import("/__deck__/assets/b.js")',
        "assets/a.css": b"body{background:url(/__deck__/assets/x.png)}",
        "assets/x.png": b"\x89PNG\x00\x01",
        "classroom-deck.json": meta(NOTE),
        **extra,
    }


def prepare(s, deck_id=7):
    return prepare_deck(s, 1, deck_id)


# ---- 파일


def test_notes_file_is_left_out_and_counts_match(tmp_path):
    s = install(tmp_path, deck())
    got = prepare(s)
    assert got.blocked is None
    assert [f.path for f in got.files] == ["assets/a.css", "assets/a.js", "assets/x.png", "index.html"]
    assert got.file_count == 4
    assert got.total_bytes == sum(len(f.data) for f in got.files)


def test_stored_files_are_not_changed(tmp_path):
    s = install(tmp_path, deck())
    folder = s.path_for(1, 7)
    before = {p.relative_to(folder): p.read_bytes() for p in folder.rglob("*") if p.is_file()}
    got = prepare(s)
    files = build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=got.files, deck_base=BASE))
    assert files
    after = {p.relative_to(folder): p.read_bytes() for p in folder.rglob("*") if p.is_file()}
    assert before == after and b"/decks/7/" in after[Path("index.html")]


def test_stored_prefix_becomes_the_pages_path_in_the_published_copy(tmp_path):
    s = install(tmp_path, deck())
    got = prepare(s)
    assert all(b"/decks/7/" not in f.data for f in got.files)
    files = {f.path: f.data for f in build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=got.files, deck_base=BASE))}
    for name in ("index.html", "assets/a.js", "assets/a.css"):
        data = files[f"{FOLDER}/deck/{name}"]
        assert BASE.encode() in data, name
        assert b"__deck__" not in data and b"/decks/7/" not in data and b'"./' not in data
    assert files[f"{FOLDER}/deck/assets/x.png"] == b"\x89PNG\x00\x01"


def test_the_other_deck_numbers_are_left_alone(tmp_path):
    s = install(tmp_path, deck(**{"assets/c.js": b'a="/decks/70/x";b="/__deck__/y"'}))
    data = {f.path: f.data for f in prepare(s).files}["assets/c.js"]
    assert data == b'a="/decks/70/x";b="/__deck__/y"'


def test_a_deck_without_a_base_cannot_be_built(tmp_path):
    got = prepare(install(tmp_path, deck()))
    with pytest.raises(ValueError):
        build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=got.files))


def test_a_base_with_unsafe_characters_is_refused():
    for bad in ('/a"b/', "/a b/", "a/", "/a", "/a\\b/", "/a<b/", "//evil/", "/a/../b/"):
        with pytest.raises(UnsafePath):
            build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=(DeckFile("index.html", b"/__deck__/"),), deck_base=bad))


def test_binary_files_are_not_rewritten(tmp_path):
    s = install(tmp_path, deck(**{"assets/y.woff2": b"/__deck__/"}))
    got = prepare(s)
    files = {f.path: f.data for f in build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=got.files, deck_base=BASE))}
    assert files[f"{FOLDER}/deck/assets/y.woff2"] == b"/__deck__/"


# ---- Pages 경로


@pytest.mark.parametrize(
    "repo,site,expected",
    [
        ("kim/slides", "https://kim.github.io/slides/", "/slides/"),  # 프로젝트 사이트
        ("kim/slides", None, "/slides/"),  # Pages 꺼짐·확인 불가: 기본 규칙
        ("Kim/kim.github.io", "https://kim.github.io/", "/"),  # 사용자 사이트
        ("Kim/Kim.GitHub.io", None, "/"),
        ("kim/slides", "https://lecture.example.org/", "/"),  # 사용자 지정 도메인
        ("kim/slides", "https://lecture.example.org/base", "/base/"),
        ("kim/slides", "http://kim.github.io/slides", "/slides/"),
    ],
)
def test_base_path_table(repo, site, expected):
    assert deck_base_path(FOLDER, repo, site) == f"{expected}{FOLDER}/deck/"


def test_base_path_refuses_a_site_address_with_strange_characters():
    for site in ('https://a.example/"/', "https://a.example/a b/", "ftp://a.example/x/"):
        with pytest.raises(UnsafePath):
            deck_base_path(FOLDER, "kim/slides", site)


# ---- 막힘


def assert_blocked(got):
    assert got.blocked == "이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다."
    assert got.files == () and got.file_count == 0 and got.total_bytes == 0


@pytest.mark.parametrize(
    "where",
    [
        lambda: NOTE.encode(),
        lambda: json.dumps(NOTE).encode(),  # \uXXXX 이스케이프
        lambda: html.escape(NOTE.replace(" ", " &nbsp;")).encode(),
        lambda: ("앞부분 " + NOTE[5:27] + " 뒷부분").encode(),  # 20자 이상 조각만
        lambda: NOTE.replace(" ", "\n\t  ").encode(),
        lambda: NOTE.replace(" ", "\\n").encode(),
    ],
)
def test_a_note_fragment_anywhere_blocks_the_deck(tmp_path, where):
    s = install(tmp_path, deck(**{"assets/z.js": b"x='" + where() + b"'"}))
    got = prepare(s)
    assert_blocked(got)


def test_a_note_leak_in_any_file_type_and_any_slide_blocks(tmp_path):
    second = "두 번째 슬라이드에서만 말하는 비밀 이야기는 여기까지"
    s = install(tmp_path, deck(**{"classroom-deck.json": meta("짧음", second), "assets/x.png": b"\x00PNG " + second.encode()}))
    assert_blocked(prepare(s))


def test_short_fragments_and_short_notes_do_not_block(tmp_path):
    s = install(
        tmp_path,
        deck(**{"classroom-deck.json": meta("인사하기", NOTE), "assets/z.js": ("인사하기 " + NOTE[:19]).encode()}),
    )
    assert prepare(s).blocked is None


def test_a_20_character_run_is_found_at_every_offset(tmp_path):
    note = "".join(chr(0xAC00 + i) for i in range(60))
    for start in range(0, 40, 3):
        for pad in (0, 1, 7, 9):
            s = install(tmp_path, deck(**{"classroom-deck.json": meta(note), "assets/z.js": b"." * pad + note[start : start + 20].encode()}))
            assert prepare(s).blocked == BLOCKED, (start, pad)
    s = install(tmp_path, deck(**{"classroom-deck.json": meta(note), "assets/z.js": note[10:29].encode()}))
    assert prepare(s).blocked is None


@pytest.mark.parametrize("raw", [b"not json", b"[]", b'"x"', b'{"format":2,"slide_count":1,"slides":[{}]}', b"{}"])
def test_a_deck_with_a_broken_note_file_is_not_trusted(tmp_path, raw):
    s = install(tmp_path, deck())
    (s.path_for(1, 7) / "classroom-deck.json").write_bytes(raw)
    got = prepare(s)
    assert_blocked(got)


def test_a_deck_without_a_note_file_or_folder_is_blocked(tmp_path):
    s = install(tmp_path, deck())
    (s.path_for(1, 7) / "classroom-deck.json").unlink()
    assert prepare(s).blocked == BLOCKED
    assert prepare(s, deck_id=99).blocked == BLOCKED


def test_a_note_that_is_not_text_is_not_trusted(tmp_path):
    s = install(tmp_path, deck())
    (s.path_for(1, 7) / "classroom-deck.json").write_bytes(
        json.dumps({"format": 1, "slide_count": 1, "slides": [{"no": 1, "note": ["x"]}]}).encode()
    )
    assert prepare(s).blocked == BLOCKED


def test_files_that_cannot_be_published_block_the_deck_and_links_are_skipped(tmp_path):
    s = install(tmp_path, deck(**{".git/config": b"x"}))
    assert prepare(s).blocked == BLOCKED
    s = install(tmp_path, deck(), deck_id=8)
    (tmp_path / "plain.txt").write_bytes(b"x")
    (s.path_for(1, 8) / "assets" / "link").symlink_to(tmp_path / "plain.txt")
    got = prepare(s, 8)
    assert got.blocked is None
    assert "assets/link" not in [f.path for f in got.files]


def test_counts_and_sizes_over_the_publish_limit_do_not_block_here(tmp_path):
    s = install(tmp_path, deck(**{f"assets/f{i}.js": b"1" for i in range(310)}))
    got = prepare(s)
    assert got.blocked is None and got.file_count == 314


def test_a_note_in_a_file_name_blocks(tmp_path):
    name = "노트 조각이 파일 이름에 그대로 남아 있는 경우입니다"
    s = install(tmp_path, deck(**{"classroom-deck.json": meta(name), f"assets/{name}.txt": b"x"}))
    assert_blocked(prepare(s))


def test_rewrite_constants_match_the_deck_store():
    from app import deck_store, publish_build

    assert publish_build.DECK_SENTINEL == deck_store.SENTINEL
    assert publish_build.DECK_REWRITE_SUFFIXES == deck_store.REWRITE_SUFFIXES


def test_the_template_fixture_deck_is_publishable(tmp_path):
    s = store(tmp_path)
    s.install(1, 7, FIXTURE)
    got = prepare(s)
    assert got.blocked is None and got.file_count == 21
    files = build_files(PublishInputs(folder=FOLDER, title="t", started_at=None, deck_files=got.files, deck_base=BASE))
    assert all(b"__deck__" not in f.data for f in files)
    notes = [s_["note"] for s_ in s.read_meta(1, 7).slides if s_.get("note")]
    for note in notes:
        assert all(note.encode() not in f.data for f in files)


@pytest.mark.parametrize(
    "js", ['noteHTML:`<ul>\\n<li>과제</li></ul>`', 'noteHTML:"<p>x</p>"', "'noteHTML': 'x'"]
)
def test_a_build_that_still_carries_rendered_notes_is_blocked(tmp_path, js):
    assert_blocked(prepare(install(tmp_path, deck(**{"assets/n.js": js.encode()}))))


@pytest.mark.parametrize("js", ["noteHTML:``", 'noteHTML:""', "noteHTML:e.noteHTML"])
def test_an_empty_note_field_does_not_block(tmp_path, js):
    assert prepare(install(tmp_path, deck(**{"assets/n.js": js.encode()}))).blocked is None


@pytest.mark.parametrize(
    "note,written",
    [
        ('답은 "B"이고 이유를 꼭 말해 달라고 하기', '답은 \\"B\\"이고 이유를 꼭 말해 달라고 하기'),
        ("가운뎃점 · 이 들어간 긴 노트를 확인하기 바람", "가운뎃점 \\xB7 이 들어간 긴 노트를 확인하기 바람"),
        ("이모지 😀 가 들어간 긴 노트를 확인하기 바람", "이모지 \\u{1f600} 가 들어간 긴 노트를 확인하기 바람"),
        ("이모지 😀 가 들어간 긴 노트를 확인하기 바람", json.dumps("이모지 😀 가 들어간 긴 노트를 확인하기 바람")),
        ("탭과 줄바꿈이 섞여 있는 긴 노트를 확인한다", "탭과\\t줄바꿈이\\r섞여 있는 긴 노트를 확인한다"),
    ],
)
def test_escaped_notes_are_found(tmp_path, note, written):
    s = install(tmp_path, deck(**{"classroom-deck.json": meta(note), "assets/z.js": written.encode()}))
    assert_blocked(prepare(s))


def test_a_decomposed_note_is_found(tmp_path):
    s = install(tmp_path, deck(**{"assets/z.js": unicodedata.normalize("NFD", NOTE).encode()}))
    assert_blocked(prepare(s))


def test_binary_files_keep_the_stored_prefix(tmp_path):
    s = install(tmp_path, deck(**{"assets/y.png": b"/decks/7/"}))
    assert {f.path: f.data for f in prepare(s).files}["assets/y.png"] == b"/decks/7/"


def test_a_missing_index_or_an_unreadable_file_blocks(tmp_path, monkeypatch):
    s = install(tmp_path, deck())
    (s.path_for(1, 7) / "index.html").unlink()
    assert_blocked(prepare(s))
    s = install(tmp_path, deck(), deck_id=8)

    def denied(self):
        raise PermissionError

    monkeypatch.setattr(Path, "read_bytes", denied)
    assert_blocked(prepare(s, 8))


def test_a_path_too_long_for_a_real_session_folder_blocks(tmp_path):
    long_name = "/".join(["a" * 40] * 4) + ".js"
    s = install(tmp_path, deck(**{long_name: b"x"}))
    got = prepare(s)
    assert_blocked(got)


def test_a_deck_without_a_deck_base_is_fine_when_there_is_no_deck():
    assert build_files(PublishInputs(folder=FOLDER, title="t", started_at=None))


@pytest.mark.parametrize("bad", ["ab/", "/ab", "/" + "a/" * 300])
def test_safe_base_needs_both_slashes_and_a_sane_length(bad):
    with pytest.raises(UnsafePath):
        safe_base(bad)


def test_the_module_reads_no_database():
    import inspect

    assert "sqlite3" not in inspect.getsource(publish_deck)
