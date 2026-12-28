---
spec: 012-slidev-repo-sync
status: approved        # draft | approved | stale
updated: 2026-12-27
---

# 계획: Slidev 저장소 연동과 회차 자동 구성

> 규칙: 스펙의 요구사항을 다시 쓰지 않습니다. "어떻게 만들 것인가"만 씁니다. 확인되지 않은 가정은 아래 "위험과 검증"으로 보냅니다.

## 접근 요약

**기존 006 GitHub App과 002 `DeckStore` 위에 얹고, 서버 직접 빌드는 절대 하지 않는다.** GitHub App 권한에 `actions:read`만 더하고 소스 저장소용 설치 토큰은 `contents:read`(+산출물 조회 시 `actions:read`)로 다운스코핑해 006 공개 저장소(`contents:write`)와 논리적으로 완전히 분리한다. 동기화는 **GitHub Actions가 미리 빌드해 올린 수업용 zip 산출물**만 내려받아(고정 호스트 허용·리다이렉트 차단·크기 상한으로 SSRF/폭탄 방어) 기존 `deck_store` 검증과 **발표자 노트 유출 검사**(`noteHTML` 등 검출 시 차단, C2·C3)를 통과한 뒤 비파괴적으로 반영한다.

**새 회차는 추가하고, `수업 전`·`수업 종료` 회차의 묶음은 자동 갱신하며, `수업 중` 회차와 011 PDF 슬라이드 사용 회차만 보류한다.** 기존 회차·출석·채팅·퀴즈·수업 기록은 절대 삭제하지 않으며, 모든 동기화 시도는 추가 전용 기록 표에 남긴다(C6, C7). 002 AC6의 `BAD_DECK` 거절 문구 개선은 012와 별도로 작은 002 개정 PR에서 먼저 처리한다. 새 외부 의존성은 **0개**다(C17).

## 기술 선택과 근거

