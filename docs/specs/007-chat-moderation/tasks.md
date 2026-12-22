---
spec: 007-chat-moderation
status: approved        # draft | approved | stale
updated: 2026-12-21
---

# 작업: 채팅 보강 (승인제, 금칙어 필터, 조교)

> 규칙: 작업 하나는 혼자 검토할 수 있는 크기입니다. 모든 수용 기준(AC)은 하나 이상의 작업에 대응해야 합니다. 설계 논의는 plan.md에 씁니다.

- 작업 하나하나는 테스트를 먼저 씁니다. `plan.md`의 구현 흐름에 따라 아래 PR 묶음(1~8, 큰 묶음은 a/b로 분할)으로 진행하며 매 PR이 CI를 통과합니다(`feat/007-T0nn-T0mm-요약`, `docs/workflow.md`, C18).
  - 묶음 1(마이그레이션·열 이동·필수 회귀 기반): T001~T003
  - 묶음 2(`chat_listing`·`chat_state` 전환·기준선 부하): T004~T005
  - 묶음 3a(3단 모드·승인제 서버·조기 부하 측정): T006~T009
  - 묶음 3b(3단 모드·승인제 화면·C10 안내문·호환 정리): T010~T012
  - 묶음 4(금칙어 필터): T013~T014
  - 묶음 5(`authz` 조교 허용 목록·가드 재배선·C9 회귀): T015~T016
  - 묶음 6a(조교 관리·입장·보관·정리 서버): T017~T019
  - 묶음 6b(조교 수업·WebSocket·재시작·최종 부하): T020~T022
  - 묶음 7a(조교 클라이언트 기반·관리 카드·입장 화면): T023~T025
  - 묶음 7b(조교 대기·수업·출석 화면·E2E·접근성): T026~T028
  - 묶음 8(후속 문서 정렬, 별도 PR): T029
- **사용자 확정 사항(2026-12-21, plan 위험 11·12·14)**:
  - 위험 11: 후속 문서 정렬 PR(T029)은 기존 `001`·`003`·`004`·`005`의 `approved` 상태를 유지하는 표현·참조 정리(`"007에서 확장됨"` 참조 추가)로 처리한다.
  - 위험 12: 프로젝터 하단 문구(004 AC21)는 중립 문구 `"닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다."`로 정리한다(T011, T029). 조교 5명 초과 409 문구는 `"조교는 강좌당 최대 5명까지 등록할 수 있습니다."`로 확정하고(T017, T024), 조교 화면에 로그아웃 버튼은 두지 않는다(C16, T026~T027).
  - 위험 14: `000-prototype-validation`은 수정하지 않고, 승인제 200명 부하 측정 결과를 `007` 구현 notes(`notes/T005.md`, `notes/T009.md`, `notes/T022.md`)에만 기록한다.
- AC가 없는 작업은 constitution이나 plan이 요구하는 기반·검증·정렬 작업입니다.
- 작업마다 스펙 밖의 판단은 `notes/T0NN.md`에 남깁니다.

## 작업 목록 (의존 순서)

### 기반 · 마이그레이션 · 필수 회귀 (묶음 1)

- [x] **T001. 마이그레이션 `0010_chat_moderation.sql`·`0011_assistants.sql`과 C6·C7 스키마 검사**
  - 대응 AC: 없음 (기반·검증, plan 위험 1)
  - 의존: 없음
  - 먼저 쓸 테스트: (`constitution` 표시)
    - 0009까지 적용하고 대표 행(숨김·작성자 확인·출석 요청 처리·이벤트 포함)을 넣은 DB에 0010·0011을 적용하면 모든 행 수·`id`·내용이 그대로다.
    - `sqlite_master`의 색인·트리거가 빠짐없이 유지되고 `foreign_key_check`·`integrity_check`가 통과한다. 두 번 적용해도 같다.
    - (C6) `events` 세 트리거(`no_update`, `no_delete`, `no_replace`), `chat_listing` 수정·덮어쓰기·전이 트리거(`approve`는 마지막 `hold`만, `hold`는 없음/`post`만), `chat_messages_no_replace`(`coalesce(membership_id, github_id, assistant_id)`)가 동작한다.
    - (C6·C9) `chat_moderation_student_only`와 `identity_lookups_student_only`가 `!= 'student'` 조건이라 교수 글뿐 아니라 조교 글(`author_kind = 'assistant'`) 삽입도 DB에서 거절된다.
    - (C6) `test_chat_schema.py`의 `DELETE`/`UPDATE` 금지 소스 검사 정규식에 `chat_listing`이 추가된다.
    - `chat_listing.actor_ref`가 `actor_kind = 'system'`일 때 `NULL`을 허용한다. `chat_filter_words` 100개 상한 트리거(`WHERE classroom_id = NEW.classroom_id AND removed_at IS NULL`)와 `classroom_assistants` 5명 상한 트리거가 동작한다.
    - (C7) 새 표·행위자 기록에 이메일 열이 `classroom_assistants.email_norm` 외에는 없다.
  - 완료 기준: `0010_chat_moderation.sql`·`0011_assistants.sql`이 CI(Python 3.12 SQLite)와 로컬에서 모두 통과한다.
  - 관련 원칙: C5, C6, C7, C9, C13, C18

