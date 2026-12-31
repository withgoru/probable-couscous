-- 012-slidev-repo-sync 소스 저장소 연결, 동기화 기록, 회차 매핑(plan 데이터 모델).
--
-- 규칙
--  * 네 표 모두 classroom_id를 갖고, 연결·실행·회차는 같은 강좌 것만 가리킨다(C5).
--  * 이메일·이름·학번·닉네임 열이 없다(C7). 코드 열은 소문자와 밑줄만 받는다.
--  * 연결, 실행, 항목은 추가만 한다(C6). UPDATE와 INSERT OR REPLACE를 트리거가 막는다.
--    지우기는 막지 않는다. 강좌 삭제와 보관 6개월 정리(purge.py)가 지운다(006과 같음).
--  * 회차 매핑은 기록이 아니라 현재 상태다. 수업 전 회차를 지우면 함께 지워진다.
--  * slidev_sync_items.session_id는 외래 키가 아니다. 기록을 남긴 채 회차를 지울 수 있어야 한다.
--    넣을 때 같은 강좌의 회차인지만 트리거가 확인한다.

-- 강좌의 소스 저장소 연결 기록. 006 publish_links와 같은 모양의 별도 표. 지금 연결 = 마지막 행이 connect.
CREATE TABLE slidev_source_links (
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
CREATE INDEX slidev_source_links_by_classroom ON slidev_source_links(classroom_id, id);

-- 동기화 실행 1건의 요약
CREATE TABLE slidev_sync_runs (
    id              INTEGER PRIMARY KEY,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    link_id         INTEGER NOT NULL,
    commit_sha      TEXT CHECK (commit_sha IS NULL OR (length(commit_sha) = 40 AND commit_sha NOT GLOB '*[^0-9a-f]*')),
    artifact_run_id INTEGER,
    status          TEXT NOT NULL CHECK (status IN ('ok', 'partial', 'failed')),
    added_count     INTEGER NOT NULL DEFAULT 0 CHECK (added_count >= 0),
    updated_count   INTEGER NOT NULL DEFAULT 0 CHECK (updated_count >= 0),
    deferred_count  INTEGER NOT NULL DEFAULT 0 CHECK (deferred_count >= 0),
    blocked_count   INTEGER NOT NULL DEFAULT 0 CHECK (blocked_count >= 0),
    error_kind      TEXT CHECK (error_kind IS NULL OR (length(error_kind) BETWEEN 1 AND 40 AND error_kind NOT GLOB '*[^a-z_]*')),
    created_at      TEXT NOT NULL,
    UNIQUE (id, classroom_id),
    FOREIGN KEY (link_id, classroom_id) REFERENCES slidev_source_links(id, classroom_id)
);
CREATE INDEX slidev_sync_runs_by_classroom ON slidev_sync_runs(classroom_id, id);

-- 실행 안의 회차별 결과
CREATE TABLE slidev_sync_items (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    run_id       INTEGER NOT NULL,
    source_key   TEXT NOT NULL CHECK (typeof(source_key) = 'text' AND length(source_key) BETWEEN 1 AND 200),
    session_id   INTEGER,
    deck_id      INTEGER,
    action       TEXT NOT NULL CHECK (action IN ('added', 'updated', 'deferred_live', 'deferred_pdf',
                                                 'blocked_notes', 'blocked_invalid', 'unchanged')),
    reason_kind  TEXT CHECK (reason_kind IS NULL OR (length(reason_kind) BETWEEN 1 AND 40 AND reason_kind NOT GLOB '*[^a-z_]*')),
    created_at   TEXT NOT NULL,
    FOREIGN KEY (run_id, classroom_id) REFERENCES slidev_sync_runs(id, classroom_id)
);
CREATE INDEX slidev_sync_items_by_run ON slidev_sync_items(classroom_id, run_id, id);

-- 회차와 저장소 키의 매핑. class_sessions는 건드리지 않는다
CREATE TABLE slidev_session_links (
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    source_key   TEXT NOT NULL CHECK (typeof(source_key) = 'text' AND length(source_key) BETWEEN 1 AND 200),
    session_id   INTEGER NOT NULL,
    UNIQUE (classroom_id, source_key),
    UNIQUE (classroom_id, session_id),
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id) ON DELETE CASCADE
);
-- 회차를 지울 때 CASCADE가 표를 훑지 않게
CREATE INDEX slidev_session_links_by_session ON slidev_session_links(session_id, classroom_id);

CREATE TRIGGER slidev_sync_items_own_session BEFORE INSERT ON slidev_sync_items
WHEN NEW.session_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM class_sessions WHERE id = NEW.session_id AND classroom_id = NEW.classroom_id)
BEGIN
    SELECT RAISE(ABORT, '동기화 항목은 같은 강좌의 회차만 가리킬 수 있습니다.');
END;

-- --- 추가만(C6) ------------------------------------------------------------------------------

CREATE TRIGGER slidev_source_links_no_update BEFORE UPDATE ON slidev_source_links
BEGIN
    SELECT RAISE(ABORT, 'slidev_source_links는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER slidev_source_links_no_replace BEFORE INSERT ON slidev_source_links
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM slidev_source_links WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'slidev_source_links는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;

CREATE TRIGGER slidev_sync_runs_no_update BEFORE UPDATE ON slidev_sync_runs
BEGIN
    SELECT RAISE(ABORT, 'slidev_sync_runs는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER slidev_sync_runs_no_replace BEFORE INSERT ON slidev_sync_runs
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM slidev_sync_runs WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'slidev_sync_runs는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;

CREATE TRIGGER slidev_sync_items_no_update BEFORE UPDATE ON slidev_sync_items
BEGIN
    SELECT RAISE(ABORT, 'slidev_sync_items는 추가만 가능합니다. 수정할 수 없습니다.');
END;

CREATE TRIGGER slidev_sync_items_no_replace BEFORE INSERT ON slidev_sync_items
WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM slidev_sync_items WHERE id = NEW.id)
BEGIN
    SELECT RAISE(ABORT, 'slidev_sync_items는 추가만 가능합니다. 덮어쓸 수 없습니다.');
END;