| 영역 | 선택 | 근거 | 대안 |
|---|---|---|---|
| 스택·의존성 | 001~011과 동일(FastAPI, SQLite, SvelteKit, 표준 `zipfile`·`json`·`re`). **새 외부 의존성 0개**(C17) | GitHub 연동(`publish_jwt`, `publish_oauth`, `publish_github`), zip 검사(`deck_store`) 재사용 가능 | 별도 Git 클라이언트/Node 빌드 런타임: RCE·SSRF·C12·C17 위반 |
| GitHub App | **기존 006 GitHub App 확장**(`actions:read` 권한 추가). 소스 저장소 설치 토큰 발급 시 `permissions={"contents": "read", "actions": "read"}` + `repository_ids=[repo_id]`로 다운스코핑 | 앱 설정·`.env`·JWT·OAuth 흐름을 두 벌로 두지 않으면서, 소스 저장소에는 쓰기 권한이 절대 부여되지 않는다 | 별도 GitHub App 분리: 운영·설치 복잡도 두 배 |
| SSRF 방어 | GitHub API 요청과 artifact zip 다운로드 호스트를 **고정 허용 목록**(`api.github.com`, artifact 302 리다이렉트 시 GitHub 소유 `*.blob.core.windows.net` / `pipelines.actions.githubusercontent.com` 등 검증)으로 제한한다. **`https` 전용, `follow_redirects=False` 수동 1홉 제한, DNS 해석 후 사설/루프백/링크로컬 IP 차단, 외부 스토리지로 `Authorization` 헤더 절대 미전달, 스트리밍 바이트 상한**을 적용한다 | `GET .../actions/artifacts/{id}/zip`은 302 리다이렉트로 외부 스토리지 URL을 준다. 토큰 전달·임의 URL 추종·메모리 폭탄을 모두 막아야 한다 | `follow_redirects=True` 기본 허용: 내부망/메타데이터 노출 및 토큰 유출 위험 |
| 빌드 주체 | **GitHub Actions 산출물 연동** + 로컬 스크립트(`slides-template`의 `build:classroom`) 직접 zip 업로드 안내 유지. **별도 npm 패키지 배포 없음** | 서버가 저장소 코드를 실행하지 않아 RCE·자원 고갈·수업 장애(C12)를 원천 차단 | 서버 `npm install`/`slidev build`: 명시적 금지 |
| 회차 인식 | (1) 선택 매니페스트: 저장소 루트 **`classroom.json`** (JSON, 스키마 검증) (2) 기본 폴더 규칙: **`sessions/NN-slug/slides.md`** 번호 순(`NN` 오름차순) | 매니페스트가 없으면 규칙만으로 동작하고, 순서·제목·제외 지정이 필요할 때만 `classroom.json`을 둔다 | YAML 매니페스트: `PyYAML` 추가 의존성 필요(C17) |
| 산출물 매핑 | 회차별 zip 이름이 매니페스트의 `artifact` 또는 기본 규칙 `deck-<slug>.zip`(또는 단일 Actions artifact 내 `sessions/<key>/` 하위 zip)으로 대응. **발표자 노트 검사**는 기존 `publish_deck.py`(lines 30, 81~118) 패턴을 재사용: `classroom-deck.json`은 메타로만 읽고 서빙 대상에서 제외하며, 나머지 `.html`/`.js`/`.json` 파일에 `_NOTE_HTML` 정규식 + 20자 조각 `_Notes.leaks_in` 스캔을 적용해 검출 시 해당 회차만 fail-closed 차단(C2·C3) | 외부·일반 빌드에서 발표자 노트 제외 옵션이 빠진 경우를 서버 수입 단계에서 차단(존재하지 않는 `notesIncluded` 필드 요구 없음) | 클라이언트 신뢰: 실수 시 발표자 노트 유출 |
| 동기화 정책 | **비파괴 동기화**: 새 키 → `class_sessions` 생성(`status='scheduled'`). 기존 매핑 회차 중 `scheduled`·`ended` → **SHA-256 콘텐츠 해시** 비교로 변경 없는 회차는 `unchanged`(기존 `decks.public` 상태 유지), 달라진 경우에만 새 묶음 행 추가(`decks.public = 0`, 002 비공개 기본). 슬라이드 수가 줄어 기존 `current_slide`가 범위를 벗어나면 마지막 쪽으로 클램프(또는 1로 초기화). 이미 006으로 공개한 회차는 자동 재공개하지 않는다(C3). `live` 회차 또는 011 PDF 슬라이드 사용 회차 → 보류. 저장소에서 사라진 키 → 무시(삭제 없음) | 사용자 결정(종료 회차 자동 갱신 허용, 수업 중만 보류) + C3/C6/C13 보존 원칙 | 종료 회차도 보류/수동 덮어쓰기: 사후 슬라이드 오타 수정 반영 지연 |
| 권한 | 새 행동 2개: `slidev_sync.read`(연결 상태·미리 보기·동기화 기록, 보관 강좌도 허용), `slidev_sync.run`(연결·끊기·바꾸기·동기화 실행, 활성 강좌만). `_SESSION_OWNER_ONLY`에 배치(조교·학생·타 교수 거절) | 006의 `publish.read` / `publish.run`과 동일한 패턴(`authz.decide` 한 곳, C8) | `publish.run` 재사용: 소스 연결과 공개 권한을 분리하기 어려움 |
| 002 AC6 정합 | `BAD_DECK` 문구 수정은 **012와 별도의 작은 002 개정 PR에서 먼저 처리** | 012 구현과 002 문구 개정의 검토 단위를 분리(C18) | 012 PR에 섞기: 범위 비대 |

## 데이터 모델 변경

새 마이그레이션 파일(011 다음 순번, 예: `0014_slidev_repo_sync.sql`). 모든 표는 `classroom_id`를 가지며(C5), 이메일·이름·학번·닉네임 열이 없다(C7). 연결·동기화 기록은 **추가만** 한다(C6).