- [x] **T002. 기존 서버 코드·테스트·시드의 새 열 이동 (`read_only` API 호환 유지)**
  - 대응 AC: 없음 (기반·검증, plan 묶음 1)
  - 의존: T001
  - 먼저 쓸 테스트: 기존 001~006·009·010 서버 테스트가 `classrooms.chat_start_mode`, `class_sessions.chat_mode`, `attendance_decisions(actor_kind, actor_ref)`, `chat_moderation(actor_kind, actor_ref)` 위에서 동작하고 HTTP/WS 응답·요청 형식은 기존 `read_only`를 유지하는지 확인한다.
  - 완료 기준: `classrooms.py`, `session_lifecycle.py`, `class_state.py`, `chat.py`, `session_clone.py`, `attendance.py`, `attendance_state.py`의 읽기·쓰기 SQL(행위자 열 변경 포함)과 기존 서버 테스트 도우미·시드(`conftest.py`, `test_chat_*`, `test_classroom_clone.py`, `test_schema.py` 등)·E2E 시드를 새 열로 교체하고, 클라이언트 변경 없이 전체 서버 테스트·`constitution-tests`·E2E가 통과한다.
  - 관련 원칙: C6, C13, C18

- [x] **T003. 필수 회귀 테스트 확장(C2 공개 경로, C7 이메일 스캔)**
  - 대응 AC: 없음 (기반·검증, plan 필수 회귀)
  - 의존: T001
  - 먼저 쓸 테스트: (`constitution` 표시)
    - (C2) `test_publish_build.py`에서 새 5개 표(`chat_listing`, `chat_filter_words`, `classroom_assistants`, `assistant_challenges`, `assistant_logins`)가 `ALLOWED_TABLES` 밖(`forbidden`)에 포함됨을 명시 단언한다.
    - (C2) 미승인(`hold`)·숨김·조교 글, 금칙어, 조교 이메일·이름을 시드한 DB로 공개 내보내기를 실행하면 결과 어디에도 해당 값이 없다.
    - (C7) 학생·조교 이메일을 시드한 시나리오 뒤 모든 표를 스캔해 이메일이 허용된 표(`classroom_assistants`, `roster_entries`, `accounts`, `join_requests`, 발송 전 `mail_outbox`) 밖에 없다.
  - 완료 기준: 필수 회귀 테스트가 `constitution-tests`에 들어가 통과한다. (T022에서 실제 금칙어·조교 API 시나리오로 다시 확인)
  - 관련 원칙: C2, C7

### `chat_listing`·`chat_state` 전환 (묶음 2)

- [x] **T004. 서버: `chat_listing`·`chat_state`로 읽기·쓰기 교체 및 `seq` 순서**
  - 대응 AC: AC4(순서 기반), AC10(기반), AC12(상태 계산 기반)
  - 의존: T002
  - 먼저 쓸 테스트:
    - `chat_state` 단위 표 테스트: 마지막 행(`post`/`hold`/`approve`) × 숨김 여부 × `visible_at <= now` × 보는 사람(`professor`/`student`/`projector`/`replay`).
    - 자유 모드 글쓰기가 같은 트랜잭션에서 `chat_listing`에 `post`를 쓰고, 모든 응답 글에 `seq`가 포함되며 `seq` 역순 색인으로 읽힌다.
    - `client_key` 재전송(`find_press`)이 단순 `view()`가 아니라 현재 `chat_state`(`hold`/`approve`/`hidden`·`seq` 반영)를 돌려준다.
    - `GET .../chat/older?before={seq}`가 글 번호 대신 `seq` 경계로 동작한다.
  - 완료 기준: 기존 004 채팅 서버 테스트가 동작 변화 없이 모두 통과한다.
  - 관련 원칙: C6, C12, C13

- [x] **T005. 클라이언트 `seq` 병합·경계 교체와 `load_chat.py` 기준선 측정**
  - 대응 AC: AC4(클라이언트 순서), AC10(클라이언트 순서)
  - 의존: T004
  - 먼저 쓸 테스트: `chat.test.ts`·`classLive.test.ts`에서 `seq` 기반 정렬·중복 제거·`floor`/`mergeOlder` 경계(승인된 글이 맨 아래에 붙는 경우, 이전 글 더 보기 중 승인이 오는 경우)가 실패하는 것을 먼저 확인한다.
  - 완료 기준: 클라이언트 단위 테스트가 모두 통과하고, `server/scripts/load_chat.py`로 기존 (가)(나) 기준(유실 0, 중복 0, 전달 p95 1초, 다시 받기 p95 1초)을 측정해 `notes/T005.md`에 기록한다(plan 위험 2 기준선, `000` 미수정).
  - 관련 원칙: C12, C14

### 채팅 3단 모드와 승인제 서버 + 조기 부하 측정 (묶음 3a)

- [x] **T006. 서버: 3단 채팅 모드 API·전환 트랜잭션·수업 시작·복제 (호환 기간 병행)**
  - 대응 AC: AC1(서버), AC8(전환 트랜잭션), AC9(서버)
  - 의존: T004
  - 먼저 쓸 테스트:
    - `PUT /api/classrooms/{id}/chat-start-mode {mode}`가 `free`/`approval`/`read_only`만 받고 잘못된 값은 422, 같은 값이면 기록 없음, 변경 시 `events`에 `chat_start_mode_changed` `{from, to}`를 남긴다. 수업 시작 시 회차 `chat_mode`로 복사되고, 분반·복제 시 `chat_start_mode`가 복사된다.
    - `PUT /api/classrooms/{id}/sessions/{s}/chat-settings {mode?, on_projector?}`: 자유→승인제 전환 시 쓰기 잠금(`BEGIN IMMEDIATE`) 안에서 공개 전 학생 글(`visible_at > now`)에 `hold`를 쌓고 커밋 뒤 `chat.settings{mode, on_projector, version}`와 `chat.held{session_id, message_ids}`를 발행한다(5초 경계 정각 포함).
    - 승인제→자유는 새 글만 5초 대기를 따르고 기존 `hold`는 그대로 남는다. 승인제→읽기 전용은 새 글 차단·기존 대기 유지, 읽기 전용→승인제는 새 글이 `hold`로 들어간다.
    - 호환 기간(T010 전까지): 응답·WS에 `mode`와 함께 파생 `read_only`(`mode == "read_only"`)를 유지하고 구 요청 `{read_only}`도 받아 기존 클라이언트 CI가 깨지지 않게 한다(C18).
  - 완료 기준: 테스트와 기존 클라이언트·E2E CI가 모두 통과한다.
  - 관련 원칙: C5, C6, C8, C13, C18

