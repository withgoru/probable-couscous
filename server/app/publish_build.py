"""공개 파일 만들기(006 plan "만드는 단계와 올리는 단계를 나눈다", C2).

`build_files(PublishInputs)`는 DB를 모르는 순수 함수다. 입력에는 교수가 만든 것(보낸 항목, 퀴즈 문제·선택지)과 005의
보호 규칙(`public_result`)을 이미 거친 퀴즈 결과, 슬라이드 파일, PDF 바이트만 있다. **학생이 만든 데이터(채팅, 닉네임, 이메일,
이름, 학번, 출석, 개인별 응답, 단답 글, 응답 시각)가 들어올 자리가 입력 형식에 없다.** 이 모듈은 `sqlite3`와 `app.db`를
가져오지 않는다(소스 검사 테스트가 고정한다). 새 종류의 공개물(008 등)은 입력 형식에 새 종류를 더하는 것으로만 늘린다.

출력은 파일 목록(경로와 바이트)이다. 모든 경로는 `publish_paths.safe_path()`를 지난다. 문서(`README.md`)는 저장소 화면에서
바로 읽히게 만들되, 교수가 쓴 글이 마크다운·HTML로 해석되지 않게 이스케이프하고 http/https 링크만 링크로 만든다.
"""

import re
import unicodedata
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from app.publish_paths import UnsafePath, folder_file, safe_base, safe_path

KST = timezone(timedelta(hours=9))  # 한국은 서머타임이 없다
README = "README.md"
PDF_NAME = "slides.pdf"
DECK_DIR = "deck"
# 묶음 안의 고정 표시. 올릴 때 이 문자열을 `deck_base`로 바꾼다(`deck_store`의 값과 같다)
DECK_SENTINEL = b"/__deck__/"
DECK_REWRITE_SUFFIXES = (".html", ".js", ".css", ".json")
URL_MAX = 2000
BAND_LABELS = {0: "25% 미만", 25: "25~50%", 50: "50~75%", 75: "75% 이상"}


@dataclass(frozen=True)
class SentItem:
    """수업 중 교수가 보낸 글이나 링크(둘 중 하나는 있다)."""

    text: str | None = None
    url: str | None = None

    def __post_init__(self) -> None:
        if not self.text and not self.url:
            raise ValueError("글이나 링크가 있어야 합니다")


@dataclass(frozen=True)
class QuizChoice:
    text: str
    correct: bool


@dataclass(frozen=True)
class ChoiceQuiz:
    """마감한 객관식 퀴즈. 결과는 `quizzes.public_result`(보호 규칙을 거친 값)를 선택지 순서(0부터)로 옮긴 것이다."""

    prompt: str
    choices: tuple[QuizChoice, ...]
    distribution: tuple[tuple[int, int], ...] | None  # (선택지 순서, 정수 %). 응답 10명 미만이면 None
    other: tuple[tuple[int, ...], int] | None  # "기타"에 합친 선택지 순서들과 %
    correct_percent: int | None
    correct_band: int | None  # 0, 25, 50, 75


@dataclass(frozen=True)
class ShortQuiz:
    """마감한 단답 퀴즈. 문제와 응답 인원뿐이다(답 글, 응답 시각은 자리가 없다)."""

    prompt: str
    total: int


@dataclass(frozen=True)
class DeckFile:
    """슬라이드 묶음 안의 파일(`deck/` 아래 상대 경로)."""

    path: str
    data: bytes = field(repr=False)


@dataclass(frozen=True)
class PublishInputs:
    folder: str  # `publish_paths.session_folder()`가 만든 회차 폴더
    title: str  # 회차 이름
    started_at: datetime | None  # 시간대가 있는 시각. 수업 날짜는 한국 시간으로 쓴다
    items: tuple[SentItem, ...] = ()
    quizzes: tuple[ChoiceQuiz | ShortQuiz, ...] = ()
    deck_files: tuple[DeckFile, ...] = ()
    pdf: bytes | None = field(default=None, repr=False)
    deck_base: str | None = None  # 묶음이 열릴 사이트 경로(`/<저장소>/published/c…/s…/deck/`). 묶음이 있으면 필요하다


@dataclass(frozen=True)
class File:
    path: str
    data: bytes = field(repr=False)


_MARKDOWN = re.compile(r"([\\`*_{}\[\]()#+!|~])")
_LINE_START = re.compile(r"(?m)^(\s*)(?:(-)|(\d+)([.)]))")
_URL = re.compile(r"https?://[^\s<>\"'`\\\x00-\x1f\x7f]+", re.IGNORECASE)


def _clean(text: str) -> str:
    """줄바꿈을 \\n으로 맞추고 제어·서식 문자(널, 방향 바꿈, 폭 없는 공백 등)를 뺀다. 탭은 남긴다."""
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return "".join(ch for ch in text if ch in "\n\t" or not unicodedata.category(ch).startswith("C"))


