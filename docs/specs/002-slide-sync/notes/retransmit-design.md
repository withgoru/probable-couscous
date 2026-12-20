# 이슈 #10 검토: 서버 중단·연결 끊김 시 교수 클라이언트 재전송 설계

> **문서 성격:** 구현 변경이 아닌 현행 코드 기반 분석·설계 노트입니다. 승인된 `spec.md` · `plan.md` · `tasks.md`는 수정하지 않았습니다.
> **기준 브랜치:** `docs/002-retransmit-design` (`origin/main` `bd9608e` 기반)

## 1. 배경

이슈 #10은 프로토타입 5번(2026-11-17) 당시, 서버가 내려가 있거나 연결이 끊긴 동안 교수가 보낸 메시지가 서버에 닿지 않아 유실되는 문제를 설계 과제로 남긴 것입니다. 그 이후 002(슬라이드·자료 푸시), 003(출석), 004(채팅), 005(퀴즈)가 실제 구현되었고, `docs/specs/000-prototype-validation/README.md`의 5번 실험도 재접속 복구 기준(2026-12-05, 학생 재연결 시 놓친 글 0건)으로 통과 기록이 갱신됐습니다.

이 문서는 **현재 실제 코드 기준**으로 교수 수업 화면(`/courses/[id]/live`)의 모든 동작이 서버 중단·연결 끊김 시 어떻게 동작하는지 정리하고, 남은 공백과 설계 대안·권장 방향을 제시합니다.

## 2. 현재 구현 상태 표

수업 연결(`client/src/lib/classLive.ts`)은 끊김 시 `[1초, 2초, 5초, 10초]` 간격(`RETRY_DELAYS`)으로 재연결하고, 다시 붙어 `ready`를 받으면 HTTP로 회차 목록과 상태(`GET /api/class/{id}/sessions/{s}/live`)를 통째로 다시 받습니다. 학생 `MaterialsPanel.svelte` 역시 서버 상태를 그대로 그릴 뿐 자체 전송·큐 로직이 없어, 재연결 시 놓친 자료를 누락 없이 복구합니다.

