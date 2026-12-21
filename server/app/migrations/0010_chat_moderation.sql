-- migrate: foreign_keys=off
-- 007-chat-moderation 채팅 보강 스키마 (plan "데이터 모델 변경" 0010).
--
--  1. 채팅 모드를 3단 문자열 하나로(free / approval / read_only). 004의 불리언 열 둘은 값을 옮기고 지운다.
--  2. 행위자 일반화: 조교가 하는 운영 행동을 남길 수 있게 events, attendance_marks, attendance_decisions,
--     chat_moderation, chat_messages의 CHECK·열을 고친다. CHECK를 바꾸려면 표를 다시 만들어야 해서
--     0003처럼 새 표를 만들고 옮긴 뒤 이름을 바꾼다(번호와 모든 행을 그대로 옮긴다, 추가만 트리거와 색인은 다시 만든다).
--     외래 키는 끄고 돌린다(첫 줄 표시, db.migrate가 끝나기 전에 foreign_key_check로 확인한다).
--  3. 공개 순서 기록 chat_listing(추가만): 글마다 마지막 행이 공개 상태(post / hold / approve), 행 번호가 목록 순서(seq).
--  4. 강좌별 금칙어 chat_filter_words(지우기는 removed_at만).
--
-- 규칙
--  * 새 표는 모두 classroom_id를 가진다(C5). 이메일·이름 열이 없다(C7). 조교는 번호(assistant_id)로만 가리킨다.
--  * 기록 표는 추가만 한다(C6). 지우기는 보관 6개월 정리(purge.py)에서만 한다. 그래서 DELETE는 트리거로 막지 않는다.
--  * SQLite는 삭제한 표를 참조하는 트리거가 있으면 RENAME을 거절한다. chat_messages를 참조하는 트리거는
--    표를 다시 만들기 전에 지우고 끝에 다시 만든다.

-- ===== 1. 채팅 모드 =====

ALTER TABLE classrooms ADD COLUMN chat_start_mode TEXT NOT NULL DEFAULT 'free'
    CHECK (chat_start_mode IN ('free', 'approval', 'read_only'));
UPDATE classrooms SET chat_start_mode = 'read_only' WHERE chat_start_read_only = 1;
ALTER TABLE classrooms DROP COLUMN chat_start_read_only;

ALTER TABLE class_sessions ADD COLUMN chat_mode TEXT NOT NULL DEFAULT 'free'
    CHECK (chat_mode IN ('free', 'approval', 'read_only'));
UPDATE class_sessions SET chat_mode = 'read_only' WHERE chat_read_only = 1;
ALTER TABLE class_sessions DROP COLUMN chat_read_only;

-- ===== 2. 행위자 일반화 =====

-- --- chat_messages: 작성자 종류에 조교 추가(assistant_id는 외래 키가 없다: events.actor_ref와 같은 이유로 정리 순서에 묶이지 않는다)

DROP TRIGGER chat_moderation_student_only;
DROP TRIGGER identity_lookups_student_only;

CREATE TABLE chat_messages_new (
    id            INTEGER PRIMARY KEY,
    classroom_id  INTEGER NOT NULL REFERENCES classrooms(id),
    session_id    INTEGER NOT NULL,
    author_kind   TEXT NOT NULL CHECK (author_kind IN ('student', 'professor', 'assistant')),
    membership_id INTEGER,
    github_id     INTEGER,
    assistant_id  INTEGER,
    body          TEXT NOT NULL CHECK (typeof(body) = 'text' AND length(trim(body)) >= 1 AND length(body) <= 200),
    client_key    TEXT NOT NULL CHECK (length(client_key) BETWEEN 1 AND 64),
    created_at    TEXT NOT NULL,
    visible_at    TEXT NOT NULL,
    CHECK (
        (author_kind = 'student' AND membership_id IS NOT NULL AND github_id IS NULL AND assistant_id IS NULL)
        OR (author_kind = 'professor' AND github_id IS NOT NULL AND membership_id IS NULL AND assistant_id IS NULL)
        OR (author_kind = 'assistant' AND assistant_id IS NOT NULL AND membership_id IS NULL AND github_id IS NULL)
    ),
    -- 시각 비교는 글자가 아니라 julianday로(앱은 늘 UTC로 쓰지만, 다른 오프셋이 섞여도 틀리지 않게)
    CHECK (julianday(visible_at) >= julianday(created_at)),
    UNIQUE (id, classroom_id, session_id),  -- 숨김·공개 순서·작성자 확인 기록이 같은 강좌·회차의 글을 가리키게
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id),
    FOREIGN KEY (membership_id, classroom_id) REFERENCES memberships(id, classroom_id)
);

