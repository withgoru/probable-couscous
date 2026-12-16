"""강좌를 지울 수 있는지 가르는 두 가지 사실을 SQL 조각으로 준다(001 T042, AC59, AC64).

- 시작했는가: 시작한 회차, 출석 표시, 채팅 글, 퀴즈 응답, 공개 시도 중 하나라도 있다. 이 조각은 읽기만 한다.
- 공개 중인가: 결과가 아직 없는 공개 시도가 있다.

표를 지우는 코드는 `purge.py`뿐이라는 소스 검사(003~006)와 겹치지 않게, 표 이름은 읽는 이 모듈에만 둔다.
조각은 `classrooms c` 별칭을 쓰는 질의 안에 끼워 쓴다.
"""

STARTED_SQL = """(EXISTS (SELECT 1 FROM class_sessions s WHERE s.classroom_id = c.id AND s.first_started_at IS NOT NULL)
        OR EXISTS (SELECT 1 FROM attendance_marks m WHERE m.classroom_id = c.id)
        OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.classroom_id = c.id)
        OR EXISTS (SELECT 1 FROM quiz_answers q WHERE q.classroom_id = c.id)
        OR EXISTS (SELECT 1 FROM publish_attempts a WHERE a.classroom_id = c.id))"""

PUBLISHING_SQL = """EXISTS (SELECT 1 FROM publish_attempts a WHERE a.classroom_id = c.id
                AND NOT EXISTS (SELECT 1 FROM publish_results r
                                 WHERE r.attempt_id = a.id AND r.classroom_id = a.classroom_id))"""