| 교수 동작 | 전송 경로 (코드) | 중복 방지(멱등성) | 연결 끊김(`offline`) 시 UI 동작 | 서버 중단/응답 유실 시 현재 결과 | 유실 · 중복 위험 |
| --- | --- | --- | --- | --- | --- |
| **슬라이드 이동** (`goto`) | **WebSocket** (`classLive.ts` `goto()` → `ws_class.py` `_goto`) | 같은 위치면 `ack`만 반환(DB 무변경). 요청별 `req`로 응답 매칭 | `busy = moving \|\| !settled \|\| offline`로 버튼·키보드(`←`/`→`/`Space`) 차단 | 전송 직후 서버가 끊기면 `onclose` → `failPending()`이 `{ reason: 'offline' }`으로 reject. `live/+page.svelte:111`이 `offline` 사유를 무시해 오류 안내 없이 삼켜지고, 재연결 시 **이전 DB 위치**로 돌아감. TCP hang 시 타임아웃 없음 | **유실 위험 있음** (in-flight 1건 조용히 취소). 중복 위험 없음 |
| **메시지·자료 보내기** (`send_item`) | **HTTP POST + DB** (`SendPanel.svelte` → `session_items.py` `send_item`) | **`client_key`** (`UNIQUE(session_id, client_key)`). 같은 키 재전송 시 수업 종료 뒤에도 기존 항목 반환 | `busy = sending \|\| offline`으로 전송 차단. 입력 칸 내용 유지 | 네트워크/5xx 실패 시 입력 글·링크와 `client_key`가 칸에 남고 안내 문구 표시 → 연결 복구 후 수동 재전송 시 중복 없이 1회만 저장. 탭 새로고침/브라우저 종료 시 초안 소실. 4xx 오류 시 `clientKey` 미초기화(`ChatInput`과 비일관). 요청 타임아웃 없음 | **중복 위험 없음.** 자동 재전송 없음(수동 재시도 필요). 탭 새로고침 시 초안 유실 |
| **메시지·자료 거두기** (`retract_item`) | **HTTP POST + DB** (`SendPanel.svelte` → `session_items.py` `retract_item`) | **상태 기반 멱등** (`retracted_at IS NULL`일 때만 기록·발행) | `offline` 차단 없음(확인 창 열림) | 실패 시 확인 창에 오류 안내를 띄우고 창을 유지해 수동 재시도 가능 | 유실·중복 위험 낮음 (수동 재시도) |
| **교수 채팅 전송** (`post_message`) | **HTTP POST + DB** (`ChatInput.svelte` → `chat.py` `post_message`) | **`client_key`** (`chat_messages_one_press` 고유 색인, `find_press()`) | `blocked = readOnly \|\| offline`으로 전송 차단. 입력 글 유지 | 네트워크/5xx 실패 시 글과 `client_key`를 유지해 수동 재전송 가능(중복 0). 4xx 거절 시 `clientKey = ''` 초기화. 탭 새로고침 시 초안 소실. 요청 타임아웃 없음 | **중복 위험 없음.** 자동 재전송 없음(수동 재시도 필요). 탭 새로고침 시 초안 유실 |
| **채팅 숨김·복원** (`hide`/`restore`) | **HTTP POST + DB** (`ProfessorChat.svelte` → `chat.py` `_moderate`) | **상태 기반 멱등** (`was_hidden != (action == "hide")`일 때만 기록) | `offline` 차단 없음 | 낙관적 상태(`wanted`)를 먼저 바꾼 뒤 실패하면 롤백하고 오류 안내 표시 → 수동 재시도 | 유실·중복 위험 낮음 (수동 재시도) |
| **채팅 스위치** (읽기 전용·프로젝터 표시) | **HTTP PUT + DB** (`ChatSwitches.svelte` → `chat.py` `set_chat_settings`) | **상태 기반 멱등** (값이 바뀐 항목만 기록·`version` 증가) | `blocked = busy \|\| offline`으로 차단 | 실패 시 낙관적 상태 롤백 + 상단 오류 안내 | 유실·중복 위험 없음 |
| **퀴즈 제어** (`open`/`close`/`show`/`dismiss`) | **HTTP POST + DB** (`ProfessorQuiz.svelte` → `quizzes.py`) | **상태 기반 멱등** (이미 열림/마감이면 현재 상태 그대로 반환) | `offline`으로 버튼 차단 | 실패 시 안내 표시 + 상태 다시 불러오기(`onChanged()`). 응답만 끊긴 경우 `quiz.list`/`quiz.shown`으로 반영 확인 | 유실·중복 위험 낮음 |
| **출석 제어** (`extend`/`close`/`reopen`) | **HTTP POST + DB** (`AttendancePanel.svelte` → `attendance.py`) | `close`/`reopen`은 상태 기반. **`extend`는 비멱등** (호출마다 `closes_at + 5분`) | **`offline` 가드 누락** (`AttendanceCodeBox`에만 `offline` 전달) | 응답만 끊긴 채 `5분 연장`을 다시 누르면 **10분이 연장됨**. 오류 안내 표시 후 수동 재시도 | **`extend` 중복 위험 있음** (003 별도 범위) |
| **수기 출석 승인·거절** | **HTTP POST + DB** (`AttendanceRequests.svelte`) | 상태 기반(이미 처리됨 `409` → 목록에서 제거·새로고침) | `offline` 차단 없음 | 실패 시 안내 표시 및 항목 유지 → 수동 재시도 | 유실·중복 위험 낮음 |

## 3. 이슈 #10 배경 대비 실제로 남은 공백

프로토타입 당시 우려했던 **"서버에 닿지 않아 보낸 메시지가 말없이 사라지고, 중복 저장도 막을 수 없는 문제"**의 핵심은 이미 해소되었습니다. 자료 푸시·교수 채팅·거두기·채팅 설정·퀴즈 제어는 모두 HTTP+DB+재동기화 구조이며, 생성 요청(`send_item`, `post_message`)에는 DB 고유 제약과 `client_key`가 이미 들어가 있습니다.

현재 코드에 **실제로 남아 있는 공백**은 다음 다섯 가지입니다.