INSERT INTO chat_messages_new (id, classroom_id, session_id, author_kind, membership_id, github_id, body, client_key,
                               created_at, visible_at)
SELECT id, classroom_id, session_id, author_kind, membership_id, github_id, body, client_key, created_at, visible_at
  FROM chat_messages;

DROP TABLE chat_messages;
ALTER TABLE chat_messages_new RENAME TO chat_messages;

-- 같은 작성자의 같은 누름은 한 번만 기록한다. 작성자 번호 공간(멤버십, 교수 계정, 조교)이 같은 수여도 종류가 키에 있어 서로 막지 않는다
CREATE UNIQUE INDEX chat_messages_one_press ON chat_messages(
    session_id, author_kind, coalesce(membership_id, github_id, assistant_id), client_key
);
CREATE INDEX chat_messages_by_session ON chat_messages(session_id, visible_at, id);
CREATE INDEX chat_messages_session_order ON chat_messages(session_id, id);

CREATE TRIGGER chat_messages_no_update BEFORE UPDATE ON chat_messages
BEGIN
    SELECT RAISE(ABORT, 'chat_messages는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER chat_messages_no_replace BEFORE INSERT ON chat_messages
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_messages WHERE id = NEW.id))
  OR EXISTS (
        SELECT 1 FROM chat_messages
        WHERE session_id = NEW.session_id AND author_kind = NEW.author_kind
          AND coalesce(membership_id, github_id, assistant_id)
              = coalesce(NEW.membership_id, NEW.github_id, NEW.assistant_id)
          AND client_key = NEW.client_key)
BEGIN
    SELECT RAISE(ABORT, 'chat_messages는 추가만 가능합니다. 같은 글을 덮어쓸 수 없습니다.');
END;

-- --- chat_moderation: github_id → 행위자 종류 + 번호(교수는 github_id, 조교는 조교 번호)

CREATE TABLE chat_moderation_new (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    message_id   INTEGER NOT NULL,
    action       TEXT NOT NULL CHECK (action IN ('hide', 'restore')),
    actor_kind   TEXT NOT NULL CHECK (actor_kind IN ('professor', 'assistant')),
    actor_ref    INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    FOREIGN KEY (message_id, classroom_id, session_id) REFERENCES chat_messages(id, classroom_id, session_id)
);

INSERT INTO chat_moderation_new (id, classroom_id, session_id, message_id, action, actor_kind, actor_ref, created_at)
SELECT id, classroom_id, session_id, message_id, action, 'professor', github_id, created_at FROM chat_moderation;

DROP TABLE chat_moderation;
ALTER TABLE chat_moderation_new RENAME TO chat_moderation;

CREATE INDEX chat_moderation_latest ON chat_moderation(message_id, id);

CREATE TRIGGER chat_moderation_no_update BEFORE UPDATE ON chat_moderation
BEGIN
    SELECT RAISE(ABORT, 'chat_moderation은 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER chat_moderation_no_replace BEFORE INSERT ON chat_moderation
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_moderation WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'chat_moderation은 추가만 가능합니다. 기록을 덮어쓸 수 없습니다.');
END;

-- 학생 글만 숨기고 작성자를 확인한다. 교수 글뿐 아니라 조교 글도 DB가 거절한다(C9)
CREATE TRIGGER chat_moderation_student_only BEFORE INSERT ON chat_moderation
WHEN (SELECT author_kind FROM chat_messages WHERE id = NEW.message_id) != 'student'
BEGIN
    SELECT RAISE(ABORT, '숨김·복원은 학생 글에만 기록합니다.');
END;

CREATE TRIGGER identity_lookups_student_only BEFORE INSERT ON identity_lookups
WHEN (SELECT author_kind FROM chat_messages WHERE id = NEW.message_id) != 'student'
BEGIN
    SELECT RAISE(ABORT, '작성자 확인은 학생 글에만 기록합니다.');
END;