- [x] **T007. 서버: 승인제 글쓰기, 1인당 대기 5개 상한, `PUBLIC_ONLY` 필터 도입**
  - 대응 AC: AC2, AC3, AC10(본인 응답), AC30(발행 대상 분리)
  - 의존: T006
  - 먼저 쓸 테스트:
    - 승인제 학생 글쓰기: `visible_at = created_at`, `hold` 삽입, 운영 화면(`PROFESSOR_ONLY`)에만 `chat.created(review="pending")` 발행, 본인 응답에 `review: "pending"`, 타 학생·프로젝터 미노출.
    - 대기 5개 상한: `BEGIN IMMEDIATE` 안 `COUNT(*)`로 동시 6개 전송 경주를 막는다. 숨긴 글은 제외하고, 자유 전환 뒤 남은 `hold`도 다시 승인제로 돌아가면 상한에 포함한다. 초과 시 429 `"승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요."`(`retry_after` 없음, 3초 제한 미소모).
    - 공개 화면 전용 `PUBLIC_ONLY`(학생·프로젝터) 받는 쪽 필터 도입: `chat.message`가 학생·프로젝터에만 전달되고 운영 화면 중복 발행이 없으며, `hold` 글의 내용이 어떤 공개 이벤트에도 실리지 않는다.
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C6, C7, C12, C13

- [x] **T008. 서버: 승인·숨김·복원 규칙, 학생 최근 30개 본인 예외, 회차 관리 목록**
  - 대응 AC: AC4, AC5, AC6, AC7, AC8(경합), AC9(기존 대기 승인), AC10, AC12(종료·미승인), AC27(조교·교수 글 제외), AC30(서버 발행)
  - 의존: T007
  - 먼저 쓸 테스트:
    - `POST .../chat/{m}/approve`: 진행 중 회차 + 마지막 `hold` + 숨기지 않음일 때만 `approve` 추가(`seq` 맨 뒤), 커밋 뒤 `PUBLIC_ONLY` `chat.message`(`seq` 포함)와 운영 화면 `chat.created` 발행. 이미 승인됐거나 숨겨졌으면 변화 없이 현재 상태 반환. 종료 회차는 거절(AC12). 동시 승인·숨김 경주(`_MODERATION_ORDER`).
    - 복원(`restore`): 마지막 `chat_listing`이 `hold`인 글은 자유 모드 전환 뒤 `visible_at <= now`여도 `chat.message`로 공개하지 않고 운영 화면(`PROFESSOR_ONLY`)에만 `chat.created`를 발행한다(AC7). 자유 공개 대기·공개 완료 글 복원은 기존대로 공개.
    - `POST .../hide|restore`는 학생 글만 대상(교수·조교 글 404).
    - 학생 `live`·재접속 응답은 `seq` 역순 30개 바깥으로 밀려난 본인의 `hold`·숨김 글도 예외로 함께 돌려준다(AC10).
    - `GET .../chat/messages`에 미승인 글 `review: "pending"`이 포함되고 조교·교수 글은 없다(AC12, AC27).
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C6, C7, C12, C13

- [x] **T009. 서버: `ChatReleaser` `hold` 제외·재시작 유지 및 승인제 200명 조기 부하 측정**
  - 대응 AC: AC8(공개 작업 경합), AC12(미승인 비공개)
  - 의존: T008
  - 먼저 쓸 테스트:
    - `load_pending()`이 마지막 `chat_listing`이 `hold`인 글을 빼고 읽는다.
    - `_release_one`이 쓰기 잠금 안에서 `hold` 여부를 재확인하고, 통과 시 `seq`를 실어 `chat.message`(`PUBLIC_ONLY`)를 발행한다.
    - 자유→승인제 전환과 공개 작업의 두 순서 모두 먼저 커밋된 쪽이 이긴다.
    - 실제 서버 프로세스 재시작(`test_restart_chat.py` 방식) 뒤 승인제 모드와 `hold` 글이 그대로 유지되고 자동 공개되지 않는다.
    - `server/scripts/load_chat.py` 승인제 시나리오(학생 200명, 1인당 대기 5개, 교수 1명 승인) 추가 및 `server/tests/test_load_chat_script.py` 갱신.
  - 완료 기준: 테스트 통과 및 승인제 200명 동시 다시 받기(p95 1초 이내, 유실·중복 0) 조기 측정 결과를 `notes/T009.md`에 기록한다(plan 위험 2 조기 확인, 미달 시 비정규화 후보 사용자 보고, `000` 미수정).
  - 관련 원칙: C6, C12, C13

### 채팅 3단 모드·승인제 화면 · C10 안내문 (묶음 3b)

