---
spec: 007-chat-moderation
status: approved        # draft | approved | stale
updated: 2026-12-21
---

# 계획: 채팅 보강 (승인제, 금칙어 필터, 조교)

> 규칙: 스펙의 요구사항을 다시 쓰지 않습니다. "어떻게 만들 것인가"만 씁니다. 확인되지 않은 가정은 아래 "위험과 검증"으로 보냅니다.

## 접근 요약

세 가지를 기존 구조 위에 얹는다. **(1) 승인제**: 글은 지금처럼 추가만 하는 표에 쓰고, "공개해도 되는가"를 글이 아니라 **공개 순서 기록**(`chat_listing`, 추가만)이 정한다. 글마다 마지막 행이 `post`(자유 공개 대기), `hold`(승인 대기), `approve`(승인됨) 중 하나이고, 그 행의 번호(`seq`)가 학생·프로젝터 목록의 순서다. 그래서 승인한 글이 "맨 아래"로 공개되고(스펙 AC4), 숨김 상태와 승인 상태가 서로 독립이라 복원 규칙(AC7)이 계산으로 풀린다. **(2) 금칙어**: 강좌별 표 하나와, 저장 직전에 부르는 필터 함수(004가 비워 둔 자리)로 푼다. **(3) 조교**: 교수·학생과 **완전히 따로** 만든 세션(전용 표·쿠키·인증 챌린지)을 두고, 권한 판단은 `authz.decide` 한 곳에 `assistant` 행위자를 더한다. 조교가 쓸 수 있는 행동은 **허용 목록**으로만 열고, 나머지는 기본 거부다. 새 의존성은 없다.

한 요청의 행위자는 요청이 **스스로 밝힌 역할**(HTTP 헤더, WebSocket은 질의 값)로 정한다. 쿠키가 여럿 있어도 그 역할의 쿠키만 본다. 같은 사람이 학생이면서 조교여도(AC23) 학생 화면은 조교 쿠키를 읽지 않고, 조교 화면은 학생 쿠키를 읽지 않는다.

## 기술 선택과 근거

| 영역 | 선택 | 근거 | 대안 |
|---|---|---|---|
| 스택·의존성 | 001~006과 같다(FastAPI, SQLite, `RoomBus`, SvelteKit). **새 외부 의존성 0개**(C17) | CLAUDE.md 확정 스택. 금칙어는 표준 `unicodedata`, 코드는 기존 `challenges.compute_code` | 형태소·욕설 사전 패키지: 범위 밖(스펙) |
| 채팅 모드 | `classrooms.chat_start_mode`, `class_sessions.chat_mode`: `free`/`approval`/`read_only` 문자열 하나. 004의 불리언 `chat_read_only`, `chat_start_read_only`는 **값을 옮기고 열을 지운다**(진실이 두 곳이 되지 않게). 옛 `chat_mode_changed` 기록(`{read_only}`)은 C6상 고치지 않고 그대로 두며, 새 기록은 `{from, to}`다 | 불리언 둘을 두면 모순된 조합이 생긴다. `DROP COLUMN`은 열의 CHECK가 자기 열에만 걸려 있어 될 것으로 본다(0003은 표 수준 CHECK 때문에 재생성했다. 위험 1에서 확인) | 불리언 두 개 병행: 읽는 곳이 모두 두 값을 합쳐 판단해야 한다 |
| 승인 상태·순서 | 추가만 하는 `chat_listing`(글당 여러 행, **마지막 행이 상태**). 행 번호 = 목록 순서 `seq`. 숨김은 기존 `chat_moderation` 그대로(독립) | `chat_messages`는 수정 불가 트리거가 있고(C6) 승인한 글을 맨 아래로 올리려면 글 번호와 다른 순서 키가 필요하다. 상태가 기록의 마지막 행이라 004의 숨김 계산과 같은 방식이다. `(session_id, id)` 색인으로 004의 "번호 역순 31개 읽기"를 그대로 `seq`로 한다 | 글 번호 순서 유지·표시만 아래로: 새로 고치면 순서가 달라진다. 시각 합성 키(공개 시각, 번호): 색인을 못 타고 "이전 글 더 보기" 경계가 복합 값이 된다. 승인 때 글을 다시 복사: 숨김·작성자 확인·본인 글 연결이 두 벌이 된다 |
| 공개 대기 | 004의 `visible_at`·`ChatReleaser` 그대로. 단 `load_pending()`은 마지막 `chat_listing`이 `hold`인 글을 빼고 읽으며, 공개 작업(`_release_one`)이 알리기 직전 **마지막 `chat_listing` 행이 `hold`가 아닌지** 같은 쓰기 잠금 안에서 다시 확인하고 `seq`를 실어 발행한다. 승인제 글은 `visible_at = created_at`(5초 범퍼 없음)이고 `hold` 행이 공개를 막는다 | 자유→승인제 전환 경합(AC8)이 숨김 경합(004)과 같은 방식인 "쓰기 잠금 안의 순서"로 풀린다. 작업이 죽어도 읽는 쪽 조건으로 정해져 C13이 유지된다 | 전환 때 대기열 메모리를 비움: 재시작에 약하다 |
| 금칙어 | `chat_filter_words`(강좌별, 소프트 삭제). 저장 직전 `screen_message`가 **`chat_core.tidy_text` 정리(NFC·`_JS_WHITESPACE`)·`casefold`한 본문**에 등록 낱말(같은 정리)의 부분 문자열 일치를 등록 순서대로 본다. 첫 일치의 원래 낱말을 돌려준다. 확장 자리는 `ChatFilter` 인터페이스 하나(C15) | 스펙이 단순 부분 일치로 확정했다. 100개 × 200자는 요청마다 DB에서 읽어도 비용이 없다(캐시를 두면 즉시 반영(AC17)에 무효화 규칙이 든다) | 메모리 캐시: 이득이 없다. 정규식·자모 분해: 범위 밖 |
| 조교 신원 | `classroom_assistants`(강좌 소속: 이름, 정규화 이메일, 해제 시각). **`accounts`·`device_logins`를 쓰지 않는다.** 조교의 이메일은 이 표와 발송 대기 메일에만 있고, 그 밖의 모든 기록은 `assistant_id`(강좌 안의 번호)만 가리킨다 | 조교는 계정이 강좌를 넘나들지 않는다(C5, C7). 학생 계정과 합치면 같은 이메일이 두 역할을 묶어 AC23의 "완전 분리"가 깨진다 | 학생 `accounts`에 역할 열 추가: 로그인 끊기·보관·정리가 두 역할에 번진다 |
| 조교 인증 | 코드 계산은 `challenges.compute_code`, 기기·상수는 `challenges`에서 가져오고, 챌린지 표·발급·확인은 **전용 모듈** `assistant_challenges.py`(조교 번호가 열쇠). 두 모듈이 같게 동작하는지는 공통 시험(두 모듈에 같은 시나리오를 돌림)으로 고정한다 | `login_challenges`는 (강좌, 이메일)이 열쇠라 같은 이메일의 학생·조교 챌린지가 서로를 대체·잠근다. 모듈을 매개변수화하면 성숙한 학생 입장 코드를 건드린다 | `login_challenges`에 역할 열: 위 간섭과 회귀 위험 |
| 조교 세션 | `assistant_logins`(토큰 해시, 조교 번호, 기기, 만료·취소). 쿠키 이름은 **강좌별** `assistant_{강좌}`(HttpOnly, SameSite=Lax) | 두 강좌의 조교가 한 기기를 쓰면 쿠키 하나는 덮어써진다. 강좌 번호가 이름에 있어 다른 강좌의 쿠키가 이 강좌에 쓰이는 일도 없다 | 쿠키 하나: 덮어쓰기 |
| 행위자 판정 | `authz.resolve_actor(request, db, classroom)` 한 곳: ① 요청이 `X-Actor: assistant`(WebSocket은 `?as=assistant`)를 밝히면 **그 강좌의 조교 쿠키만** 본다(유효하지 않으면 익명 — 교수·학생 쿠키로 떨어지지 않음) ② 그 외에는 소유 교수 세션 → 교수 ③ 아니면 학생(004 방식, `guard_class` 한정). `guard`와 `guard_class`가 모두 이것을 쓴다 | 쿠키가 있다고 조교가 되지 않고, 같은 브라우저에 교수 세션과 조교 쿠키가 함께 있어도 조교 화면 요청이 교수로 오인되지 않아 이중 신분·검증 경계가 모호하지 않다. 교차 사이트 변경 요청은 Origin 검사에 더해 사용자 정의 헤더(사전 요청 필요)도 못 넣는다 | 조교 전용 경로 접두사 복제: WebSocket 라우터는 접두사 없이 포함해야 한다는 제약(`authz._path_and_dependant`)과 라우트 중복 |
| 권한 | 새 행동을 더해 **조교가 하는 일을 이름으로 고정**한다. 기존에 묶여 있던 행동(`session.present`가 수업 시작·종료·넘기기와 출석 연장·마감·자료 보내기를 함께 가짐)은 쪼갠다. 조교는 허용 목록 밖은 모두 `no_class_permission` | 묶음을 넓히면 조교가 수업 종료까지 하게 된다(C8, C9). 허용 목록은 시험이 `Action` 전체와 대조한다 | 처리기마다 역할 검사: C8 위반 |
| 실시간 | `/ws/class/{강좌}`에 역할 `assistant`를 더한다. `PROFESSOR_ONLY`·`SCREENS_ONLY`의 받는 쪽에 조교 화면을 넣고(이름은 두되 뜻은 "운영 화면"), 공개 화면 전용 `PUBLIC_ONLY`(학생·프로젝터)를 더한다 | 교수·조교 동시 반영(AC30)이 같은 방 발행으로 된다. 이벤트 종류 × 역할 표를 시험으로 고정한다(위험 7) | 조교 방 따로: 구독과 발행이 두 벌 |
| 마이그레이션 | 두 파일: `0010_chat_moderation.sql`(모드, 행위자 일반화, 공개 순서, 금칙어), `0011_assistants.sql`(조교 표). 둘 다 첫 줄 `-- migrate: foreign_keys=off`(0003 방식), 끝에 `foreign_key_check` | 한 파일이면 실패 때 되돌릴 범위가 너무 크고 리뷰가 어렵다 | 파일 하나 |

