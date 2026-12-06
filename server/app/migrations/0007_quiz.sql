-- 005-quiz-min 퀴즈 스키마 (plan 데이터 모델).
--
-- 규칙
--  * 모든 표가 강좌 소속이라 classroom_id를 가진다(C5). 회차·퀴즈·선택지·멤버십은 (id, classroom_id …)로
--    같은 강좌 것만 가리킨다.
--  * 이메일·이름·학번·닉네임 열이 없다(C7). 응답은 멤버십 번호로만 학생을 가리킨다.
--  * 퀴즈와 선택지는 수업 준비물이다. 열기 전에는 고치고 지울 수 있고, 한 번 연 뒤에는 문제·선택지·정답을
--    바꿀 수 없다(AC5, 아래 트리거). 열기·마감 시각은 빈 값에서 값으로 한 번만 채운다.
--  * 응답은 추가만 한다(C6). 답을 바꾸면 새 행이고, 최종 답은 학생마다 가장 큰 번호의 행이다(AC29).
--    응답은 열린 퀴즈에만 들어간다(마감 뒤 도착한 답은 받지 않는다, 오류 표).
--  * 지우기는 트리거로 막지 않는다. 보관 6개월 정리(purge.py)가 연 퀴즈도 지워야 하고, SQLite 트리거로는
--    "정리 때만 허용"을 만들 수 없다(004와 같음). 지우는 코드가 정리와 "연 적 없는 퀴즈 지우기" 처리기뿐임을
--    테스트(test_quiz_schema.py)로 고정한다.
--  * 글 길이는 앱이 NFC로 정규화하고 앞뒤 공백을 뺀 뒤 코드 포인트로 센다(004 규칙). DB는 SQLite length()
--    (코드 포인트)로 같은 범위를 한 번 더 막는다. 문제 1~300, 선택지 1~100, 단답 1~100.

-- 퀴즈(문항 하나). 목록 순서는 id(만든 순서, AC1).
CREATE TABLE quizzes (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('choice', 'short')),
    prompt       TEXT NOT NULL CHECK (typeof(prompt) = 'text' AND length(trim(prompt)) >= 1 AND length(prompt) <= 300),
    created_at   TEXT NOT NULL,
    opened_at    TEXT,
    closed_at    TEXT,
    closed_by    TEXT CHECK (closed_by IN ('professor', 'session_end')),
    -- 마감은 연 퀴즈만, 마감 시각과 마감한 쪽은 함께 채운다. 시각 비교는 julianday로(004와 같음)
    CHECK (closed_at IS NULL OR opened_at IS NOT NULL),
    CHECK ((closed_at IS NULL) = (closed_by IS NULL)),
    CHECK (closed_at IS NULL OR julianday(closed_at) >= julianday(opened_at)),
    UNIQUE (id, classroom_id),
    UNIQUE (id, classroom_id, session_id),  -- 응답이 같은 강좌·회차의 퀴즈를 가리키게
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id)
);
CREATE INDEX quizzes_by_session ON quizzes(session_id, id);
-- 한 회차에 열린 퀴즈는 하나뿐이다(AC8). 동시에 두 번 열어도 DB가 하나만 받는다
CREATE UNIQUE INDEX quizzes_one_open ON quizzes(session_id) WHERE opened_at IS NOT NULL AND closed_at IS NULL;

-- 객관식 선택지. 자리 0~4(선택지 2~5개), 정답 표시 0/1. 퀴즈마다 정답 하나는 처리기가 확인한다
-- (SQLite CHECK로 행 사이 조건을 걸 수 없다).
CREATE TABLE quiz_choices (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    quiz_id      INTEGER NOT NULL,
    position     INTEGER NOT NULL CHECK (position BETWEEN 0 AND 4),
    label        TEXT NOT NULL CHECK (typeof(label) = 'text' AND length(trim(label)) >= 1 AND length(label) <= 100),
    is_correct   INTEGER NOT NULL DEFAULT 0 CHECK (is_correct IN (0, 1)),
    UNIQUE (quiz_id, position),
    UNIQUE (id, quiz_id),  -- 응답의 선택지가 그 퀴즈의 것이게
    FOREIGN KEY (quiz_id, classroom_id) REFERENCES quizzes(id, classroom_id)
);

