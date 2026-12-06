"""005 퀴즈: 수업 준비물로서의 퀴즈와 선택지.

이 파일은 퀴즈 표를 지울 수 있는 두 곳 가운데 하나다(다른 하나는 보관 6개월 정리 `purge.py`).
여기서는 연 적 없는 퀴즈와 그 선택지만 지운다. 응답은 지우지 않는다(C6, `test_quiz_schema.py`의 소스 검사).
"""

import sqlite3


def delete_unopened_session_quizzes(db: sqlite3.Connection, classroom_id: int, session_id: int) -> None:
    """한 번도 시작하지 않은 회차를 지울 때 그 회차의 퀴즈를 함께 지운다(사용자 결정 2026-12-06).

    시작하지 않은 회차에는 연 퀴즈와 응답이 없다. 혹시 연 퀴즈가 있으면 남겨 두어,
    회차 지우기가 외래 키에 막혀 되돌려지게 한다(응답이 있는 기록을 지우지 않는다).
    부른 쪽의 쓰기 트랜잭션 안에서 부른다.
    """
    unopened = "SELECT id FROM quizzes WHERE session_id = ? AND classroom_id = ? AND opened_at IS NULL"
    db.execute(
        f"DELETE FROM quiz_choices WHERE classroom_id = ? AND quiz_id IN ({unopened})",
        (classroom_id, session_id, classroom_id),
    )
    db.execute(
        "DELETE FROM quizzes WHERE session_id = ? AND classroom_id = ? AND opened_at IS NULL",
        (session_id, classroom_id),
    )