## 데이터 모델 변경

모든 새 표는 `classroom_id`를 가진다(C5). 이메일 열은 `classroom_assistants.email_norm` 하나뿐이고(C7), 그 밖의 표는 조교를 `assistant_id`로만 가리킨다. 회차·글을 가리키는 행은 `(id, classroom_id[, session_id])` 복합 외래 키로 같은 강좌의 것만 가리킨다(004 방식). 시각은 UTC ISO 8601.

### 0010_chat_moderation.sql

1. **채팅 모드**
   - `classrooms.chat_start_mode TEXT NOT NULL DEFAULT 'free' CHECK (… IN ('free','approval','read_only'))`. 옮기기: `chat_start_read_only = 1 → 'read_only'`, 아니면 `'free'`. 그 뒤 `chat_start_read_only` 열을 지운다.
   - `class_sessions.chat_mode`(같은 값 집합, 기본 `'free'`). 옮기기: `chat_read_only`에서. 그 뒤 `chat_read_only`를 지운다. 수업 시작 트랜잭션이 강좌의 `chat_start_mode`를 복사한다(이어서 하기는 그대로).
   - 분반·복제는 `chat_start_mode`를 가져간다(004의 `chat_start_read_only` 자리). 금칙어 목록도 같은 트랜잭션에서 살아 있는 낱말만 복사한다(AC15). 조교·조교 링크는 복사하지 않는다.
2. **행위자 일반화(조교 기록용)** — 아래 표는 CHECK를 고쳐야 해서 **표를 다시 만든다**(0003의 생성·복사·삭제·이름 바꾸기, 색인·트리거 재생성). 번호(`id`)와 모든 행을 그대로 옮긴다.

   | 표 | 바뀌는 것 |
   |---|---|
   | `events` | `actor_kind`에 `'assistant'` 추가. `actor_ref`는 조교 번호. 세 트리거(`no_update`, `no_delete`, `no_replace`)와 색인 재생성(C6 유지) |
   | `attendance_marks` | `actor_kind`에 `'assistant'`, 수기 기록(`kind <> 'code'`)의 CHECK를 `actor_kind IN ('professor','assistant')`로 |
   | `attendance_decisions` | `github_id` → `actor_kind`(`professor`/`assistant`) + `actor_ref`(교수는 `github_id`). 이를 읽고 쓰는 `attendance.py`·`attendance_state.py`와 기존 시험을 묶음 1에서 함께 갱신 |
   | `chat_moderation` | 같은 방식(`github_id` → `actor_kind` + `actor_ref`). `chat_moderation_student_only` 트리거를 `!= 'student'`로 재생성(교수·조교 글 모두 숨김 금지, AC5) |
   | `chat_messages` | `author_kind`에 `'assistant'`, `assistant_id INTEGER`(외래 키 없음: `events.actor_ref`와 같은 이유로 정리 순서에 묶이지 않게). CHECK는 작성자 종류마다 정확히 한 열만 채움. 같은 누름 고유 색인과 `chat_messages_no_replace` 트리거 모두 `coalesce(membership_id, github_id, assistant_id)`로 갱신. 수정 금지 트리거 재생성 |

   `chat_messages`를 가리키는 `chat_moderation`, `identity_lookups`와 그 트리거는 이름 바꾸기 때 스키마 검사에 걸릴 수 있어(SQLite는 삭제된 표를 참조하는 트리거가 있으면 `RENAME`을 거절한다), 재생성 전에 **참조 트리거를 먼저 지우고 끝에 다시 만든다**. 이때 `identity_lookups_student_only` 트리거도 기존 `= 'professor'`에서 `!= 'student'`로 바꿔 교수·조교 글 모두 작성자 확인 대상이 되지 않게 DB에서 막는다(AC27, C9). `quizzes.closed_by`는 `'professor'`(사람이 마감)의 뜻으로 두고 누가 했는지는 `events`가 가진다 — 퀴즈 표의 트리거 묶음을 다시 만들지 않는다.
3. **`chat_listing`(새, 추가만)**: `id`(= `seq`), `classroom_id`, `session_id`, `message_id`, `kind`(`post`/`hold`/`approve`), `actor_kind`(`student`/`professor`/`assistant`/`system`), `actor_ref`(멤버십·`github_id`·조교 번호, `actor_kind = 'system'`일 때 `NULL` 허용, 이메일 없음), `created_at`. 복합 외래 키 `(message_id, classroom_id, session_id)` → `chat_messages`. 색인 `(message_id, id)`(글의 마지막 행), `(session_id, id)`(목록을 `seq` 역순으로 읽기). 수정 금지·덮어쓰기 금지 트리거(004와 같은 쌍). 전이 트리거: `approve`는 마지막 행이 `hold`일 때만, `hold`는 마지막 행이 없거나 `post`일 때만(처리기의 판단을 DB가 한 번 더 막는다).
   - **옮기기**: 기존 모든 글에 `post` 행을 글 번호 순서로 넣는다(`seq` 순서 = 지금의 번호 순서). 이미 공개된 글의 순서가 바뀌지 않는다.
   - 쓰기 규칙: 교수·조교 글과 자유 모드 학생 글은 저장과 같은 트랜잭션에서 `post`, 승인제 학생 글은 `hold`. 승인은 `approve`, 자유→승인제 전환은 아직 공개 전인(`visible_at > 지금`) 학생 글에 `hold`.
   - **상태 계산** (한 함수 `chat_state`가 모든 읽기 경로에 쓴다. 지금 `_shape`의 공개 판단을 대체):

     | 마지막 행 | 공개 여부(학생·프로젝터) | 본인(학생)에게 | 운영 화면 |
     |---|---|---|---|
     | `post` | `visible_at <= 지금`이고 숨기지 않음 | 공개 전엔 "곧 모두에게 보입니다"(004) | 대기 표시와 남은 초 |
     | `hold` | 아니오 | "승인 대기 중" | "승인 대기", 승인·숨김 |
     | `approve` | 숨기지 않으면 예(그 행의 시각부터) | 일반 글 | 승인됨 |
     | (어느 경우든 숨김) | 아니오 | "이 글이 숨겨졌습니다." | 숨김 처리됨, 복원 |

     복원은 숨김 기록만 되돌리므로 `hold`였던 글은 승인 대기로, `post`·`approve`였던 글은 원래 자리로 돌아간다(AC7). 어느 모드로 바뀌었든 글의 상태는 글이 가진다.
   - **학생 최근 30개와 본인 대기·숨김 글 유지(AC10)**: 학생의 `live`·재접속 응답은 공개 글과 본인 글을 `seq` 역순 30개로 자르되, 다른 공개 글이 30개 이상 쌓여 밀려난 **본인의 미승인(`hold`)·숨김 글**도 예외로 함께 돌려준다. 그래서 새로 고침·재연결 뒤에도 본인의 "승인 대기 중"과 "이 글이 숨겨졌습니다." 표시가 사라지지 않는다.