-- 응답(추가만). 객관식은 choice_id, 단답은 text 하나만. client_key는 누름마다의 난수(다시 누른 답을 알아본다).
CREATE TABLE quiz_answers (
    id            INTEGER PRIMARY KEY,
    classroom_id  INTEGER NOT NULL REFERENCES classrooms(id),
    session_id    INTEGER NOT NULL,
    quiz_id       INTEGER NOT NULL,
    membership_id INTEGER NOT NULL,
    choice_id     INTEGER,
    text          TEXT CHECK (text IS NULL OR (typeof(text) = 'text' AND length(trim(text)) >= 1 AND length(text) <= 100)),
    client_key    TEXT NOT NULL CHECK (length(client_key) BETWEEN 1 AND 64),
    created_at    TEXT NOT NULL,
    CHECK ((choice_id IS NULL) <> (text IS NULL)),
    FOREIGN KEY (quiz_id, classroom_id, session_id) REFERENCES quizzes(id, classroom_id, session_id),
    FOREIGN KEY (choice_id, quiz_id) REFERENCES quiz_choices(id, quiz_id),
    FOREIGN KEY (membership_id, classroom_id) REFERENCES memberships(id, classroom_id)
);
-- 같은 학생의 같은 누름은 한 번만 기록한다(오류 표 "다시 눌러도 응답은 하나로 센다")
CREATE UNIQUE INDEX quiz_answers_one_press ON quiz_answers(quiz_id, membership_id, client_key);
-- 학생마다 마지막 행(최종 답)을 찾는다
CREATE INDEX quiz_answers_latest ON quiz_answers(quiz_id, membership_id, id);

-- 회차에서 프로젝터·학생 화면에 보이는 퀴즈(AC13). 열기는 (그 퀴즈, 0), 결과 보이기는 (그 퀴즈, 1), 내리기는 (NULL, 0).
-- 상태 표이고 바꾼 기록은 events에 쌓는다. ADD COLUMN에는 여러 열 외래 키를 걸 수 없어 아래 트리거가 확인한다.
ALTER TABLE class_sessions ADD COLUMN quiz_shown_id INTEGER;
ALTER TABLE class_sessions ADD COLUMN quiz_result_shown INTEGER NOT NULL DEFAULT 0
    CHECK (quiz_result_shown IN (0, 1));

-- --- 퀴즈: 연 뒤에는 그대로, 상태는 한 방향으로 ---------------------------------------------

CREATE TRIGGER quizzes_identity_fixed BEFORE UPDATE OF id, classroom_id, session_id, created_at ON quizzes
WHEN NEW.id IS NOT OLD.id OR NEW.classroom_id IS NOT OLD.classroom_id OR NEW.session_id IS NOT OLD.session_id
  OR NEW.created_at IS NOT OLD.created_at
BEGIN
    SELECT RAISE(ABORT, '퀴즈의 번호·강좌·회차·만든 시각은 바꿀 수 없습니다.');
END;

-- 퀴즈는 '준비됨'으로만 생긴다. 열기·마감은 처리기가 UPDATE로 채운다(복제 T006도 상태 열을 비운 채 넣는다)
CREATE TRIGGER quizzes_start_ready BEFORE INSERT ON quizzes
WHEN NEW.opened_at IS NOT NULL OR NEW.closed_at IS NOT NULL OR NEW.closed_by IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '퀴즈는 준비됨 상태로만 만들 수 있습니다.');
END;

-- 열기 전 유형 바꾸기: 선택지를 먼저 지우고 단답으로 바꾼다(단답에는 선택지가 없다)
CREATE TRIGGER quizzes_short_has_no_choices BEFORE UPDATE OF kind ON quizzes
WHEN NEW.kind = 'short' AND EXISTS (SELECT 1 FROM quiz_choices WHERE quiz_id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, '단답 퀴즈에는 선택지가 없습니다. 선택지를 먼저 지워 주세요.');
END;

CREATE TRIGGER quizzes_fixed_after_open BEFORE UPDATE OF kind, prompt ON quizzes
WHEN OLD.opened_at IS NOT NULL AND (NEW.kind IS NOT OLD.kind OR NEW.prompt IS NOT OLD.prompt)
BEGIN
    SELECT RAISE(ABORT, '연 퀴즈의 문제와 유형은 바꿀 수 없습니다.');
END;

CREATE TRIGGER quizzes_state_forward_only BEFORE UPDATE OF opened_at, closed_at, closed_by ON quizzes
WHEN (OLD.opened_at IS NOT NULL AND NEW.opened_at IS NOT OLD.opened_at)
  OR (OLD.closed_at IS NOT NULL AND NEW.closed_at IS NOT OLD.closed_at)
  OR (OLD.closed_by IS NOT NULL AND NEW.closed_by IS NOT OLD.closed_by)
BEGIN
    SELECT RAISE(ABORT, '퀴즈의 열기·마감은 되돌릴 수 없습니다.');
END;

-- 퀴즈 번호를 그대로 두고 INSERT OR REPLACE로 바꿔치기하면 UPDATE 트리거를 피한다(0001 events_no_replace와 같은 이유)
CREATE TRIGGER quizzes_no_replace BEFORE INSERT ON quizzes
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM quizzes WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, '퀴즈를 덮어쓸 수 없습니다. 고치려면 열기 전에 고쳐 주세요.');
END;

