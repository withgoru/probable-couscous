-- 006-publish 수업 후 공개 스키마 (plan 데이터 모델).
--
-- 규칙
--  * 모든 표가 강좌 소속이라 classroom_id를 가진다(C5). 회차·연결·시도는 (id, classroom_id …)로
--    같은 강좌 것만 가리킨다.
--  * 이메일·이름·학번·닉네임 열이 없다(C7). 학생을 가리키는 열이 아예 없다. 시도의 선택(selection)에는
--    항목 종류와 번호만 넣고 글은 넣지 않는다(앱이 지킨다). 오류 코드는 글자 없는 코드(소문자와 밑줄)만 받는다.
--  * 저장소 연결, 공개 시도, 공개 결과는 추가만 한다(C6). 공개 상태는 이 기록에서 계산한다(저장하지 않는다).
--    UPDATE와 INSERT OR REPLACE(번호나 고유 색인 충돌로 이전 행을 지우는 길)를 트리거가 막는다.
--  * PDF는 002 묶음처럼 바꾸면 새 행이다. 지움 표시(removed_at)만 빈 값에서 값으로 한 번 바뀐다.
--  * 지우기는 트리거로 막지 않는다. 보관 6개월 정리(purge.py)가 지워야 하고, SQLite 트리거로는 "정리 때만 허용"을
--    만들 수 없다(004·005와 같음). 지우는 코드가 정리뿐임을 테스트(test_publish_schema.py)로 고정한다.
--  * 저장소에 올린 자료는 이 표를 지워도 남는다(spec 오류 표).

-- 회차의 슬라이드 PDF. 파일은 DATA_DIR/pdfs/{classroom_id}/{id}.pdf 에 있다. 올려 둔 것이 곧 공개 후보다.
CREATE TABLE session_pdfs (
    id            INTEGER PRIMARY KEY,
    classroom_id  INTEGER NOT NULL REFERENCES classrooms(id),
    session_id    INTEGER NOT NULL,
    original_name TEXT NOT NULL CHECK (typeof(original_name) = 'text' AND length(trim(original_name)) >= 1 AND length(original_name) <= 255),
    size_bytes    INTEGER NOT NULL CHECK (size_bytes >= 0),
    uploaded_at   TEXT NOT NULL,
    removed_at    TEXT,
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id)
);
-- 회차마다 살아 있는 PDF는 하나
CREATE UNIQUE INDEX session_pdfs_one_live ON session_pdfs(session_id) WHERE removed_at IS NULL;

CREATE TRIGGER session_pdfs_start_alive BEFORE INSERT ON session_pdfs
WHEN NEW.removed_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, 'PDF는 지움 표시 없이만 만들 수 있습니다.');
END;

CREATE TRIGGER session_pdfs_fixed BEFORE UPDATE OF id, classroom_id, session_id, original_name, size_bytes, uploaded_at ON session_pdfs
WHEN NEW.id IS NOT OLD.id OR NEW.classroom_id IS NOT OLD.classroom_id OR NEW.session_id IS NOT OLD.session_id
  OR NEW.original_name IS NOT OLD.original_name OR NEW.size_bytes IS NOT OLD.size_bytes
  OR NEW.uploaded_at IS NOT OLD.uploaded_at
BEGIN
    SELECT RAISE(ABORT, 'PDF는 바꿀 수 없습니다. 바꾸려면 새로 올리세요.');
END;

CREATE TRIGGER session_pdfs_removed_forward_only BEFORE UPDATE OF removed_at ON session_pdfs
WHEN OLD.removed_at IS NOT NULL AND NEW.removed_at IS NOT OLD.removed_at
BEGIN
    SELECT RAISE(ABORT, 'PDF의 지움 표시는 되돌릴 수 없습니다.');
END;

-- 같은 번호로 바꿔치기하거나, 살아 있는 PDF가 있는 회차에 REPLACE로 이전 행을 지우며 끼어들지 못하게
CREATE TRIGGER session_pdfs_no_replace BEFORE INSERT ON session_pdfs
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM session_pdfs WHERE id = NEW.id))
  OR EXISTS (SELECT 1 FROM session_pdfs WHERE session_id = NEW.session_id AND removed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, '살아 있는 PDF를 덮어쓸 수 없습니다. 먼저 지우거나 바꾸기로 올리세요.');
END;