-- --- events: 행위자 종류에 조교 추가

CREATE TABLE events_new (
    id                      INTEGER PRIMARY KEY,
    classroom_id            INTEGER NOT NULL REFERENCES classrooms(id),
    type                    TEXT NOT NULL,
    actor_kind              TEXT NOT NULL CHECK (actor_kind IN ('professor', 'student', 'system', 'assistant')),
    actor_ref               INTEGER,       -- 교수는 github_id, 학생은 membership_id, 조교는 조교 번호. 외래 키를 두지 않는다
    subject_roster_entry_id INTEGER,       -- 개인정보 정리 뒤에도 기록이 남도록 외래 키를 두지 않는다
    payload                 TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload)),  -- 이메일·이름·학번 금지
    created_at              TEXT NOT NULL
);

INSERT INTO events_new (id, classroom_id, type, actor_kind, actor_ref, subject_roster_entry_id, payload, created_at)
SELECT id, classroom_id, type, actor_kind, actor_ref, subject_roster_entry_id, payload, created_at FROM events;

DROP TABLE events;
ALTER TABLE events_new RENAME TO events;

CREATE INDEX events_by_classroom ON events(classroom_id, id);

CREATE TRIGGER events_no_update BEFORE UPDATE ON events
BEGIN
    SELECT RAISE(ABORT, 'events는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER events_no_delete BEFORE DELETE ON events
BEGIN
    SELECT RAISE(ABORT, 'events는 추가만 가능합니다. 지울 수 없습니다.');
END;

CREATE TRIGGER events_no_replace BEFORE INSERT ON events
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM events WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'events는 추가만 가능합니다. 같은 번호로 덮어쓸 수 없습니다.');
END;

-- --- attendance_marks: 수기 기록은 교수 또는 조교가 한다(코드 출석은 그대로 학생 본인만)

CREATE TABLE attendance_marks_new (
    id              INTEGER PRIMARY KEY,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    session_id      INTEGER NOT NULL,
    roster_entry_id INTEGER NOT NULL,
    membership_id   INTEGER,
    kind            TEXT NOT NULL CHECK (kind IN ('code', 'request_approved', 'manual_present', 'manual_absent')),
    actor_kind      TEXT NOT NULL CHECK (actor_kind IN ('student', 'professor', 'assistant')),
    actor_ref       INTEGER NOT NULL,   -- 학생은 membership_id, 교수는 github_id, 조교는 조교 번호
    request_id      INTEGER,
    client_key      TEXT,               -- 코드 출석을 보낸 화면의 난수. 같은 누름의 재전송을 알아본다
    created_at      TEXT NOT NULL,
    -- 코드 출석은 학생 본인이, 그 밖은 교수 또는 조교가 한다
    CHECK (
        (kind = 'code' AND actor_kind = 'student' AND membership_id IS NOT NULL AND actor_ref = membership_id
            AND client_key IS NOT NULL AND length(client_key) BETWEEN 1 AND 64)
        OR (kind <> 'code' AND actor_kind IN ('professor', 'assistant') AND membership_id IS NULL
            AND client_key IS NULL)
    ),
    CHECK ((kind = 'request_approved') = (request_id IS NOT NULL)),
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id),
    FOREIGN KEY (membership_id, classroom_id) REFERENCES memberships(id, classroom_id),
    FOREIGN KEY (request_id, classroom_id, session_id, roster_entry_id)
        REFERENCES attendance_requests(id, classroom_id, session_id, roster_entry_id)
);

INSERT INTO attendance_marks_new (id, classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind,
                                  actor_ref, request_id, client_key, created_at)
SELECT id, classroom_id, session_id, roster_entry_id, membership_id, kind, actor_kind, actor_ref, request_id,
       client_key, created_at
  FROM attendance_marks;

DROP TABLE attendance_marks;
ALTER TABLE attendance_marks_new RENAME TO attendance_marks;

CREATE UNIQUE INDEX attendance_marks_one_approval ON attendance_marks(request_id) WHERE request_id IS NOT NULL;
CREATE UNIQUE INDEX attendance_marks_one_code ON attendance_marks(session_id, roster_entry_id) WHERE kind = 'code';
CREATE INDEX attendance_marks_latest ON attendance_marks(session_id, roster_entry_id, id);