-- --- 선택지: 객관식에만, 연 퀴즈는 그대로 ---------------------------------------------------

CREATE TRIGGER quiz_choices_choice_kind_only BEFORE INSERT ON quiz_choices
WHEN (SELECT kind FROM quizzes WHERE id = NEW.quiz_id) = 'short'
BEGIN
    SELECT RAISE(ABORT, '단답 퀴즈에는 선택지가 없습니다.');
END;

CREATE TRIGGER quiz_choices_fixed_after_open_insert BEFORE INSERT ON quiz_choices
WHEN (SELECT opened_at FROM quizzes WHERE id = NEW.quiz_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '연 퀴즈의 선택지는 바꿀 수 없습니다.');
END;

CREATE TRIGGER quiz_choices_fixed_after_open_update BEFORE UPDATE ON quiz_choices
WHEN (SELECT opened_at FROM quizzes WHERE id = OLD.quiz_id) IS NOT NULL
  OR (SELECT opened_at FROM quizzes WHERE id = NEW.quiz_id) IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '연 퀴즈의 선택지는 바꿀 수 없습니다.');
END;

CREATE TRIGGER quiz_choices_no_move BEFORE UPDATE OF id, classroom_id, quiz_id ON quiz_choices
WHEN NEW.id IS NOT OLD.id OR NEW.classroom_id IS NOT OLD.classroom_id OR NEW.quiz_id IS NOT OLD.quiz_id
BEGIN
    SELECT RAISE(ABORT, '선택지를 다른 퀴즈로 옮길 수 없습니다.');
END;

-- --- 응답: 추가만, 열린 퀴즈에만, 퀴즈 유형에 맞게 -------------------------------------------

CREATE TRIGGER quiz_answers_open_quiz_only BEFORE INSERT ON quiz_answers
WHEN NOT EXISTS (
    SELECT 1 FROM quizzes WHERE id = NEW.quiz_id AND opened_at IS NOT NULL AND closed_at IS NULL
)
BEGIN
    SELECT RAISE(ABORT, '열린 퀴즈에만 답할 수 있습니다.');
END;

CREATE TRIGGER quiz_answers_match_kind BEFORE INSERT ON quiz_answers
WHEN ((SELECT kind FROM quizzes WHERE id = NEW.quiz_id) = 'choice' AND NEW.choice_id IS NULL)
  OR ((SELECT kind FROM quizzes WHERE id = NEW.quiz_id) = 'short' AND NEW.text IS NULL)
BEGIN
    SELECT RAISE(ABORT, '객관식은 선택지로, 단답은 글로 답합니다.');
END;

CREATE TRIGGER quiz_answers_no_update BEFORE UPDATE ON quiz_answers
BEGIN
    SELECT RAISE(ABORT, 'quiz_answers는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER quiz_answers_no_replace BEFORE INSERT ON quiz_answers
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM quiz_answers WHERE id = NEW.id))
  OR EXISTS (
        SELECT 1 FROM quiz_answers
        WHERE quiz_id = NEW.quiz_id AND membership_id = NEW.membership_id AND client_key = NEW.client_key)
BEGIN
    SELECT RAISE(ABORT, 'quiz_answers는 추가만 가능합니다. 같은 답을 덮어쓸 수 없습니다.');
END;

-- --- 회차의 보이는 퀴즈 ---------------------------------------------------------------------

-- 보이는 퀴즈는 그 회차의 연 퀴즈다(준비됨 퀴즈를 학생에게 미리 보이지 않는다)
CREATE TRIGGER class_sessions_shown_quiz_valid BEFORE UPDATE OF quiz_shown_id ON class_sessions
WHEN NEW.quiz_shown_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM quizzes
    WHERE id = NEW.quiz_shown_id AND session_id = NEW.id AND classroom_id = NEW.classroom_id AND opened_at IS NOT NULL
)
BEGIN
    SELECT RAISE(ABORT, '보이는 퀴즈는 이 회차에서 연 퀴즈여야 합니다.');
END;

-- 결과는 마감한 퀴즈에만 보인다(C4: 열린 퀴즈의 정답과 통계를 내보내지 않는다)
CREATE TRIGGER class_sessions_result_closed_only BEFORE UPDATE OF quiz_shown_id, quiz_result_shown ON class_sessions
WHEN NEW.quiz_result_shown = 1 AND (
    NEW.quiz_shown_id IS NULL
    OR NOT EXISTS (SELECT 1 FROM quizzes WHERE id = NEW.quiz_shown_id AND closed_at IS NOT NULL)
)
BEGIN
    SELECT RAISE(ABORT, '결과는 마감한 퀴즈에만 보일 수 있습니다.');
END;