4. **`chat_filter_words`(새)**: `id`, `classroom_id`, `word`(정리한 원문 표시용), `word_key`(NFC + `casefold`), `created_at`, `created_by_kind`/`created_by_ref`(교수), `removed_at`, `removed_by_ref`. 고유 색인 `(classroom_id, word_key) WHERE removed_at IS NULL`, `length(word) BETWEEN 2 AND 50` CHECK, 강좌당 살아 있는 낱말 100개 상한 삽입 트리거(`WHERE classroom_id = NEW.classroom_id AND removed_at IS NULL` 조건). 삭제는 `removed_at`만 쓴다(C6). 낱말 자체가 기록 내용에 들어가지 않게 `events`에는 낱말 번호만 싣는다(`events._check`가 `@`가 든 값을 막는다).
5. 마지막에 `foreign_key_check`와 `quick_check`(런너가 이미 `foreign_key_check`를 한다).

### 0011_assistants.sql

- `classroom_assistants`: `id`, `classroom_id`, `name`(1~50), `email_norm`, `created_at`, `removed_at`(해제). 고유 `(classroom_id, email_norm) WHERE removed_at IS NULL`, `UNIQUE (id, classroom_id)`. 살아 있는 조교 5명 상한 삽입 트리거(처리기가 먼저 막고 DB가 한 번 더). 해제한 이메일은 다시 등록할 수 있다(새 행). 다른 표는 조교를 이 표의 번호로만 가리킨다.
- `classrooms.assistant_invite_token TEXT`(처음엔 NULL) + 고유 부분 색인(`WHERE … IS NOT NULL`, `ALTER ADD COLUMN`은 UNIQUE를 못 쓴다). 학생 초대 토큰과 열도 색인도 별개라 서로 해석되지 않는다. 다시 만들면 값이 바뀌어 이전 링크가 사라진다.
- `assistant_challenges`: `login_challenges`와 같은 열에서 이메일 대신 `assistant_id`가 열쇠(`(assistant_id, classroom_id)` 외래 키), `device_id`, `nonce`, `created_at`, `expires_at`, `attempts`, `status`(`active/used/expired/superseded`), `professor_notified_at`, `used_at`. **코드는 저장하지 않는다**(`compute_code`로 계산, 교수 화면에 보일 때도 계산).
- `assistant_logins`: `id`, `classroom_id`, `assistant_id`, `device_id`, `token_hash`(고유), `persistent`, `created_at`, `expires_at`(로그인 유지는 비움, 끄면 24시간), `revoked_at`. 로그인 끊기·해제·보관은 이 표의 `revoked_at`만 채운다(학생의 `reverify_after`와 방식이 다르므로 서로 영향이 없다, AC23).
- `mail_outbox`: 표는 그대로, 새 `kind`(`assistant_code`)만 쓴다. `body_ref`는 `assistant_challenges.id`. 보낸 뒤 `to_email`을 비우는 기존 규칙(C11)이 그대로 적용된다. `MailWorker._compose`는 `kind`로 챌린지 표를 고르고 조교 전용 제목·본문("조교 입장 인증 코드")을 만든다.
- **정리(C11, `purge.py`)**: 6개월 정리와 강좌 삭제가 같은 코드(`purge_classroom_unlocked`)로 `assistant_logins`, `assistant_challenges`, `classroom_assistants`(이메일·이름), `chat_listing`, `chat_filter_words`를 지우고 `UPDATE classrooms SET assistant_invite_token = NULL WHERE id = ?`로 조교 초대 토큰을 비운다(강좌 행은 남는다). 외래 키 순서: `chat_listing` → 기존 `CHAT_TABLES`, `assistant_*`는 맨 끝. 삭제 수를 `pii_purged`에 더한다. `events`는 지우지 않으며 조교 이메일이 들어 있지 않다(조교 번호만).
- 강좌 보관(`archive_classroom`): 같은 트랜잭션에서 조교의 모든 로그인을 취소하고 활성 챌린지를 대체(`challenges.supersede_classroom`과 같은 자리)한 뒤, 커밋 후 열려 있는 조교 WebSocket(대기 화면 포함)을 닫도록 `assistant_revoked`를 발행한다.

### 행위자 기록(C6, C7)

운영 행동은 모두 `(actor_kind, actor_ref)`로 남긴다: 교수 `('professor', github_id)`, 조교 `('assistant', assistant_id)`. 호출하는 곳에 `"professor", granted.actor.github_id`가 흩어져 있어 `authz.actor_ref(actor)` 도우미 하나로 바꾼다(`attendance.py`, `attendance_state.py`, `session_items.py`, `quizzes.py`, `chat.py`). 어디에 남는지:

| 행동 | 기록 위치 |
|---|---|
| 채팅 승인·보류(전환) | `chat_listing`(`approve`/`hold`의 행위자) |
| 숨김·복원 | `chat_moderation` |
| 모드·프로젝터 표시·시작 모드 | `events`(`chat_mode_changed`, `chat_projector_changed`, `chat_start_mode_changed`) |
| 금칙어 추가·삭제 | `chat_filter_words` + `events`(`chat_word_added/removed`, 낱말 번호만) |
| 조교 지정·해제·로그인 끊기·인증 코드 열람 | `events`(`assistant_added/removed/logout/code_viewed`, 조교 번호만) |
| 출석 연장·마감·다시 받기, 자료 보내기·거두기, 퀴즈 열기·마감·보이기·내리기 | `events`(기존 종류, 행위자만 일반화) |
| 수기 요청 승인·거절, 수기 보정 | `attendance_decisions`, `attendance_marks` |

## 권한 판단 (C8, C9)

`authz.decide` 한 곳. `Actor`에 `kind="assistant"`(`assistant_id`, `classroom_id`)를 더한다. 조교는 **그 강좌의, 해제되지 않은, 진행 중(보관·삭제되지 않은) 강좌**에서만 아래 허용 목록 안의 행동을 하고, 나머지는 모두 `no_class_permission`이다. 허용 목록 밖에 새 행동이 생겨도 기본 거부다.