- [x] **T010. 클라이언트: `chat.ts`·`classLive.ts`의 3단 `mode`·`chat.held`·본인 글 상태 및 `read_only` 호환 제거**
  - 대응 AC: AC1(상태), AC2, AC4, AC6, AC8(화면), AC10, AC30(수신)
  - 의존: T005, T008
  - 먼저 쓸 테스트: `chat.settings`의 `mode` 반영, `chat.held{session_id, message_ids}` 수신 시 해당 글의 대기 상태 전환, `chat.created`로 같은 번호 글 교체(승인·복원·대기 표시), `chat.message`의 `seq` 순서 삽입(승인 글 맨 아래), `mine` 유지, 재연결 시 본인 `hold`·숨김 글 유지를 검증한다.
  - 완료 기준: `chat.test.ts`·`classLive.test.ts` 통과 및 T006에서 임시 유지한 서버 `read_only` 호환 필드를 제거해 `mode` 단일 계약으로 정리한다(전체 CI 통과).
  - 관련 원칙: C12, C13, C18

- [x] **T011. 클라이언트: 3단 모드 선택, 승인제 화면, `대기 N` 배지, 프로젝터 중립 문구**
  - 대응 AC: AC1, AC2, AC3(화면), AC4, AC5, AC6, AC9, AC11, AC12(관리 화면), AC31(3단·대기·배지)
  - 의존: T010
  - 먼저 쓸 테스트:
    - `ChatSwitches`: 자유/승인제/읽기 전용 3단 라디오 그룹(아이콘·글·색 토큰, 44px, 키보드, 포커스 링).
    - `ChatStartModeSettings`: 설정 탭 3단 선택(기본 자유).
    - `ProfessorChat`: `"승인 대기"` 표시와 **승인**·**숨김** 버튼(확인 없이 즉시), 숨김 문구(`"숨김 처리됨 · 닉네임 / 학생에게 보이지 않습니다. 원문은 보존됩니다."`)와 원문 펼치기·복원.
    - `chatPending` 배지 계산: 퀴즈·자료 등 다른 탭을 볼 때 채팅 탭 옆 `대기 N` 표시(승인제→자유 전환 뒤 남은 미승인 글 + 공개 전 자유 글 포함, 숨긴 글 제외, 0건 숨김), 배지 `aria-live` 끔, 별도 상태 영역이 0→양수 전환 시 한 번만 낭독.
    - `StudentChat`: `"승인 대기 중"`, `"이 글이 숨겨졌습니다."`, 대기 5개 거절 문구와 입력 유지.
    - `ProjectorChat`: 승인된 글이 `seq` 순서 맨 아래 표시, 하단 문구를 `"닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다."`로 변경(사용자 결정 2026-12-21, 기존 004 AC21 테스트 기대값 갱신).
    - 회차 화면 채팅 기록: 미승인 글 `"미승인"` 표시와 원문 보존.
  - 완료 기준: vitest, `svelte-check`, `npm run build` 통과.
  - 관련 원칙: C6, C12, C14

- [x] **T012. 클라이언트: C10 채팅 이용 안내문 교체**
  - 대응 AC: AC13
  - 의존: T011
  - 먼저 쓸 테스트: 입장 `NoticeStep`과 `StudentChat` 아래 안내 문구가 AC13의 정확한 문장(`"교수님과 조교가 채팅을 관리하며, 작성자 확인은 교수님만"`)으로 바뀌고 `'익명'`이라는 말이 없음을 검증한다(기존 001·004 안내 테스트 갱신 포함 — 조교 입장 API 도입 전에 선반영).
  - 완료 기준: 컴포넌트·E2E 안내 테스트 통과.
  - 관련 원칙: C10

### 강좌별 금칙어 필터 (묶음 4)

- [ ] **T013. 서버: 금칙어 필터(`ChatFilter`)와 관리 API·복제 복사**
  - 대응 AC: AC14, AC15, AC16, AC17
  - 의존: T001, T008
  - 먼저 쓸 테스트:
    - `GET|POST /api/classrooms/{id}/chat-words`, `DELETE .../chat-words/{w}`(교수 전용 `chat.words`): `tidy_text` 정리 후 2~50자(위반 422 `"금칙어는 2~50자로 입력해 주세요."`), NFC+`casefold` 중복 409 `"이미 등록된 금칙어입니다."`, 100개 상한 409(쓰기 트랜잭션 안 카운트 + DB 트리거 이중 방어), 소프트 삭제(`removed_at`), 보관 강좌 읽기만(쓰기 409), `events`에 낱말 번호만(`chat_word_added`/`removed`).
    - `screen_message` + `ChatFilter`: 부분 문자열·대소문자·NFC 동치 일치, 등록 순서 첫 일치 낱말 반환, 422 `"보낼 수 없는 표현('…')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요."`, 3초 제한 미소모. 공백·자모 우회는 통과함을 한계 테스트로 기록(plan 위험 13).
    - 추가·삭제 즉시 적용, 기존 저장/승인 대기 글 비소급(승인 시 공개), 교수 글 면제(조교 글 면제는 T020).
    - 분반·복제 시 살아 있는 금칙어 복사.
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C5, C6, C8, C12, C15

- [ ] **T014. 클라이언트: 설정 탭 채팅 금칙어 카드와 학생 거절 안내**
  - 대응 AC: AC14, AC16, AC31(금칙어 카드)
  - 의존: T011, T013
  - 먼저 쓸 테스트: `ChatWordsSettings` 카드(추가·삭제, 2~50자·중복·100개 오류 문구, 보관 강좌 읽기 전용, 44px·키보드·포커스 링·390px). `StudentChat`에서 금칙어 422 거절 문구 표시와 입력 보존.
  - 완료 기준: 컴포넌트 테스트 통과.
  - 관련 원칙: C12, C14

