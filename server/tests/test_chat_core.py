"""004 T003: 채팅의 계산 함수. 글 정리(AC3), 보내기 속도 제한(AC4), 숨김 상태(AC15), 필터 자리(C15).

DB를 모르는 함수들이라 가짜 시각으로 본다. 화면(T014)도 같은 글 정리 규칙을 쓴다(plan "글 표시").
"""

import unicodedata
from datetime import UTC, datetime, timedelta, timezone

import pytest

from app.chat_core import (
    BODY_ERROR,
    MAX_BODY,
    MAX_RAW,
    SEND_INTERVAL,
    BodyError,
    SendLimiter,
    clean_body,
    is_hidden,
    screen_message,
)

T0 = datetime(2026, 3, 1, 9, tzinfo=UTC)


# --- 글 정리 (AC3) ----------------------------------------------------------------------


def test_body_is_nfc_normalized_and_trimmed():
    nfd = unicodedata.normalize("NFD", "안녕하세요")  # 맥에서 붙여 넣은 한글(자모로 풀림)
    assert len(nfd) > len("안녕하세요")
    assert clean_body(f"  {nfd}\n ") == "안녕하세요"
    assert clean_body("가\n나") == "가\n나"  # 가운데 줄바꿈은 그대로


def test_body_length_counts_code_points_after_cleaning():
    assert MAX_BODY == 200
    assert clean_body("가" * 200) == "가" * 200
    assert clean_body("  " + "가" * 200 + "  ") == "가" * 200  # 앞뒤 공백은 세지 않는다
    nfd_200 = unicodedata.normalize("NFD", "한" * 200)  # 풀린 상태로는 600자지만 NFC로 200자
    assert len(nfd_200) == 600
    assert clean_body(nfd_200) == "한" * 200
    assert len("👍🏽") == 2 and clean_body("👍🏽" * 100) == "👍🏽" * 100  # 보이는 한 글자가 코드 포인트 둘
    family = "👨‍👩‍👧‍👦"
    assert len(family) == 7
    assert clean_body(family * 28) == family * 28  # 196
    for bad in ("가" * 201, "👍🏽" * 100 + "가", family * 29):
        with pytest.raises(BodyError) as err:
            clean_body(bad)
        assert str(err.value) == BODY_ERROR == "글은 1~200자로 써 주세요."


def test_blank_body_is_refused():
    for blank in ("", " ", "\n\t ", "\u3000", "\ufeff", "\u00a0\u2028", "\u2029\r"):
        with pytest.raises(BodyError):
            clean_body(blank)


def test_trim_matches_the_browser_trim():
    # 화면은 String.prototype.trim()으로 센다. 그 규칙(공백 문자 + 줄 끝)과 같게 자른다
    assert clean_body("\ufeff질문\ufeff") == "질문"  # BOM은 브라우저가 자른다
    assert clean_body("\u0085질문") == "\u0085질문"  # NEL은 브라우저가 자르지 않는다(파이썬 strip은 자른다)
    assert clean_body("\x1c질문") == "\x1c질문"
    assert clean_body("\u2028질문\u2029") == "질문"  # 줄 끝은 자른다
    assert clean_body("\u180e질문") == "\u180e질문"  # 몽골 모음 구분자는 이제 공백 문자가 아니다(브라우저도 남긴다)
    assert clean_body("\u200b") == "\u200b"  # 폭 없는 공백은 공백 문자가 아니다(브라우저도 남긴다)


def test_lone_surrogates_are_refused_not_stored():
    # JSON의 "\ud800"는 짝 없는 서로게이트가 되어 DB에 쓸 수 없다(500 대신 형식 오류)
    for bad in ("\ud800가", "가\udfff", "\udc00"):
        with pytest.raises(BodyError):
            clean_body(bad)
    assert clean_body("\U0001f44d") == "\U0001f44d"  # 짝 맞는 문자는 된다


def test_nul_is_refused_not_stored():
    # SQLite length()는 NUL 앞까지만 센다. 표의 CHECK가 500을 내거나 길이 상한이 꺼지므로 형식 오류로 돌려준다
    for bad in ("\x00질문", "질\x00문", "\x00"):
        with pytest.raises(BodyError):
            clean_body(bad)