| 행동 | 교수(소유자) | 조교 | 학생 | 쪼개기 / 비고 |
|---|---|---|---|---|
| `classroom.*`, `roster.manage`, `joinrequest.decide`, `pendingauth.view`, `session.manage`, `deck.notes`, `publish.*`, `quiz.manage`, `chat.manage`, **`identity.lookup`** | ✔ | ✘ | ✘ | `identity.lookup`은 `decide` 맨 앞의 따로 판단하는 분기가 그대로 조교를 거절한다(C9) |
| `session.present` (시작·이어서·종료·시작 취소·넘기기) | ✔ | ✘ | ✘ | 지금 처리기 안에서 출석·자료 보내기와 같은 행동을 쓰던 것을 아래 둘로 뗀다 |
| **`attendance.control`**(새: 5분 연장·마감·다시 받기) | ✔ | ✔ | ✘ | 진행 중 강좌만 |
| **`attendance.operate`**(새: 현황·수기 보정·수기 요청 처리) | ✔(보관 강좌도) | ✔(진행 중만) | ✘ | `attendance.manage`에서 설정·CSV·출석코드 보기를 뺀 나머지. 출석코드(`attendance/code`)는 `attendance.manage`에 남아 조교에게 보이지 않는다(스펙에 없음) |
| **`items.send`**(새: 자료 보내기·거두기) | ✔ | ✔ | ✘ | `session.present`에서 뗌 |
| `chat.moderate`(숨김·복원·**승인**·모드·프로젝터 표시) | ✔ | ✔ | ✘ | 진행 중 회차만(승인은 회차가 진행 중일 때만, AC12) |
| `chat.post` | ✔ | ✔(`"조교"`) | ✔ | 조교 글은 3초 제한·금칙어·공개 대기 없음 |
| `quiz.run`(열기·마감·결과 보이기/내리기) | ✔ | ✔ | ✘ | 진행 중만 |
| **`quiz.read`**(새: 준비된 퀴즈 목록) | ✔ | ✔ | ✘ | `quiz.manage`의 목록을 뗌. 만들기·고치기·지우기는 `quiz.manage`에 남음 |
| **`class.live`**(새: 수업 상태 `live`, 회차 목록, 수업 WebSocket) | ✔ | ✔ | ✔ | 지금 `class.view`를 쓰던 이 세 곳만 옮긴다. `class.view`(슬라이드 파일, 끝난 회차 다시 보기, 이전 글 더 보기)는 조교에게 계속 거절 — 지난 회차 채팅·슬라이드 접근이 구조로 막힌다(AC26) |
| **`chat.words`**(새: 금칙어 목록) | ✔ | ✘ | ✘ | `decide`는 보관 강좌도 허용, 쓰기 409는 처리기에서 거절(기존 `roster`/`sessions`와 같은 위치) |
| **`assistant.manage`**(새: 조교 목록·등록·해제·로그인 끊기·링크·대기 코드) | ✔ | ✘ | ✘ | `decide`는 보관 강좌도 허용, 쓰기 409는 처리기에서 거절 |
| **`assistant.enter`**(새: 입장 링크 단계) | 비로그인 | 비로그인 | 비로그인 | `student.enter`와 같다. `guard()`의 `classroom is None` 분기에도 `Action.ASSISTANT_ENTER`를 더해 없는·폐기된 링크가 401이 아니라 404를 돌려준다(보관 강좌 막음, 삭제된 강좌 링크는 별도 문구) |

- 조교 요청이 교수 전용 경로(`guard`)에 닿아도 같은 `resolve_actor`가 조교로 판정해 `no_class_permission`("이 강좌에 대한 권한이 없습니다.")을 준다. 역할을 밝히지 않은 요청이 거절될 때 이 강좌의 유효한 조교 쿠키가 있으면 문구만 같게 맞춘다(권한은 그대로 거부). 이 문구는 `_DENIAL`의 기존 항목이다.
- **조교 응답에는 닉네임과 실명·학번을 잇는 값이 없다**(C9, AC28): 채팅 글은 `view()`가 만든 닉네임·내용·시각·`seq`만 싣고 멤버십 번호를 싣지 않는다. 출석은 명단 번호·학번·이름·상태(003의 기존 모양)만 싣고 멤버십 번호·닉네임이 없다. 두 묶음 사이에 공통 열쇠가 없음을 응답 전수 검사로 고정한다(테스트 전략).
- 조교의 `live`는 진행 중 회차에만 열린다(끝났거나 예정인 회차는 409). `quizzes.quiz_live()`에 `viewer == "assistant"` 분기를 더해 교수와 같은 퀴즈 목록·실제 숫자를 주되, 조교의 `live` 응답에는 슬라이드 묶음(`deck`)과 출석코드가 없다(스펙에 없으므로 만들지 않는다, C16). `GET /api/class/{id}/sessions`는 조교에게도 진행 중·종료(`ended`) 회차 목록을 돌려주어(슬라이드 묶음 정보 제외) 대기 화면에서 지난 회차 출석 현황으로 이동할 수 있게 한다(AC26).

## 인터페이스

변경 요청의 `Origin` 검사는 앱 전체(`check_origin`)가 한다. 조교가 보내는 요청은 추가로 `X-Actor: assistant`를 단다.

### HTTP — 채팅(교수·조교)

- `PUT /api/classrooms/{id}/sessions/{s}/chat-settings {mode?, on_projector?}`: `read_only` 불리언을 `mode`로 바꾼다(잘못된 값 422, 같은 값이면 기록 없음). `chat.moderate`. 자유→승인제면 **같은 트랜잭션**에서 공개 전 학생 글에 `hold`를 쌓고(전환 시각의 `now`는 쓰기 잠금을 얻은 뒤에 읽는다), 커밋 뒤 `chat.settings`와 `chat.held`를 발행한다. 승인제→자유는 새 글만 5초 범퍼를 따르고 기존 `hold`는 그대로다.
- `POST …/chat/{m}/approve`(새): 마지막 행이 `hold`이고 숨기지 않았고 회차가 진행 중일 때만 `approve` 행을 쌓는다. 이미 승인됐거나 숨겨졌으면 **변화 없이** 현재 상태를 돌려준다(동시 요청에서 먼저 기록된 쪽이 이긴다). 승인·숨김·복원·모드 전환은 하나의 프로세스 잠금(`_MODERATION_ORDER`) 아래에서 커밋부터 발행까지 한 줄로 처리한다(004 방식).
- `POST …/chat/{m}/hide|restore`: 기존. 대상은 **학생 글만**(교수·조교 글은 404, 조교 글을 숨기는 길이 없다). 조교는 진행 중 회차만. 복원(`restore`) 분기는 마지막 `chat_listing` 행을 확인해 `hold`인 글이면 `visible_at <= now`여도(예: 승인제에서 숨긴 뒤 자유 모드로 전환 후 복원) `chat.message`로 공개하지 않고 운영 화면(`PROFESSOR_ONLY`)에만 `chat.created`를 발행한다(AC7).
- `POST /api/class/{id}/sessions/{s}/chat`: 같은 `client_key` 재전송(`find_press`)은 기존 글의 현재 `chat_state`(`hold`/`approve`/`hidden`·`seq` 반영)를 돌려준다. 새 글은 쓰기 트랜잭션(`BEGIN IMMEDIATE`) 안에서 학생 기준 ① 읽기 전용 409 ② 승인제면 본인의 숨기지 않은 `hold` 글(`COUNT(*)`, 이전 승인제에서 남은 `hold` 포함)이 5개인지 보고(429, 문구 "승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요.", `retry_after` 없음, 3초 제한 미소모 — 트랜잭션 안 검사로 동시 6개 요청 경주 차단) ③ `screen_message`(금칙어, 422 "보낼 수 없는 표현('…')이 들어 있습니다. …", 3초 제한 미소모) ④ 3초 제한 ⑤ 저장. 순서는 004의 "3초 제한은 저장 직전" 규칙을 지킨다. 조교는 길이만 검사하고 제한·필터가 없으며 `author_kind='assistant'`, 공개 대기 없이 `post`.
- `PUT /api/classrooms/{id}/chat-start-mode {mode}`(교수 전용, `chat.manage`): `{read_only}` 본문을 대체한다.
- `GET /api/classrooms/{id}/sessions/{s}/chat/messages`(교수 전용): 회차 글 목록에 `review`("미승인" 표시용: 마지막 행이 `hold`), 작성자 종류를 더한다. 조교 글은 목록에 없다(AC27).
- `GET …/chat/older?before={seq}`: 경계가 글 번호에서 **`seq`**로 바뀐다(학생 화면만 부른다).

### HTTP — 금칙어(교수 전용, `chat.words`)

