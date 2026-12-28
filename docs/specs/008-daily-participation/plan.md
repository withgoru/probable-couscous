---
spec: 008-daily-participation
status: approved        # draft | approved | stale
updated: 2026-12-26
---

# 계획: 오늘의 퀴즈와 참여 점수

> 규칙: 스펙의 요구사항을 다시 쓰지 않습니다. "어떻게 만들 것인가"만 씁니다. 확인되지 않은 가정은 아래 "위험과 검증"으로 보냅니다.

> **전제(먼저 읽을 것)**: 이 계획은 스펙이 아직 `draft`인 상태(main 560d53e, "작성자 판단 — 확인 필요" 8항목 미결정)에서 쓰였다. `sdd-check`는 `ALLOW_DRAFT=true`일 때만 통과하고 없으면 R2가 실패한다. 이 계획이 열린 항목에 기대는 곳은 셋이다: 면제 횟수 상한 100(마이그레이션 CHECK와 검증 상수), 반올림 자리(`format_tenths`), 학생·프로젝터에 지정 표시를 보이지 않음(`_shape`에만 `daily`). 스펙이 먼저 승인되어야 이 계획을 승인할 수 있다(위험 11). 스펙과 코드가 어긋난 두 곳(위험 3, 5)은 계획이 결정하지 않고 스펙 정렬 제안으로 올린다.

## 접근 요약

**저장하는 것은 열 두 개뿐이다.** `classrooms.absence_exemption_limit`(면제 횟수)와 `quizzes.is_daily`(오늘의 퀴즈 지정). 새 표가 없다. 참여 점수·응답 횟수·응답률은 어디에도 저장하지 않고, 읽을 때마다 **이미 있는 기록**(`class_sessions.first_started_at`, `attendance_marks`, `quiz_answers`)에서 계산한다(C6). 출석 판정은 003의 `attendance_state`를 다시 쓰고(출석부 CSV와 같은 줄을 지나므로 C12의 "출석부로 직접 계산" 대체 경로가 항상 같은 값을 준다), 응답 횟수는 005 응답 표에서 멤버십별로 세어 `identity` 모듈이 건네는 "지금 명단의 학생" 대응표로 학생에게 붙인다(C9: `member_identities`는 `identity.py`만 읽는다).

**계산은 정수만 쓴다.** 점수·응답률은 `(2000·n + d) // (2·d)`(소수 첫째 자리 단위의 사사오입)로 정수 "십분의 일 값"을 만들고 문자열로 바꾼다. 이진 부동소수점 `round()`는 쓰지 않는다(`5/16 = 31.25`가 `31.2`로 나온다: 아래 위험 1). 서버가 만든 문자열이 화면과 CSV의 유일한 값이고 클라이언트는 다시 계산하지 않는다.

**오늘의 퀴즈 지정은 005 퀴즈 처리기 옆에 붙는다.** 새 행동 `PUT …/quizzes/{id}/daily` 하나, 권한은 기존 `quiz.manage`(교수 전용)를 다시 쓰고, 실시간은 기존 `quiz.list`(교수·조교가 받고 학생·프로젝터는 받지 않는다)를 다시 쓴다. 학생·프로젝터가 받는 퀴즈 모양은 항목을 하나씩 적어 만드는 기존 코드(`shown_quiz`)라 `is_daily`가 새어 나갈 길이 없고, 그것을 시험으로 고정한다. 참여 탭·점수·CSV·면제 설정은 새 행동 `participation.manage` 하나(교수 전용, 보관된 강좌도 된다)로 판단한다. 새 외부 의존성은 0개다(C17).

## 기술 선택과 근거

