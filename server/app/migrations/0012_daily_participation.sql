-- 008-daily-participation 스키마 (plan 데이터 모델). 열 둘, 부분 고유 색인 하나, 트리거 둘. 새 표는 없다.
--
-- 규칙
--  * 참여 점수·응답 횟수·응답률은 저장하지 않는다. 출석(attendance_marks)과 응답(quiz_answers)에서 읽을 때마다 계산하는
--    파생 값이다(C6). 그래서 점수 열이 없고, 점수를 쓰는 길도 없다.
--  * 두 열 모두 이미 강좌 소속인 행(classrooms, quizzes)에 붙으므로 C5(강좌 단위 구분)는 그대로다. 이메일·이름 열이 없다(C7).
--  * 퀴즈는 removed_at 없이 행을 지운다(005: 준비됨 퀴즈 지우기, 6개월 정리). 그래서 부분 고유 색인에 "삭제 안 된" 조건이
--    따로 필요 없고, 지정된 준비됨 퀴즈를 지우면 지정도 함께 사라진다(AC3).
--  * 기존 퀴즈 트리거(0007)는 UPDATE OF 목록에 is_daily가 없어 반응하지 않는다. 퀴즈를 준비됨으로만 만드는
--    quizzes_start_ready는 opened_at·closed_at·closed_by만 보므로 is_daily = 1인 복제 INSERT(AC27)를 막지 않는다.

-- 결석 자동 면제 횟수(AC24). 기존 강좌도 2가 된다. 상한 100은 입력 실수를 막으려는 값이다(스펙 미결정 항목)
ALTER TABLE classrooms ADD COLUMN absence_exemption_limit INTEGER NOT NULL DEFAULT 2
    CHECK (absence_exemption_limit BETWEEN 0 AND 100);

-- 오늘의 퀴즈 지정(AC1). 005 퀴즈 가운데 회차마다 최대 하나
ALTER TABLE quizzes ADD COLUMN is_daily INTEGER NOT NULL DEFAULT 0 CHECK (is_daily IN (0, 1));

-- 한 회차에 지정된 퀴즈는 하나뿐이다(AC2). 동시에 두 퀴즈를 지정해도 DB가 하나만 받는다(quizzes_one_open과 같은 방식)
CREATE UNIQUE INDEX quizzes_one_daily ON quizzes(session_id) WHERE is_daily = 1;

-- 연 뒤에는 지정을 바꿀 수 없다(AC3). 같은 값으로 쓰면 통과한다(멱등)
CREATE TRIGGER quizzes_daily_fixed_after_open BEFORE UPDATE OF is_daily ON quizzes
WHEN NEW.is_daily IS NOT OLD.is_daily AND OLD.opened_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '연 퀴즈의 오늘의 퀴즈 지정은 바꿀 수 없습니다.');
END;

-- 끝난 회차의 지정은 바꿀 수 없다(AC3). 처리기가 먼저 막고 DB가 한 번 더 막는다. 준비됨 퀴즈 지우기는 막지 않는다
CREATE TRIGGER quizzes_daily_not_in_ended_session BEFORE UPDATE OF is_daily ON quizzes
WHEN NEW.is_daily IS NOT OLD.is_daily
 AND (SELECT status FROM class_sessions WHERE id = NEW.session_id AND classroom_id = NEW.classroom_id) = 'ended'
BEGIN
    SELECT RAISE(ABORT, '끝난 회차의 오늘의 퀴즈 지정은 바꿀 수 없습니다.');
END;