-- 강좌의 저장소 연결 기록(추가만). 지금 연결 = 강좌의 마지막 행이 connect.
-- 끊기 행도 어느 저장소를 끊었는지 담는다. reason='change'는 저장소 바꾸기 때문에 끊은 행이다.
CREATE TABLE publish_links (
    id              INTEGER PRIMARY KEY,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    kind            TEXT NOT NULL CHECK (kind IN ('connect', 'disconnect')),
    installation_id INTEGER NOT NULL,
    repo_id         INTEGER NOT NULL,
    repo_name       TEXT NOT NULL CHECK (typeof(repo_name) = 'text' AND length(repo_name) BETWEEN 3 AND 200
                                         AND repo_name GLOB '*?/?*' AND repo_name NOT GLOB '*/*/*'),
    reason          TEXT CHECK (reason IS NULL OR reason = 'change'),
    created_at      TEXT NOT NULL,
    CHECK (reason IS NULL OR kind = 'disconnect'),
    UNIQUE (id, classroom_id)
);
CREATE INDEX publish_links_by_classroom ON publish_links(classroom_id, id);

-- 공개 시도(추가만). 결과가 없는 시도가 '공개 중'이다. token은 커밋 메시지에 넣는 표식이다(복구에 쓴다).
-- folder는 처음 공개할 때 정한 `published/` 아래 회차 폴더이고, 회차의 모든 시도가 같은 값을 쓴다.
CREATE TABLE publish_attempts (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    session_id   INTEGER NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('publish', 'republish', 'unpublish')),
    link_id      INTEGER NOT NULL,
    folder       TEXT NOT NULL CHECK (folder GLOB 'published/?*' AND folder NOT GLOB '*..*' AND folder NOT GLOB '*\*'
                                      AND length(folder) <= 200),
    selection    TEXT NOT NULL CHECK (json_valid(selection)),  -- 항목 종류와 번호만. 글은 넣지 않는다
    token        TEXT NOT NULL CHECK (length(token) BETWEEN 16 AND 64) UNIQUE,
    created_at   TEXT NOT NULL,
    UNIQUE (id, classroom_id),
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id),
    FOREIGN KEY (link_id, classroom_id) REFERENCES publish_links(id, classroom_id)
);
CREATE INDEX publish_attempts_by_session ON publish_attempts(classroom_id, session_id, id);

-- 공개 결과(추가만). 시도마다 하나. files는 올린 파일 목록 [{path, sha}]이다.
CREATE TABLE publish_results (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    attempt_id   INTEGER NOT NULL UNIQUE,
    outcome      TEXT NOT NULL CHECK (outcome IN ('succeeded', 'failed')),
    commit_sha   TEXT,
    files        TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(files)),
    error_kind   TEXT CHECK (error_kind IS NULL OR (length(error_kind) BETWEEN 1 AND 40 AND error_kind NOT GLOB '*[^a-z_]*')),
    created_at   TEXT NOT NULL,
    CHECK ((outcome = 'succeeded' AND commit_sha IS NOT NULL AND error_kind IS NULL)
        OR (outcome = 'failed' AND commit_sha IS NULL AND error_kind IS NOT NULL)),
    FOREIGN KEY (attempt_id, classroom_id) REFERENCES publish_attempts(id, classroom_id)
);

-- --- 추가만(C6) ------------------------------------------------------------------------------

CREATE TRIGGER publish_links_no_update BEFORE UPDATE ON publish_links
BEGIN
    SELECT RAISE(ABORT, 'publish_links는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER publish_links_no_replace BEFORE INSERT ON publish_links
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM publish_links WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'publish_links는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;

CREATE TRIGGER publish_attempts_no_update BEFORE UPDATE ON publish_attempts
BEGIN
    SELECT RAISE(ABORT, 'publish_attempts는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER publish_attempts_no_replace BEFORE INSERT ON publish_attempts
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM publish_attempts WHERE id = NEW.id))
  OR EXISTS (SELECT 1 FROM publish_attempts WHERE token = NEW.token)
BEGIN
    SELECT RAISE(ABORT, 'publish_attempts는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;

-- 회차의 폴더는 처음 값 그대로다(이름이 바뀌어도 폴더가 옮겨 가지 않는다)
CREATE TRIGGER publish_attempts_same_folder BEFORE INSERT ON publish_attempts
WHEN EXISTS (SELECT 1 FROM publish_attempts WHERE session_id = NEW.session_id AND folder IS NOT NEW.folder)
BEGIN
    SELECT RAISE(ABORT, '한 회차의 폴더는 처음 공개할 때 정한 그대로 씁니다.');
END;

CREATE TRIGGER publish_results_no_update BEFORE UPDATE ON publish_results
BEGIN
    SELECT RAISE(ABORT, 'publish_results는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER publish_results_no_replace BEFORE INSERT ON publish_results
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM publish_results WHERE id = NEW.id))
  OR EXISTS (SELECT 1 FROM publish_results WHERE attempt_id = NEW.attempt_id)
BEGIN
    SELECT RAISE(ABORT, 'publish_results는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;