### 단일 권한 판단(`authz`) 확장과 C9 필수 회귀 (묶음 5)

- [ ] **T015. 서버: `authz` 조교 `Actor`, 행동 분리, `decide` 허용 목록, C9 필수 회귀 확장**
  - 대응 AC: AC25(권한), AC26(권한), AC28(권한)
  - 의존: T002, T013 (`chat.words` 행동 포함 전체 `Action` 열거 대조)
  - 먼저 쓸 테스트: (`constitution` 표시)
    - `Action` 전수 × (소유 교수, 다른 교수, 활성 조교, 해제된 조교, 다른 강좌 조교, 입장 학생, 비로그인, 보관 강좌) 허용·거부 표: 허용 목록 밖 모두 `no_class_permission`(`"이 강좌에 대한 권한이 없습니다."`).
    - 행동 쪼개기: `session.present`에서 `attendance.control`·`items.send` 분리, `attendance.manage`에서 `attendance.operate` 분리(설정·CSV·출석코드는 교수 전용 유지), `quiz.manage`에서 `quiz.read` 분리, `class.view`에서 `class.live` 분리(`class.view`의 슬라이드·다시 보기·이전 글 더 보기는 조교 거부). `chat.words`, `assistant.manage`, `assistant.enter` 포함.
    - (C9 필수 회귀) `identity.lookup` 최앞단 분기가 조교를 거절함을 단위 표로 고정.
  - 완료 기준: `authz` 단위·`constitution` 테스트 통과.
  - 관련 원칙: C8, C9

- [ ] **T016. 서버: `resolve_actor`, 교차 사이트 검사, 라우트 가드 재배선, `actor_ref` 도우미**
  - 대응 AC: AC23(행위자 판정), AC25(라우트), AC26(라우트), AC28(라우트·C9), AC29(행위자 도우미)
  - 의존: T015
  - 먼저 쓸 테스트: (`constitution` 표시)
    - `resolve_actor`: `X-Actor: assistant`(WS `?as=assistant`)가 있으면 그 강좌의 유효 조교 쿠키만 확인(무효면 익명, 교수·학생 쿠키로 떨어지지 않음), 없으면 교수→학생. 교수 전용 경로에 조교 헤더·쿠키 시 403 문구, 역할 미명시 거절 시 유효 조교 쿠키가 있으면 같은 403 문구.
    - `Origin` 검사 우회·헤더 없는 교차 사이트 변경 요청이 조교 쿠키로 통과하지 않음(plan 위험 3).
    - `guard()`의 `classroom is None` 분기에 `Action.ASSISTANT_ENTER` 예외 추가(없는·폐기 조교 토큰이 401이 아니라 404).
    - (C9 필수 회귀) 실제 HTTP 라우트 전수에서 조교(헤더·쿠키 포함)가 `identity.lookup`(작성자 확인·조회 기록)과 교수 전용 경로 전수를 요청하면 403 + `"이 강좌에 대한 권한이 없습니다."`이고 DB 전후 스냅샷 무변경(`identity_lookups`·`events` 행 증가 0).
  - 완료 기준: `attendance.py`, `attendance_state.py`, `session_items.py`, `quizzes.py`, `chat.py`, `class_state.py`, `ws_class.py`의 `Depends(guard(...))`를 분리된 새 행동으로 재배선하고 `authz.actor_ref(actor)` 도우미를 적용한다. `routes_without_authz` 전수 검사와 기존 교수·학생 서버 테스트 전체가 회귀 없이 통과한다.
  - 관련 원칙: C6, C8, C9

### 조교 관리 · 입장 · 보관 · 정리 서버 (묶음 6a)

- [ ] **T017. 서버: 조교 등록·해제·로그인 끊기·초대 링크·대기 코드 API**
  - 대응 AC: AC18, AC19, AC21, AC22(해제·로그인 끊기), AC29(관리 기록)
  - 의존: T016
  - 먼저 쓸 테스트:
    - `GET|POST /api/classrooms/{id}/assistants`: 이름 1~50자, `normalize_email`, 활성 중복 409 `"이미 등록된 조교 이메일입니다."`, 5명 초과 409 `"조교는 강좌당 최대 5명까지 등록할 수 있습니다."`(사용자 결정 2026-12-21, DB 트리거 이중 방어), 해제 이메일 재등록 허용, 보관 강좌 쓰기 409.
    - `DELETE .../assistants/{a}`(해제), `POST .../assistants/{a}/logout`(로그인 끊기): 트랜잭션 내 `removed_at`/`revoked_at`과 활성 챌린지 대체를 쓰고 커밋 뒤 `assistant_revoked{assistant_id, reason}` 발행.
    - `GET .../assistants/invite`, `POST .../assistants/invite/regenerate`: 학생 초대 토큰과 별개, 재발급 시 이전 링크 무효, 분반·복제 시 조교·링크 미복사(AC19).
    - `GET .../assistants/pending-codes`: 계산된 6자리 코드와 조교 이름, 열람마다 `events`에 `assistant_code_viewed`(`subject_roster_entry_id=None`, `payload={"assistant_id": ...}`). `GET .../waiting`에 `assistant_codes` 추가(열람 기록 없음).
    - `events`에 `assistant_added`/`removed`/`logout`/`code_viewed`(이메일 없음, C7).
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C5, C6, C7, C8, C12, C13