- `GET|POST /api/classrooms/{id}/chat-words`, `DELETE …/chat-words/{w}`. 추가는 앞뒤 공백 제거·NFC 뒤 2~50자(아니면 422 "금칙어는 2~50자로 입력해 주세요."), `word_key` 중복 409 "이미 등록된 금칙어입니다.", 100개 상한은 쓰기 트랜잭션 안에서 센다. 보관 강좌는 쓰기 409. 변경 즉시 다음 글부터 적용(요청마다 읽는다).

### HTTP — 조교 관리(교수 전용, `assistant.manage`)

- `GET /api/classrooms/{id}/assistants`: 이름, 이메일, 로그인 중 여부.
- `POST …/assistants {name, email}`: 이메일은 001 `roster.normalize_email` 규칙(공백 제거·소문자), 활성 중복 409 "이미 등록된 조교 이메일입니다.", 5명 초과 409(에러 문구는 "조교는 강좌당 최대 5명까지 등록할 수 있습니다." 등 구현 때 확정, 위험 12), 보관 강좌 409.
- `DELETE …/assistants/{a}`(해제), `POST …/assistants/{a}/logout`(로그인 끊기): 한 트랜잭션에서 `removed_at`/`revoked_at`과 활성 챌린지 대체를 쓰고, 커밋 뒤 수업 방에 `assistant_revoked{assistant_id, reason}`를 발행한다.
- `GET …/assistants/invite`(없으면 `null`), `POST …/assistants/invite/regenerate`: 토큰 생성은 `invites.py`의 같은 방식(`secrets.token_urlsafe(16)`, 충돌 재시도).
- `GET …/assistants/pending-codes`: 조교가 "교수님께 알리기"를 누른, 쓸 수 있는 코드와 조교 이름. 코드를 계산해 보일 때마다 `assistant_code_viewed`를 `events`에 쌓는다(`subject_roster_entry_id=None`, `payload={"assistant_id": ...}`, 기존 `pending_auth.py`와 같은 열람 기록). 개수만 필요한 곳은 `GET /api/classrooms/{id}/waiting`(009)에 `assistant_codes`를 더해 쓴다(열람 기록을 남기지 않는다).

### HTTP — 조교 입장(비로그인, `assistant.enter`, 토큰이 열쇠)

`join.py`와 같은 단계를 조교용으로 둔다. 틀린 토큰과 폐기된 토큰은 같은 404다.

- `GET /api/assistant/{token}`: 강좌 이름만. 기기 쿠키를 심는다(없을 때만, 학생과 같은 `device` 쿠키를 쓴다 — 기기는 권한이 아니다).
- `POST …/email`, `…/resend`: 등록된 활성 조교의 이메일이면 챌린지와 `assistant_code` 메일 요청을 **한 트랜잭션**에 쌓는다(C13). 아니면 422 "이 강좌의 조교로 등록되지 않은 이메일입니다."(메일 없음). 60초 재발송 대기는 같은 조교의 직전 챌린지 기준.
- `POST …/notify-professor`: 교수의 `assistant.pending-codes`에 올린다. 교수 관리 화면 WebSocket(`/ws/admin`)에 `assistant_pending.created/updated`를 발행한다(번호만).
- `POST …/code {email, code, keep_login}`: 맞으면 `assistant_logins`를 만들고 `assistant_{강좌}` 쿠키를 심고 `{classroom_id}`를 돌려준다. 코드 확인과 로그인 만들기는 한 트랜잭션.
- `GET …/me`: 이 기기가 이미 조교로 들어와 있으면 `{state: "entered", classroom_id}`.

### WebSocket `/ws/class/{강좌}`

- 연결: `?as=assistant`이면 조교 쿠키로 판정하고 `ready{role:"assistant"}`. 조교 연결은 `class.live` 권한을 거친다. 주기 heartbeat(002 T053)와 클라이언트 감시(T054)는 그대로다.
- 서버 → 화면(바뀐 것과 새 것만):
  - `chat.settings{mode, on_projector, version}`: `read_only` 대신 `mode`.
  - `chat.held{session_id, message_ids}`(새, 모두): 자유→승인제 전환에서 승인 대기로 바뀐 글 번호만(내용 없음). 해당 글을 가진 학생 화면은 "승인 대기 중"으로, 운영 화면은 대기로 바꾼다.
  - `chat.created{message}`: 운영 화면용. 글 모양은 운영용(`review`, `pending_until`, `hidden` 포함). 승인·복원 같은 **상태 변화도 이 이벤트로 같은 번호의 글을 교체**한다.
  - `chat.message{message}`(`PUBLIC_ONLY`로 한정): 학생·프로젝터에게 공개 모양. 승인되면 그 시각 `seq`로 낸다. 글에 `seq`가 있어 화면이 제자리(자유 글)나 맨 아래(승인된 글)에 둔다. 본인 글은 `mine` 유지.
  - `chat.hidden{message_id}`: 기존(모두).
  - `assistant_revoked{assistant_id, reason}`(새, 방): 그 조교 연결만 `goodbye{reason, message}`를 받고 코드 4403으로 닫힌다. `reason`: `assistant_signed_out`("로그인이 끊겼습니다. 다시 입장해 주세요."), `assistant_removed`("이 강좌의 조교 권한이 해제되었습니다."). 다른 화면에는 보내지 않는다(`member_revoked`와 같은 방식).
- 글 모양 변경: 모든 글에 `seq`. 학생 본인 글에 승인제의 `review: "pending"`. 운영용 글에 `review`("pending"/"approved"/없음). 조교 글은 `author: "assistant"`이고 공개 모양에 조교 번호가 없다(여러 명이어도 모두 "조교").
- 받는 쪽 이름: `PROFESSOR_ONLY`·`SCREENS_ONLY`는 이름을 두되 조교 화면도 받는다. 의도치 않게 조교에게 새는 이벤트가 없는지는 이벤트 종류 × 역할 표 시험으로 닫는다.

### 화면(클라이언트)

- **교수 수업 화면(`/courses/[id]/live`)**: `ChatSwitches`의 읽기 전용 스위치를 3단 선택(자유/승인제/읽기 전용, 아이콘·글, 44px, 라디오 그룹)으로 바꾼다. `ProfessorChat`에 승인·숨김·복원과 대기 표시, 조교 글 `"조교"` 표시를 더한다. **`대기 N` 배지**는 서버 값이 아니라 화면이 가진 글 목록에서 센다(승인 대기 + 아직 공개 전인 자유 글, 숨긴 글 제외). 배지는 낭독 영역이 아니다(`aria-live` 끔). 별도 상태 영역이 0→양수로 바뀔 때만 한 번 낭독한다(1초 갱신·5초 대기 흔들림을 읽지 않음, AC31).
- **학생**: `StudentChat`에 "승인 대기 중", "이 글이 숨겨졌습니다."(문구 교체), 금칙어·대기 5개 거절 문구, 입력은 거절 때도 남김. 채팅 이용 안내(입장 `NoticeStep`과 `StudentChat` 아래)의 문장을 AC13의 문장으로 바꾼다. 목록은 `seq` 순서다.
- **프로젝터**: `ProjectorChat`도 `seq` 순서. 승인된 글은 아래에 붙는다. 프로젝터 하단 문구(004 AC21의 "교수님이 숨긴 글")는 이 스펙이 바꾸라고 하지 않았으므로 그대로 두고, 정렬 PR 때 사용자에게 확인한다(위험 12).
- **설정 탭(`/courses/[id]/settings`)**: `ChatStartModeSettings`를 3단으로, 새 카드 **채팅 금칙어**(`ChatWordsSettings`), **조교**(`AssistantSettings`: 등록 폼, 목록, 로그인 끊기, 해제 확인 창, 입장 링크 복사·다시 만들기, 대기 중 인증 코드). `waiting` 건수는 설정 탭 이름 옆에도 보인다(009 방식).
- **조교 화면(새 경로 군 `/assistant/…`, 강좌 레이아웃은 교수용 API를 부르므로 따로 둔다)**:
  - `/assistant/join/[token]`: 이메일 → 코드(메일이 안 올 때 "교수님께 알리기") → 로그인 유지 선택과 공용 기기 안내. 입력 단계 컴포넌트(`CodeStep` 등)는 호출할 API 함수를 받게 해 학생과 조교가 같은 화면 부품을 쓴다.
  - `/assistant/[id]`: 진행 중 수업이 있으면 `/assistant/[id]/live`로, 없으면 "진행 중인 수업이 없습니다." 대기 화면과 회차별 출석 현황 링크. 수업이 시작·종료되면 새로 고침 없이 따라간다(수업 방 이벤트). 연결이 끊기면 안내와 재입장 링크.
  - `/assistant/[id]/live`: 기존 패널을 **그대로 가져와** 조교 몫만 남긴다: `ProfessorChat`·`ChatSwitches`(프로젝터 표시 스위치 포함, 모드), `AttendancePanel`(연장·마감·다시 받기·요청 처리, 출석코드 상자 없음), `SendPanel`/`MaterialsPanel`, `ProfessorQuiz`(열기·마감·결과, 만들기·고치기 없음). 슬라이드·수업 시작/종료·프로젝터 열기·초대 링크는 없다. `live/+page.svelte`는 조교를 위한 분기를 넣지 않고(교수 화면을 건드리지 않는다) 패널 컴포넌트만 공유한다.
  - `/assistant/[id]/sessions/[sessionId]`: `AttendanceTable`(현황, 수기 보정, 요청 처리)만. `IdentityLookupCard`, `LookupHistory`, 채팅 기록 구역, 공개, 퀴즈 편집은 없다(AC28).
  - API 호출 도우미(`api.ts`)에 "조교 모드"를 두어 `/assistant/…` 아래에서는 모든 요청에 `X-Actor: assistant`를 붙이고, 연결(`classLive.ts`)은 `?as=assistant`를 붙인다.