1. **`slidev_source_links` (추가 전용)** — 006 `publish_links`와 같은 구조(공개 저장소와 별도 표).
   - `id`, `classroom_id`, `kind` (`'connect'|'disconnect'`), `installation_id`, `repo_id`, `repo_name`, `reason` (`NULL|'change'`), `created_at`
   - 트리거: `UPDATE`·`INSERT OR REPLACE` 차단(C6). 현재 연결 = 강좌의 마지막 행이 `'connect'`.
2. **`slidev_sync_runs` (추가 전용)** — 동기화 실행 1건의 요약.
   - `id`, `classroom_id`, `link_id` (FK `(link_id, classroom_id)`), `commit_sha` (`NULL` 또는 40자 hex), `artifact_run_id` (`INTEGER`), `status` (`'ok'|'partial'|'failed'`), `added_count`, `updated_count`, `deferred_count`, `blocked_count`, `error_code` (`NULL` 또는 소문자+밑줄), `created_at`
   - 트리거: `UPDATE`·`INSERT OR REPLACE` 차단(C6).
3. **`slidev_sync_items` (추가 전용)** — 동기화 실행 안의 회차별 결과.
   - `id`, `classroom_id`, `run_id` (FK `(run_id, classroom_id)`), `source_key` (`TEXT`, 예: `01-intro`), `session_id` (`INTEGER NULL`, FK `(session_id, classroom_id)`), `deck_id` (`INTEGER NULL`), `action` (`'added'|'updated'|'deferred_live'|'deferred_pdf'|'blocked_notes'|'blocked_invalid'|'unchanged'`), `reason_code` (`TEXT NULL`), `created_at`
   - 트리거: `UPDATE`·`INSERT OR REPLACE` 차단(C6).
4. **회차↔저장소 키 매핑**: 별도 매핑 표 `slidev_session_links(classroom_id, source_key, session_id)`를 둔다(002의 `class_sessions` 스키마·트리거를 건드리지 않음). `UNIQUE(classroom_id, source_key)` 및 `UNIQUE(classroom_id, session_id)`. `session_id` FK에 `ON DELETE CASCADE`를 걸어 `scheduled` 회차를 수동 삭제할 때 매핑 행이 함께 정리되도록 한다.
5. **보관 6개월 정리·강좌 삭제**: `purge.py` 대상 표 목록에 위 4개 표를 **FK 역순**(`slidev_sync_items` → `slidev_sync_runs` → `slidev_session_links` → `slidev_source_links`)으로 추가한다(`publish_links` 등과 동일).
6. **권한 시험 갱신**: `authz.Action`에 `SLIDEV_SYNC_READ` / `SLIDEV_SYNC_RUN`을 추가할 때 `test_authz_assistant.py`의 `ASSISTANT_DENIED` 집합도 함께 갱신한다.

## 인터페이스

### HTTP (모두 `class_access.guard_class` + 단일 `authz.decide`)

- `GET /api/classrooms/{id}/slidev-source` (`slidev_sync.read`): 현재 연결 상태, 최근 동기화 기록, 로컬 빌드 안내 메타.
- `GET /api/classrooms/{id}/slidev-source/github/install` (`slidev_sync.run`): 기존 단일 콜백(`/api/publish/github/setup`)과 **state 쿠키에 `purpose` 필드(`publish` | `slidev_source`)**를 담아 GitHub 설치/저장소 선택을 시작한다. 콜백은 `purpose`에 따라 강좌의 공개 탭 또는 소스 저장소 설정 화면으로 복귀한다.
- `GET /api/classrooms/{id}/slidev-source/repos` (`slidev_sync.run`): 설치 복귀 후 사용자가 연결할 소스 저장소를 고르기 위한 접근 가능 저장소 목록 반환(읽기 전용 목록 조회).
- `POST /api/classrooms/{id}/slidev-source/link` (`slidev_sync.run`): 선택한 저장소 연결(`installation_id`, `repo_id`, `repo_name`), 기존 연결이 있으면 `disconnect(reason='change')` + `connect` 기록.
- `DELETE /api/classrooms/{id}/slidev-source/link` (`slidev_sync.run`): 연결 끊기(`disconnect` 기록). 기존 회차·묶음은 유지.
- `POST /api/classrooms/{id}/slidev-source/preview` (`slidev_sync.run`): 최신 Actions 산출물과 `classroom.json`(없으면 폴더 규칙)을 읽어 **DB 변경 없이** 회차별 예상 동작(`added` / `updated` / `deferred_live` / `deferred_pdf` / `blocked_notes` / `blocked_invalid` / `unchanged`)을 반환.
- `POST /api/classrooms/{id}/slidev-source/sync` (`slidev_sync.run`): 미리 보기와 같은 검증·노트 검사를 다시 수행하고, 정상 항목만 비파괴 반영한 뒤 `slidev_sync_runs` + `slidev_sync_items`에 기록. `decks.public`은 항상 `0`(비공개).