1. **WebSocket `goto`의 in-flight 유실과 무응답 무시**: 연결이 끊기기 직전에 보낸 `goto`가 서버에 닿지 못해 `failPending()`으로 reject되어도, `live/+page.svelte:111`이 `failure.reason === 'offline'`이면 아무 안내도 띄우지 않습니다. 재연결 후 `reload()`가 서버의 이전 위치로 되돌리므로 교수 눈에는 방금 누른 이동이 조용히 취소됩니다. TCP가 닫히지 않고 멈춘(hang) 경우 `pending` 타임아웃도 없습니다.
2. **자동 재전송 큐와 초안 영속성 부재**: `SendPanel`·`ChatInput` 모두 실패 시 메모리에만 입력과 `client_key`를 남깁니다. 오프라인 중 여러 건을 미리 큐에 쌓아 두거나 재연결 시 자동으로 보내는 기능은 없고, 탭을 새로고침하거나 닫으면 미전송 초안과 `client_key`가 사라집니다.
3. **HTTP 요청 타임아웃(`AbortController`) 부재**: `client/src/lib/api.ts`의 `fetch` 호출에 타임아웃이 없어, 서버 프로세스가 응답 없이 멈춰 있는(half-open TCP) 동안 `sending = true`로 버튼이 오래 묶일 수 있습니다.
4. **`AttendancePanel`의 `offline` 차단 누락 및 `extend` 비멱등성**: `5분 연장`은 응답 유실 후 재시도하면 10분이 연장되는 실제 중복 위험이 있습니다(002 범위 밖, 003 과제).
5. **경미한 UI 일관성 공백**: `SendPanel.svelte`는 4xx 거절 시 `clientKey`를 초기화하지 않습니다(`ChatInput.svelte`는 초기화). `retract`·`hide`/`restore`·수기 출석 결정 버튼은 `offline` 가드가 없습니다(서버가 멱등이라 치명적이지 않음).

## 4. 설계 대안 비교 (C12 · C13 · C15 관점)

### A. 슬라이드 이동 (`goto`)

| 대안 | 동작 | C12 (수업 지속성) | C13 (저장소가 진실) | C15 (단순성) | 비고 |
| --- | --- | --- | --- | --- | --- |
| **A1. 현행 유지** | 오프라인 시 흐림, 재연결 후 서버 위치로 복귀 | 보통 (in-flight 1건 조용히 취소) | 높음 | 매우 높음 | 이미 구현됨 |
| **A2. in-flight 유실 안내 + 타임아웃** | `pending` 타임아웃 추가. `failPending()` 시 한 줄 안내("연결이 끊겨 마지막 이동이 반영되지 않았습니다. 다시 눌러 주세요.") | 높음 (교수가 놓친 이동을 인지) | 높음 | 매우 높음 | **권장(최소 변경)** |
| **A3. 최신 목표 위치 1개 자동 재전송** | 끊긴 동안 보낸 마지막 목표 위치를 기억해 재연결 시 1회 재전송 | 조건부 (다른 교수 탭이 먼저 이동했으면 덮어쓸 위험) | 주의 (`baseVersion` 비교 필수) | 보통 (충돌 처리 추가) | 교수가 연결 복구 뒤 갑자기 슬라이드가 점프하는 혼란 가능 |
| **A4. `goto`를 HTTP로 전환** | WebSocket 대신 HTTP POST + 타임아웃 + `baseVersion` | 높음 | 높음 | 낮음 (002 plan 전송 계층 변경, 지연 증가) | 과도한 변경 |

### B. 자료·메시지(`SendPanel`) 및 교수 채팅(`ChatInput`)

| 대안 | 동작 | C12 (수업 지속성) | C13 (저장소가 진실) | C15 (단순성) | 비고 |
| --- | --- | --- | --- | --- | --- |
| **B1. 현행 + 타임아웃·일관성 보완** | 기존 `client_key` + 입력 유지 + 수동 재시도 + `AbortController` 타임아웃(예: 10~15초) + `SendPanel` 4xx 시 `clientKey` 정리 | 높음 (의도치 않은 지연 전송 없음) | 높음 (저장 확인 전 목록 미추가) | 매우 높음 | **권장** |
| **B2. 메모리 자동 재전송 큐** | 오프라인 중에도 제출을 받아 메모리 큐에 쌓고 재연결 시 순서대로 자동 전송 | 양면성 (교수가 나중에 상황 변화 뒤 옛 공지가 뒤늦게 나갈 수 있음) | 보통 (전송 전 "대기 중" 상태 UI 필요) | 낮음 (순서·실패·취소·거두기 경합 관리) | 단일 수업 도구에 과함 |
| **B3. 영속 로컬 큐 (`localStorage` / IndexedDB)** | 새로고침·재시작 뒤에도 미전송 항목을 보관해 재전송 | 양면성 (다음 수업/다른 탭에서 잔여 초안이 오발송될 위험) | 낮음 (로컬과 서버 이중 상태) | 매우 낮음 (저장소 정리·권한·보안 고려 필요) | C15 기준 과잉 설계 |

### 권장 방향

