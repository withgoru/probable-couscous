"""006 T003: 올릴 경로 검사 `publish_paths.safe_path()`(AC18, C2, C3).

올리거나 지울 경로는 모두 이 함수를 지난다. GitHub 권한은 저장소 전체 쓰기라 `published/` 밖으로 나가지 못하게
막는 일은 이 한 곳뿐이다.
"""

import unicodedata

import pytest

from app.publish_paths import (
    MAX_FOLDER,
    MAX_PATH,
    UnsafePath,
    folder_file,
    safe_path,
    session_folder,
)

OK = [
    "published/c1/s2/README.md",
    "published/c1/s2-week-3/slides/index.html",
    "published/c1/s2/자료/강의 노트.pdf",
    "published/c1/s2/a.b.c",
    "published/c1/s2/.hidden",
    "published/c1/s2/gitignore",
    "published/c1/s2/x.git",
    "published/c1/s2/.gix",
    "published/x",
]


@pytest.mark.parametrize("path", OK)
def test_paths_under_published_pass_unchanged(path):
    assert safe_path(path) == path


BAD = [
    "",
    "published",
    "published/",
    "README.md",
    "other/c1/s2/a",
    "Published/c1/s2/a",
    "/published/c1/s2/a",
    "/etc/passwd",
    "published/../README.md",
    "published/c1/../../x",
    "published/c1/s2/..",
    "published/c1/s2/.",
    "published/./c1/a",
    "published//c1/a",
    "published/c1/s2/a/",
    "published\\c1\\s2\\a",
    "published/c1/s2\\..\\a",
    "published/c1/.git/config",
    "published/.git",
    "published/c1/.GIT/x",
    "published/c1/.gitmodules",
    "published/c1/s2/.gitignore",
    "published/c1/s2/.gitattributes",
    "published/c1/.github/workflows/x.yml",
    "published/c1/s2/a\x00b",
    "published/c1/s2/a\nb",
    "published/c1/s2/a\tb",
    "published/c1/s2/a\x7fb",
    "published/c1/s2/a\x85b",
    "published/c1/s2/a\u202eb",
    "published/c1/s2/a\u200bb",
    "published/c1/s2/a\ud800b",
    "published/\uff0e\uff0e/a",
    "published/c1/\uff0e\uff0e/a",
    "published／c1/a",
    "published/c1/s2/․․",
    "published/c1/s2/trailing.",
    "published/c1/s2/trailing ",
    "published/c1/ lead/a",
    "published/c1/s2/" + "a" * (MAX_PATH),
    "published/c1/s2/" + "a" * 200 + "/x",
]


@pytest.mark.parametrize("path", BAD)
def test_escapes_and_odd_paths_are_refused(path):
    with pytest.raises(UnsafePath):
        safe_path(path)


def test_non_nfc_is_refused_but_nfc_passes():
    name = "한글"
    nfd = unicodedata.normalize("NFD", name)
    assert nfd != name
    assert safe_path(f"published/c1/s2/{name}.pdf")
    with pytest.raises(UnsafePath):
        safe_path(f"published/c1/s2/{nfd}.pdf")


@pytest.mark.parametrize("value", [None, 3, b"published/a", ["published", "a"]])
def test_non_text_is_refused(value):
    with pytest.raises(UnsafePath):
        safe_path(value)  # type: ignore[arg-type]


def test_length_limit_boundary():
    head = "published/c1/s2/"
    rest = MAX_PATH - len(head)
    ok = head + "a" * 100 + "/" + "b" * 100 + "/" + "c" * (rest - 202)
    assert len(ok) == MAX_PATH
    assert safe_path(ok) == ok
    with pytest.raises(UnsafePath):
        safe_path(ok + "c")


def test_one_segment_over_the_limit_is_refused_even_if_the_whole_path_fits():
    with pytest.raises(UnsafePath):
        safe_path("published/c1/s2/" + "a" * 121)
    assert safe_path("published/c1/s2/" + "a" * 120)


def test_error_is_a_value_error_with_a_reason_that_does_not_echo_the_path():
    with pytest.raises(UnsafePath) as caught:
        safe_path("published/../secret-name")
    assert isinstance(caught.value, ValueError)
    assert "secret-name" not in str(caught.value)