CREATE TRIGGER attendance_marks_no_update BEFORE UPDATE ON attendance_marks
BEGIN
    SELECT RAISE(ABORT, 'attendance_marks는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER attendance_marks_no_replace BEFORE INSERT ON attendance_marks
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM attendance_marks WHERE id = NEW.id))
  OR (NEW.kind = 'code' AND EXISTS (
        SELECT 1 FROM attendance_marks
        WHERE session_id = NEW.session_id AND roster_entry_id = NEW.roster_entry_id AND kind = 'code'))
  OR (NEW.request_id IS NOT NULL AND EXISTS (SELECT 1 FROM attendance_marks WHERE request_id = NEW.request_id))
BEGIN
    SELECT RAISE(ABORT, 'attendance_marks는 추가만 가능합니다. 같은 기록을 덮어쓸 수 없습니다.');
END;

-- --- attendance_decisions: github_id → 행위자 종류 + 번호

CREATE TABLE attendance_decisions_new (
    request_id   INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    decision     TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
    actor_kind   TEXT NOT NULL CHECK (actor_kind IN ('professor', 'assistant')),
    actor_ref    INTEGER NOT NULL,
    decided_at   TEXT NOT NULL,
    FOREIGN KEY (request_id, classroom_id) REFERENCES attendance_requests(id, classroom_id)
);

INSERT INTO attendance_decisions_new (request_id, classroom_id, decision, actor_kind, actor_ref, decided_at)
SELECT request_id, classroom_id, decision, 'professor', github_id, decided_at FROM attendance_decisions;

DROP TABLE attendance_decisions;
ALTER TABLE attendance_decisions_new RENAME TO attendance_decisions;

CREATE TRIGGER attendance_decisions_no_update BEFORE UPDATE ON attendance_decisions
BEGIN
    SELECT RAISE(ABORT, 'attendance_decisions는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER attendance_decisions_no_replace BEFORE INSERT ON attendance_decisions
WHEN EXISTS (SELECT 1 FROM attendance_decisions WHERE request_id = NEW.request_id)
BEGIN
    SELECT RAISE(ABORT, 'attendance_decisions는 추가만 가능합니다. 처리를 바꿀 수 없습니다.');
END;

-- ===== 3. 공개 순서 기록 =====
-- 글마다 행이 여러 개일 수 있고 마지막 행이 상태다.
--   post    자유 모드·교수·조교 글: 저장과 함께(공개 시각은 chat_messages.visible_at)
--   hold    승인 대기: 승인제에서 보낸 글, 또는 자유→승인제 전환 때 아직 공개 전이던 글
--   approve 승인됨: 이 행의 번호(seq)가 학생·프로젝터 목록의 맨 아래 자리다
-- 숨김은 chat_moderation이 따로 가진다(두 상태는 서로 독립이라 복원이 숨기기 전 상태로 돌아간다).

CREATE TABLE chat_listing (
    id           INTEGER PRIMARY KEY,   -- = seq
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    message_id   INTEGER NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('post', 'hold', 'approve')),
    actor_kind   TEXT NOT NULL CHECK (actor_kind IN ('student', 'professor', 'assistant', 'system')),
    actor_ref    INTEGER,               -- 멤버십·github_id·조교 번호. 시스템 행만 비워 둘 수 있다(이메일 없음, C7)
    created_at   TEXT NOT NULL,
    CHECK (actor_kind = 'system' OR actor_ref IS NOT NULL),
    FOREIGN KEY (message_id, classroom_id, session_id) REFERENCES chat_messages(id, classroom_id, session_id)
);
CREATE INDEX chat_listing_latest ON chat_listing(message_id, id);
CREATE INDEX chat_listing_by_session ON chat_listing(session_id, id);

-- 기존 글에 post 행을 글 번호 순서로 넣는다(공개된 글의 순서가 바뀌지 않는다)
INSERT INTO chat_listing (classroom_id, session_id, message_id, kind, actor_kind, actor_ref, created_at)
SELECT classroom_id, session_id, id, 'post', author_kind, coalesce(membership_id, github_id, assistant_id), created_at
  FROM chat_messages
 ORDER BY id;