**자동 백그라운드 큐(B2)와 영속 로컬 큐(B3), `goto` 자동 덮어쓰기(A3)는 도입하지 않는 것을 권장합니다.**

- **이유 1 (수업 현장 안전성):** 서버가 잠시 끊긴 사이 수업 흐름이 이미 넘어갔을 수 있습니다. 연결이 돌아왔을 때 옛 슬라이드로 갑자기 이동하거나 옛 메시지·공지가 뒤늦게 학생에게 푸시되면 오히려 수업을 방해합니다.
- **이유 2 (C13·C15 정합성):** 현재 구조는 DB 기록을 단일 진실로 두고 실패 시 입력과 `client_key`를 그대로 보존해 **교수가 확인하고 한 번 더 누르면 중복 없이 저장**됩니다. 단일 프로세스 오프라인 강의실 도구에서 큐 상태 기계·충돌 해결·로컬 저장소를 추가하는 것은 C15 대비 유지비와 버그 위험이 큽니다.
- **이유 3 (남은 실질 위험):** 실제로 고칠 가치가 있는 것은 (a) `goto` in-flight 유실의 조용한 삼킴, (b) `fetch` 타임아웃 부재, (c) `SendPanel` 4xx 시 `clientKey` 정리, (d) 별도 003 범위인 `AttendancePanel` `offline` 차단 및 `extend` 멱등성입니다.

## 5. 향후 선택지: 최소 보완 영향 범위 vs 이슈 #10 종료 근거

### 선택지 1: 권장 최소 보완을 구현할 경우의 영향 범위

자동 큐를 넣지 않는 최소 보완이라면 **DB 스키마 변경, API 경로/계약 변경, `spec.md`/`plan.md` 구조 변경이 모두 불필요**합니다.

- **002 범위 (클라이언트만, 작은 버그 수정/보강 PR):**
  - `client/src/lib/classLive.ts`: `goto()`의 `pending` 대기 타임아웃 추가(예: 10초, 초과 시 실패 반환).
  - `client/src/routes/courses/[id]/live/+page.svelte`: `failure.reason === 'offline'`일 때도 in-flight 이동이 취소됐음을 짧게 안내(재연결 후 지우거나 다음 이동 시 지움).
  - `client/src/lib/api.ts`: 교수 쓰기 요청(`sendItem`, `retractItem`, `postChat` 등)에 선택적 `AbortSignal` / 타임아웃 적용.
  - `client/src/lib/components/SendPanel.svelte`: 4xx 거절 시 `clientKey` 초기화(`ChatInput.svelte`와 일관화).
  - 테스트: `classLive.test.ts`(goto 타임아웃·onclose 실패), `live.test.ts`(in-flight offline 안내), `SendPanel.test.ts`(4xx 뒤 키 교체, 5xx 뒤 키 유지).
- **003 분리 범위 (별도 이슈/PR):**
  - `server/app/attendance.py` (`extend_attendance`): `client_key` 또는 요청 기준 `expected_closes_at` 조건을 두어 응답 유실 후 재시도 시 이중 연장 방지.
  - `client/src/lib/components/AttendancePanel.svelte`: `offline` 시 연장·마감·다시 받기 버튼 차단.

### 선택지 2: 현재 수준에서 이슈 #10을 닫기 위한 근거

이슈 #10(서버 다운 중 교수 메시지 재전송 설계)은 아래 근거로 **종료(완료 처리)해도 타당**합니다.

1. 프로토타입 5번 당시의 핵심 문제("서버 중단 시 보낸 메시지 유실")는 현재 `HTTP POST + DB + client_key` 및 재접속 `GET .../live` 전체 동기화 구조로 해소되었습니다.
2. 자료 푸시·교수 채팅 모두 네트워크/5xx 실패 시 입력과 `client_key`가 보존되어 중복 저장 없이 수동 재시도가 가능합니다.
3. 오프라인 강의실 단일 프로세스 도구에서 자동/영속 재전송 큐는 C15 관점에서 과잉 설계이며, 연결 복구 시 옛 슬라이드·옛 메시지가 자동 실행되는 부작용 위험이 더 큽니다.
4. 위 3절의 소규모 보완(타임아웃, `goto` in-flight 안내, `SendPanel` 4xx `clientKey` 정리)과 003의 `extend` 멱등성은 대규모 설계 변경(#10)이 아닌 개별 작은 `fix` 이슈로 분리해 다루는 편이 깔끔합니다.
