-- 011-pdf-slides 강좌 PDF 자료와 회차 연결(plan 데이터 모델, AC26).
--
-- 규칙
--  * 두 표 모두 classroom_id를 갖고, 회차와 원본은 (id, classroom_id)로 같은 강좌 것만 가리킨다(C5).
--  * 이메일·이름·학번·닉네임 열이 없다(C7).
--  * 원본이나 범위가 바뀌면 새 행이다. removed_at은 빈 값에서 값으로 한 번만 바뀐다. 바꿀 수 있는 것은
--    연결의 as_slides·public, 그리고 배경 생성이 채우는 값(NULL -> 값, pending -> ready·unreadable)뿐이다.
--  * 번호는 다시 쓰지 않는다(AUTOINCREMENT). 회차 PDF 주소와 지난 공개 선택이 번호를 가리킨다.
--  * 지우기는 트리거로 막지 않는다. 회차 삭제, 강좌 삭제, 보관 6개월 정리(purge.py)가 지운다.

-- 강좌 원본. 파일은 DATA_DIR/pdfs/{classroom_id}/{id}.pdf
CREATE TABLE course_pdfs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    original_name   TEXT NOT NULL CHECK (typeof(original_name) = 'text' AND length(trim(original_name)) >= 1 AND length(original_name) <= 255),
    size_bytes      INTEGER NOT NULL CHECK (size_bytes >= 0),
    page_count      INTEGER CHECK (page_count IS NULL OR page_count >= 1),
    backfill_status TEXT NOT NULL DEFAULT 'pending' CHECK (backfill_status IN ('pending', 'ready', 'unreadable')),
    uploaded_at     TEXT NOT NULL,
    removed_at      TEXT,
    UNIQUE (id, classroom_id)
);
CREATE INDEX course_pdfs_by_classroom ON course_pdfs(classroom_id, id);

-- 회차와 원본의 연결(쪽 범위). 회차 PDF 파일은 DATA_DIR/pdfs/{classroom_id}/slices/{id}.pdf
-- last_page가 NULL이면 "마지막 쪽까지"(이전한 행만). as_slides=0은 006 공개에만 쓰고 수업 화면에는 나가지 않는다.
CREATE TABLE session_pdf_links (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    classroom_id    INTEGER NOT NULL REFERENCES classrooms(id),
    session_id      INTEGER NOT NULL,
    course_pdf_id   INTEGER NOT NULL,
    first_page      INTEGER NOT NULL CHECK (first_page >= 1),
    last_page       INTEGER CHECK (last_page IS NULL OR last_page >= first_page),
    as_slides       INTEGER NOT NULL DEFAULT 0 CHECK (as_slides IN (0, 1)),
    public          INTEGER NOT NULL DEFAULT 0 CHECK (public IN (0, 1)),
    slice_bytes     INTEGER CHECK (slice_bytes IS NULL OR slice_bytes >= 0),
    backfill_status TEXT NOT NULL DEFAULT 'pending' CHECK (backfill_status IN ('pending', 'ready', 'unreadable')),
    created_at      TEXT NOT NULL,
    removed_at      TEXT,
    CHECK (public = 0 OR as_slides = 1),
    FOREIGN KEY (session_id, classroom_id) REFERENCES class_sessions(id, classroom_id),
    FOREIGN KEY (course_pdf_id, classroom_id) REFERENCES course_pdfs(id, classroom_id)
);
CREATE UNIQUE INDEX session_pdf_links_one_live ON session_pdf_links(session_id) WHERE removed_at IS NULL;
CREATE INDEX session_pdf_links_by_pdf ON session_pdf_links(course_pdf_id);

CREATE TRIGGER course_pdfs_fixed BEFORE UPDATE ON course_pdfs
WHEN NEW.id IS NOT OLD.id OR NEW.classroom_id IS NOT OLD.classroom_id OR NEW.original_name IS NOT OLD.original_name
  OR NEW.size_bytes IS NOT OLD.size_bytes OR NEW.uploaded_at IS NOT OLD.uploaded_at
  OR (OLD.page_count IS NOT NULL AND NEW.page_count IS NOT OLD.page_count)
  OR (OLD.backfill_status <> 'pending' AND NEW.backfill_status IS NOT OLD.backfill_status)
  OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS NOT OLD.removed_at)
BEGIN
    SELECT RAISE(ABORT, '강좌 PDF는 바꿀 수 없습니다. 바꾸려면 새로 올리세요.');
END;

