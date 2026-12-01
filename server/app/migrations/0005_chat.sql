-- 004-chat-identity 채팅 스키마 (plan 데이터 모델).
--
-- 규칙
--  * 모든 표가 강좌 소속이라 classroom_id를 가진다(C5). 회차·멤버십·글은 (id, classroom_id)로 같은 강좌 것만 가리킨다.
--  * 이메일·이름·학번 열이 없다(C7). 학생 작성자는 멤버십 번호로만 가리킨다. 학번·이름은 작성자 확인 응답을
--    만들 때만 명단에서 읽고 저장하지 않는다(AC28).
--  * 글, 숨김·복원 기록, 작성자 확인 기록은 추가만 한다(C6, 아래 트리거). 숨김 상태는 글마다 마지막 기록이다.
--    지우기는 보관 6개월 정리(purge.py)에서만 한다(사용자 결정, 003과 같음). 정리가 지울 수 있어야 해서 지우기는
--    트리거로 막지 않고, 다른 코드가 지우지 않는 것은 테스트(test_chat_schema.py)로 고정한다.
--  * 공개 대기(5초 범퍼): 학생 글은 visible_at = 보낸 시각 + 5초, 교수 글은 보낸 시각. 학생·프로젝터가 읽는 모든
--    경로가 visible_at으로 거른다. 길이(1~200자)는 앱이 NFC로 정규화하고 앞뒤 공백을 뺀 뒤 코드 포인트로 센다.
--    DB는 SQLite length()(코드 포인트)로 같은 범위를 한 번 더 막는다.

-- 강좌의 채팅 시작 모드(AC11). 1이면 수업을 읽기 전용으로 시작한다. 분반·새 학기 복제가 가져간다.
ALTER TABLE classrooms ADD COLUMN chat_start_read_only INTEGER NOT NULL DEFAULT 0
    CHECK (chat_start_read_only IN (0, 1));

-- 회차의 지금 채팅 상태(상태 표. 바꾼 기록은 events에 쌓는다). 수업 시작이 강좌의 시작 모드로 정한다.
ALTER TABLE class_sessions ADD COLUMN chat_read_only INTEGER NOT NULL DEFAULT 0
    CHECK (chat_read_only IN (0, 1));
ALTER TABLE class_sessions ADD COLUMN chat_on_projector INTEGER NOT NULL DEFAULT 0
    CHECK (chat_on_projector IN (0, 1));

-- 글. 학생 글은 멤버십이, 교수 글은 GitHub 계정이 쓴다. client_key는 누름마다의 난수(다시 누른 글을 알아본다).
CREATE TABLE chat_messages (
    id            INTEGER PRIMARY KEY,
    classroom_id  INTEGER NOT NULL REFERENCES classrooms(id),
    session_id    INTEGER NOT NULL,
    author_kind   TEXT NOT NULL CHECK (author_kind IN ('student', 'professor')),
    membership_id INTEGER,
    github_id     INTEGER,
    body          TEXT NOT NULL CHECK (typeof(body) = 'text' AND length(trim(body)) >= 1 AND length(body) <= 200),
    client_key    TEXT NOT NULL CHECK (length(client_key) BETWEEN 1 AND 64),
    created_at    TEXT NOT NULL,
    visible_at    TEXT NOT NULL,
    CHECK (
        (author_kind = 'student' AND membership_id IS NOT NULL AND github_id IS NULL)
        OR (author_kind = 'professor' AND github_id IS NOT NULL AND membership_id IS NULL)
    ),
    -- 시각 비교는 글자가 아니라 julianday로(앱은 늘 UTC로 쓰지만, 다른 오프셋이 섞여도 틀리지 않게)
    CHECK (julianday(visible_at) >= julianday(created_at)),
    UNIQUE (id, classroom_id, session_id),  -- 숨김·작성자 확인 기록이 같은 강좌·회차의 글을 가리키게
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id),
    FOREIGN KEY (membership_id, classroom_id) REFERENCES memberships(id, classroom_id)
);
-- 같은 작성자의 같은 누름은 한 번만 기록한다(오류 표 "두 번 기록되지 않는다")
CREATE UNIQUE INDEX chat_messages_one_press ON chat_messages(
    session_id, author_kind, coalesce(membership_id, github_id), client_key
);
-- 회차의 공개된 글을 시각 순서로 읽고, 공개 작업이 대기 글을 찾는다
CREATE INDEX chat_messages_by_session ON chat_messages(session_id, visible_at, id);

