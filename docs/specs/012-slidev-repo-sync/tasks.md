---
spec: 012-slidev-repo-sync
status: approved        # draft | approved | stale
updated: 2026-12-28
---

# 작업: Slidev 저장소 연동과 회차 자동 구성

> 규칙: 작업 하나는 혼자 검토할 수 있는 크기입니다. 모든 수용 기준(AC)은 하나 이상의 작업에 대응해야 합니다. 설계 논의는 plan.md에 씁니다.

- 작업마다 테스트를 먼저 씁니다. `plan.md` "구현 묶음 제안"의 PR 5개로 진행하며 매 PR이 CI를 통과합니다(`feat/012-T0nn-T0mm-요약`, C18).
- **선행 작업(별도 PR)**: 기존 `002-slide-sync` AC6의 오해 유발 `BAD_DECK` 거절 문구 개선은 012와 별도로 작은 002 개정 PR에서 먼저 처리합니다(AC13, `plan.md` 기술 선택).
- 필수 회귀 시험에는 `@pytest.mark.constitution`을 붙입니다.
- 작업마다 스펙 밖의 판단은 `notes/T0NN.md`에 남깁니다.
- 새 외부 의존성 없이(`0개`, C17) 기존 `publish_*`·`deck_store`·`publish_deck` 패턴과 표준 라이브러리를 재사용합니다.

## 작업 목록 (의존 순서)

### 스키마 · 권한 · 정리 (묶음 1)

- [ ] **T001. 마이그레이션 `0014_slidev_repo_sync.sql`과 스키마 시험**
  - 대응 AC: AC1, AC9, AC15
  - 의존: 없음 (011 마이그레이션 다음 순번으로 조정 가능)
  - 먼저 쓸 테스트: `test_slidev_source_schema.py`
    - 0013(또는 직전) DB에 대표 행을 넣고 적용해도 기존 행이 그대로고 `foreign_key_check`·`integrity_check`가 통과하며 두 번 적용해도 같다.
    - `slidev_source_links`, `slidev_sync_runs`, `slidev_sync_items`의 `UPDATE`·`INSERT OR REPLACE`가 트리거로 거절된다(C6).
    - `slidev_session_links`의 `UNIQUE(classroom_id, source_key)`·`UNIQUE(classroom_id, session_id)`와 다른 강좌 참조 거절(C5)을 확인한다.
    - `scheduled` 회차를 수동 삭제하면 `ON DELETE CASCADE`로 `slidev_session_links` 행이 함께 정리된다.
    - `test_c7_email_scan.py`가 새 표를 두고도 통과한다(이메일·학번·이름·닉네임 열 없음, C7).
  - 완료 기준: CI 및 로컬에서 통과. 새 의존성 없음.
  - 관련 원칙: C5, C6, C7, C13, C17

- [ ] **T002. 권한 행동 `slidev_sync.read` / `slidev_sync.run`과 거절 회귀(C8)**
  - 대응 AC: AC4
  - 의존: T001
  - 먼저 쓸 테스트: `test_authz_slidev_sync.py` (`@pytest.mark.constitution`)
    - `decide` 표: 소유 교수는 활성 강좌에서 `read`·`run` 허용, 보관 강좌에서 `read`만 허용·`run` 거절.
    - 다른 교수·조교(그 강좌, 다른 강좌)·입장한 학생·입장하지 않은 학생·비로그인은 거절되고 `"이 강좌에 대한 권한이 없습니다."`(비로그인은 로그인 안내)를 반환한다.
    - `test_authz_assistant.py`의 `ASSISTANT_DENIED` 집합에 `SLIDEV_SYNC_READ`·`SLIDEV_SYNC_RUN`을 더해 전체 `Action` 동치 시험이 통과한다.
  - 완료 기준: 판단이 `authz.decide` 한 곳(`_SESSION_OWNER_ONLY`, 조교 허용 목록 미포함)에만 있다.
  - 관련 원칙: C8

- [ ] **T003. 보관 6개월 정리·강좌 삭제 등록(`purge.py`)**
  - 대응 AC: AC9, AC15
  - 의존: T001
  - 먼저 쓸 테스트: `test_slidev_source_purge.py`
    - 강좌 6개월 정리와 강좌 삭제 뒤 `slidev_sync_items` → `slidev_sync_runs` → `slidev_session_links` → `slidev_source_links` FK 역순으로 모두 지워지고 다른 강좌 행은 그대로다(C5, C11).
    - 정리를 두 번 돌려도 같고, 006 공개 저장소 연결(`publish_links`) 삭제와 충돌하지 않는다.
  - 완료 기준: 기존 정리·삭제 시험 전부 통과.
  - 관련 원칙: C5, C11

