-- 007-chat-moderation 조교 스키마 (plan "데이터 모델 변경" 0011).
--
-- 규칙
--  * 조교는 학생 계정(accounts, device_logins)과 섞지 않는다(C5, C7). 조교의 이메일은 classroom_assistants.email_norm
--    하나에만 있고(발송 대기 메일은 보낸 뒤 비운다), 그 밖의 모든 기록은 조교 번호(assistant_id)만 가리킨다.
--  * 모든 표가 강좌 소속이라 classroom_id를 가진다. 챌린지·로그인은 (assistant_id, classroom_id)로 같은 강좌의 조교만 가리킨다.
--  * 인증 코드는 저장하지 않는다. 서버 비밀값과 챌린지 번호·난수에서 계산한다(001과 같음).
--  * 보관 6개월 정리와 강좌 삭제가 이 표들을 지운다(purge.py). 조교 번호는 events 등 기록에 남지만 이메일은 없다.

-- 조교. 해제는 removed_at만 쓴다(해제한 이메일은 새 행으로 다시 등록할 수 있다).
CREATE TABLE classroom_assistants (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    name         TEXT NOT NULL CHECK (typeof(name) = 'text' AND length(trim(name)) >= 1 AND length(name) <= 50),
    email_norm   TEXT NOT NULL CHECK (typeof(email_norm) = 'text' AND length(email_norm) >= 3),
    created_at   TEXT NOT NULL,
    removed_at   TEXT,
    UNIQUE (id, classroom_id)
);
CREATE UNIQUE INDEX classroom_assistants_live_email ON classroom_assistants(classroom_id, email_norm)
    WHERE removed_at IS NULL;

-- 강좌당 해제하지 않은 조교 5명 상한(처리기가 먼저 막고 DB가 한 번 더)
CREATE TRIGGER classroom_assistants_max BEFORE INSERT ON classroom_assistants
WHEN NEW.removed_at IS NULL
 AND (SELECT COUNT(*) FROM classroom_assistants WHERE classroom_id = NEW.classroom_id AND removed_at IS NULL) >= 5
BEGIN
    SELECT RAISE(ABORT, '조교는 강좌당 최대 5명까지 등록할 수 있습니다.');
END;

CREATE TRIGGER classroom_assistants_fixed BEFORE UPDATE OF id, classroom_id, name, email_norm, created_at
    ON classroom_assistants
BEGIN
    SELECT RAISE(ABORT, 'classroom_assistants의 이름과 이메일은 고칠 수 없습니다. 해제하고 다시 등록해 주세요.');
END;

CREATE TRIGGER classroom_assistants_removal_forward_only BEFORE UPDATE OF removed_at ON classroom_assistants
WHEN OLD.removed_at IS NOT NULL
BEGIN
    SELECT RAISE(ABORT, '해제한 조교는 되살릴 수 없습니다. 다시 등록해 주세요.');
END;

CREATE TRIGGER classroom_assistants_no_replace BEFORE INSERT ON classroom_assistants
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM classroom_assistants WHERE id = NEW.id))
  OR (NEW.removed_at IS NULL AND EXISTS (
        SELECT 1 FROM classroom_assistants
        WHERE classroom_id = NEW.classroom_id AND email_norm = NEW.email_norm AND removed_at IS NULL))
BEGIN
    SELECT RAISE(ABORT, 'classroom_assistants는 같은 번호나 이메일을 덮어쓸 수 없습니다.');
END;

-- 조교 입장 링크. 학생 초대 링크(invite_token)와 열도 색인도 따로라 서로 풀리지 않는다. 처음에는 비어 있고
-- 다시 만들면 값이 바뀌어 이전 링크가 사라진다. 분반·복제는 가져가지 않는다.
-- (ALTER TABLE ADD COLUMN은 UNIQUE를 못 쓰므로 고유 색인을 따로 만든다)
ALTER TABLE classrooms ADD COLUMN assistant_invite_token TEXT;
CREATE UNIQUE INDEX classrooms_assistant_invite_token ON classrooms(assistant_invite_token)
    WHERE assistant_invite_token IS NOT NULL;

-- 조교 인증 챌린지. login_challenges와 같은 열에서 이메일 대신 조교 번호가 열쇠다(같은 이메일의 학생·조교 챌린지가 서로를 대체하지 않는다).
CREATE TABLE assistant_challenges (
    id                    INTEGER PRIMARY KEY,
    classroom_id          INTEGER NOT NULL REFERENCES classrooms(id),
    assistant_id          INTEGER NOT NULL,
    device_id             INTEGER NOT NULL REFERENCES devices(id),
    nonce                 TEXT NOT NULL,   -- 코드 계산에 쓰는 난수. 코드 자체는 저장하지 않는다
    created_at            TEXT NOT NULL,
    expires_at            TEXT NOT NULL,
    attempts              INTEGER NOT NULL DEFAULT 0,
    status                TEXT NOT NULL DEFAULT 'active'
                          CHECK (status IN ('active', 'used', 'expired', 'superseded')),
    professor_notified_at TEXT,
    used_at               TEXT,
    FOREIGN KEY (assistant_id, classroom_id) REFERENCES classroom_assistants(id, classroom_id)
);
CREATE INDEX assistant_challenges_lookup ON assistant_challenges(assistant_id, status);
CREATE INDEX assistant_challenges_notified ON assistant_challenges(classroom_id, professor_notified_at);

-- 조교 로그인(기기별 세션). 쿠키에는 토큰만, DB에는 해시만 둔다. 로그인 끊기·해제·강좌 보관은 revoked_at만 채운다.
CREATE TABLE assistant_logins (
    id           INTEGER PRIMARY KEY,
    classroom_id INTEGER NOT NULL REFERENCES classrooms(id),
    assistant_id INTEGER NOT NULL,
    device_id    INTEGER NOT NULL REFERENCES devices(id),
    token_hash   TEXT NOT NULL UNIQUE,
    persistent   INTEGER NOT NULL CHECK (persistent IN (0, 1)),
    created_at   TEXT NOT NULL,
    expires_at   TEXT,           -- 로그인 유지는 비워 둔다(강좌가 보관될 때까지). 끔은 24시간 안전 상한
    revoked_at   TEXT,
    FOREIGN KEY (assistant_id, classroom_id) REFERENCES classroom_assistants(id, classroom_id)
);
CREATE INDEX assistant_logins_by_assistant ON assistant_logins(assistant_id, revoked_at);