## 001~006 후속 문서 정렬 계획

스펙 본문이 "승인된 뒤 별도 문서 PR에서 맞춘다"고 했으므로 이 계획의 구현 PR에서는 기존 스펙을 고치지 않는다. 별도 PR에서 맞출 항목과 변경 수준(승인 상태는 이 PR이 바꾸지 않는다, 아래는 제안):

| 문서 | 맞출 곳 | 성격 |
|---|---|---|
| 001 | AC27 입장 안내 문구(007 AC13), 범위 밖 "조교 지정" | 문구·범위 |
| 002 | 범위 밖 "조교가 슬라이드를 넘기는 기능"은 그대로 둔다(007도 안 한다) | 변경 없음 |
| 003 | 범위 밖 "조교(관리자) 역할", C16 줄. 출석 조작·수기 보정·요청 처리의 조교 허용 | 약속 변경(`attendance.*` 권한) |
| 004 | 용어(채팅 모드 3단), AC7·AC9·AC11·AC12·AC17·AC30, 범위 밖의 조교·승인제·필터, C15 확장 지점 문구 | 약속 변경 |
| 004 plan | "확장 지점"의 필터·조교 자리를 007 plan 참조로 | 설명 정렬 |
| 005 | 범위 밖 "조교", 퀴즈 열기·마감·보이기의 조교 허용 | 범위·권한 문구 |
| 006 | 범위 밖 "조교의 공개 권한(007)" | 변경 없음(007도 안 한다) |

004·003·005의 약속 변경은 `docs/workflow.md` 기준으로 draft/stale 전이가 필요한 수준인지 사용자 확인이 필요하다(위험 11).

## 확장 지점 (자리만)

- 채팅 필터(C15): `ChatFilter`(본문과 낱말 목록을 받아 거절 이유 또는 통과) 인터페이스 하나. 지금 구현은 금칙어 부분 일치뿐이고, AI·정규식 구현은 이 자리에 끼우면 된다(만들지 않는다).
- 조교 입장: `assistant_challenges`가 `login_challenges`와 같은 계산(`compute_code`)을 쓰므로 인증 방식(C15 인증 모듈) 교체 때 두 곳을 같이 바꾼다. 교수 여럿·조직은 만들지 않는다.
- 실시간: 방 발행/구독 인터페이스(`RoomBus`)는 그대로다. 여러 서버로 늘릴 때 공개 작업·`_MODERATION_ORDER` 프로세스 잠금·`SendLimiter`가 함께 바뀐다(004와 같음).

## 위험과 검증