### GitHub 다운스코핑 · SSRF 방어 (묶음 2)

- [ ] **T004. 단일 콜백 `purpose` 구분과 소스 저장소 연결 API**
  - 대응 AC: AC1, AC2, AC4
  - 의존: T001, T002
  - 먼저 쓸 테스트: `test_slidev_source_link.py`
    - `GET …/slidev-source/github/install`이 state 쿠키에 `purpose="slidev_source"`를 담고 기존 단일 콜백(`/api/publish/github/setup`)이 `purpose`에 따라 공개 탭과 소스 저장소 화면으로 각각 복귀한다.
    - `GET …/slidev-source/repos`가 읽기 전용 접근 가능 저장소 목록을 돌려준다.
    - `POST …/slidev-source/link`와 `DELETE …/slidev-source/link`가 006 `publish_links`와 독립적으로 `slidev_source_links`에 추가(`disconnect(reason='change')`+`connect`)되고 기존 회차·묶음을 지우지 않는다.
    - 소스 저장소 설치 토큰 발급 요청이 `permissions={"contents": "read", "actions": "read"}` + `repository_ids=[repo_id]`로 다운스코핑되고 `contents:write`가 없다.
    - `actions:read` 미승인 `403`은 `"GitHub 앱에서 Actions 읽기 권한을 승인해 주세요."`로 안내한다.
  - 완료 기준: `GET …/slidev-source`, install, repos, link(POST/DELETE) 통과.
  - 관련 원칙: C5, C6, C8

- [ ] **T005. SSRF 방어 및 2중 zip 스트리밍 다운로드 (`slidev_source_github.py`)**
  - 대응 AC: AC2, AC5, AC15
  - 의존: T004
  - 먼저 쓸 테스트: `test_slidev_source_ssrf.py` (`@pytest.mark.constitution`)
    - `GET .../actions/artifacts/{id}/zip`의 302 리다이렉트가 허용 호스트(`https` 전용, `*.blob.core.windows.net` / `pipelines.actions.githubusercontent.com` 등)면 1홉만 허용하고, **외부 스토리지 요청에는 `Authorization` 헤더를 절대 보내지 않는다**.
    - `http://`, `file://`, 임의 도메인, 2홉 이상 리다이렉트, DNS 해석 결과가 사설/루프백/링크로컬 IP인 경우를 모두 거부한다.
    - 스트리밍 바이트 상한 초과 시 즉시 중단하고 임시 파일을 남기지 않는다.
  - 완료 기준: 가짜 HTTP 서버로 전 케이스 통과.
  - 관련 원칙: C3, C12

### 매니페스트 · 폴더 규칙 · 노트 차단 (묶음 3)

- [x] **T006. `classroom.json` 매니페스트와 기본 폴더 규칙 파서 (`slidev_source_inspect.py`)**
  - 대응 AC: AC5, AC6
  - 의존: 없음
  - 먼저 쓸 테스트: `test_slidev_source_manifest.py`
    - 저장소 루트 `classroom.json`이 있으면 선언된 순서·제목·`artifact`·제외 항목을 우선 파싱하고, 잘못된 스키마는 경로·사유와 함께 거절한다.
    - `classroom.json`이 없으면 기본 폴더 규칙 `sessions/NN-slug/slides.md` 번호 순(`NN` 오름차순)으로 회차 키를 추출한다.
    - 경로 순회(`..`)·절대 경로·중복 `source_key`를 거절한다.
  - 완료 기준: 단위 시험 통과, 새 의존성 없음(`json`, `re` 표준 라이브러리).
  - 관련 원칙: C3, C17