- [ ] **T018. 서버: `assistant_challenges`, `assistant_logins`, 조교 입장 API, `MailWorker` 분기**
  - 대응 AC: AC20, AC21(교수님께 알리기), AC23(세션 분리)
  - 의존: T017
  - 먼저 쓸 테스트:
    - `assistant_challenges` 전용 및 학생 `login_challenges` 공통 시나리오 시험(10분 유효, 5회 시도, 60초 재발송 대기, 기기 불일치, 이전 코드 대체, 코드 미저장).
    - `MailWorker._compose`의 `kind='assistant_code'` 분기(조교 전용 제목·본문 `"조교 입장 인증 코드"`, 발송 후 `to_email` 비움).
    - `/api/assistant/{token}`: 틀린/폐기/삭제 링크(404), 보관 강좌 차단, `POST .../email`·`.../resend`(미등록·해제 이메일 422 `"이 강좌의 조교로 등록되지 않은 이메일입니다."`, 메일 미발송), `POST .../notify-professor`(`/ws/admin`에 `assistant_pending.created/updated`), `POST .../code {email, code, keep_login}`(강좌별 쿠키 `assistant_{강좌}` HttpOnly SameSite=Lax, `keep_login` 끄면 24시간), `GET .../me`.
    - 이중 신분(AC23): 조교 입장은 학생 멤버십·닉네임·출석 대상을 만들지 않음을 단언하고, 같은 이메일로 학생·조교 동시 입장 시 챌린지·세션·로그인 끊기·해제·명단 빼기가 서로 영향 없음을 검증한다. `Origin` 없는 교차 사이트 입장 요청 거절 확인.
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C5, C7, C11, C12, C13

- [ ] **T019. 서버: 강좌 보관 시 조교 세션 취소·발행 및 `purge.py` 6개월 정리·강좌 삭제**
  - 대응 AC: AC22(보관·6개월·삭제)
  - 의존: T017, T018
  - 먼저 쓸 테스트:
    - `archive_classroom`: 같은 트랜잭션에서 `assistant_logins` 취소·활성 `assistant_challenges` 대체 후, 커밋 뒤 `assistant_revoked{assistant_id, reason: "assistant_signed_out"}` 발행(실제 열린 WS 닫힘 확인은 T021).
    - `purge.py`: 6개월 정리와 강좌 삭제가 `chat_listing`→`CHAT_TABLES`, `assistant_logins`·`assistant_challenges`·`classroom_assistants`, `chat_filter_words`를 외래 키 순서대로 지우고 `classrooms.assistant_invite_token = NULL`로 비운다. `pii_purged`에 삭제 수 반영, `events` 보존(이메일 없음). 지우는 코드가 `purge.py` 한 곳뿐임을 소스 검사로 고정.
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C6, C7, C11, C13

### 조교 수업 · 실시간 · 최종 서버 검증 (묶음 6b)

- [ ] **T020. 서버: 조교 글쓰기(`"조교"`), `class.live`·`sessions`·`quiz_live`, 지난 회차 차단, 응답 격리·행위자 전수**
  - 대응 AC: AC5(조교 글 보호), AC17(조교 글 금칙어 면제), AC24(서버), AC25, AC26(서버·지난 회차 차단), AC27, AC28(응답 격리), AC29(운영 행위자 전수)
  - 의존: T016, T017, T018
  - 먼저 쓸 테스트:
    - 조교 글쓰기: `author_kind='assistant'`, 3초 제한·금칙어·공개 대기 없음, `chat.message` 즉시 발행(공개 모양 `author: "assistant"`, 조교 번호 없음), 숨김·작성자 확인 목록 제외 및 시도 거절.
    - `GET /api/class/{id}/sessions`(조교): 진행 중·종료(`ended`) 회차 반환, 슬라이드 묶음(`deck`) 제외.
    - `GET /api/class/{id}/sessions/{s}/live`(조교): 진행 중 회차만(예정·종료 409), `deck`·출석코드 제외, `quizzes.quiz_live()` `viewer="assistant"`로 퀴즈 목록+실제 숫자 반환.
    - 지난 회차 채팅 접근 차단(AC26): 조교가 종료 회차 `live`(409), `GET .../chat/older`(403), `GET .../chat/messages`(403), 슬라이드 파일(403)을 요청하면 모두 거절된다.
    - 조교 응답 JSON 전수 스캔(plan 위험 5): 채팅 쪽에 멤버십·명단 번호 없음, 출석 쪽에 닉네임·멤버십 번호 없음(공통 열쇠 0).
    - 행위자 기록 전수: 조교가 실행한 모든 운영 행동(채팅·출석·자료·퀴즈)에 `('assistant', assistant_id)` 기록 확인.
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C5, C6, C7, C8, C9, C13, C16

- [ ] **T021. 서버: WebSocket `/ws/class` 조교 역할, 운영 필터 포함, `assistant_revoked` 종료, 이벤트 × 역할 표**
  - 대응 AC: AC22(WS 종료), AC24(WS), AC30(교수·조교 동시 반영)
  - 의존: T019, T020
  - 먼저 쓸 테스트:
    - `/ws/class/{id}?as=assistant`: `ready{role:"assistant"}`, `PROFESSOR_ONLY`·`SCREENS_ONLY` 운영 필터에 조교 포함(교수·조교 동시 반영).
    - `assistant_revoked`(해제 `assistant_removed`, 로그인 끊기 `assistant_signed_out`, 강좌 보관 `assistant_signed_out` 모두 포함) 수신 시 해당 조교 연결만(대기 화면 포함) `goodbye{reason, message}` + 4403 닫힘(타 화면 미수신).
    - 이벤트 종류 전수 × (교수, 조교, 학생, 프로젝터) 표 테스트(plan 위험 7).
  - 완료 기준: 테스트 통과.
  - 관련 원칙: C8, C9, C12, C13

