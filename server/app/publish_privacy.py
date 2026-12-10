"""공개 후보의 개인 정보 경고(006 AC13, C3, C7).

보낸 항목의 글·링크와 퀴즈 문제·선택지에서 **이 강좌** 명단의 이름·학번·이메일, 학생 닉네임, 이메일 모양의 글을 찾는다.
찾으면 그 후보에 경고가 붙고(화면에서는 기본 체크 해제), 직접 체크하면 그대로 포함된다.

- 낱말(명단 값)은 요청 안에서 메모리로만 쓰고 저장하지 않는다. 결과는 후보 번호별 참/거짓뿐이라 어떤 낱말이 걸렸는지
  응답에도 없다(plan "개인 정보 경고").
- 비교는 NFC로 맞추고 대소문자와 공백 차이, 폭 없는 문자를 무시한다. 한글은 조사가 붙으므로 부분 문자열로 찾는다.
  영문·숫자만인 낱말(학번, 영문 이름, 이메일 앞부분)은 앞뒤가 영문·숫자가 아닐 때만 걸어 긴 숫자 속 우연을 피한다.
- 한 글자 이름과 3자 미만 학번은 낱말로 쓰지 않는다(거의 모든 글에 걸린다). 대신 이메일 모양 규칙이 따로 본다.
- PDF와 슬라이드 묶음 안의 글은 훑지 않는다(AC13은 글 항목만). PDF는 AC12 확인 상자가 맡는다.
"""

import re
import sqlite3
import unicodedata
from dataclasses import dataclass, field

MIN_NAME = 2
MIN_STUDENT_NO = 3

_EMAIL_SHAPE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
_ASCII_WORD = re.compile(r"[a-z0-9]+")


def _fold(text: str) -> str:
    """NFC, 소문자, 폭 없는·서식 문자 제거, 공백 하나로."""
    text = unicodedata.normalize("NFC", text).casefold()
    text = "".join(ch for ch in text if unicodedata.category(ch) != "Cf")
    return " ".join(text.split())


def _boundary(term: str) -> re.Pattern[str] | None:
    return re.compile(rf"(?<![a-z0-9]){re.escape(term)}(?![a-z0-9])") if _ASCII_WORD.fullmatch(term) else None


@dataclass(frozen=True)
class PrivacyCheck:
    """이 강좌 명단에서 만든 낱말로 글을 검사한다. 낱말은 내보내지 않는다."""

    terms: frozenset[str] = field(default=frozenset(), repr=False)
    nicknames: frozenset[str] = field(default=frozenset(), repr=False)

    def warns(self, *texts: str | None) -> bool:
        for raw in texts:
            if not raw:
                continue
            text = _fold(raw)
            if _EMAIL_SHAPE.search(text):
                return True
            for term in self.terms:
                pattern = _boundary(term)
                if (pattern.search(text) if pattern else term in text):
                    return True
            squeezed = text.replace(" ", "")
            if any(nick.replace(" ", "") in squeezed for nick in self.nicknames):
                return True
        return False


def load_check(db: sqlite3.Connection, classroom_id: int) -> PrivacyCheck:
    """이 강좌의 명단(지운 항목 포함)과 닉네임. 다른 강좌는 읽지 않는다(C5)."""
    terms: set[str] = set()
    for row in db.execute(
        "SELECT student_no, name, email_norm FROM roster_entries WHERE classroom_id = ?", (classroom_id,)
    ):
        name, number, email = _fold(row["name"]), _fold(row["student_no"]), _fold(row["email_norm"])
        if len(name.replace(" ", "")) >= MIN_NAME:
            terms.update({name, name.replace(" ", "")})
        if len(number) >= MIN_STUDENT_NO:
            terms.add(number)
        if email:
            terms.add(email)
    nicknames = {
        _fold(row["nickname"]) for row in db.execute("SELECT nickname FROM memberships WHERE classroom_id = ?", (classroom_id,))
    }
    return PrivacyCheck(frozenset(terms), frozenset(n for n in nicknames if n))


@dataclass(frozen=True)
class CandidateWarnings:
    """후보 번호 → 경고 여부. 낱말은 담지 않는다."""

    items: dict[int, bool]
    quizzes: dict[int, bool]


def candidate_warnings(db: sqlite3.Connection, classroom_id: int, session_id: int) -> CandidateWarnings:
    """회차의 후보(거두지 않은 보낸 항목, 마감한 퀴즈)마다 경고 여부를 계산한다."""
    check = load_check(db, classroom_id)
    items = {
        row["id"]: check.warns(row["body"], row["url"])
        for row in db.execute(
            "SELECT id, body, url FROM session_items WHERE classroom_id = ? AND session_id = ? AND retracted_at IS NULL ORDER BY id",
            (classroom_id, session_id),
        )
    }
    quizzes = {}
    for quiz in db.execute(
        "SELECT id, prompt FROM quizzes WHERE classroom_id = ? AND session_id = ? AND closed_at IS NOT NULL ORDER BY id",
        (classroom_id, session_id),
    ):
        labels = [
            row["label"]
            for row in db.execute(
                "SELECT label FROM quiz_choices WHERE quiz_id = ? AND classroom_id = ?", (quiz["id"], classroom_id)
            )
        ]
        quizzes[quiz["id"]] = check.warns(quiz["prompt"], *labels)
    return CandidateWarnings(items, quizzes)
