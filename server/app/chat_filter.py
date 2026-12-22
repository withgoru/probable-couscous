"""007 T013: 채팅 금칙어 필터(C15)와 강좌별 금칙어 표 읽기·복사.

- `ChatFilter`: 본문을 받아 거절 이유 또는 `None`을 돌려주는 인터페이스 하나. 지금 구현(`WordFilter`)은 금칙어 부분 일치뿐이다.
  AI·정규식 필터는 이 자리에 끼우면 된다(만들지 않는다).
- 일치는 NFC로 맞추고 `casefold`한 본문에 같은 정리를 한 낱말(`word_key`)이 부분 문자열로 들어 있는지 본다.
  등록 순서(`id`)대로 보고 첫 일치의 **원래 낱말**을 돌려준다. 공백·자모 분리·비슷한 글자 우회는 막지 못한다(스펙이 범위 밖으로 확정,
  plan 위험 13). 오탐은 즉시 삭제 경로로 푼다(AC17).
- 낱말은 요청마다 DB에서 읽는다(최대 100개). 캐시가 없어 추가·삭제가 바로 적용된다(AC17).
"""

import sqlite3
import unicodedata
from collections.abc import Iterable
from typing import Protocol

REFUSED = "보낼 수 없는 표현('{word}')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요."
MAX_WORDS = 100


class ChatFilter(Protocol):
    def refuse(self, body: str) -> str | None:
        """거절하면 화면에 보일 이유, 통과하면 None."""


def word_key(text: str) -> str:
    """비교용 열쇠: NFC로 맞추고 대소문자를 접는다(`casefold`). 접은 뒤에 다시 NFC로 맞춘다(`ß` → `ss` 같은 경우)."""
    return unicodedata.normalize("NFC", unicodedata.normalize("NFC", text).casefold())


class WordFilter:
    """등록된 `(원래 낱말, word_key)` 목록의 부분 문자열 일치."""

    def __init__(self, words: Iterable[tuple[str, str]]):
        self.words = list(words)

    def refuse(self, body: str) -> str | None:
        if not self.words:
            return None
        text = word_key(body)
        for word, key in self.words:
            if key in text:
                return REFUSED.format(word=word)
        return None


def live_words(db: sqlite3.Connection, classroom_id: int) -> list[tuple[str, str]]:
    """이 강좌에서 지우지 않은 낱말을 등록 순서로."""
    rows = db.execute(
        "SELECT word, word_key FROM chat_filter_words WHERE classroom_id = ? AND removed_at IS NULL ORDER BY id",
        (classroom_id,),
    ).fetchall()
    return [(r["word"], r["word_key"]) for r in rows]


def screen_message(db: sqlite3.Connection, classroom_id: int, body: str) -> str | None:
    """저장하기 전에 부르는 필터 자리(C15). 거절하면 화면에 보일 이유, 통과하면 None. 쓰기 트랜잭션 안에서 부른다."""
    return WordFilter(live_words(db, classroom_id)).refuse(body)


def copy_chat_words(db: sqlite3.Connection, from_id: int, to_id: int) -> None:
    """분반·복제(AC15): 살아 있는 낱말만 등록 순서대로 새 강좌에 복사한다. 지운 낱말은 가져가지 않는다."""
    db.execute(
        "INSERT INTO chat_filter_words(classroom_id, word, word_key, created_at, created_by_kind, created_by_ref) "
        "SELECT ?, word, word_key, created_at, created_by_kind, created_by_ref FROM chat_filter_words "
        "WHERE classroom_id = ? AND removed_at IS NULL ORDER BY id",
        (to_id, from_id),
    )