| 영역 | 선택 | 근거 | 대안 |
|---|---|---|---|
| 스택·의존성 | 001~007과 같다(FastAPI, SQLite, SvelteKit). **새 외부 의존성 0개**(C17) | 반올림은 표준 정수 연산, CSV는 표준 `csv`, 대응표는 기존 SQL | `decimal`: 정수로 충분하고 단위(소수 첫째 자리)가 고정이라 쓰지 않는다 |
| 저장 | 열 두 개(`classrooms.absence_exemption_limit`, `quizzes.is_daily`)만 더한다. 점수·응답 횟수 표 없음 | C6: 파생 값은 저장하지 않는다. 출석을 고치면(003 수기 보정) 점수가 저절로 따라온다(AC11). 저장하면 고치는 경로와 어긋날 수 있다 | 점수 표·캐시: 출석 기록이 바뀔 때마다 무효화해야 하고 "직접 고칠 수 없다"를 DB가 지켜야 한다 |
| 시작한 회차(S) | `class_sessions.first_started_at IS NOT NULL`인 회차 수. 003 출석부(`attendance_book`)가 쓰는 조건과 **같은 것** | 시작 취소는 이 값을 비우고(`session_lifecycle`의 취소) 이어서 수업하기는 그대로 둔다 → AC10이 코드 변경 없이 맞는다. 출석부와 같은 조건이라 두 숫자가 어긋나지 않는다 | `status IN ('live','ended')`: 같은 뜻이지만 두 번째 정의가 생긴다(위험 7에서 두 조건이 같음을 시험으로 고정) |
| 출석 수(A) | `attendance_state`에 `attendance_matrix(db, classroom_id)` 추가: 시작한 회차 번호들과 지금 명단 학생마다 `(roster_entry_id, 학번, 이름, 회차별 출석 여부)`. 기존 `attendance_book`은 이것을 불러 지금과 **같은 반환값**을 만든다 | 출석 판정(`mark_view`·`attendance_status`)이 한 곳이다. 수기 출석도 `!= ABSENT`로 출석이다(AC7). 회차마다 한 번 읽는 `latest_marks` 구조(학생마다가 아니다)를 그대로 쓴다 | 점수 쪽에서 출석 규칙을 다시 구현: 003이 바뀌면 어긋난다 |
| 응답 횟수(R)·열린 오늘의 퀴즈(Q) | `quiz_results`에 두 함수: `daily_opened_count(db, cid)`(`is_daily = 1 AND opened_at IS NOT NULL`, 시작한 회차의 것), `daily_answer_counts(db, cid)` → `{membership_id: COUNT(DISTINCT quiz_id)}`. 최종 답(005)은 "있는지"만 본다: 응답은 추가만 하므로 행이 하나라도 있으면 최종 답이 있다 | AC6(바꿔도 1, 지정 안 한 퀴즈·안 연 퀴즈는 제외)이 `DISTINCT quiz_id`와 `is_daily`·`opened_at` 조건으로 풀린다. 정답 여부·단답 글·시각을 SQL이 읽지 않으므로 C4 위반이 구조적으로 없다. 열린 퀴즈가 있으면 시작 취소가 막히므로(`_NO_RECORDS`) `opened_at`만 보면 충분하다 | 응답 표를 학생 쪽 JOIN: C9 시험(`test_authz.py`)이 막는다 |
| 학생 대응 | `identity.py`에 `live_roster_by_membership(db, classroom_id)` → `{membership_id: roster_entry_id}`(`roster_entry_of`와 같은 조건: 명단에서 빠지지 않은 항목) | `member_identities`를 건드리는 곳이 `identity.py` 하나라는 시험(`test_c9_member_identities_is_touched_only_by_the_identity_module`)이 있다. 참여 모듈은 번호 대응표만 받고 닉네임·멤버십 표를 읽지 않는다 | 참여 모듈에서 직접 JOIN: C9 위반 |
| 산술 | `participation_core.py`(순수 함수, DB·시계 없음): `percent_tenths(n, d)`, `format_tenths(t)`, `score_of(started, attended, limit)` | 정수 연산이라 오차 0, 경계(0.05)를 단위 시험이 전수로 고정한다. 문자열을 서버가 만든다 | 클라이언트 계산: 화면·CSV가 어긋날 수 있다 |
| 권한 | 새 행동 `participation.manage`(참여 표, 참여 CSV, 면제 횟수 쓰기. 읽기는 아래 "강좌 항목"). `_SESSION_OWNER_ONLY`에 넣고 `_ACTIVE_ONLY`에는 넣지 않는다. 오늘의 퀴즈 지정·해제는 `quiz.manage` | 조교 허용 목록(`_ASSISTANT_ALLOWED`)은 기본 거부라 새 행동은 자동으로 조교에게 닫힌다. `_SESSION_OWNER_ONLY` 분기가 학생·다른 교수에게 `no_class_permission`(AC28 문구)을 낸다. 보관된 강좌에서 열람·CSV·면제 설정이 되려면 `_ACTIVE_ONLY`가 아니어야 한다(AC23, AC26). 지정·해제는 만들기·고치기와 같은 준비 행동이고 같은 사람(교수)·같은 조건(준비됨, 보관 거절)이라 새 행동을 만들지 않는다 | `participation.read`/`.settings` 분리: 판단이 같아 표만 늘어난다(`attendance.manage`도 설정·CSV를 한 행동으로 묶는다) |
| 라우트 가드 | 새 라우트는 모두 `class_access.guard_class(...)`. `authz.guard`를 쓰지 않는다 | `guard`는 학생을 로그인하지 않은 행위자로 만들어 401("로그인이 필요합니다")을 낸다. `guard_class`는 학생에게도 AC28 문구(403)를 낸다(`quizzes.py`·`attendance.py`와 같다) | `guard` |
| 실시간 | 새 메시지 없음. 지정·해제 뒤 기존 `_list_event` + `publish_class("quiz.list", to=PROFESSOR_ONLY)`(커밋 뒤, `seq` 포함) | `PROFESSOR_ONLY`는 교수와 조교 화면이 받고(`ws_class.py`) 학생·프로젝터는 받지 않는다 → AC4(교수·조교 1초 안 반영), AC5(학생·프로젝터에 안 보임) | 새 메시지 종류: 구독·재동기화 경로가 두 벌이 된다 |
| 참여 탭 새로 받기 | HTTP 읽기 한 번(`GET …/participation`), 수업 중인 회차가 있을 때만 화면이 10초마다 다시 부른다. WebSocket·새 이벤트 없음 | 점수는 보는 사람이 교수 한 명이고 10초 지연이 스펙(AC18)이다. 서버 푸시는 출석 변경마다 전체를 다시 계산해 보내야 한다 | WebSocket 푸시: 범위 밖 |
| CSV | 공용 모듈 `csv_export.py`로 `_cell`(수식 문자 앞에 `'`), 파일 이름 만들기(`_safe_char`, 60자), BOM+CRLF 응답을 `attendance.py`에서 옮긴다. 참여 CSV는 이것을 쓴다 | 003 출석부 CSV와 같은 방어를 두 벌 두지 않는다. **옮기기 전에** 003 CSV의 바이트 단위 기준 시험을 먼저 쓴다(AC21 "003 출석부 CSV는 바뀌지 않는다") | 참여 쪽에 복사: 방어가 어긋날 수 있다 |
| 마이그레이션 | `0012_daily_participation.sql` 한 파일. `ALTER TABLE … ADD COLUMN` 둘, 부분 고유 색인 하나, 트리거 둘. 표를 다시 만들지 않으므로 `foreign_keys=off` 줄이 필요 없다(0009·0011과 같다) | 열 추가만이라 되돌릴 범위가 작다. 실제 마이그레이션 체인에 얹어 적용·CHECK·색인·트리거를 확인했다(위험 2) | 표 재생성: 필요 없다 |

## 데이터 모델 변경

새 표 없음. 이메일·닉네임·학생 이름이 새로 저장되는 곳도 없다(C7). 모든 값은 이미 강좌 소속인 행(`classrooms`, `quizzes`)에 붙는다(C5).

### 0012_daily_participation.sql

