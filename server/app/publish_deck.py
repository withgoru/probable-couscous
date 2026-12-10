"""저장된 슬라이드 묶음을 공개용 파일로 준비한다(006 T008, AC12·AC18, C2·C3).

저장된 묶음은 읽기만 한다(002). 여기서 하는 일은 셋이다.
- 발표자 노트 파일(`classroom-deck.json`)을 뺀다.
- 저장할 때 `/decks/{번호}/`로 바뀐 기준 경로를 고정 표시 `/__deck__/`로 되돌린다. Pages 경로로 바꾸는 것은
  `publish_build.build_files`다(`PublishInputs.deck_base`).
- 노트 글 조각(20자 이상)이 올릴 파일 어디에든 있으면 막는다. 노트 파일이 없거나 읽을 수 없어도 막는다(의심스러우면 제외).

막힌 묶음은 파일이 비어 있다. 파일 수·크기 한도는 여기서 보지 않는다(AC15는 고른 것의 합계로 공개를 막는다).
"""

from __future__ import annotations

import html
import re
import unicodedata
from dataclasses import dataclass
from urllib.parse import urlsplit

from app.deck_store import META_NAME, REWRITE_SUFFIXES, SENTINEL, DeckError, DeckStore
from app.publish_build import DECK_DIR, DeckFile
from app.publish_paths import UnsafePath, folder_file, safe_base, session_folder

BLOCKED = "이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다."
FRAGMENT = 20  # 이 길이 이상 노트 글이 그대로 남아 있으면 새는 것으로 본다
ANCHOR = 11  # FRAGMENT 안에는 STEP의 배수 위치에서 시작하는 ANCHOR 글자가 반드시 하나 있다
STEP = FRAGMENT - ANCHOR + 1
# 회차 폴더가 가장 길 때를 가정해 파일 경로 길이를 본다(공개할 때 가서 실패하지 않게)
LONGEST_FOLDER = session_folder(10**9, 10**9, "a" * 100)
# `--without-notes` 없이 빌드한 묶음은 노트를 HTML로 바꿔 `noteHTML:`…``에 담는다. 정상 빌드는 비어 있다
_NOTE_HTML = re.compile(rb"""noteHTML["']?\s*:\s*(["'`])(?!\1)""")


@dataclass(frozen=True)
class PreparedDeck:
    files: tuple[DeckFile, ...] = ()
    blocked: str | None = None

    @property
    def file_count(self) -> int:
        return len(self.files)

    @property
    def total_bytes(self) -> int:
        return sum(len(f.data) for f in self.files)


_UNICODE_ESCAPE = re.compile(r"\\u([0-9a-fA-F]{4})")
_CODE_ESCAPE = re.compile(r"\\(?:x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,5})\})")
_QUOTE_ESCAPE = re.compile(r"\\([\"'`\\/])")
_SPACE_ESCAPE = re.compile(r"\\[ntr]")


def _normalize(text: str) -> str:
    """이스케이프(`\\uXXXX`, `\\n`, HTML 기호)를 풀고 공백을 한 칸으로 접는다. 노트와 파일에 똑같이 쓴다."""
    for _ in range(3):  # `&amp;nbsp;`처럼 두 번 감싼 것까지
        unescaped = html.unescape(text)
        if unescaped == text:
            break
        text = unescaped
    text = _UNICODE_ESCAPE.sub(lambda m: chr(int(m[1], 16)), text)
    text = _CODE_ESCAPE.sub(lambda m: chr(int(m[1] or m[2], 16)), text)
    text = _SPACE_ESCAPE.sub(" ", text)
    text = _QUOTE_ESCAPE.sub(r"\1", text)
    if any("\ud800" <= ch <= "\udfff" for ch in text):  # 이모지의 대리 쌍을 합친다
        text = text.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return " ".join(unicodedata.normalize("NFC", text).split())


class _Notes:
    """노트마다의 20자 조각. 노트 사이를 이어 붙인 조각은 만들지 않는다."""

    def __init__(self, notes: list[str]) -> None:
        self.windows: set[str] = set()
        for note in map(_normalize, notes):
            self.windows.update(note[i : i + FRAGMENT] for i in range(len(note) - FRAGMENT + 1))
        self.anchors = {w[i : i + ANCHOR] for w in self.windows for i in range(FRAGMENT - ANCHOR + 1)}

    def leaks_in(self, data: bytes) -> bool:
        if not self.windows:
            return False
        text = _normalize(data.decode("utf-8", "replace"))
        for at in range(0, len(text) - ANCHOR + 1, STEP):
            if text[at : at + ANCHOR] in self.anchors:
                start = max(0, at - (FRAGMENT - ANCHOR))
                if any(text[i : i + FRAGMENT] in self.windows for i in range(start, at + 1)):
                    return True
        return False


def _notes_of(store: DeckStore, classroom_id: int, deck_id: int) -> list[str]:
    meta = store.read_meta(classroom_id, deck_id)
    notes = [slide.get("note") for slide in meta.slides]
    if any(note is not None and not isinstance(note, str) for note in notes):
        raise DeckError(BLOCKED)
    return [note for note in notes if note]


def prepare_deck(store: DeckStore, classroom_id: int, deck_id: int) -> PreparedDeck:
    folder = store.path_for(classroom_id, deck_id)
    try:
        notes = _Notes(_notes_of(store, classroom_id, deck_id))
        stored_base = f"/decks/{deck_id}/".encode()
        files = []
        for path in sorted(folder.rglob("*")):
            if path.is_symlink() or not path.is_file():
                continue
            relative = path.relative_to(folder).as_posix()
            if relative == META_NAME:
                continue
            folder_file(LONGEST_FOLDER, f"{DECK_DIR}/{relative}")  # 올릴 수 없는 이름이면 막는다
            data = path.read_bytes()
            if path.suffix in REWRITE_SUFFIXES:
                data = data.replace(stored_base, SENTINEL)
            has_note_html = path.suffix == ".js" and _NOTE_HTML.search(data)
            if has_note_html or notes.leaks_in(data) or notes.leaks_in(relative.encode()):
                return PreparedDeck(blocked=BLOCKED)
            files.append(DeckFile(relative, data))
    except (OSError, DeckError, UnsafePath):
        return PreparedDeck(blocked=BLOCKED)
    if not any(f.path == "index.html" for f in files):
        return PreparedDeck(blocked=BLOCKED)
    return PreparedDeck(files=tuple(files))


def deck_base_path(folder: str, repo_name: str, site_url: str | None) -> str:
    """올린 묶음이 열릴 경로. Pages 사이트 주소를 알면 그 경로를, 모르면 기본 규칙(사용자 사이트 `/`, 그 밖 `/<저장소>/`)을 쓴다."""
    if site_url is None:
        owner, _, repo = repo_name.partition("/")
        site = "/" if repo.casefold() == f"{owner}.github.io".casefold() else f"/{repo}/"
    else:
        parts = urlsplit(site_url)
        if parts.scheme not in ("http", "https"):
            raise UnsafePath("Pages 주소가 http/https가 아닙니다")
        site = parts.path.rstrip("/") + "/"
    return safe_base(f"{site}{folder}/{DECK_DIR}/")