def test_very_long_input_is_refused_before_normalizing():
    assert MAX_RAW == 2_000
    assert clean_body(" " * (MAX_RAW - 1) + "가") == "가"
    with pytest.raises(BodyError):
        clean_body(" " * MAX_RAW + "가")


def test_body_must_be_text():
    for bad in (None, 3, b"bytes"):
        with pytest.raises(BodyError):
            clean_body(bad)  # type: ignore[arg-type]


# --- 보내기 속도 제한 (AC4) --------------------------------------------------------------


def test_same_student_can_send_once_every_three_seconds():
    assert SEND_INTERVAL == timedelta(seconds=3)
    limiter = SendLimiter()
    key = (1, 7)
    assert limiter.try_send(key, T0) == 0
    assert limiter.try_send(key, T0 + timedelta(seconds=0.5)) == 3  # 남은 2.5초 → 올림 3
    assert limiter.try_send(key, T0 + timedelta(seconds=2.1)) == 1
    assert limiter.try_send(key, T0 + timedelta(seconds=3)) == 0  # 3초가 지나면 된다
    assert limiter.try_send(key, T0 + timedelta(seconds=4)) == 2


def test_refused_attempt_does_not_extend_the_wait():
    limiter = SendLimiter()
    limiter.try_send("k", T0)
    for s in (0.5, 1.0, 2.0, 2.9):
        assert limiter.try_send("k", T0 + timedelta(seconds=s)) > 0
    assert limiter.try_send("k", T0 + timedelta(seconds=3)) == 0


def test_release_gives_the_slot_back_when_saving_fails():
    limiter = SendLimiter()
    assert limiter.try_send("k", T0) == 0
    limiter.release("k", T0)
    assert limiter.try_send("k", T0 + timedelta(seconds=0.1)) == 0  # 저장하지 못한 보내기는 세지 않는다
    limiter.release("k", T0)  # 다른 시각의 기록은 되돌리지 않는다
    assert limiter.try_send("k", T0 + timedelta(seconds=0.2)) == 3


def test_only_one_of_many_simultaneous_sends_gets_through():
    # 같은 학생이 동시에 보낸 요청들: 확인과 기록이 한 잠금 안이라 하나만 지나간다
    import threading

    limiter = SendLimiter()
    results: list[int] = []
    start = threading.Barrier(20)

    def send() -> None:
        start.wait()
        results.append(limiter.try_send("k", T0))

    threads = [threading.Thread(target=send) for _ in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == [0] + [3] * 19


def test_limiter_works_with_any_utc_offset():
    kst = timezone(timedelta(hours=9))
    limiter = SendLimiter()
    assert limiter.try_send("k", T0) == 0
    assert limiter.try_send("k", (T0 + timedelta(seconds=1)).astimezone(kst)) == 2


def test_each_member_and_classroom_is_counted_separately():
    limiter = SendLimiter()
    assert limiter.try_send((1, 7), T0) == 0
    assert limiter.try_send((1, 8), T0) == 0
    assert limiter.try_send((2, 7), T0) == 0


def test_limiter_forgets_old_senders():
    # 수업 내내 쌓이지 않는다(메모리)
    limiter = SendLimiter()
    for n in range(100):
        limiter.try_send(n, T0)
    limiter.try_send("later", T0 + timedelta(seconds=10))
    assert limiter.size() == 1


# --- 숨김 상태 (AC15, C6) ---------------------------------------------------------------


def test_hidden_state_is_the_last_moderation_record():
    assert is_hidden([]) is False
    assert is_hidden(["hide"]) is True
    assert is_hidden(["hide", "restore"]) is False
    assert is_hidden(["hide", "restore", "hide"]) is True
    assert is_hidden(iter(["restore"])) is False  # 차례대로 받는다(번호 순)
    with pytest.raises(ValueError):
        is_hidden(["hide", "delete"])


# --- 필터 자리 (C15, 005) ---------------------------------------------------------------


def test_screen_message_passes_everything_for_now():
    for body in ("질문 있어요", "욕설처럼 보이는 글", "http://example.com"):
        assert screen_message(body) is None