### WebSocket 메시지

새 메시지 없음. 동기화 결과는 HTTP 응답과 관리 페이지 재조회로 표시한다. (`live` 회차는 보류하므로 수업 중 WebSocket과 충돌하지 않는다.)

### GitHub Actions 산출물 & 노트 유출 차단

- **모듈**: `server/app/slidev_source_github.py` (`publish_github.py`의 JWT/토큰/HTTP 도우미 재사용 + 다운스코핑 + SSRF 리다이렉트 가드), `server/app/slidev_source_inspect.py` (매니페스트 파싱·폴더 규칙·`noteHTML` 등 노트 유출 검사), `server/app/slidev_source.py` (미리 보기·동기화·기록).
- **발표자 노트 검사(fail-closed, `publish_deck.py:30, 81~118` 패턴 재사용)**:
  - `classroom-deck.json`은 메타데이터(`slides[*].note` 등)로만 읽고 학생 서빙·내보내기 대상에서 제외한다(없는 `notesIncluded: false` 필드를 요구하지 않는다).
  - 나머지 `.html`/`.js`/`.json` 파일 텍스트를 대상으로 `_NOTE_HTML` 정규식과 20자 조각 `_Notes.leaks_in` 스캔을 적용한다. 검출되거나 메타를 읽을 수 없으면 `blocked_notes`로 해당 회차만 차단(AC10).
- **안전한 2중 zip 해제 (Actions `upload-artifact` 구조)**:
  - 바깥 artifact zip 다운로드 시 **스트리밍 바이트 상한**을 걸고, 바깥 zip → 안쪽 회차별 `deck-*.zip` **각 단계마다** 경로 순회(`..`), 심볼릭 링크, 압축 해제 총 용량(300MB)·파일 수(5,000개)·단일 zip(100MB) 상한과 압축비(폭탄) 한도를 검사한 뒤 기존 `deck_store`를 통과한다.

### 클라이언트

- 강좌 화면 **설정** 탭(또는 **회차** 탭 상단 연동 카드)에 **Slidev 소스 저장소** 카드: 연결/바꾸기/끊기, **동기화 미리 보기**, **동기화하기**, 요약 배지(아이콘+글, 44px 이상, 390px 대응), 동기화 기록 목록.
- **회차** 탭 자료 구역과 업로드 오류 영역에 **`classroom`(수업용 묶음) 뜻**, `slides-template`의 `build:classroom` 명령, 필수 머리말(`routerMode: hash`, `fonts.provider: none`, `favicon: false`), GitHub Actions 예시 안내 추가.

## 확장 지점 (자리만)

- `slidev_source_sync`의 산출물 조회를 작은 인터페이스로 두어 추후 GitHub 웹훅 기반 자동 트리거(범위 밖)를 끼울 수 있게만 한다.
- 별도 npm 패키지 CLI, 일반 `dist` 서버 변환, 서버 직접 빌드는 인터페이스를 만들지 않는다(C15, C16).