def escape(text: str) -> str:
    """글을 마크다운·HTML로 해석되지 않는 글자로 바꾼다(줄바꿈은 그대로)."""
    text = _MARKDOWN.sub(r"\\\1", _clean(text))
    text = _LINE_START.sub(lambda m: f"{m.group(1)}\\-" if m.group(2) else f"{m.group(1)}{m.group(3)}\\{m.group(4)}", text)
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _inline(text: str) -> str:
    """한 줄로 쓰는 글(제목, 선택지). 줄바꿈과 겹친 공백을 접는다."""
    return escape(" ".join(_clean(text).split()))


def safe_link(url: str | None) -> str | None:
    """http/https 링크만 링크로 만든다. 아니면 None(글로만 보인다)."""
    if not isinstance(url, str):
        return None
    url = url.strip()
    if len(url) > URL_MAX or not _URL.fullmatch(url):
        return None
    host = url.split("://", 1)[1].split("/", 1)[0].split("?", 1)[0].split("#", 1)[0]
    return url if host.rsplit("@", 1)[-1].strip(":") else None


def _quote(text: str) -> str:
    return "\n".join(f"> {line}" if line.strip() else ">" for line in escape(text).split("\n"))


def _item(item: SentItem) -> str:
    parts = []
    if item.text:
        parts.append(_quote(item.text))
    if item.url:
        link = safe_link(item.url)
        parts.append(f"링크: <{link}>" if link else f"링크: {_inline(item.url)}")
    return "\n\n".join(parts)


def _date(started_at: datetime | None) -> str | None:
    if started_at is None:
        return None
    if started_at.tzinfo is None:
        raise ValueError("수업 시각에는 시간대가 있어야 합니다")
    local = started_at.astimezone(KST)
    return f"{local.year}년 {local.month}월 {local.day}일"


def _quiz(number: int, quiz: ChoiceQuiz | ShortQuiz) -> str:
    lines = [f"### 퀴즈 {number}. {_inline(quiz.prompt)}", ""]
    if isinstance(quiz, ShortQuiz):
        lines.append(f"단답형 · 응답 {quiz.total}명")
        return "\n".join(lines)
    lines.append("**선택지**")
    lines.append("")
    for i, choice in enumerate(quiz.choices, 1):
        lines.append(f"{i}. {_inline(choice.text)}" + (" (정답)" if choice.correct else ""))
    lines += ["", "**결과**", ""]
    if quiz.distribution is None:
        lines.append("- 응답이 적어 선택지별 분포는 공개하지 않습니다.")
    else:
        for position, percent in quiz.distribution:
            lines.append(f"- {_inline(quiz.choices[position].text)}: {percent}%")
        if quiz.other is not None:
            lines.append(f"- 기타: {quiz.other[1]}%")
    if quiz.correct_percent is not None:
        lines.append(f"- 정답률: {quiz.correct_percent}%")
    elif quiz.correct_band is not None:
        lines.append(f"- 정답률: {BAND_LABELS[quiz.correct_band]}")
    elif quiz.distribution is None and quiz.other is None:
        lines.append("- 응답이 없습니다.")
    return "\n".join(lines)


def _readme(inputs: PublishInputs) -> str:
    blocks = [f"# {_inline(inputs.title)}"]
    date = _date(inputs.started_at)
    if date:
        blocks.append(f"수업 날짜: {date}")
    if inputs.items:
        blocks.append("## 보낸 항목")
        blocks += [_item(item) for item in inputs.items]
    links = []
    if inputs.pdf is not None:
        links.append(f"- [슬라이드 PDF]({PDF_NAME})")
    if inputs.deck_files:
        index = next((f.path for f in inputs.deck_files if f.path == "index.html"), None)
        links.append(f"- [슬라이드 묶음]({DECK_DIR}/{index})" if index else f"- 슬라이드 묶음: `{DECK_DIR}/` 폴더")
    if links:
        blocks.append("## 슬라이드")
        blocks.append("\n".join(links))
    if inputs.quizzes:
        blocks.append("## 퀴즈 결과")
        blocks += [_quiz(n, q) for n, q in enumerate(inputs.quizzes, 1)]
    return "\n\n".join(blocks) + "\n"


def build_files(inputs: PublishInputs) -> list[File]:
    """회차 폴더에 올릴 파일 전부. 경로가 안전하지 않으면 `UnsafePath`(호출한 쪽이 시도 전체를 실패로 한다)."""
    safe_path(inputs.folder)
    files = [File(folder_file(inputs.folder, README), _readme(inputs).encode("utf-8"))]
    if inputs.pdf is not None:
        files.append(File(folder_file(inputs.folder, PDF_NAME), inputs.pdf))
    base = None
    if inputs.deck_files:
        if inputs.deck_base is None:
            raise ValueError("묶음을 올리려면 열릴 경로가 있어야 합니다")
        base = safe_base(inputs.deck_base).encode("ascii")
    seen = set()
    for deck_file in inputs.deck_files:
        path = folder_file(inputs.folder, f"{DECK_DIR}/{deck_file.path}")
        if path in seen:
            raise UnsafePath("같은 경로의 파일이 둘 이상입니다")
        seen.add(path)
        data = deck_file.data
        if path.endswith(DECK_REWRITE_SUFFIXES):
            data = data.replace(DECK_SENTINEL, base)
        files.append(File(path, data))
    return files