CREATE TRIGGER session_pdf_links_fixed BEFORE UPDATE ON session_pdf_links
WHEN NEW.id IS NOT OLD.id OR NEW.classroom_id IS NOT OLD.classroom_id OR NEW.session_id IS NOT OLD.session_id
  OR NEW.course_pdf_id IS NOT OLD.course_pdf_id OR NEW.first_page IS NOT OLD.first_page
  OR NEW.created_at IS NOT OLD.created_at
  OR (OLD.last_page IS NOT NULL AND NEW.last_page IS NOT OLD.last_page)
  OR (OLD.slice_bytes IS NOT NULL AND NEW.slice_bytes IS NOT OLD.slice_bytes)
  OR (OLD.backfill_status <> 'pending' AND NEW.backfill_status IS NOT OLD.backfill_status)
  OR (OLD.removed_at IS NOT NULL AND NEW.removed_at IS NOT OLD.removed_at)
BEGIN
    SELECT RAISE(ABORT, '회차 PDF 연결은 바꿀 수 없습니다. 새로 연결하세요.');
END;

-- REPLACE로 이전 행을 지우며 끼어들지 못하게
CREATE TRIGGER session_pdf_links_no_replace BEFORE INSERT ON session_pdf_links
WHEN (NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM session_pdf_links WHERE id = NEW.id))
  OR (NEW.removed_at IS NULL
      AND EXISTS (SELECT 1 FROM session_pdf_links WHERE session_id = NEW.session_id AND removed_at IS NULL))
BEGIN
    SELECT RAISE(ABORT, '살아 있는 PDF 연결을 덮어쓸 수 없습니다. 먼저 해제하세요.');
END;

-- 한 회차의 수업 슬라이드는 묶음과 PDF 중 하나다(AC6)
CREATE TRIGGER session_pdf_links_not_with_deck_insert BEFORE INSERT ON session_pdf_links
WHEN NEW.as_slides = 1 AND NEW.removed_at IS NULL
  AND EXISTS (SELECT 1 FROM decks WHERE session_id = NEW.session_id AND removed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, '슬라이드 묶음이 있는 회차에는 PDF를 수업 슬라이드로 둘 수 없습니다.');
END;

CREATE TRIGGER session_pdf_links_not_with_deck_update BEFORE UPDATE OF as_slides ON session_pdf_links
WHEN NEW.as_slides = 1 AND NEW.removed_at IS NULL
  AND EXISTS (SELECT 1 FROM decks WHERE session_id = NEW.session_id AND removed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, '슬라이드 묶음이 있는 회차에는 PDF를 수업 슬라이드로 둘 수 없습니다.');
END;

CREATE TRIGGER decks_not_with_pdf_slides_insert BEFORE INSERT ON decks
WHEN NEW.removed_at IS NULL AND EXISTS (
    SELECT 1 FROM session_pdf_links WHERE session_id = NEW.session_id AND as_slides = 1 AND removed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'PDF 슬라이드가 있는 회차에는 슬라이드 묶음을 둘 수 없습니다.');
END;

CREATE TRIGGER decks_not_with_pdf_slides_update BEFORE UPDATE OF removed_at ON decks
WHEN NEW.removed_at IS NULL AND EXISTS (
    SELECT 1 FROM session_pdf_links WHERE session_id = NEW.session_id AND as_slides = 1 AND removed_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'PDF 슬라이드가 있는 회차에는 슬라이드 묶음을 둘 수 없습니다.');
END;

-- 006 회차 PDF 이전: 살아 있는 것만, 두 표 모두 같은 번호로(파일을 옮기지 않고 지난 공개 선택이 이어진다).
-- 쪽수와 회차 PDF는 SQL이 만들 수 없어 비워 두고 배경 작업이 채운다. 수업 화면에는 내지 않고 비공개다(C3).
INSERT INTO course_pdfs(id, classroom_id, original_name, size_bytes, uploaded_at)
SELECT id, classroom_id, original_name, size_bytes, uploaded_at FROM session_pdfs WHERE removed_at IS NULL;

INSERT INTO session_pdf_links(id, classroom_id, session_id, course_pdf_id, first_page, created_at)
SELECT id, classroom_id, session_id, id, 1, uploaded_at FROM session_pdfs WHERE removed_at IS NULL;

-- 지운 006 PDF의 번호도 다시 쓰지 않는다
DELETE FROM sqlite_sequence WHERE name IN ('course_pdfs', 'session_pdf_links');
INSERT INTO sqlite_sequence(name, seq) SELECT 'course_pdfs', COALESCE(MAX(id), 0) FROM session_pdfs;
INSERT INTO sqlite_sequence(name, seq) SELECT 'session_pdf_links', COALESCE(MAX(id), 0) FROM session_pdfs;