1. **`classrooms.absence_exemption_limit INTEGER NOT NULL DEFAULT 2 CHECK (absence_exemption_limit BETWEEN 0 AND 100)`**. 기존 강좌도 `2`가 된다. 상한 100은 스펙 "작성자 판단" 항목이라 확정 전까지 이 CHECK 한 곳(과 `participation.py` 상수 하나)만 바뀌면 된다.
2. **`quizzes.is_daily INTEGER NOT NULL DEFAULT 0 CHECK (is_daily IN (0, 1))`**.
3. **`CREATE UNIQUE INDEX quizzes_one_daily ON quizzes(session_id) WHERE is_daily = 1`** — 한 회차에 지정된 퀴즈는 하나(AC2). 퀴즈는 `removed_at` 없이 **행을 지우므로**(005: 준비됨 퀴즈 지우기, 6개월 정리) "살아 있는/삭제되지 않은" 조건이 따로 필요 없고, 지정된 준비됨 퀴즈를 지우면 지정도 함께 사라진다(AC3). 동시에 두 퀴즈를 지정해도 DB가 하나만 받는다(`quizzes_one_open`과 같은 방식).
4. **트리거 `quizzes_daily_fixed_after_open`** — `BEFORE UPDATE OF is_daily`, `NEW.is_daily IS NOT OLD.is_daily AND OLD.opened_at IS NOT NULL` → 거절("연 퀴즈의 오늘의 퀴즈 지정은 바꿀 수 없습니다."). 연 뒤 지정이 고정된다(AC3). 같은 값으로 쓰면 통과해 멱등이다. 기존 `quizzes_fixed_after_open`은 `kind, prompt`만 보므로 겹치지 않는다.
5. **트리거 `quizzes_daily_not_in_ended_session`** — `BEFORE UPDATE OF is_daily`, 값이 바뀌고 그 퀴즈의 회차 `status = 'ended'`이면 거절. 처리기가 먼저 막고 DB가 한 번 더 막는다(AC3 "수업 종료 회차에서는 안 됨").
6. **기존 `quizzes` 장치와의 충돌 없음**(실제 `0007_quiz.sql` 확인): `quizzes_identity_fixed`는 `id, classroom_id, session_id, created_at`만, `quizzes_state_forward_only`는 `opened_at, closed_at, closed_by`만 막는다. `quizzes_start_ready`(INSERT)는 `opened_at/closed_at/closed_by`만 보므로 `is_daily = 1`로 새 준비됨 퀴즈를 넣는 복제(AC27)가 통과한다. `quizzes_no_replace`는 번호 덮어쓰기만 막는다. 새 열이 `UPDATE OF` 목록에 없으므로 기존 트리거는 지정 변경에 반응하지 않는다.

롤백·되돌리기: 열 추가라 앞 버전 코드는 새 열을 읽지 않고 그대로 동작한다. (C13: 서버를 다시 시작해도 값은 DB에 있다.)

### 기록(C6, C7)

새 이벤트 종류만 더한다(`events`는 추가만, 이메일·이름 키는 `_check`가 거절한다). 행위자는 `authz.actor_ref(actor)`(교수 `github_id`).

| 행동 | 이벤트 | 내용 |
|---|---|---|
| 면제 횟수 바꿈(값이 달라졌을 때만) | `absence_exemption_changed` | `{from, to}`, 학생 없음 |
| 오늘의 퀴즈 지정·해제(값이 달라졌을 때만) | `quiz_daily_changed` | `{session_id, quiz_id, from, to}`(불리언, 지정은 `false→true`) |
| 지정된 준비됨 퀴즈 지우기 | `quiz_deleted`(기존) | 내용에 `daily: true`를 더한다(지정이 함께 없어졌다는 사실) |

참여 점수·응답 횟수는 어떤 이벤트에도 싣지 않는다.

## 인터페이스

### 계산 규칙 (구현 위치: `participation_core.py`, 순수 함수)

- `percent_tenths(n, d)`: `d == 0`이면 `None`, 아니면 `(2000·n + d) // (2·d)`(= `floor(1000·n/d + 1/2)`).
- `format_tenths(t)`: `t % 10 == 0`이면 `str(t // 10)`, 아니면 `f"{t // 10}.{t % 10}"`.
- `score_of(S, A, E)`: `S == 0`이면 점수 없음. 그 외 `absent = S − A`, `exempted = min(absent, E)`, `effective_absent = absent − exempted`, `score = percent_tenths(S − effective_absent, S)`. `A`는 `0..S`로 가둔다(이론상 넘지 않지만 방어).
- 응답률은 `percent_tenths(R, Q)`(`Q == 0`이면 없음). 점수와 같은 두 함수를 쓴다.

### HTTP (모두 `guard_class`, 거절 문구는 AC28)

- `GET /api/classrooms/{id}/participation` (`participation.manage`, 보관된 강좌도 됨). 읽기 트랜잭션(`read_snapshot`) 하나에서 모두 읽는다.
  ```
  {started: S, exemption_limit: E, daily_opened: Q, live: bool,        # live: 수업 중인 회차가 있는가(AC18)
   students: [{roster_entry_id, student_no, name, attended: A, absent: S-A, exempted,
               score: "90" | null, daily_answered: R, daily_rate: "75" | null}],   # 학번 순
   server_now}
  ```
  응답 키는 정확히 이 집합이다(이메일·닉네임·멤버십 번호·채팅 수치·고른 답 없음, 시험이 키 집합을 고정한다). `S == 0`이면 모든 학생이 `attended 0, absent 0, exempted 0, score null`이고, `Q == 0`이면 `daily_rate null`(`daily_answered`는 0).
- `GET /api/classrooms/{id}/participation.csv` (`participation.manage`). 위와 **같은 계산 함수의 같은 스냅숏**을 쓰고 `csv_export`로 쓴다. 열은 정확히 10개, 이 순서: `학번, 이름, 출석 수, 결석 수, 면제된 결석 수, 시작한 회차 수, 참여 점수, 오늘의 퀴즈 응답 횟수, 열린 오늘의 퀴즈 수, 응답률`. 미산정은 빈 칸, 응답 횟수·열린 퀴즈 수는 `0`. 파일 이름 `"{강좌 이름} {분반} 참여 점수.csv"`, `Cache-Control: no-store`(AC23 "받는 순간의 사본"). 수강생 0명이어도 머리 줄만 담아 200.
- `PUT /api/classrooms/{id}/participation/settings` `{absence_exemption_limit: int}` → `{absence_exemption_limit}` (`participation.manage`). 값은 `type(x) is int`이고 0~100이 아니면 422 "0 이상 100 이하의 정수로 입력해 주세요."(`bool`·소수·문자열 거절). 쓰기 잠금(`transaction`) 안에서 이전 값을 읽고 **값이 바뀐 때만** 갱신과 `absence_exemption_changed` 기록(동시 저장은 마지막이 이긴다, 스펙 오류 표). 보관된 강좌도 쓸 수 있다(AC26)고 스펙이 정했으므로 `_writable` 같은 보관 거절을 두지 않는다.
  - 면제 횟수 **읽기**는 설정 탭이 `attendance_minutes`·`chat_start_mode`를 읽는 방식 그대로 `GET /api/classrooms/{id}`(`classroom.read`)의 강좌 항목에 `absence_exemption_limit`을 더해서 한다(`classrooms._ITEM_SQL`). 이 라우트는 `authz.guard`라 학생을 알아보지 못해(로그인하지 않은 것으로 처리, 401) 소유 교수만 지나간다(다른 교수 403, 조교 거절). 학생·조교·다른 교수가 이 항목에서 면제 횟수를 읽지 못함을 시험으로 고정한다(나중에 이 읽기가 학생에게 열리면 그 시험이 실패한다).
