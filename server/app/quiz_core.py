"""퀴즈 글 정리와 단답 묶음 열쇠(005 plan '단답 묶음', 스펙 AC3, AC15, AC17). DB를 모른다.

글은 004 채팅과 같은 규칙으로 정리한다: NFC 정규화, 앞뒤 공백 제거(브라우저 `trim()`과 같게), 코드 포인트로 센 길이.
화면도 `글.normalize('NFC').trim()`의 `[...]` 길이로 같은 수를 센다.
"""

from app.chat_core import tidy_text

MAX_PROMPT = 300
MAX_CHOICE = 100
MAX_SHORT = 100

PROMPT_ERROR = "문제는 1~300자로 써 주세요."  # AC3
CHOICE_ERROR = "선택지는 1~100자로 써 주세요."  # AC3
SAME_CHOICE_ERROR = "같은 선택지가 있습니다. 하나를 고쳐 주세요."  # AC3
CORRECT_ERROR = "정답을 하나 골라 주세요."  # AC3. 정답 하나는 처리기(T005)가 본다
EMPTY_ANSWER_ERROR = "답을 고르거나 써 주세요."  # AC17
SHORT_LENGTH_ERROR = "답은 1~100자로 써 주세요."  # AC17

_ASCII_LOWER = str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz")


class QuizTextError(ValueError):
    """글이 비었거나 길다. 메시지는 화면에 그대로 보일 문구이고, `field`·`index`는 어느 칸인지다(422 본문)."""

    def __init__(self, message: str, field: str, index: int | None = None) -> None:
        super().__init__(message)
        self.field = field
        self.index = index


def clean_prompt(raw: str) -> str:
    text = tidy_text(raw)
    if text is None or not 1 <= len(text) <= MAX_PROMPT:
        raise QuizTextError(PROMPT_ERROR, "prompt")
    return text


def clean_choice_labels(raws: list[str]) -> list[str]:
    """선택지 글을 차례로 정리한다. 정리한 뒤 앞 칸과 같은 글이면 뒤 칸에 같은 선택지 문구를 준다.

    선택지 수(2~5)와 정답 하나는 처리기(T005)가 본다. 선택지는 쓴 그대로 보이는 글이라 영문 대소문자가 다르면 다른 선택지다.
    """
    labels: list[str] = []
    for i, raw in enumerate(raws):
        text = tidy_text(raw)
        if text is None or not 1 <= len(text) <= MAX_CHOICE:
            raise QuizTextError(CHOICE_ERROR, "choices", i)
        if text in labels:
            raise QuizTextError(SAME_CHOICE_ERROR, "choices", i)
        labels.append(text)
    return labels


def clean_short_answer(raw: str) -> str:
    """학생의 단답. 비었거나 글이 아니면 "답을 고르거나 써 주세요.", 길거나 저장할 수 없는 글이면 길이 문구(AC17)."""
    if not isinstance(raw, str):
        raise QuizTextError(EMPTY_ANSWER_ERROR, "text")
    text = tidy_text(raw)
    if text is None or len(text) > MAX_SHORT:
        raise QuizTextError(SHORT_LENGTH_ERROR, "text")
    if not text:
        raise QuizTextError(EMPTY_ANSWER_ERROR, "text")
    return text


def short_answer_key(text: str) -> str:
    """단답 묶음의 열쇠. 영문 A~Z만 소문자로 바꾼다(AC15 "영문 대소문자만 다른 답").

    `str.lower`는 그리스·키릴·전각 영문까지 바꾸고 `casefold`는 ß도 바꿔 스펙보다 넓다. 저장한 글은 이미 NFC·앞뒤 공백
    제거를 거쳤다(`clean_short_answer`).
    """
    return text.translate(_ASCII_LOWER)
