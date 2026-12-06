"""채팅의 계산 함수(004 plan "기술 선택과 근거", "확장 지점"). DB를 모르고, 시각은 부르는 쪽이 넘긴다.

- 글 정리: NFC로 정규화하고 앞뒤 공백을 뺀 뒤 코드 포인트로 1~200자(AC3). 화면(T014)은
  `글.normalize('NFC').trim()`의 `[...]` 길이로 같은 수를 센다. 그래서 자르는 공백도 브라우저의 `trim()`과 같게 둔다
  (파이썬 `str.strip()`은 NEL(U+0085)과 정보 구분 문자도 자르고 BOM(U+FEFF)은 자르지 않아 서로 어긋난다).
- 보내기 속도 제한: 같은 강좌·멤버십은 3초에 한 번(AC4). 메모리에만 둔다(003 틀린 코드 제한기와 같은 자리).
  프로세스 하나 기준이다(확정 스택이 단일 프로세스). 학생에게만 쓴다(교수는 제한 없음, AC14).
- 숨김 상태: 글마다 관리 기록의 마지막 행(C6). 상태 열을 고치지 않는다.
- 필터 자리: 005의 금칙어·승인제가 들어올 함수 하나(C15). 지금은 늘 통과시킨다.
"""

import math
import threading
import unicodedata
from collections.abc import Hashable, Iterable
from datetime import datetime, timedelta

MAX_BODY = 200
# NFC를 돌리기 전에 받는 글의 상한. 정상 입력(200자에 앞뒤 공백)보다 넉넉하고, 아주 긴 요청에 정규화를 돌리지 않게 한다
MAX_RAW = 2_000
BODY_ERROR = "글은 1~200자로 써 주세요."  # 스펙 AC3
SEND_INTERVAL = timedelta(seconds=3)  # 스펙 AC4

# 브라우저 String.prototype.trim()이 자르는 문자: 공백 문자(탭, VT, FF, 스페이스, NBSP, BOM, Zs 범주)와 줄 끝
_JS_WHITESPACE = (
    "\u0009\u000b\u000c  ﻿"
    "              　"
    "\u000a\u000d  "
)


class BodyError(ValueError):
    """글이 비었거나 길다. 메시지는 화면에 그대로 보일 문구다."""


def tidy_text(raw: object) -> str | None:
    """NFC로 정규화하고 앞뒤 공백(브라우저 `trim()`과 같게)을 뺀 글. 길이는 부르는 쪽이 센다.

    글이 아니거나, 정규화 전 상한(`MAX_RAW`)보다 길거나, 짝 없는 서로게이트(JSON의 "\\ud800")나 NUL이 있으면 None이다.
    서로게이트는 UTF-8로 저장할 수 없다(DB가 500을 낸다). 005 퀴즈 글 정리도 이 함수를 쓴다.
    """
    if not isinstance(raw, str) or len(raw) > MAX_RAW:
        return None
    text = unicodedata.normalize("NFC", raw).strip(_JS_WHITESPACE)
    if any("\ud800" <= ch <= "\udfff" for ch in text):
        return None
    # NUL은 SQLite length()가 그 앞까지만 세어 표의 길이 CHECK가 500을 내거나 상한이 꺼진다(005 T004 리뷰)
    if "\x00" in text:
        return None
    return text


def clean_body(raw: str) -> str:
    """저장할 글. NFC로 정규화하고 앞뒤 공백을 뺀다. 1~200자(코드 포인트)가 아니면 `BodyError`."""
    body = tidy_text(raw)
    if body is None or not 1 <= len(body) <= MAX_BODY:
        raise BodyError(BODY_ERROR)
    return body


class SendLimiter:
    """키(강좌, 멤버십)마다 마지막으로 보낸 시각을 기억한다. 여러 요청 스레드에서 함께 쓴다."""

    def __init__(self) -> None:
        self._last: dict[Hashable, datetime] = {}
        self._lock = threading.Lock()

    def try_send(self, key: Hashable, now: datetime) -> int:
        """보내도 되면 지금을 기록하고 0, 아니면 남은 초(올림). 거절된 시도는 기다림을 늘리지 않는다.

        확인과 기록을 한 잠금 안에서 한다. 따로 하면 같은 학생이 동시에 보낸 두 요청이 모두 지나간다.
        """
        with self._lock:
            self._forget_old(now)
            last = self._last.get(key)
            if last is not None:
                left = (last + SEND_INTERVAL - now).total_seconds()
                if left > 0:
                    return math.ceil(left)
            self._last[key] = now
            return 0

    def release(self, key: Hashable, at: datetime) -> None:
        """`try_send`가 `at`에 기록한 보내기를 되돌린다(저장하지 못했을 때). 그사이 다른 보내기가 기록됐으면 그대로 둔다.

        처리기는 다른 거절(길이, 읽기 전용, 진행 중 아님, 같은 누름 다시 보내기)을 모두 본 뒤 저장 바로 앞에서
        `try_send`를 부른다. 그 뒤 저장이 실패하면 이것으로 3초를 돌려준다(T005).
        """
        with self._lock:
            if self._last.get(key) == at:
                del self._last[key]

    def size(self) -> int:
        with self._lock:
            return len(self._last)

    def _forget_old(self, now: datetime) -> None:
        cutoff = now - SEND_INTERVAL
        for key in [k for k, t in self._last.items() if t <= cutoff]:
            del self._last[key]


def is_hidden(actions: Iterable[str]) -> bool:
    """한 글의 관리 기록(`hide`/`restore`)을 기록 순서(번호 순)로 받아, 지금 숨겨져 있는지. 마지막 기록이 정한다."""
    hidden = False
    for action in actions:
        if action == "hide":
            hidden = True
        elif action == "restore":
            hidden = False
        else:
            raise ValueError(f"모르는 관리 기록입니다: {action!r}")
    return hidden


def screen_message(body: str) -> str | None:
    """저장하기 전에 부르는 필터 자리(C15). 거절하면 화면에 보일 이유, 통과하면 None. 005에서 채운다."""
    return None