## 위험과 검증

| 위험·가정 | 확인 방법 | 결과 |
|---|---|---|
| 1. GitHub Actions artifact zip 다운로드가 302 리다이렉트로 외부 스토리지로 이동 → SSRF·토큰 유출·압축 폭탄 위험 | 가짜 서버로 임의 호스트·사설 IP·`http://`·`file://` 리다이렉트, 외부 호스트로 `Authorization` 미전달, 2중 zip 폭탄 테스트 | 미확인 — `https` 전용·DNS 사설/루프백/링크로컬 차단·1홉 제한·외부 `Authorization` 제거·스트리밍 바이트 상한·2단계 zip 한도 구현 후 고정 |
| 2. 006 GitHub App에 `actions:read`를 추가하면 기존 설치자가 권한 업데이트를 승인해야 함 | 실제 테스트용 GitHub App 권한 변경 및 재설치 안내 확인 | 미확인 — 미승인 시 `403`을 `"GitHub 앱에서 Actions 읽기 권한을 승인해 주세요."`로 안내 |
| 3. 비공개 소스 저장소 산출물이 의도치 않게 공개되거나 `notes`가 섞임 | C2/C3 회귀 시험: `noteHTML` 포함 zip 차단, `decks.public == 0` 단정, 소스 토큰 `contents:write` 미포함 단정 | 미확인 — 필수 회귀로 구현 |
| 4. `ended` 회차 자동 갱신 시 수업 종료 직후 학생 다시 보기와 경합 | 통합 시험: `ended` 회차 갱신 시 `decks` 새 행 교체, 기존 출석·채팅·퀴즈·`attendance_marks`·`quiz_answers` 불변 단정 | 미확인 |
| 5. 011(PDF 슬라이드)과 회차 슬라이드 택 1 충돌 | 통합 시험: 011 PDF가 연결된 회차는 동기화 시 `deferred_pdf`로 보류되고 PDF가 덮어써지지 않음 | 미확인 — 011 스키마 확정 후 정확한 열/조인 방식 연결 |
| 6. 기존 006 공개 저장소 연결(`publish_links`)과 소스 저장소 연결이 섞임 | 두 강좌·서로 다른 저장소 연결 시험 + 각 토큰 권한 스코프 검증 | 미확인 |

## constitution 점검

| 원칙 | 충족 방법 |
|---|---|
| C1 | 채팅·참여 점수와 무관 |
| C2 | 외부 산출물의 발표자 노트(`noteHTML` 등) 검출·차단(fail-closed). 006 공개 저장소와 소스 저장소 분리 |
| C3 | 의심스러운 묶음(노트 검출·형식 오류·리다이렉트 위반) 거부. 비공개 소스 산출물 기본 `decks.public=0` |
| C4 | 퀴즈와 무관 |
| C5 | 모든 새 표에 `classroom_id`와 복합 FK. 다른 강좌 연결·산출물 격리 |
| C6 | `slidev_source_links`, `slidev_sync_runs`, `slidev_sync_items`는 추가 전용(트리거). 비파괴 동기화로 회차·활동 기록 무삭제 |
| C7 | 새 표에 이메일·학번·이름·닉네임 열 없음. 동기화 기록은 키·건수·코드뿐 |
| C8 | 새 행동 `slidev_sync.read` / `slidev_sync.run`을 `authz.decide` 한 곳에만 등록(`_SESSION_OWNER_ONLY`). 조교·학생·타 교수 거절 |
| C9 | 작성자 확인과 무관 |
| C10 | 학생 안내 문구 변경 없음 |
| C11 | 새 개인정보 수집 없음. 강좌 보관 6개월 정리·강좌 삭제 시 새 표도 함께 삭제 |
| C12 | 직접 zip 업로드 대체 경로 영구 유지. 서버 빌드 금지. 개별 회차 차단·GitHub 장애가 다른 회차나 진행 중 수업을 멈추지 않음 |
| C13 | 연결·동기화 기록·가져온 묶음은 DB/저장소에 먼저 기록, 서버 재시작 후 유지 |
| C14 | 44px, 키보드, 포커스 링, 색 외 아이콘·글 병행, 390px 가로 넘침 없음 |
| C15 | 산출물 조회만 작은 인터페이스로 두고 웹훅/외부 빌드는 구현하지 않음 |
| C16 | 서버 직접 `npm install`/`slidev build`, 자동 삭제, 웹훅 자동화, 별도 npm 패키지 배포는 범위 밖 |
| C17 | 새 외부 의존성 0개(기존 `publish_*`, `deck_store`, 표준 `zipfile`/`json` 재사용) |
| C18 | 002 AC6 `BAD_DECK` 문구 개정은 별도 작은 PR로 먼저 처리, 012 구현은 5개 작은 묶음 PR로 CI 통과 |