- [ ] **T022. 서버: 재시작 복구, C2·C7 실경로 필수 회귀 재검증, 조교 포함 승인제 부하 재측정**
  - 대응 AC: AC22, AC29 (재시작·필수 회귀)
  - 의존: T009, T013, T021
  - 먼저 쓸 테스트: (`constitution` 표시)
    - 실제 서버 프로세스 재시작(`test_restart_chat.py` 방식) 뒤 승인제 모드, `hold` 글, 금칙어, 조교 지정·로그인 유지가 그대로 남는다.
    - T003의 C2·C7 필수 회귀에 실제 금칙어·조교 글·조교 입장·운영 행동 전체 시나리오를 추가해 공개 결과와 DB 덤프를 재검증한다.
    - `server/scripts/load_chat.py` 조교 2명 승인 시나리오(학생 200명, 1인당 대기 5개)를 실행한다(plan 위험 2 최종 확인).
  - 완료 기준: 테스트 통과 및 부하 측정 결과를 `notes/T022.md`에 기록한다(`000` 미수정).
  - 관련 원칙: C2, C7, C12, C13

### 조교 클라이언트 기반 · 관리 · 입장 (묶음 7a)

- [ ] **T023. 클라이언트: `api.ts` 조교 모드, `classLive.ts` 조교 연결·종료 안내, `"조교"` 작성자 배지**
  - 대응 AC: AC22(연결 종료 안내), AC23(헤더 분리), AC27(배지 표시)
  - 의존: T010, T021
  - 먼저 쓸 테스트:
    - `api.ts` 조교 모드에서 모든 요청에 `X-Actor: assistant` 부여, 교수·학생 요청에는 미부여.
    - `classLive.ts`: `?as=assistant`, `assistant_revoked` → `goodbye` 문구(`"로그인이 끊겼습니다. 다시 입장해 주세요."` / `"이 강좌의 조교 권한이 해제되었습니다."`) 표시 후 재연결 금지.
    - 학생·프로젝터·교수 채팅 화면에서 `author: "assistant"` 글을 `"조교"` 배지(색+이름+위치/아이콘, 학생 글과 구분)로 표시.
  - 완료 기준: 단위·컴포넌트 테스트 통과.
  - 관련 원칙: C8, C12, C14

- [ ] **T024. 클라이언트: 설정 탭 조교 관리 카드(`AssistantSettings`)와 대기 배지**
  - 대응 AC: AC18, AC19, AC21, AC22(끊기·해제 UI), AC31(조교 카드)
  - 의존: T014, T017, T018 (설정 페이지 충돌 방지를 위해 T014 뒤 진행)
  - 먼저 쓸 테스트: 조교 등록(이름·이메일, 중복 409, 5명 초과 409 `"조교는 강좌당 최대 5명까지 등록할 수 있습니다."`), 목록(로그인 중 여부), 로그인 끊기, 해제 확인 창, 입장 링크 복사·재발급(학생 링크와 별개), 대기 중 인증 코드 표시, 보관 강좌 읽기 전용, `waiting.assistant_codes` 설정 탭 옆 표시, 44px·키보드·포커스 링·390px.
  - 완료 기준: 컴포넌트 테스트 통과.
  - 관련 원칙: C12, C14

- [ ] **T025. 클라이언트: 조교 입장 화면(`/assistant/join/[token]`)**
  - 대응 AC: AC20, AC21(교수님께 알리기), AC23(이중 신분), AC31(입장 화면)
  - 의존: T018, T023
  - 먼저 쓸 테스트: 기존 입장 단계 컴포넌트(`CodeStep` 등)를 API 함수 주입으로 재사용해 이메일 → 미등록 422 문구 → 6자리 코드(60초 재발송·5회·10분·기기 일치·**"교수님께 알리기"**) → 로그인 유지 선택(기본 켜짐, 공용 기기 안내) → `/assistant/[id]` 이동 흐름과 44px·키보드·포커스 링·390px을 검증한다.
  - 완료 기준: 컴포넌트 테스트 통과.
  - 관련 원칙: C12, C14

### 조교 대기 · 수업 · 출석 화면 · E2E · 접근성 (묶음 7b)

- [ ] **T026. 클라이언트: 공유 패널 조교 모드와 조교 대기·수업 화면(`/assistant/[id]`, `/live`)**
  - 대응 AC: AC11(조교 배지), AC22(종료·보관 안내), AC24, AC25, AC27(조교 화면 배지), AC28(화면 숨김), AC30(조교 반영), AC31(조교 화면)
  - 의존: T011, T021, T023
  - 먼저 쓸 테스트:
    - 공유 패널(`ProfessorChat`, `ChatSwitches`, `AttendancePanel`, `SendPanel`/`MaterialsPanel`, `ProfessorQuiz`)의 조교 모드에서 출석코드 상자·퀴즈 편집·작성자 확인·슬라이드·초대 링크·수업 시작/종료가 보이지 않고 호출되지 않는다(`live/+page.svelte` 무분기). 호출된 모든 URL이 조교 허용 목록 안인지 단언(plan 위험 8).
    - `/assistant/[id]`: 진행 중이면 `/assistant/[id]/live`, 없으면 `"진행 중인 수업이 없습니다."`와 회차별 출석 현황 링크. 시작·종료 시 자동 전환, 연결 끊김·해제·로그아웃·강좌 보관 안내와 재입장 링크.
    - `/assistant/[id]/live`: 채팅(승인·숨김·복원·모드·프로젝터 표시·`"조교"` 글쓰기·`대기 N` 배지), 출석(5분 연장·마감·다시 받기·수기 요청), 보내기/거두기, 퀴즈(열기·마감·결과).
    - 조교 대기·수업 화면 어디에도 로그아웃 버튼이 없음을 단언한다(사용자 결정 2026-12-21, C16).
  - 완료 기준: 컴포넌트 테스트, `svelte-check`, `npm run build` 통과.
  - 관련 원칙: C9, C14, C16