| 위험·가정 | 확인 방법 | 결과 |
|---|---|---|
| 1. 표 재생성(`events`, `attendance_marks`, `attendance_decisions`, `chat_moderation`, `chat_messages`) 마이그레이션이 데이터·트리거·외래 키를 잃는다. `RENAME`이 삭제된 표를 참조하는 트리거에서 실패하거나, `DROP COLUMN`이 실행 환경 SQLite에서 막힌다 | 첫 작업으로 마이그레이션 시험: 0009까지 적용한 DB에 모든 표의 대표 행(숨김·작성자 확인·출석 요청 처리·이벤트 포함)을 넣고 0010·0011을 적용해 행 수·`id`·내용 동일, `sqlite_master`의 객체(색인·트리거) 이름 집합 동일(+새 것), `foreign_key_check`·`integrity_check` 통과, 추가만 트리거가 여전히 `UPDATE`·덮어쓰기 `INSERT`를 막는지 확인. CI(Python 3.12의 SQLite)와 로컬 두 버전에서 실행. `DROP COLUMN` 미지원이면 표 재생성으로 바꾼다 | |
| 2. 승인제·자유 모드의 `chat_listing` 읽기가 200명 동시 다시 받기(p95 1초 이내)를 깬다(004는 근소 통과, 여유 7.5%) | `server/scripts/load_chat.py`에 승인제 시나리오(학생 200명, 1인당 대기 5개, 조교 2명이 승인)를 더해 (가)(나)와 같은 기준(유실 0, 중복 0, 공개 뒤 전달 p95 1초, 다시 받기 p95 1초)을 잰다. 미달이면 상관 서브쿼리를 마지막 행 열 하나로 접는 비정규화(`chat_listing`의 최신 행 표시)를 후보로 사용자에게 알린다 | |
| 3. 이중 신분(AC23): 같은 브라우저의 학생·조교 쿠키가 뒤섞여 권한이 새거나 로그인 끊기가 번진다. 교차 사이트 요청이 조교 쿠키를 쓴다 | 통합 시험: 같은 이메일로 학생과 조교 입장 → 학생 요청에 조교 쿠키가 있어도 조교 권한 없음, 조교 요청(헤더 있음)에 학생 쿠키가 있어도 학생 권한 없음, 헤더 없는 요청은 조교로 판정되지 않음, 교수 전용 경로에 조교 헤더·쿠키를 주면 403 문구, 조교 로그인 끊기·해제가 학생 명단·세션을 건드리지 않음, 학생 빼기·로그인 끊기가 조교를 건드리지 않음. `Origin` 검사 우회·헤더 없는 교차 사이트 요청 거절 시험 | |
| 4. 승인·숨김·복원·모드 전환·5초 경계의 경주(AC8, 오류 표) | 단위 시험(가짜 `Clock`): 같은 글에 승인과 숨김을 두 스레드로 동시에, 경계 정각 전환, 전환과 공개 작업의 두 순서(둘 다 "먼저 커밋된 쪽이 이김"), 같은 글 두 번 승인(공개 한 번), 서버 재시작 뒤 `hold`가 공개되지 않음(`load_pending` 시험) | |
| 5. 조교 응답에서 닉네임과 실명이 이어진다(C9). 출석 응답에 학번·이름이 있고 채팅 응답에 닉네임이 있어 한 응답에 함께 실리는 `live`가 있다 | 조교의 모든 응답(JSON 전수)에서 **공통 열쇠가 없음**을 검사: 멤버십 번호·명단 번호가 채팅 쪽에, 닉네임·멤버십 번호가 출석 쪽에 없는지 필드 이름과 값으로 스캔. 출석 현황의 실명 열람은 사용자 결정(스펙 미결정 질문)이라 허용 | |
| 6. 조교 코드가 학생 챌린지와 섞이거나, 메일 발송이 챌린지 표를 잘못 고른다 | `assistant_challenges` 전용 시험(60초·5회·10분·기기·이전 코드 안내) + 학생·조교 챌린지 공통 시험, `MailWorker._compose`의 종류별 분기 시험(발송 뒤 `to_email` 비움) | |
| 7. `PROFESSOR_ONLY` 같은 받는 쪽 필터에 조교가 들어가 조교가 받지 말아야 할 이벤트를 받거나, 학생이 받지 말아야 할 승인 대기 글을 받는다 | 이벤트 종류 전수 × (교수, 조교, 학생, 프로젝터) 표를 시험으로 고정. 공개 이벤트(`chat.message`)에 `hold` 글의 내용이 실리는 경우가 없는지 | |
| 8. 기존 패널 컴포넌트(`ProfessorChat`, `AttendancePanel`, `SendPanel`, `ProfessorQuiz`)가 교수 전용 API(출석코드, 퀴즈 만들기 등)를 호출해 조교 화면에서 오류가 난다 | 첫 화면 작업에서 패널별 호출 목록을 조사해 조교 모드(prop)로 끄고, 조교 화면 컴포넌트 시험에서 호출된 URL이 허용 목록 안인지 확인. E2E에서 조교 화면의 네트워크 요청 중 거절(403)이 0인지 본다 | |
| 9. 접근성(AC31): 배지·승인 대기·모드 선택이 화면 낭독기에서 1초마다 읽히거나 색만으로 전달된다 | 컴포넌트 시험으로 `aria-live` 영역과 갱신 규칙 확인(배지 갱신은 낭독하지 않고 0→양수 때 한 번), axe E2E(새 카드, 조교 화면), 390px 가로 넘침, 포커스 순서. 낭독기 실제 동작은 수동 확인으로 남긴다(한 번) | |
| 10. 목록 순서 키가 글 번호에서 `seq`로 바뀌어 `mergeOlder`·`floor`·"이전 글 더 보기" 경계 로직이 깨진다 | 004의 `chat.test.ts`, `classLive.test.ts`, E2E(004 T026)를 `seq` 기준으로 고쳐 통과시키고, 승인된 글이 아래에 붙는 경우·이전 글 더 보기 중 승인이 오는 경우를 시험에 더한다 | |
| 11. 기존 스펙 문구 정렬이 003·004·005의 승인 상태에 미치는 수준 | 사용자 확인: 정렬 PR의 변경 수준(표현 정리 vs 약속 변경)을 정한다. 이 PR은 승인 상태를 바꾸지 않는다(스펙 용어 절) | **사용자 결정 필요** |
| 12. 스펙에 없는 세부: 조교 최대 5명 초과 문구, 프로젝터 하단 문구("교수님이 숨긴 글은 나오지 않습니다."), 조교 화면의 로그아웃 버튼(없음), 로그인 유지 기본 켜짐에서 공용 기기 | 모두 스펙 변경 없이 구현할 수 있는 선택이라 구현 때 문구만 정하고 결정이 필요하면 사용자에게 알린다. 로그아웃 버튼은 만들지 않는다(C16, 학생도 없음) | **사용자 확인** |
| 13. 금칙어 한계: 부분 일치라 오탐, 공백·자모 우회는 못 막는다(스펙이 범위 밖으로 확정) | 시험으로 한계를 기록(대소문자·NFC 동치 일치, 우회는 통과). 오탐은 즉시 삭제 경로(AC17)로 대응 | |
| 14. 000 검증에 추가할 항목 제안 | `000-prototype-validation`에 "승인제 200명 동시 다시 받기(위험 2)"를 7번 아래 항목으로 더하자고 제안한다(이 PR은 000을 고치지 않는다) | 제안 |

## constitution 점검

| 원칙 | 충족 방법 |
|---|---|
| C1 | 승인·미승인·조교 글 수와 내용을 어떤 점수·내보내기에도 쓰지 않는다. 새 표(`chat_listing`, `chat_filter_words`)는 출석부 CSV와 공개 경로의 어느 질의에도 없다 |
| C2 | 공개 경로는 새 표 전부(`chat_listing`, `chat_filter_words`, `classroom_assistants`, `assistant_*`)를 읽지 않는다. 006의 `test_publish_build.py`가 `all_tables - ALLOWED_TABLES`를 자동 스캔하므로 새 표를 `ALLOWED_TABLES`에 넣지 않고 금지 집합 포함을 명시 단언하며, 필수 회귀 테스트(미승인·숨긴·조교 글, 금칙어, 조교 이메일이 공개 결과에 없음)를 추가한다 |
| C3 | 해당 없음(공개는 바뀌지 않는다). 조교는 공개 행동 전부 거절이다 |
| C5 | 새 표 전부 `classroom_id`를 가지고 복합 외래 키로 같은 강좌만 가리킨다. 모드·금칙어·조교·세션·링크가 모두 강좌 단위이고, 조교 쿠키 이름도 강좌별이다. 조직 칸은 만들지 않는다 |
| C6 | 승인·보류·숨김·복원·모드 변경·금칙어·조교 지정과 해제·인증 열람·조교 운영 행동 모두 추가만 한다(행위자 일반화로 `events` 등을 다시 만들 때도 추가만 트리거를 유지). 미승인 글 원문은 지우지 않는다(정리는 `purge.py`뿐) |
| C7 | 조교의 이메일은 `classroom_assistants`와 발송 대기 메일(발송 뒤 비움)에만 있다. 활동·행위자·채팅 기록은 `assistant_id`나 멤버십만 가리키고, `events._check`가 이메일 모양의 값을 막는다. 조교는 `accounts`와 섞이지 않는다. 필수 회귀 테스트(C7 확장): 전체 시나리오 뒤 DB 덤프에서 조교·학생 이메일이 허용된 표 밖에 없음 |
| C8 | 조교 판정은 `authz.decide`(허용 목록 + 기본 거부)와 `resolve_actor` 두 곳, 둘 다 `authz.py`에 있다. 라우트 전수 검사(`routes_without_authz`)에 새 라우트가 모두 걸리고, `Action` × 행위자 종류 표 시험이 허용 목록을 고정한다 |
| C9 | `identity.lookup`의 맨 앞 분기가 조교를 거절한다. 조교 화면에는 해당 구역과 API가 없고 응답에 닉네임↔실명 연결이 없다. 조교의 직접 요청은 거절되고 `identity_lookups`에 행이 생기지 않는다. 지난 회차 채팅은 `class.view`를 주지 않아 구조로 막는다 |
| C10 | 입장 안내와 채팅 탭 안내를 AC13 문장으로 바꾼다("교수님과 조교가 채팅을 관리하며, 작성자 확인은 교수님만"). '익명'이라는 말을 쓰지 않는다. 시험으로 두 안내와 서버가 주는 문구를 고정 |
| C11 | 조교 이메일·이름을 인증과 배정에만 쓰고 6개월 정리·강좌 삭제 때 `purge.py`가 같은 코드로 지운다. 인증 코드는 저장하지 않고 발송 주소는 보낸 뒤 비운다 |
| C12 | 조교 메일 지연 → "교수님께 알리기"와 교수 화면의 코드 확인(열람 기록). 승인 폭주 → 1인당 5개 상한과 읽기 전용 전환. 금칙어 오탐 → 즉시 삭제. 재연결은 상태를 통째로 다시 받아 모드·대기·배지를 복구(조교 연결 포함). 조교 장애는 교수 수업을 멈추지 않는다(조교 연결은 읽기 전용 구독과 별도 쿠키) |
| C13 | 모드·승인 상태·금칙어·조교·세션은 저장소에 먼저 쓰고 커밋 뒤 발행한다. `hold`/`approve`는 표 행이라 재시작 뒤에도 같고, 공개 작업은 시작할 때 공개 전 글을 다시 대기열에 넣되 `hold`는 건너뛴다 |
| C14 | 새 버튼·선택·입력 44px 이상, 키보드, 포커스 링, 상태는 아이콘·글, 배지·상태 낭독 규칙(위험 9), 390px. 색 토큰은 기존 정의 |
| C15 | 필터는 `ChatFilter` 인터페이스 한 곳, 방 발행·인증·조교 코드 계산은 기존 자리를 쓴다. Redis·플러그인·다중 조직은 만들지 않는다 |
| C16 | 범위 밖(AI·정규식·우회 탐지, 조교의 슬라이드·수업 시작·CSV·공개·지난 채팅 열람, 로그아웃 버튼, 보조 화면)은 만들지 않는다. 조교 `live`에 슬라이드·출석코드를 넣지 않는다 |
| C17 | 새 의존성 0개. 표준 라이브러리(`unicodedata`, `secrets`, `hmac`)와 기존 모듈만 쓴다 |
| C18 | 이 계획은 `plan/007-chat-moderation` Draft PR로 올리고 사용자가 `status: approved`를 커밋한 뒤 머지한다. 구현은 작은 PR로 쪼개고(아래 제안) 각 PR이 CI를 통과해야 머지한다. 마이그레이션은 한 번 적용되면 고치지 않는다(런너가 체크섬으로 막음) |