## 테스트 전략

- **단위**:
  - `classroom.json` 매니페스트 파싱·검증, `sessions/NN-slug/slides.md` 기본 폴더 규칙 정렬.
  - 발표자 노트 검출(`noteHTML`, `notes` 비어 있지 않은 값, 정상 `--without-notes` 산출물 통과).
  - SSRF 리다이렉트 호스트 검증(허용 호스트 통과, 사설 IP·loopback·임의 도메인 거부).
- **통합(가짜 GitHub 서버)**:
  - 소스 저장소 연결·바꾸기·끊기(006 `publish_links`와 독립), 설치 토큰 다운스코핑(`contents:read`, `actions:read`, `repository_ids`) 검증.
  - 비파괴 동기화: 새 회차 추가(`scheduled`), `scheduled`·`ended` 회차 갱신(기존 출석·채팅·퀴즈 불변, `decks.public=0`), `live` 회차 보류(`deferred_live`), 011 PDF 회차 보류(`deferred_pdf`), 저장소 삭제 폴더 무시.
  - 개별 회차 노트 검출(`blocked_notes`) 시 다른 정상 회차는 반영(`partial`).
  - 권한 회귀(C8): 조교·학생·타 교수·비로그인 요청 거절 및 상태 불변.
- **클라이언트(Vitest) / E2E(Playwright)**:
  - 소스 저장소 카드, 미리 보기 배지, 동기화 결과 요약, 직접 zip 업로드 안내 문구, 390px·키보드·axe 검사.

## 구현 묶음 제안 (/sdd-tasks 입력)

*(선행: 별도 작은 002 개정 PR에서 AC6 `BAD_DECK` 문구 개선)*

1. **묶음 1 (스키마 · 권한 · 정리)**: 마이그레이션(`slidev_source_links`, `slidev_sync_runs`, `slidev_sync_items`, `slidev_session_links`), `authz` `slidev_sync.read`/`run`, `purge.py` 등록 및 스키마·권한 시험.
2. **묶음 2 (GitHub 다운스코핑 · SSRF 방어)**: `slidev_source_github.py` (006 JWT/OAuth 재사용, `contents:read`+`actions:read` 다운스코핑, 리다이렉트 허용 호스트 검증) 및 가짜 서버 시험.
3. **묶음 3 (매니페스트 · 폴더 규칙 · 노트 차단)**: `slidev_source_inspect.py` (`classroom.json`, `sessions/NN-*/slides.md`, `noteHTML` 검출 차단, `deck_store` 안전 검증 연계) 및 단위 시험.
4. **묶음 4 (미리 보기 · 비파괴 동기화 API)**: `slidev_source.py` (`preview`, `sync`, `ended` 갱신, `live`/011 PDF 보류, `decks.public=0`, 기록 저장) 및 통합 시험.
5. **묶음 5 (클라이언트 UI · 안내 · E2E/접근성)**: 소스 저장소 카드, 미리 보기/동기화 화면, `slides-template` `build:classroom` 안내 및 Playwright E2E·axe·390px.