- [ ] **T027. 클라이언트: 조교 회차별 출석 화면(`/assistant/[id]/sessions/[sessionId]`)**
  - 대응 AC: AC26, AC28(화면 숨김), AC31(출석 화면)
  - 의존: T020, T023, T026
  - 먼저 쓸 테스트: `AttendanceTable`(현황·수기 보정·수기 요청)만 표시하고, `IdentityLookupCard`·`LookupHistory`·채팅 기록·공개·퀴즈 편집·로그아웃 버튼이 없음을 단언한다. 44px·키보드·포커스 링·390px 확인.
  - 완료 기준: 컴포넌트 테스트, `svelte-check`, `npm run build` 통과.
  - 관련 원칙: C9, C14, C16

- [ ] **T028. E2E 및 접근성(axe·키보드·390px) 전체 확인**
  - 대응 AC: AC1~AC31(전체 흐름·접근성 검증)
  - 의존: T012, T014, T022, T024, T025, T026, T027
  - 먼저 쓸 테스트: Playwright(교수·조교 컨텍스트 + 학생 2명 + 프로젝터):
    - 승인제 전체 흐름(보냄 → 대기 → 조교 승인 → 프로젝터·타 학생 1초 내 맨 아래, 새로 고침 후 순서 유지, 자유→승인제·승인제→자유·읽기 전용 전환, 대기 5개·복원 규칙·본인 글 유지·종료 후 미승인 비공개·프로젝터 중립 문구).
    - 금칙어 거절 → 설정에서 삭제 후 통과, 복제 복사.
    - 조교 지정·입장(코드·"교수님께 알리기"), 교수·조교 동시 승인 1초 반영, 조교 로그인 끊기·해제·강좌 보관 시 연결 종료 안내, 같은 이메일 학생·조교 이중 입장, 조교 화면 네트워크 응답 중 403 0건(plan 위험 8).
    - axe 위반 0(3단 모드, 승인 대기, 금칙어 카드, 조교 카드, 조교 입장/대기/수업/출석 화면), 44px 터치 영역, 키보드·포커스 링, 390px 가로 넘침 0, 배지 `aria-live` 0→양수 1회 규칙.
  - 완료 기준: CI `e2e` 통과 및 낭독기 실제 수동 확인 항목을 `notes/T028.md`에 기록.
  - 관련 원칙: C2, C7, C9, C12, C13, C14

### 후속 문서 정렬 (묶음 8, 별도 PR)

- [ ] **T029. 기존 스펙(`001`·`003`·`004`·`005`) 표현·참조 정렬**
  - 대응 AC: 없음 (문서 정렬, 별도 PR)
  - 의존: T028
  - 먼저 쓸 테스트: 정렬 PR이 `001`·`003`·`004`·`005`의 `status: approved`를 유지하고 기존 AC 번호·원래 동작을 훼손하지 않으며 `ALLOW_DRAFT=false python3 scripts/sdd-check.py`를 통과하는지 확인한다(사용자 결정 2026-12-21: 표현·참조 정리 수준, `000-prototype-validation` 미수정).
  - 완료 기준: `001`(AC27 안내문·조교 범위 밖), `003`(조교 권한 범위 밖), `004`(채팅 3단·AC7/9/11/12/17/21/30·범위 밖·plan 확장 지점), `005`(조교 퀴즈 실행 범위 밖)에 `"007-chat-moderation에서 확장됨"` 참조와 표현 정렬을 단일 문서 PR로 반영한다.
  - 관련 원칙: C10, C16, C18

## AC 대응표

| AC | 작업 |
|---|---|
| AC1 | T006, T010, T011, T028 |
| AC2 | T007, T010, T011, T028 |
| AC3 | T007, T011, T028 |
| AC4 | T004, T005, T008, T010, T011, T028 |
| AC5 | T008, T011, T020, T028 |
| AC6 | T008, T010, T011, T028 |
| AC7 | T008, T028 |
| AC8 | T006, T008, T009, T010, T028 |
| AC9 | T006, T008, T011, T028 |
| AC10 | T004, T005, T007, T008, T010, T028 |
| AC11 | T011, T026, T028 |
| AC12 | T004, T008, T009, T011, T028 |
| AC13 | T012, T028 |
| AC14 | T013, T014, T028 |
| AC15 | T013, T028 |
| AC16 | T013, T014, T028 |
| AC17 | T013, T020, T028 |
| AC18 | T017, T024, T028 |
| AC19 | T017, T024, T028 |
| AC20 | T018, T025, T028 |
| AC21 | T017, T018, T024, T025, T028 |
| AC22 | T017, T019, T021, T022, T023, T024, T026, T028 |
| AC23 | T016, T018, T023, T025, T028 |
| AC24 | T020, T021, T026, T028 |
| AC25 | T015, T016, T020, T026, T028 |
| AC26 | T015, T016, T020, T027, T028 |
| AC27 | T008, T020, T023, T026, T028 |
| AC28 | T015, T016, T020, T026, T027, T028 |
| AC29 | T016, T017, T020, T022, T028 |
| AC30 | T007, T008, T010, T021, T026, T028 |
| AC31 | T011, T014, T024, T025, T026, T027, T028 |