- [x] **T007. 2중 zip 안전 검증과 발표자 노트 유출 차단(C2·C3)**
  - 대응 AC: AC10, AC11
  - 의존: T006
  - 먼저 쓸 테스트: `test_slidev_source_notes_leak.py` (`@pytest.mark.constitution`)
    - Actions `upload-artifact` 2중 zip(바깥 zip → 안쪽 `deck-*.zip`) 각 단계에서 경로 순회(`..`), 심볼릭 링크, 압축 해제 총 용량(300MB)·파일 수(5,000개)·단일 zip(100MB)·압축비 한도를 검사해 초과 시 차단한다.
    - `publish_deck.py`(lines 30, 81~118) 패턴 재사용: `classroom-deck.json`은 메타로만 읽고 서빙 대상에서 제외(없는 `notesIncluded: false` 미요구), 나머지 `.html`/`.js`/`.json` 파일에서 `_NOTE_HTML` 정규식과 20자 조각 `_Notes.leaks_in`으로 노트 잔존을 검출하면 `"발표자 노트가 포함된 묶음은 가져올 수 없습니다. 노트를 제외한 수업용 묶음으로 다시 빌드해 주세요."`로 해당 회차만 차단(`blocked_notes`)한다.
    - 정상 노트 제외 빌드는 통과한다.
  - 완료 기준: 단일·다중 회차 검증 시험 통과.
  - 관련 원칙: C2, C3, C12

### 미리 보기 · 비파괴 동기화 API (묶음 4)

- [ ] **T008. `POST …/slidev-source/preview` (무변경 사전 검증)**
  - 대응 AC: AC6, AC7, AC11
  - 의존: T005, T007
  - 먼저 쓸 테스트: `test_slidev_source_preview.py`
    - 최신 산출물을 읽어 DB를 전혀 바꾸지 않고(`class_sessions`, `decks`, `slidev_sync_runs` 행 수 불변) 회차별 예상 동작(`added` / `updated` / `deferred_live` / `deferred_pdf` / `blocked_notes` / `blocked_invalid` / `unchanged`)을 반환한다.
    - GitHub 접근 불가·권한 철회·매니페스트 오류 시 스펙 오류 문구를 돌려주고 기존 회차를 유지한다.
  - 완료 기준: 통합 시험 통과.
  - 관련 원칙: C5, C6, C8, C12

- [ ] **T009. `POST …/slidev-source/sync` (비파괴 동기화·종료 회차 해시 갱신)**
  - 대응 AC: AC3, AC7, AC8, AC9, AC11, AC15
  - 의존: T003, T008
  - 먼저 쓸 테스트: `test_slidev_source_sync.py`
    - 새 키는 `scheduled` 회차로 추가되고, 가져온 묶음의 기본 공개 상태는 항상 `decks.public = 0`(비공개)이다(AC3).
    - `scheduled`·`ended` 회차는 SHA-256 콘텐츠 해시가 같으면 `unchanged`(기존 `decks.public` 유지), 다르면 새 묶음 행을 추가한다(`decks.public = 0`). 슬라이드 수가 줄어 `current_slide`가 범위를 벗어나면 마지막 쪽으로 클램프(또는 1로 초기화)한다.
    - `ended` 회차 갱신 뒤에도 기존 출석(`attendance_marks`)·채팅·퀴즈(`quiz_answers`)가 그대로이고, 이미 006으로 공개한 회차는 자동 재공개하지 않는다(C3).
    - `live` 회차는 `deferred_live`, 011 PDF 슬라이드 사용 회차는 `deferred_pdf`로 보류되고 덮어쓰지 않는다.
    - 저장소에서 사라진 폴더는 무시하고 기존 회차·기록을 삭제하지 않는다.
    - 한 회차가 `blocked_notes`로 차단돼도 다른 정상 회차는 반영(`status='partial'`)되고 `slidev_sync_runs`·`slidev_sync_items`에 기록된다.
    - 서버를 다시 시작해도 연결 상태·동기화 기록·가져온 묶음이 유지된다(C13).
  - 완료 기준: 통합 시험 및 재시작 시험 통과.
  - 관련 원칙: C2, C3, C5, C6, C7, C12, C13

- [ ] **T010. 012 회귀 테스트 정리: C2·C3·C5·C6·C8 통합 확인**
  - 대응 AC: AC2, AC3, AC4, AC10, AC12
  - 의존: T009
  - 먼저 쓸 테스트: `test_slidev_source_c2_c8.py` (`@pytest.mark.constitution`)
    - 비공개 소스 저장소 연결 + 동기화 시 토큰에 `contents:write` 없음, 다른 강좌와 연결·산출물 격리(C5), 조교·학생·타 교수 전 라우트 거절(C8), `noteHTML` 포함 zip 차단(C2·C3), 직접 zip 업로드 경로가 연동 상태와 무관하게 계속 동작(AC12, C12).
  - 완료 기준: `pytest -m constitution` 통과.
  - 관련 원칙: C2, C3, C5, C6, C8, C12

