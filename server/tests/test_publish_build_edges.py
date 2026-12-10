"""006 T006: 변형 검사에서 드러난 경계(이스케이프 문자, 링크 거르기, 문구와 줄 모양)를 고정한다."""

from datetime import UTC, datetime

import pytest

from app.publish_build import (
    ChoiceQuiz,
    DeckFile,
    PublishInputs,
    QuizChoice,
    SentItem,
    build_files,
    escape,
    safe_link,
)
from app.publish_paths import session_folder

FOLDER = session_folder(1, 2, "week-3")


def mk(**kw):
    base = {"folder": FOLDER, "title": "3주차", "started_at": datetime(2026, 2, 28, 15, 30, tzinfo=UTC), "deck_base": "/repo/deck/"}
    return PublishInputs(**{**base, **kw})


def rd(**kw):
    return next(f for f in build_files(mk(**kw)) if f.path.endswith("README.md")).data.decode()


def cq(**kw):
    base = {
        "prompt": "p",
        "choices": (QuizChoice("a", False), QuizChoice("b", True)),
        "distribution": ((0, 20), (1, 70)),
        "other": None,
        "correct_percent": 70,
        "correct_band": None,
    }
    return ChoiceQuiz(**{**base, **kw})


def test_lone_cr():
    assert escape("a\rb") == "a\nb"


@pytest.mark.parametrize("c", list("\\`*_{}[]()#+!|~"))
def test_each_markdown_char(c):
    assert escape(f"a{c}b") == f"a\\{c}b"


def test_line_start_digits():
    assert escape("1) x") == "1\\) x"
    assert escape("10. x") == "10\\. x"
    assert escape("  1. x") == "  1\\. x"


def test_title_collapse():
    assert rd(title="a  \t b\x1fc").splitlines()[0] == "# a bc"


def test_strip_and_scheme_and_forbidden():
    assert safe_link("  https://a.com\n") == "https://a.com"
    assert safe_link("http:/a.com") is None
    for ch in "<>\"'`\\\x1f\x7f":
        assert safe_link(f"https://a.com/{ch}x") is None, repr(ch)


@pytest.mark.parametrize("u", ["https://a@/x", "https://:/x", "https://a@b@/x", "https://?x", "https://#x", "https://?x#y", "https://@"])
def test_empty_host(u):
    assert safe_link(u) is None


def test_ws_blank_and_trailing_newline():
    assert "> a\n>\n> b" in rd(items=(SentItem(text="a\n \nb"),))
    assert "> a\n>" in rd(items=(SentItem(text="a\n"),))


def test_non_link_shown_as_text_and_empties():
    assert "링크: javascript:alert\\(1\\)" in rd(items=(SentItem(url="javascript:alert(1)"),))
    t = rd(items=(SentItem(url="a\nb"),))
    assert "링크: a b" in t
    t = rd(items=(SentItem(text="", url="https://a.com"),))
    assert ">" not in t.replace("링크: <https://a.com>", "")
    t = rd(items=(SentItem(text="가", url=""),))
    assert "링크" not in t
    t = rd(items=(SentItem(url=" https://a.com "),))
    assert "링크: <https://a.com>" in t
    t = rd(items=(SentItem(text="첫째"), SentItem(text="둘째")))
    assert t.index("첫째") < t.index("둘째")


def test_quiz_layout():
    t = rd(quizzes=(cq(prompt="a <b>\nc", choices=(QuizChoice("x*y", False), QuizChoice("z_w", True))),))
    assert "### 퀴즈 1. a &lt;b&gt; c\n" in t
    assert "**선택지**\n\n1. x\\*y\n2. z\\_w (정답)\n\n**결과**\n\n- x\\*y: 20%\n- z\\_w: 70%\n- 정답률: 70%" in t
    t = rd(quizzes=(cq(distribution=None, correct_percent=None, correct_band=25),))
    assert "- 응답이 적어 선택지별 분포는 공개하지 않습니다." in t
    assert "정답률: 0%" in rd(quizzes=(cq(correct_percent=0),))
    t = rd(quizzes=(cq(correct_percent=None),))
    assert "응답이 없습니다" not in t
    t = rd(quizzes=(cq(distribution=None, other=((1,), 5), correct_percent=None),))
    assert "기타" not in t


def test_slides():
    t = rd(pdf=b"%PDF-", deck_files=(DeckFile("index.html", b"x"),))
    assert "\n## 슬라이드\n\n- [슬라이드 PDF](slides.pdf)\n- [슬라이드 묶음](deck/index.html)\n" in t
    t = rd(deck_files=(DeckFile("sub/index.html", b"x"),))
    assert "](deck" not in t
    t = rd(deck_files=(DeckFile("INDEX.HTML", b"x"),))
    assert "](deck" not in t
    assert "- 슬라이드 묶음: `deck/` 폴더\n" in t