# 회차 폴더 이름


def test_folder_has_the_course_session_and_ascii_part():
    assert session_folder(3, 12, "Week 3: Intro to SQL!") == "published/c3/s12-week-3-intro-to-sql"


def test_korean_or_special_names_become_a_safe_part_or_none():
    assert session_folder(3, 12, "3주차 · 관계형 모델") == "published/c3/s12-3"
    assert session_folder(3, 12, "관계형 모델") == "published/c3/s12"
    assert session_folder(3, 12, "../../etc  /passwd") == "published/c3/s12-etc-passwd"
    assert session_folder(3, 12, ".git") == "published/c3/s12-git"
    assert session_folder(3, 12, "\x00\n\t") == "published/c3/s12"
    assert session_folder(3, 12, "") == "published/c3/s12"
    assert session_folder(3, 12, "Café") == "published/c3/s12-cafe"


def test_every_folder_passes_safe_path_and_fits_the_stored_limit():
    for name in ["a" * 500, "한" * 500, "-" * 50, "a b" * 100, "x\\y/z", "\ud800"]:
        folder = session_folder(10**9, 10**9, name)
        assert safe_path(folder) == folder
        assert len(folder) <= MAX_FOLDER


def test_slug_is_cut_without_a_trailing_dash():
    folder = session_folder(1, 2, "ab-" * 30)
    assert not folder.endswith("-")
    assert folder.startswith("published/c1/s2-ab-ab")


@pytest.mark.parametrize("bad", [0, -1, True, "1", 1.5, None])
def test_folder_needs_positive_integer_ids(bad):
    with pytest.raises(UnsafePath):
        session_folder(bad, 1, "x")  # type: ignore[arg-type]
    with pytest.raises(UnsafePath):
        session_folder(1, bad, "x")  # type: ignore[arg-type]


# 폴더 안 파일 경로(올릴 때와 지울 때 모두)


def test_file_in_folder_joins_and_checks():
    folder = session_folder(1, 2, "w")
    assert folder_file(folder, "README.md") == f"{folder}/README.md"
    assert folder_file(folder, "slides/a/b.js") == f"{folder}/slides/a/b.js"


@pytest.mark.parametrize(
    "rel", ["", "/x", "../x", "a/../../x", "a\\b", ".git/x", "a//b", "a/", "x\x00", ".", "..", "published/c9/s9/x"[:0] + "．．/x"]
)
def test_file_in_folder_refuses_escapes(rel):
    folder = session_folder(1, 2, "w")
    with pytest.raises(UnsafePath):
        folder_file(folder, rel)


def test_folder_itself_must_be_a_safe_folder():
    with pytest.raises(UnsafePath):
        folder_file("published/c1/..", "a")
    with pytest.raises(UnsafePath):
        folder_file("other/c1/s1", "a")
    with pytest.raises(UnsafePath):
        folder_file("published", "a")


# 상수와 경계(변형 검사에서 드러난 구멍)


def test_limits_are_pinned():
    assert (MAX_PATH, MAX_FOLDER) == (240, 200)


def test_slug_underscore_and_cut_rules():
    assert session_folder(1, 2, "a_b") == "published/c1/s2-a-b"
    assert session_folder(1, 2, "a" * 41) == "published/c1/s2-" + "a" * 40
    assert session_folder(1, 2, "a" * 40) == "published/c1/s2-" + "a" * 40
    cut = session_folder(1, 2, "a" * 39 + "-b")
    assert cut == "published/c1/s2-" + "a" * 39


def test_non_text_name_gives_no_slug():
    assert session_folder(3, 12, None) == "published/c3/s12"  # type: ignore[arg-type]


def test_huge_numbers_are_cut_or_refused():
    exactly = session_folder(10**90, 10**90, "abcdef")
    assert len(exactly) <= MAX_FOLDER
    with pytest.raises(UnsafePath):
        session_folder(10**150, 1, "x")


def test_folder_file_needs_a_session_folder_and_text():
    with pytest.raises(UnsafePath):
        folder_file("published/c1", "a")
    folder = session_folder(1, 2, "w")
    for bad in (None, 3):
        with pytest.raises(UnsafePath):
            folder_file(folder, bad)  # type: ignore[arg-type]