- `PUT /api/classrooms/{id}/sessions/{session_id}/quizzes/{quiz_id}/daily` `{daily: bool}` (`quiz.manage`). 쓰기 잠금 안에서: ① 보관 거절(`_still_active`) ② 회차·퀴즈 찾기(404) ③ 열었으면 409 "이미 연 퀴즈는 지정을 바꿀 수 없습니다." ④ 회차가 끝났으면 409(기존 `ENDED` 문구) ⑤ 이미 같은 값이면 쓰지 않고 200(멱등, 기록 없음) ⑥ 지정인데 같은 회차에 다른 지정이 있으면 409 "오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요."(DB 고유 색인의 `IntegrityError`도 같은 409로 바꾼다) ⑦ `UPDATE … WHERE opened_at IS NULL`(0행이면 ③과 같은 409) ⑧ `quiz_daily_changed` 기록 ⑨ 진행 중 회차면 `_list_event`. 응답은 갱신된 퀴즈 모양 `{quiz}`.
- **퀴즈 모양(`quizzes._shape`)에 `daily: bool`을 더한다**(`_QUIZ_COLUMNS`에 `is_daily` 추가). 이 모양은 교수·조교가 받는 목록(`GET …/quizzes`, `quiz.list`, `live`의 교수·조교 `quiz`)에만 쓰인다.
- **학생·프로젝터에는 싣지 않는다**: `shown_quiz`는 키를 하나씩 적어 dict를 만들고(`id, kind, prompt, choices, state, result_shown`), 이 계획은 그 함수와 `quiz_live`의 학생·프로젝터 분기를 **바꾸지 않는다**. `is_daily`는 `_shape`에만 있다.
- 그 밖의 변경: `delete_quiz`의 기록에 `daily`, `classrooms._insert_classroom`·`clone_classroom`에 면제 횟수, `session_clone._copy_quizzes`에 `is_daily`(아래 복제).

### WebSocket 메시지

새 종류 없음. 기존 `quiz.list`(`{session_id, seq, quizzes[…, daily]}`)가 교수·조교 수업 화면을 바꾼다. 학생·프로젝터가 받는 `quiz.shown`·`live`의 `shown`에는 `daily` 키가 없다.

### 복제(AC27)

`session_clone._copy_quizzes`가 `SELECT id, kind, prompt, is_daily`로 읽고 `INSERT INTO quizzes(classroom_id, session_id, kind, prompt, is_daily, created_at)`로 쓴다. 원본의 모든 퀴즈(마감된 것 포함)가 이미 "준비됨"으로 복사되므로 지정도 상태와 관계없이 따라간다. 회차당 최대 하나가 원본에서 이미 지켜지므로 새 회차의 고유 색인과 부딪히지 않는다. `clone_classroom`은 `SELECT … absence_exemption_limit`을, `_insert_classroom`은 같은 이름의 인자를 받아 `INSERT`에 싣는다(`attendance_minutes`와 같은 방식). 응답·출석·점수는 새 강좌에 없다.

### 보관·정리·삭제(C2, C11)

- **보관된 강좌**: 참여 표, CSV, 면제 설정은 `participation.manage`가 보관 여부를 보지 않으므로 된다. 지정·해제는 `quiz.manage` + `_still_active`가 409로 막는다(AC3).
- **6개월 정리·강좌 삭제**: `purge.py`를 고치지 않는다. `QUIZ_TABLES`가 `quizzes` 행을 지우므로 `is_daily`도 함께 사라지고, `quiz_answers`·`attendance_*`·`roster_entries`도 같이 지워지므로(응답·출석 기록) 점수는 계산할 재료가 없다. 면제 횟수 변경·지정 기록은 `events`에 남고 개인정보가 없다(AC32). 삭제된 강좌는 `decide`의 삭제 검사(소유 교수 분기보다 앞)가 모든 새 라우트를 404 "삭제된 강좌입니다."로 막는다. 열 값 `absence_exemption_limit` 자체는 개인정보가 아니라 강좌 행에 남는다(위험 5).
- **공개(C2)**: 새 표가 없고 `publish_*` 모듈은 열을 하나씩 적어 읽는다(`publish_quizzes`는 `id, kind, prompt`와 선택지, `publish_preview`·`publish_privacy`도 마찬가지). `is_daily`·`absence_exemption_limit`·참여 모듈 어느 것도 이들이 읽지 않는다. 이를 시험으로 고정한다(테스트 전략).

## 클라이언트 변경