-- 숨김·복원 기록. 학생 글에만 쓴다. 숨김 상태 = 그 글의 마지막 행이 hide.
CREATE TABLE chat_moderation (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    message_id   INTEGER NOT NULL,
    action       TEXT NOT NULL CHECK (action IN ('hide', 'restore')),
    github_id    INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    FOREIGN KEY (message_id, classroom_id, session_id) REFERENCES chat_messages(id, classroom_id, session_id)
);
CREATE INDEX chat_moderation_latest ON chat_moderation(message_id, id);

-- 작성자 확인 기록(C9). 사유는 다섯 가지 중 하나. 학번·이름·멤버십 번호를 넣지 않는다(AC28).
CREATE TABLE identity_lookups (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    message_id   INTEGER NOT NULL,
    reason       TEXT NOT NULL CHECK (reason IN ('threat', 'harassment', 'self_harm', 'illegal', 'cheating')),
    github_id    INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    FOREIGN KEY (message_id, classroom_id, session_id) REFERENCES chat_messages(id, classroom_id, session_id)
);
CREATE INDEX identity_lookups_by_classroom ON identity_lookups(classroom_id, id);

-- 교수 글은 숨기거나 작성자를 확인하지 않는다(스펙 AC15, AC24)
CREATE TRIGGER chat_moderation_student_only BEFORE INSERT ON chat_moderation
WHEN (SELECT author_kind FROM chat_messages WHERE id = NEW.message_id) = 'professor'
BEGIN
    SELECT RAISE(ABORT, '숨김·복원은 학생 글에만 기록합니다.');
END;

CREATE TRIGGER identity_lookups_student_only BEFORE INSERT ON identity_lookups
WHEN (SELECT author_kind FROM chat_messages WHERE id = NEW.message_id) = 'professor'
BEGIN
    SELECT RAISE(ABORT, '작성자 확인은 학생 글에만 기록합니다.');
END;

CREATE TRIGGER chat_messages_no_update BEFORE UPDATE ON chat_messages
BEGIN
    SELECT RAISE(ABORT, 'chat_messages는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER chat_moderation_no_update BEFORE UPDATE ON chat_moderation
BEGIN
    SELECT RAISE(ABORT, 'chat_moderation은 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER identity_lookups_no_update BEFORE UPDATE ON identity_lookups
BEGIN
    SELECT RAISE(ABORT, 'identity_lookups는 추가만 가능합니다. 수정할 수 없습니다.');
END;

-- INSERT OR REPLACE는 겹치는 행을 지우고 다시 넣어 UPDATE 트리거를 피한다(0001 events_no_replace와 같은 이유).
-- 번호나 고유 키(같은 누름)가 겹치는 삽입을 트리거로 먼저 막는다. 오류는 sqlite3.IntegrityError로 올라간다.
CREATE TRIGGER chat_messages_no_replace BEFORE INSERT ON chat_messages
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_messages WHERE id = NEW.id))
  OR EXISTS (
        SELECT 1 FROM chat_messages
        WHERE session_id = NEW.session_id AND author_kind = NEW.author_kind
          AND coalesce(membership_id, github_id) = coalesce(NEW.membership_id, NEW.github_id)
          AND client_key = NEW.client_key)
BEGIN
    SELECT RAISE(ABORT, 'chat_messages는 추가만 가능합니다. 같은 글을 덮어쓸 수 없습니다.');
END;

CREATE TRIGGER chat_moderation_no_replace BEFORE INSERT ON chat_moderation
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_moderation WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'chat_moderation은 추가만 가능합니다. 기록을 덮어쓸 수 없습니다.');
END;

CREATE TRIGGER identity_lookups_no_replace BEFORE INSERT ON identity_lookups
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM identity_lookups WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'identity_lookups는 추가만 가능합니다. 기록을 덮어쓸 수 없습니다.');
END;