## 테스트 전략

**필수 회귀 테스트(이 스펙이 만드는 것, 먼저 작성)**
- (C2 확장) 미승인·숨긴·조교 글, 금칙어, 조교 이메일·이름을 시드하고 공개 내보내기를 실행하면 결과 어디에도 없다. `test_publish_build.py`에서 새 5개 표가 `ALLOWED_TABLES` 밖(`forbidden`)에 포함됨을 명시 단언한다.
- (C6 확장) `test_chat_schema.py`의 `DELETE`/`UPDATE` 금지 검사 정규식에 `chat_listing`을 더해 `purge.py` 밖에서 수정·삭제되지 않음을 고정한다.
- (C7 확장) 학생·조교 시나리오를 끝까지 돌린 뒤 모든 표를 훑어 이메일이 `classroom_assistants`, `roster_entries`, `accounts`, `join_requests`, `mail_outbox`(발송 전) 밖에 없다. 채팅·활동·운영 행위자 기록에 이메일 열이 없다(스키마 검사).
- (C9 확장) 조교가 작성자 확인·조회 기록을 요청하면 403이고 `identity_lookups`와 `events`에 행이 늘지 않는다. 교수 전용 경로 전수(헤더·쿠키 포함)가 조교에게 403 + "이 강좌에 대한 권한이 없습니다."이고 DB가 바뀌지 않는다(전후 스냅샷).

**서버 단위·통합(pytest)**
- 마이그레이션(위험 1), 상태 계산 `chat_state`(마지막 행 × 숨김 × 시각 표), 승인 순서(승인한 글이 `seq` 맨 뒤, 새로 고쳐도 같은 순서), 숨김·복원 규칙(AC7: 대기 중 숨김→모드 변경→복원), 모드 전환(AC8 경계·AC9), 1인당 대기 5개(숨긴 글 제외, 3초 제한 미소모), 금칙어(대소문자, NFC, 부분 일치, 첫 낱말 표시, 2·50자·100개·중복, 소급 없음, 교수·조교 면제, 복제 복사), `chat/older`의 `seq` 경계, 학생 본인 글 유지(AC10).
- 조교: 등록(5명·이메일 정규화·중복·해제 후 재등록), 입장(코드 60초·5회·10분·다른 기기·메일 실패 대체 경로), 로그인 끊기·해제의 세션·연결 종료, 강좌 보관 시 로그인 취소, 이중 신분(위험 3), 허용 목록(`Action` × 행위자 표), 행위자 기록 전수(조교가 한 모든 운영 행동에 `('assistant', 조교 번호)`가 남는다 — 행동 목록은 `chat`·`attendance`·`items`·`quiz` 라우트 표에서 생성), 응답 전수 스캔(위험 5), 이벤트 × 역할 표(위험 7), 지난 회차·종료 회차에서 조교의 채팅 접근 거절(`chat`, `older`, `live`).
- 정리: 6개월 정리와 강좌 삭제가 새 표를 지우고(`pii_purged` 수), 지우는 코드가 `purge.py` 한 곳뿐임을 기존 회귀 시험에 새 표를 더해 고정. `events`는 남는다.
- 재시작: 승인 대기·모드·금칙어·조교·로그인 유지가 서버 재시작 뒤 그대로(`test_restart_chat.py` 방식), `hold` 글은 재시작 뒤에도 공개되지 않는다.

**클라이언트 단위(vitest)**: `chat.ts`(`seq` 병합, 승인 글 아래 붙기, 본인 글 `mine` 유지, `chat.held` 처리), `chatPending`(배지 계산), 모드 선택(3단·키보드·아이콘), 학생 상태 문구, 금칙어·조교 카드 폼, 조교 입장 단계, 조교 화면 패널이 부르는 URL(허용 목록, 위험 8), `api.ts`의 조교 모드(헤더), `classLive.ts`(`?as=assistant`, `assistant_revoked` → 재연결하지 않고 안내).

**E2E(Playwright)**: 교수·조교 두 브라우저 컨텍스트 + 학생 둘 — 승인제 전체 흐름(보냄 → 대기 표시 → 조교 승인 → 프로젝터·다른 학생 1초 안에 맨 아래, 새로 고침 뒤 같은 순서), 자유→승인제 전환, 읽기 전용 전환, 금칙어 거절과 삭제 후 통과, 조교 입장(코드)과 "교수님께 알리기", 교수·조교 동시 승인 반영, 조교 로그인 끊기·해제 시 연결 종료 안내, 같은 이메일 학생·조교 이중 입장, 조교 화면에서 거절 요청이 없음. 접근성: 새 카드와 조교 화면 axe, 390px 가로 넘침, 배지 낭독 규칙.

**부하**: `load_chat.py` 승인제 시나리오(위험 2). 기준은 004와 같다.

## 구현 묶음 제안 (`/sdd-tasks` 입력)

서로 의존하는 순서로, 각 묶음이 하나의 PR이 되고 매 단계 main이 수업에 쓸 수 있어야 한다(C18).
1. 마이그레이션 0010·0011과 마이그레이션 시험(위험 1), `chat_start_read_only`/`chat_read_only` 열 이동 및 `attendance_decisions` 행위자 열 이동에 맞춰 기존 서버 코드(`classrooms.py`, `session_lifecycle.py`, `class_state.py`, `chat.py`, `session_clone.py`, `attendance.py`, `attendance_state.py`)의 SQL만 새 열로 교체한다. 이 PR에서는 기존 HTTP/WS 응답·요청 형식(`read_only`)을 그대로 유지해 클라이언트 무변경으로 전체 CI 통과를 보장한다(C18).
2. `chat_listing`·`chat_state`로 읽기·쓰기 경로 교체(동작 변화 없음, `seq` 순서, `client_key` 재전송 상태 반영, 부하 확인 — 위험 2·10).
3. 승인제: API·WS를 3단 `mode`로 전환하고(서버+클라이언트 동시 반영), 승인·보류·복원 분기, 공개 작업의 `hold` 판단, `BEGIN IMMEDIATE` 안의 대기 5개 검사, 본인 대기·숨김 글 30개 예외 유지, WebSocket 이벤트, 클라이언트 학생·교수·프로젝터 반영.
4. 금칙어: 표·API·필터·설정 카드, 복제 복사.
5. `authz`: `Actor`·`resolve_actor`·허용 목록, 행동 쪼개기(`session.present`, `attendance.manage`, `quiz.manage`), 행위자 도우미.
6. 조교 서버: 등록·링크·입장·세션·챌린지·메일·로그인 끊기·해제·정리.
7. 조교 화면과 수업 WebSocket 역할, `대기 N` 배지, C10 안내문, E2E, 접근성.
8. 문서 정렬 PR(001·003·004·005 문구), 000 검증 항목 제안 반영.