CREATE TRIGGER chat_listing_no_update BEFORE UPDATE ON chat_listing
BEGIN
    SELECT RAISE(ABORT, 'chat_listing은 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER chat_listing_no_replace BEFORE INSERT ON chat_listing
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_listing WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'chat_listing은 추가만 가능합니다. 기록을 덮어쓸 수 없습니다.');
END;

-- 전이: post는 글마다 처음 한 번, hold는 처음이거나 post 뒤, approve는 hold 뒤에만(처리기의 판단을 DB가 한 번 더 막는다)
CREATE TRIGGER chat_listing_transition BEFORE INSERT ON chat_listing
WHEN (NEW.kind = 'post' AND EXISTS (SELECT 1 FROM chat_listing WHERE message_id = NEW.message_id))
  OR (NEW.kind = 'hold' AND (SELECT kind FROM chat_listing WHERE message_id = NEW.message_id
                              ORDER BY id DESC LIMIT 1) IN ('hold', 'approve'))
  OR (NEW.kind = 'approve' AND coalesce((SELECT kind FROM chat_listing WHERE message_id = NEW.message_id
                                          ORDER BY id DESC LIMIT 1), '') != 'hold')
BEGIN
    SELECT RAISE(ABORT, 'chat_listing의 전이가 올바르지 않습니다. post는 처음 한 번, 승인은 보류한 글만 합니다.');
END;

-- ===== 4. 강좌별 금칙어 =====
-- 낱말은 정리한 원문(word)과 비교용 열쇠(word_key: NFC + casefold)를 함께 둔다. 지우기는 removed_at만 쓴다(C6).

CREATE TABLE chat_filter_words (
    id              INTEGER PRIMARY KEY,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    word            TEXT NOT NULL CHECK (typeof(word) = 'text' AND length(trim(word)) >= 2 AND length(word) BETWEEN 2 AND 50),
    word_key        TEXT NOT NULL CHECK (typeof(word_key) = 'text' AND length(word_key) >= 1),
    created_at      TEXT NOT NULL,
    created_by_kind TEXT NOT NULL CHECK (created_by_kind = 'professor'),
    created_by_ref  INTEGER NOT NULL,   -- 교수 github_id
    removed_at      TEXT,
    removed_by_ref  INTEGER,
    CHECK ((removed_at IS NULL) = (removed_by_ref IS NULL))
);
-- 지우지 않은 낱말은 강좌 안에서 열쇠가 겹치지 않는다. 지운 뒤에는 같은 낱말을 다시 등록할 수 있다(새 행)
CREATE UNIQUE INDEX chat_filter_words_live ON chat_filter_words(classroom_id, word_key) WHERE removed_at IS NULL;

-- 강좌당 살아 있는 낱말 100개 상한(처리기가 먼저 막고 DB가 한 번 더)
CREATE TRIGGER chat_filter_words_max BEFORE INSERT ON chat_filter_words
WHEN NEW.removed_at IS NULL
 AND (SELECT COUNT(*) FROM chat_filter_words WHERE classroom_id = NEW.classroom_id AND removed_at IS NULL) >= 100
BEGIN
    SELECT RAISE(ABORT, '금칙어는 강좌당 100개까지 등록할 수 있습니다.');
END;

CREATE TRIGGER chat_filter_words_fixed BEFORE UPDATE OF id, classroom_id, word, word_key, created_at,
    created_by_kind, created_by_ref ON chat_filter_words
BEGIN
    SELECT RAISE(ABORT, 'chat_filter_words의 낱말은 고칠 수 없습니다. 지우고 다시 등록해 주세요.');
END;

CREATE TRIGGER chat_filter_words_removal_forward_only BEFORE UPDATE OF removed_at, removed_by_ref ON chat_filter_words
WHEN OLD.removed_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '지운 금칙어는 되살릴 수 없습니다. 다시 등록해 주세요.');
END;

CREATE TRIGGER chat_filter_words_no_replace BEFORE INSERT ON chat_filter_words
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM chat_filter_words WHERE id = NEW.id))
  OR (NEW.removed_at IS NULL AND EXISTS (
        SELECT 1 FROM chat_filter_words
        WHERE classroom_id = NEW.classroom_id AND word_key = NEW.word_key AND removed_at IS NULL))
BEGIN
    SELECT RAISE(ABORT, 'chat_filter_words는 추가만 가능합니다. 같은 낱말을 덮어쓸 수 없습니다.');
END;