- **탭**: `lib/routes.ts`의 `COURSE_TABS`에 `{ slug: 'participation', label: '참여' }`를 `invite`와 `publish` 사이에 넣는다(AC14 순서). 숫자 배지 없음(`CourseTabs.svelte`의 `countOf`가 0을 돌려준다). 영향받는 기존 시험: `routes.test.ts`, `CourseTabs.test.ts`, `e2e/ia-flow.spec.ts`, `e2e/helpers.ts`의 탭 단정, 보관 강좌 레이아웃 시험. 같은 묶음에서 고쳐 CI를 지킨다.
- **참여 탭**: `routes/courses/[id]/participation/+page.svelte`(+`+page.ts`는 `roster`와 같은 방식). 요약 줄, **참여 점수 CSV 내려받기**(기존 `AttendanceDownload` 패턴), **다시 불러오기**, 안내 문구, 표(`ParticipationTable.svelte`: 가로 스크롤 컨테이너, 줄 높이 고정, 미산정 `-`는 `aria-label="미산정"`과 보이는 글). 수업 중인 회차가 있으면(`live`) `setInterval` 10초, 화면이 숨겨지면 멈춘다. 표는 `aria-live`를 쓰지 않는다(AC34). 불러오기 실패 시 마지막 값을 남기고 "마지막으로 받은 값입니다."를 보인다. 숫자와 글만 보이고 서버가 준 문자열을 그대로 쓴다.
- **설정 탭**: `AbsenceExemptionSettings.svelte`(`AttendanceSettings`와 같은 구조: 보이는 이름표, 오류는 입력 칸 옆, "저장했습니다."). 값은 강좌 항목의 `absence_exemption_limit`에서 읽고 저장은 `PUT participation/settings`로 한다.
- **지정 UI**: 회차 화면 `QuizZone.svelte`에 준비됨 퀴즈마다 **오늘의 퀴즈로 지정**/**지정 해제** 버튼(44px 이상)과 **오늘의 퀴즈** 표시(아이콘 + 글). 교수 수업 화면(`ProfessorQuiz.svelte`)과 조교 화면은 `daily`로 같은 표시만 보인다(버튼 없음, 조교는 읽기만). `lib/quiz.ts`의 `Quiz`에 `daily: boolean`.
- **학생·프로젝터**: 변경 없음(`StudentQuiz`, `ProjectorQuiz`).

## 구현 묶음 제안 (/sdd-tasks 입력)

작은 PR 단위, 매 PR이 CI를 통과한다(C18). 앞 묶음이 뒤 묶음의 전제다.

1. **스키마와 계산 코어**: `0012` 마이그레이션(열·색인·트리거), `participation_core.py`(+전수 단위 시험), 복제(`_insert_classroom`, `clone_classroom`, `_copy_quizzes`)와 시험. 마이그레이션 시험(`test_daily_schema.py`: 기본값 2, CHECK 경계, 색인, 두 트리거, 복제 INSERT 통과, 마이그레이션 두 번 적용 안전).
2. **오늘의 퀴즈 지정·해제**: `PUT …/daily`, `_shape`의 `daily`, `delete_quiz` 기록, 실시간(`quiz.list`), 권한·학생·프로젝터 누설 없음 시험, 재시작 시험(`test_restart_quiz`에 지정 유지). `_shape`에 키가 늘어 운영 모양 전체를 단정하는 기존 시험이 있으면 이 묶음에서 같이 고친다(서버 시험에서 `"state": "ready"`로 전체를 단정하는 곳은 찾지 못했다. 학생·프로젝터의 `shown` 단정은 바뀌지 않는다). 클라이언트는 `Quiz` 시험 자료에 `daily`를 더한다(묶음 5).
3. **참여 데이터 읽기**: `identity.live_roster_by_membership`, `attendance_state.attendance_matrix`(+`attendance_book`을 그 위로, 반환값 불변 시험), `quiz_results`의 두 함수, `participation.py`의 `GET participation`, `participation.manage` 행동과 `PUT settings`와 강좌 항목의 `absence_exemption_limit`, 필수 회귀(C1, C6, C7, C8, C9 확장).
4. **CSV와 공개·정리 회귀**: 먼저 003 CSV 바이트 기준 시험 → `csv_export.py`로 옮기기 → `GET participation.csv` → C2 공개 회귀, 정리·삭제 시험.
5. **클라이언트**: 탭, 참여 표, CSV 버튼, 면제 카드, 지정 UI와 표시, 탭 단정 시험 갱신, Vitest.
6. **E2E·접근성·문서**: Playwright 흐름(지정 → 수업 → 열기 → 응답 → 참여 탭 값 → CSV, 조교·학생 거절), axe, 390px, 사용자 매뉴얼. `docs/design/screens.md`와 003·004·005·007·009·001 정렬은 스펙의 "후속 정렬"대로 별도 문서 PR.

## 확장 지점 (자리만)

없다(C15). 학생 열람, 면제 신청, 퀴즈 비중, 등급, 점수 푸시는 스펙 범위 밖이라 인터페이스도 만들지 않는다(C16). 산술을 `participation_core`에 모은 것은 확장이 아니라 시험을 위한 분리다.

## 위험과 검증

| 위험·가정 | 확인 방법 | 결과 |
|---|---|---|
| 1. 이진 부동소수점 `round()`는 소수 둘째 자리 5에서 사사오입이 되지 않는다 | 정수식과 `round(100·n/d, 1)`을 대조 | **확인함**: `5/16`(31.25)은 정수식 `31.3`, `round`는 `31.2`. `1/16`(6.25)도 `6.3` 대 `6.2`. 그래서 정수식만 쓴다. 단위 시험에 이 두 값과 `6/7→85.7`, `9/10→90`을 고정하고, `S ≤ 60`·`E ≤ 100` 전수에서 `0 ≤ 점수 ≤ 100`과 "정수식이 `Fraction` 기준 사사오입과 같다"를 확인한다 |
| 2. 새 열·색인·트리거가 실제 마이그레이션 체인에서 적용되고 기존 퀴즈 장치와 부딪히지 않는다 | 0001~0011 뒤에 `0012` 후보를 적용하는 임시 DB 시험 | **확인함**(SQLite 3.55, 임시 DB): 기본값 2, CHECK(-1·101 거절), 두 번째 지정이 고유 색인에 거절, 해제→다른 퀴즈 지정(교체) 가능, 연 뒤 변경 거절, 끝난 회차 변경 거절, 같은 값 쓰기는 통과. 구현 때 `test_daily_schema.py`로 옮긴다 |
| 3. **명단에서 빼고 다시 넣은 학생**의 기록: 다시 넣으면 **새 명단 항목**이 생기고(`roster._insert`), 출석 표시(`attendance_marks`)는 옛 항목 번호에 남는다. 응답(`quiz_answers`)은 멤버십에 붙어 있어 학생이 다시 입장하면(`identity.membership_for`가 새 항목으로 다시 이어 준다) 되살아난다. 스펙 AC12는 "이전 기록이 반영된다"고 쓴다 | 코드와 003 스펙 AC25("빠진 학생의 기록은 지워지지 않지만 보이지 않는다", 다시 넣을 때 복원한다는 약속 없음)를 대조 | **스펙 문구와 어긋남**. 이 계획은 003·005의 지금 동작을 그대로 따른다: 다시 넣은 학생은 그 전 회차 출석이 결석이고(교수가 003 수기 보정으로 바로잡는다, AC11), 응답 횟수는 재입장 뒤 살아난다. 새 연결 규칙을 만들지 않는다(C16). **스펙 정렬 제안**: AC12의 "이전 기록이 반영된다"를 "출석은 003처럼 새 항목으로 시작하고 수기 보정으로 바로잡는다"로 고치는 것을 후속 정렬에 넣을 것. 시험(`test_participation_readd.py`)이 현재 동작을 고정한다 |
| 4. 학생 응답을 학생에 붙이는 방법이 C9(`member_identities`는 `identity.py`만)을 어긴다 | `test_authz.py:305`의 소스 검사 | 막혀 있음. `identity.live_roster_by_membership`을 더하고 참여 모듈은 번호 대응표만 받는다. 참여 모듈이 `memberships`·`member_identities`·`nicknames`·`chat_`을 이름으로 언급하지 않는다는 소스 검사를 추가한다(C1, C9) |
| 5. 스펙의 AC32("지정과 출석·응답 기록이 함께 지워진다")와 C11 문장("면제 설정과 지정은… 함께 지운다")이 조금 다르다: `absence_exemption_limit`은 강좌 행의 값이라 정리 때 **지워지지 않고 남는다**(강좌 행이 남는 정책, 개인정보 아님) | `purge.py` 범위와 스펙 대조 | 계획은 값을 남긴다(**스펙 정렬 제안**: AC32와 C11의 문장을 하나로 맞출 것). 값을 기본 2로 되돌리고 싶으면 `purge_classroom_unlocked`에 한 줄이 필요하다 — **스펙 확인 항목**. 어느 쪽이든 점수는 재료가 지워져 계산되지 않는다. 시험은 "정리 뒤 `quizzes`에 지정 행이 없고 `events`의 면제·지정 기록이 남는다"까지 고정한다 |
| 6. 조교 화면이 `daily` 표시를 받는다(AC4) | `quiz_live`의 교수·조교 분기가 같은 `session_quizzes`를 쓰고 `PROFESSOR_ONLY`가 조교에게도 간다 | 코드로 확인함(`ws_class.py`의 `to == PROFESSOR_ONLY`는 `professor`·`assistant` 허용, `NOT_FOR_ASSISTANT`는 `position`·`deck.updated`뿐). 조교 WebSocket 시험으로 고정한다 |
| 7. 시작한 회차 정의 두 가지가 같다: `first_started_at IS NOT NULL` ⇔ `status IN ('live','ended')` | 수명 주기 시험: 만들기, 시작, 시작 취소, 종료, 이어서 수업하기 | 코드로 확인함(`session_lifecycle`: 시작이 `first_started_at`을 채우고 취소가 비우며 종료·이어서 하기는 건드리지 않는다). 구현 때 이 동치를 시험으로 고정한다(점수·출석부·화면의 "시작한 회차" 숫자가 한 정의를 쓰도록) |
| 8. 읽기 비용: 한 번 부를 때 `latest_marks`를 회차마다 한 번 + 응답·퀴즈·명단 쿼리 몇 개(S + 약 5회). 수업 중에는 10초마다 | 학생 200명 × 시작한 회차 30개 시드로 쿼리 수와 시간을 측정하는 시험 | **미측정**. 쿼리 수가 `S`에 비례하되 학생 수에는 비례하지 않는다는 상한을 시험으로 고정하고(학생마다 쿼리 금지), 시간 목표는 구현 때 측정한 값을 노트에 적는다. 응답 집계는 `quiz_answers_latest(quiz_id, membership_id, id)` 색인과 열린 오늘의 퀴즈가 회차당 하나라 작다. 새 색인은 만들지 않는다 |
| 9. 학번 정렬: 학번이 문자열이라 길이가 다르면 사전순이 숫자순과 다르다 | 스펙은 "학번 순"이라고만 쓴다 | 문자열 사전순(`student_no`, 같으면 항목 번호)으로 한다. 길이가 다른 학번 혼합은 드물다고 가정하며 **미확인**. 필요하면 자연순 정렬은 서버 한 곳만 고치면 된다 |
| 10. 수식 주입 방어 도우미를 옮기다가 003 CSV 동작이 바뀐다 | 옮기기 전에 003 CSV 바이트 기준 시험(BOM, CRLF, 첫 글자 `= + - @ \t \r`, 파일 이름) | 옮긴 뒤에도 같은 시험이 통과해야 한다. 참여 CSV에는 같은 도우미를 학번·이름 칸에 쓰고, 숫자 칸은 숫자 글자라 방어가 필요 없다 |
| 11. 스펙이 아직 `draft`이고 "작성자 판단" 8항목이 열려 있다(반올림 자리, 상한 100, 진행 중 회차 포함, 학생·프로젝터 미표시, 지정 고정 시점, 보관 강좌 면제 변경 vs 009 AC17, 학생 안내, 학번·이름과 응답 여부) | `docs/specs/008-…/spec.md`의 미결정 질문 | 이 계획이 값에 의존하는 곳: 상한 100(마이그레이션 CHECK와 검증 상수), 반올림 자리(`format_tenths`), 학생·프로젝터 미표시(`_shape`에만 `daily`). 스펙에서 바뀌면 이 세 곳만 고치면 된다. 스펙 승인이 먼저다(sdd-check R2) |
| 12. 면제 횟수를 강좌 항목(`GET /api/classrooms/{id}`)에 싣는 것이 학생에게 새는가 | `classrooms.py`의 `ReadGuard`가 `authz.guard`인지, `classroom.read`를 쓰는 곳이 어디인지 확인 | **확인함**: `CLASSROOM_READ`는 `classrooms.py`의 `guard`에서만 쓰이고 `guard`는 학생을 알아보지 못한다(401). 지금은 교수만 읽는다. 시험으로 고정해 나중에 열리면 바로 드러나게 한다 |
| 13. 보관된 강좌에서 면제 횟수를 바꾸는 것이 009 AC17("쓰기 버튼은 보이지 않거나 꺼져 있다")과 어긋날 수 있다 | 스펙의 "작성자 판단" 항목, `AttendanceSettings`·`ChatStartModeSettings`가 보관 강좌에서 어떻게 하는지 | 계획은 스펙대로(AC26) 보관 강좌에서도 쓴다. 기존 두 카드의 보관 강좌 처리를 같은 방식으로 따른다. 009 정렬 PR에서 확정 |

## constitution 점검

| 원칙 | 충족 방법 |
|---|---|
| C1 | 점수는 `class_sessions`, `attendance_marks`만, 응답 횟수는 `quiz_answers`·`quizzes`만 읽는다. 참여 모듈은 채팅 표(`chat_*`)를 이름으로도 언급하지 않는다(소스 검사). 응답은 참고용 횟수로만 나가고 점수 식에 들어가지 않는다 |
| C2 | 새 표 없음. `publish_*`가 읽는 열 목록에 `is_daily`·`absence_exemption_limit`이 없고, 공개 내보내기 결과에 점수·응답 횟수·면제 설정이 없음을 시험(아래)으로 고정. 공개 후보인 마감 퀴즈 자체의 공개는 006 규칙 그대로(지정 표시는 공개물에 없음) |
| C3 | 이 스펙은 공개를 만들지 않는다 |
| C4 | 참여 표는 "응답했는가"의 횟수만 읽는다(`COUNT(DISTINCT quiz_id)`). 선택지·단답 글·시각을 읽지 않는다. 학생·프로젝터 퀴즈 모양은 바꾸지 않는다 |
| C5 | 열은 `classrooms`·`quizzes` 행에, 모든 쿼리에 `classroom_id`가 걸린다. 복제는 새 강좌 번호로만 쓴다. 다른 강좌의 학생·퀴즈가 섞이지 않음을 두 강좌 시드 시험으로 확인 |
| C6 | 점수·응답 횟수·응답률 저장 없음(점수·참여 이름의 열이 어느 표에도 없다는 스키마 시험, 점수를 쓰는 라우트가 없다는 라우트 표 시험). 출석 기록을 추가하면 점수가 따라 바뀐다는 시험. 면제 횟수 변경·지정·해제는 `events`에 이전·새 값으로 쌓는다 |
| C7 | 응답·CSV·이벤트에 이메일 없음, 닉네임·멤버십 번호도 없음. `test_c7_email_scan`에 참여 응답과 CSV를 더해 훑는다. 이벤트 내용은 번호와 값뿐이다(`events._check` 통과) |
| C8 | 새 행동 `participation.manage`는 `authz.decide` 한 곳에서 판단한다(`_SESSION_OWNER_ONLY`, 조교 허용 목록에 없음). 지정·해제는 `quiz.manage`. 라우트마다 역할 검사 없음. `test_authz_assistant.py`의 `ASSISTANT_DENIED`에 새 행동을 더한다(전체 `Action` 집합 동치 시험이 있다) |
| C9 | 참여 응답에 닉네임과 학번·이름을 잇는 정보가 없다. 학생 대응은 `identity.py`의 함수 하나이고 참여 모듈은 `member_identities`를 읽지 않는다. 조교·학생 거절 |
| C10 | 이 계획은 학생에게 보이는 문구를 새로 만들지 않는다(학생 화면 변경 없음). 학생 안내문은 스펙의 미결정 항목 |
| C11 | 학번·이름은 교수 응답과 CSV에만, 이메일은 어디에도 없다. 지정은 `quizzes` 행과 함께, 출석·응답은 기존 정리 대상이라 같이 지워진다. 면제 횟수 값은 강좌 행에 남는다(위험 5) |
| C12 | 점수 화면·CSV가 실패해도 수업 처리기와 무관하다(읽기 전용 새 라우트, 쓰기는 면제 설정과 지정뿐). 대체 경로: 003 출석부 CSV와 같은 `attendance_matrix`를 쓰므로 직접 계산한 값이 같다 |
| C13 | 면제 횟수·지정은 DB에 먼저 쓰고 커밋 뒤에 알린다(`quiz.list`). 점수는 매번 다시 계산하므로 서버를 다시 시작해도 같다(시험) |
| C14 | 지정 버튼·CSV 버튼·입력 44px 이상, 표는 가로 스크롤 컨테이너(390px에서 페이지가 넘치지 않음), `오늘의 퀴즈` 표시와 `-`는 아이콘·글, 10초 갱신 표는 `aria-live`를 쓰지 않는다. axe와 키보드 E2E |
| C15 | 새 확장점 없음 |
| C16 | 스펙에 없는 것(학생 열람, 면제 신청, 퀴즈 비중, 점수 직접 수정, 등급, 순위, 보조 화면 탭)을 만들지 않는다. 다시 넣은 학생의 출석 복원 같은 새 규칙도 만들지 않고 스펙 변경 제안으로 돌려보낸다(위험 3) |
| C17 | 새 의존성 0개. `requirements`·`package.json`·lockfile 변경 없음 |
| C18 | 위 여섯 묶음 각각이 단독으로 CI를 통과한다. 탭 순서를 단정하는 기존 시험은 탭을 더하는 묶음 5에서 같이 고친다. 마이그레이션은 열 추가라 앞 버전과 함께 두어도 동작한다 |

## 테스트 전략

TDD: 묶음마다 실패하는 시험을 먼저 쓴다.

**constitution 필수 회귀 (스펙이 명시한 확장)**
- **C2**: 점수·응답 횟수·지정·면제 설정이 있는 강좌에서 공개 내보내기(`publish_build` 입력 전부와 `test_c2_no_student_data_in_any_published_file`의 시드 확장)를 돌리면 결과 파일 어디에도 점수 문자열, 응답 횟수, `is_daily`, 면제 설정이 없다. `publish_*`·`publish_build`의 소스에 `is_daily`, `absence_exemption_limit`, `participation`이 나오지 않는다. 기존 `PublishInputs` 필드 목록 시험과 표 허용 목록 시험이 그대로 통과한다.
- **C6**: 출석 기록을 추가하면 같은 요청의 점수가 바뀐다(저장 값 아님). 어느 표에도 점수·참여 열이 없다. 참여 경로에서 쓰기 라우트는 `PUT participation/settings` 하나이고 점수를 쓰는 라우트가 없다(`registered_routes`로 단정). 면제 횟수 변경과 지정·해제 기록(`from`·`to`)이 쌓이고 수정·삭제는 트리거가 막는다.
- **C7**: `test_c7_email_scan`의 시드에 참여 응답·CSV·새 이벤트를 더해 이메일 모양과 시드한 이메일·닉네임이 나오지 않음을 확인한다(CSV 바이트와 JSON 모두).
- **C8**: 조교·학생(입장한 학생, 입장하지 않은 학생)·다른 교수·비로그인이 `GET participation`, `GET participation.csv`, `PUT participation/settings`, `PUT …/daily`를 요청하거나 강좌 항목(`GET /api/classrooms/{id}`)을 읽으면 AC28 문구(비로그인은 로그인 안내)로 거절되고 `classrooms.absence_exemption_limit`·`quizzes.is_daily`·`events`가 바뀌지 않는다. `decide` 표 시험(`test_authz_assistant.py`의 `ASSISTANT_DENIED`, `test_authz_quiz.py`)에 새 행동을 더한다. 보관된 강좌에서 교수의 `participation.manage`는 허용, 지정은 409.
- **C9**: 참여 응답의 키 집합이 정확히 정해진 것이고 닉네임·멤버십 번호가 어디에도 없다. 같은 강좌에 시드한 닉네임 문자열이 응답과 CSV에 없다. 참여 모듈 소스에 `member_identities`·`memberships`·`chat_`가 없다. 조교 요청은 거절된다.

**단위**
- `participation_core`: 스펙 예(S=10·결석 3·E=2 → 90, S=7·결석 2·E=2 → 100), `S=0`, `S ≤ E`, `E=0`, `A=S`, 반올림(`6/7→85.7`, `9/10→90`, `5/16→31.3`, `1/16→6.3`, 응답률 `3/4→75`), 정수식 = `Fraction` 기준 사사오입(`S ≤ 60`, 모든 `A`, `E ∈ {0,1,2,5,100}` 전수), 점수가 0~100을 벗어나지 않음.
- 스키마: 기본값·CHECK 경계(-1, 0, 100, 101), 고유 색인, 두 트리거, 같은 값 쓰기 멱등, 복제 INSERT, 기존 `quizzes` 트리거 회귀(`test_quiz_schema.py` 그대로 통과).

**통합 (API)**
- 점수: 수기 출석(`출석 (수기)`)이 출석으로 세어짐, 수기 보정 뒤 다시 불러오면 바뀜(AC11), 시작 취소한 회차 제외·이어서 수업하기 한 회차(AC10), 수업 전 회차 제외, 명단에서 빠진 학생 제외(AC12), 학기 중 들어온 학생(들어오기 전 회차 결석), 다시 넣은 학생(위험 3의 현재 동작 고정), 두 강좌 격리(C5).
- 응답: 지정 안 한 퀴즈·열지 않은 지정 퀴즈 제외, 답 바꿔도 1(AC6), 조교가 열고 닫은 퀴즈도 같음(AC29), 정답 여부와 무관, 열린 퀴즈의 응답도 R에 들어가고 Q에는 열린 퀴즈가 들어감(스펙 용어: 지금 열려 있거나 마감).
- 지정: 한 회차 하나(409), 교체(해제 후 지정), 열었으면 409, 끝난 회차 409, 보관 강좌 409, 동시 지정 두 요청 중 하나만 성공, 지정된 준비됨 퀴즈 지우기로 지정 소멸과 `quiz_deleted.daily`, 멱등 응답, 진행 중 회차의 교수·조교 WebSocket `quiz.list`에 `daily`가 실림(1초 이내 확인은 기존 `test_quiz_run`의 방식), 학생·프로젝터 `live`·`quiz.shown` 페이로드에 `daily` 키가 없음.
- 면제 설정: 0·100 저장, -1·101·소수·`true`·문자열·빈 값 422, 같은 값 저장은 기록 없음, 다른 값은 `{from, to}` 기록, 바뀌면 점수가 바뀜(지난 회차에도, AC26).
- CSV: 열 10개 정확 일치와 순서, BOM, CRLF, 수식 문자(`= + - @`) 시작 이름, 미산정 빈 칸, 0명 머리 줄, 화면 값과 같은 문자열, 보관 강좌에서도 받음, 003 출석부 CSV는 바이트가 같다.
- 복제: 면제 횟수와 마감된 퀴즈의 지정이 새 강좌의 준비됨 퀴즈에 복사되고 응답·출석·점수는 없다(AC27).
- 정리·삭제: 정리 뒤 `quizzes` 행(지정)과 응답·출석이 없고 면제·지정 이벤트는 남는다. 삭제된 강좌는 새 라우트가 404.
- 재시작: 면제 횟수·지정·출석·응답을 쓰고 서버를 다시 띄워도 같은 점수(`test_restart_quiz`의 방식, C13).
- 성능: 학생 200 × 회차 30에서 쿼리 수가 학생 수에 비례하지 않는다.

**클라이언트(Vitest)**: 탭 순서와 배지 없음, 참여 표 모양(미산정 `-`와 낭독 글, 가로 스크롤 컨테이너, 진행 중 회차 안내, 10초 갱신과 숨김 시 멈춤, 실패 시 마지막 값 유지), 면제 카드 검증·보관 안내, 지정 버튼 상태(이미 지정 있음, 열린 퀴즈, 끝난 회차, 보관), 조교 표시는 있고 버튼은 없음.
**E2E·접근성(Playwright)**: 지정 → 수업 시작 → 퀴즈 열기·응답·마감 → 참여 탭의 `R / Q`와 점수 → CSV 내려받기, 조교는 탭이 없고 직접 주소·요청이 거절됨, 학생 화면에 오늘의 퀴즈 표시가 없음, 키보드만으로 지정·저장·CSV, 390px에서 페이지 가로 넘침 없음, axe.