### 클라이언트 UI · 안내 · E2E / 접근성 (묶음 5)

- [ ] **T011. 클라이언트 API 함수와 Slidev 소스 저장소 카드**
  - 대응 AC: AC1, AC2, AC6, AC9, AC15, AC16
  - 의존: T004, T008, T009
  - 먼저 쓸 테스트: `SlidevSourceCard.test.ts`
    - 연결·바꾸기·끊기(저장소 선택 목록 포함), 읽기 전용 권한 안내, **동기화 미리 보기**, **동기화하기**, 상태 배지(`added`/`updated`/`deferred_live`/`deferred_pdf`/`blocked_notes`/`blocked_invalid`/`unchanged`, 아이콘+글), 동기화 기록 목록, GitHub 접근 불가 오류 문구가 보인다.
    - 모든 버튼·입력 높이 44px 이상, 키보드 조작 가능, 390px 가로 넘침 없음.
  - 완료 기준: `npm run check`·Vitest 통과.
  - 관련 원칙: C12, C14

- [ ] **T012. 자료 업로드·연동 구역의 빌드 안내와 대체 경로 문구 확인**
  - 대응 AC: AC12, AC13, AC14
  - 의존: T011 (선행: 별도 002 AC6 `BAD_DECK` PR 반영 상태 확인)
  - 먼저 쓸 테스트: `DeckSection.test.ts` 확장
    - 자료 구역에 **`classroom`(수업용 묶음)의 뜻**, `slides-template`의 `build:classroom` 명령, 필수 머리말(`routerMode: hash`, `fonts.provider: none`, `favicon: false`), GitHub Actions 연동 안내가 보인다(별도 npm 패키지 배포 안내 없음).
    - 직접 zip 업로드가 연동 여부와 무관하게 항상 열려 있다.
  - 완료 기준: Vitest 통과.
  - 관련 원칙: C12, C14

- [ ] **T013. E2E 및 접근성(axe·키보드·390px)**
  - 대응 AC: AC1, AC3, AC6, AC7, AC8, AC10, AC11, AC12, AC15, AC16
  - 의존: T011, T012
  - 먼저 쓸 테스트: `e2e/slidev-repo-sync.spec.ts`, `e2e/slidev-repo-sync-a11y.spec.ts`
    - 가짜 GitHub 서버로 연결 → 저장소 선택 → 미리 보기(`added`/`updated`/`deferred_live`/`deferred_pdf`/`blocked_notes`) → 동기화 실행 → 기록 확인 → 직접 zip 업로드 대체 경로 확인.
    - 조교·학생·타 교수 접근 거절 확인.
    - axe(WCAG 2.2 AA) 위반 0건, 키보드 전 과정, 44px, 포커스 링, 390px 가로 넘침 없음.
  - 완료 기준: Playwright 통과.
  - 관련 원칙: C8, C12, C14, C18

- [ ] **T014. 문서 정렬(`screens.md`, `professor.md`)**
  - 대응 AC: AC13, AC14
  - 의존: T013
  - 먼저 쓸 테스트: `sdd-check` 통과, 매뉴얼 문구와 구현 문구 대조 기록(`notes/T014.md`).
  - 완료 기준: `docs/design/screens.md`, `docs/guide/professor.md`에 소스 저장소 연동·비파괴 동기화·`build:classroom` 안내 반영. 기존 승인 스펙은 수정하지 않는다.
  - 관련 원칙: C16, C18

## AC 대응표

| AC | 작업 |
|---|---|
| AC1 | T001, T004, T011, T013 |
| AC2 | T004, T005, T010, T011 |
| AC3 | T009, T010, T013 |
| AC4 | T002, T004, T010 |
| AC5 | T005, T006 |
| AC6 | T006, T008, T011, T013 |
| AC7 | T008, T009, T013 |
| AC8 | T009, T013 |
| AC9 | T001, T003, T009, T011 |
| AC10 | T007, T010, T013 |
| AC11 | T007, T008, T009, T013 |
| AC12 | T010, T012, T013 |
| AC13 | T012, T014 (선행: 별도 002 AC6 PR) |
| AC14 | T012, T014 |
| AC15 | T001, T003, T005, T009, T011, T013 |
| AC16 | T011, T013 |
