---
spec: 011-pdf-slides
status: approved        # draft | approved | stale
updated: 2026-12-27
---

# 작업: PDF 수업 슬라이드

> 규칙: 작업 하나는 혼자 검토할 수 있는 크기입니다. 모든 수용 기준(AC)은 하나 이상의 작업에 대응해야 합니다. 설계 논의는 plan.md에 씁니다.

- 작업마다 테스트를 먼저 씁니다. `plan.md` "구현 묶음 제안"의 PR 5개로 진행하고 매 PR이 CI를 통과합니다(`feat/011-T0nn-T0mm-요약`, C18).
- 묶음 3은 006 데이터 이전과 006 화면·API 전환을 **한 PR**로 머지합니다. 작업 사이는 커밋으로 나눕니다.
- 수업 화면용 PDF(`as_slides=true`)는 묶음 4에서 처음 엽니다.
- 시험 파일 이름은 제안이며 기존 파일을 확장해도 됩니다. 필수 회귀에는 `@pytest.mark.constitution`을 붙입니다.
- 스펙 밖의 판단은 `notes/T0NN.md`에 남깁니다.

## 작업 목록 (의존 순서)

### PDF 검사·잘라 내기 (묶음 1)

- [x] **T001. `pypdf` 추가와 PDF 검사 `pdf_slice.py`**
  - 대응 AC: AC3
  - 의존: 없음
  - 먼저 쓸 테스트: `test_pdf_inspect.py`: `%PDF-`가 아닌 파일, 확장자 불일치, 손상, 암호 문서, 501쪽은 spec 문구로 거절하고 500쪽과 정상 파일은 쪽수를 돌려준다.
  - 완료 기준: `pyproject.toml`·`constraints.txt`에 `pypdf==7.4.2` 고정(추가 전 다운로드 수·갱신일 재확인). 시험 통과.
  - 관련 원칙: C3, C17

- [x] **T002. 회차 PDF 잘라 내기와 누출 회귀**
  - 대응 AC: AC17, AC21
  - 의존: T001
  - 먼저 쓸 테스트: `test_pdf_slice_leak.py`(`constitution` C3): 범위 밖 표식(쪽 내용, 링크 대상, 주석, 공유 XObject·Form 중첩, 문서 정보, 첨부, 책갈피)이 결과 바이트(압축 해제 포함)에 하나도 없고 범위 안 쪽의 글자는 남는다. 해석할 수 없는 구조는 결과 없이 실패한다. 상위 `/Pages`에서 상속되는 `/Resources`·`/MediaBox`·`/CropBox`·`/Rotate`가 결과에 그대로 적용된다. 유지 객체 안의 `/Metadata`(XMP)·`/PieceInfo`·`/StructParents`와 출력의 `/Info`(Producer)가 없다.
  - 완료 기준: plan "회차 PDF 만들기" 1~4 적용. 인공 fixture와 함께 내보내기 도구 흉내 fixture(상속 리소스 포함)가 통과.
  - 관련 원칙: C3, C5

- [x] **T003. 별도 프로세스 실행과 시간·메모리 상한**
  - 대응 AC: AC3
  - 의존: T001, T002
  - 먼저 쓸 테스트: `test_pdf_worker.py`: 시간 초과·메모리 초과(Linux)·작업 프로세스 비정상 종료가 한국어 오류가 되고 부모 프로세스와 임시 파일이 남지 않는다.
  - 완료 기준: 검사·잘라 내기가 30초 상한의 별도 프로세스에서 돈다. macOS 메모리 상한 한계를 notes에 적는다.
  - 관련 원칙: C12

### PDF 뷰어 (묶음 2)

- [x] **T004. `pdfjs-dist` 추가와 정적 자산 복사**
  - 대응 AC: AC12
  - 의존: 없음
  - 먼저 쓸 테스트: `pdfAssets.test.ts`: 빌드 산출물에 `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/`, worker가 있고 뷰어 설정의 주소가 모두 같은 출처 상대 경로다.
  - 완료 기준: `pdfjs-dist` 6.5.438 정확히 고정(legacy 빌드), `npm@11.21.3`으로 lockfile 갱신, `npm ci`와 빌드 통과. 복사 산출물은 git에 없다.
  - 관련 원칙: C12, C17

- [x] **T005. `/viewer/pdf` 화면: 그리기·contain·실패**
  - 대응 AC: AC10, AC11
  - 의존: T004
  - 먼저 쓸 테스트: `pdfFit.test.ts`·`pdfViewer.test.ts`: 가로·세로·정사각 쪽의 contain 계산, 쪽이 바뀌면 다시 계산, 늦게 끝난 그리기 취소, 불러오기 실패 문구와 **다시 시도**, 번호가 아닌 인자는 요청하지 않는다.
  - 완료 기준: 앱 틀 없는 화면에서 16:9 상자 크기가 변하지 않고 어두운 배경이 채워진다. 아직 어느 화면도 연결하지 않는다.
  - 관련 원칙: C12, C14

- [x] **T006. 브리지 계약·텍스트 계층·키보드·낭독**
  - 대응 AC: AC13, AC14, AC23, AC24
  - 의존: T005
  - 먼저 쓸 테스트: `pdfBridge.test.ts`: `moved`가 `ready`보다 먼저, `clicksTotal: 0`·`click: 0`, `follow`·`present`는 `intent`만 보내고 `browse`만 이동, 다른 출처·부모 없는 창 무시. 쪽 안내는 빠르게 넘겨도 마지막 것만 알린다.
  - 완료 기준: `connectDeck`과 붙여 도는 시험 통과. 글자 선택이 되고 캔버스는 `aria-hidden`, 버튼은 44px.
  - 관련 원칙: C14

### 강좌 PDF·공개용 연결·006 전환 (묶음 3)

- [x] **T007. 마이그레이션 `0013_course_pdfs.sql`과 006 데이터 이전**
  - 대응 AC: AC26, AC22
  - 의존: 없음
  - 먼저 쓸 테스트: `test_course_pdf_schema.py`: 006 PDF(살아 있는 것·지운 것)가 있는 0012 DB에 적용하면 살아 있는 것만 같은 id의 `course_pdfs`·전체 범위 연결(`as_slides=0`, `public=0`)이 되고 기존 행은 그대로. `foreign_key_check`, 회차당 연결 하나, 묶음과 `as_slides=1` 동시 금지, 다른 강좌 참조 거절. 이전한 행은 `page_count`·`last_page`·`slice_bytes`가 NULL, `backfill_status='pending'`이다. 트리거는 NULL→값, `pending`→`ready`·`unreadable` 한 번만 허용한다.
  - 완료 기준: 두 번 적용해도 같다. 새 표에 `classroom_id`가 있고 이메일 열이 없다. `test_c7_email_scan.py`가 새 표를 두고 통과한다.
  - 관련 원칙: C5, C6, C7, C13

- [x] **T008. 이전 자료의 쪽수·회차 PDF 채우기**
  - 대응 AC: AC26, AC16
  - 의존: T002, T003, T007
  - 먼저 쓸 테스트: `test_course_pdf_backfill.py`: 시작 뒤 `page_count`·`slice_bytes`·회차 PDF가 채워지고, 손상·암호·파일 없음은 "다시 올려 주세요" 상태로 남아 학생·공개에 쓰이지 않으며 다른 항목은 계속된다. 500쪽 초과 기존 파일도 처리한다. 재시작해도 한 번만 만든다. `unreadable`은 재시작해도 다시 시도하지 않고 일시 오류는 `pending`으로 남는다. 만드는 도중 연결·원본이 `removed_at` 처리되면 `slices/`로 옮기지 않고 임시 파일을 지운다.
  - 완료 기준: 배경 작업이 요청 처리를 막지 않는다. 배포 전 DB 백업 절차를 적는다.
  - 관련 원칙: C3, C12, C13

- [x] **T009. 강좌 PDF API와 권한**
  - 대응 AC: AC1, AC3, AC4, AC5, AC20
  - 의존: T003, T007, T008
  - 먼저 쓸 테스트: `test_course_pdfs.py`·`test_authz_course_pdf.py`: 올리기·목록·교체·삭제, 100MB 초과 413(받는 도중 중단), 실패 시 이전 파일 유지, 쓰는 회차 목록 409와 `confirmed`, 수업 중 409, 교체 시 `public=0`·위치 `1/0`·범위 초과 연결은 열지 않음. 다른 교수·조교·학생은 "이 강좌에 대한 권한이 없습니다." 교체하면 쓰던 회차마다 새 `link_id`가 생기고 회차 PDF가 배경에서 다시 만들어진다. 범위 초과 회차는 열람 불가 표시이고 만들지 않는다. 여러 회차 중 하나가 30초를 넘으면 그 회차만 `unreadable`이고 나머지는 `ready`다. 이전 파일은 지워진다.
  - 완료 기준: `Action.COURSE_PDF_MANAGE`, 라우트 전수 시험 통과, `events`에 파일 이름 없음. `pdf_max_bytes` 기본값 100MB, `pdf_max_pages` 500. `test_authz_assistant.py`의 `ASSISTANT_DENIED`에 `COURSE_PDF_MANAGE`를 더해 통과한다. 배경 생성은 T008의 작업을 재사용한다.
  - 관련 원칙: C5, C6, C8

- [x] **T010. 회차 공개용 PDF 연결 API**
  - 대응 AC: AC6, AC7, AC20, AC21
  - 의존: T009
  - 먼저 쓸 테스트: `test_session_pdf_links.py`: 범위 오류 3종은 칸 이름과 함께 422, 다른 강좌의 `pdf_id` 404, 수업 중 409, Slidev 묶음이 있어도 `as_slides=false` 연결 가능, `as_slides=true`는 아직 거절, 새 범위는 새 id·새 회차 PDF. 교수 `GET`은 회차 PDF만 `private, no-store`. 회차 목록의 `pdf` 항목이 연결을 보여 준다.
  - 완료 기준: 기존 `PUT/DELETE/GET …/sessions/{sid}/pdf`를 새 계약으로 바꾸고 옛 본문 업로드를 없앤다. `test_publish_pdf.py` 갱신.
  - 관련 원칙: C3, C5, C8, C13

- [x] **T011. 삭제·정리·복제**
  - 대응 AC: AC22, AC25
  - 의존: T010
  - 먼저 쓸 테스트: `test_course_pdf_purge.py`·`test_clone_materials.py`: 회차 삭제는 연결·회차 PDF만, 강좌 삭제·6개월 정리는 행과 파일 전부. `materials` 생략·`include`는 원본·범위·`as_slides`를 새 번호와 파일로 복사(`public=0`), 원본 불변. `exclude`는 묶음·PDF·연결이 없고 회차·퀴즈·설정은 있다. 그 밖의 값 422, 중간 실패는 행·파일 모두 되돌림. `include` 복제는 `unreadable` 이전 PDF와 그 연결을 건너뛰고 나머지는 복사한다(`pending`은 `pending`으로).
  - 완료 기준: 기존 `test_clone_*.py`·정리 시험 통과.
  - 관련 원칙: C5, C11

- [x] **T012. 006 공개를 회차 PDF로 전환**
  - 대응 AC: AC17, AC18, AC19, AC26
  - 의존: T008, T010
  - 먼저 쓸 테스트: `test_publish_course_pdf.py`: 올라가는 `slides.pdf`가 교수 `GET`의 바이트와 같고 범위 밖 표식이 없다. 확인 상자 없이는 422, 범위·원본 변경 뒤 `stale`, 회차 PDF를 만들 수 없으면 GitHub 호출 없이 실패 기록과 spec 문구. 이전한 항목의 지난 선택이 체크되어 있다. C2 누출 시험 확장.
  - 완료 기준: Slidev 묶음과 공개용 PDF를 함께 공개할 수 있다. 다시 공개·내리기 기존 시험 통과.
  - 관련 원칙: C2, C3, C6

- [ ] **T013. 강좌 PDF 자료 화면**
  - 대응 AC: AC1, AC2, AC3, AC4, AC24
  - 의존: T009
  - 먼저 쓸 테스트: `coursePdfs.test.ts`: 안내 두 문구가 항상 보이고 자동 배지가 없다, 올리기 오류 문구, 영향 회차 확인 창, 수업 중 거절 안내, 키보드·44px.
  - 완료 기준: 강좌 `sessions` 탭에서 올리기·교체·삭제가 된다. 390px 가로 넘침 없음.
  - 관련 원칙: C14

- [ ] **T014. 회차 자료 구역: 공개용 PDF 연결과 미리 보기**
  - 대응 AC: AC7, AC9, AC24
  - 의존: T006, T010
  - 먼저 쓸 테스트: `sessionPdf.test.ts`: PDF 선택, 기본 범위 `1~전체`, 보이는 이름표와 칸 옆 오류, 상태를 아이콘+글로, 미리 보기는 `preview=1` `browse`이고 AC9 문구가 함께 있다. 공개 준비 화면에 `N~M쪽`과 크기.
  - 완료 기준: `SessionPdfLine`을 대체한다. 미리 본 파일이 공개되는 파일이다.
  - 관련 원칙: C3, C14

- [ ] **T015. 복제 폼의 자료 선택**
  - 대응 AC: AC25, AC24
  - 의존: T011
  - 먼저 쓸 테스트: `classroomForm.test.ts`: 복제에서만 라디오 두 개, 미리 선택 없음, 고르기 전 **만들기** 비활성과 이유 문구, 고른 값이 `materials`로 간다. 새 강좌 만들기는 그대로.
  - 완료 기준: 설정 탭과 강좌 카드의 복제 모두 적용. 기존 복제 E2E 갱신.
  - 관련 원칙: C14

### 수업 화면 동기화 (묶음 4)

- [ ] **T016. 수업용 회차 PDF 라우트**
  - 대응 AC: AC5, AC15, AC21
  - 의존: T010
  - 먼저 쓸 테스트: `test_slide_serving.py`: plan의 캐시·권한 표 전 행, 206·416·If-Range, 다른 강좌·회차·학생·조교, `as_slides=0`·지운 연결은 404 `no-store`, 원본을 주는 경로가 없음.
  - 완료 기준: `guard_class(CLASS_VIEW)`, `CSP: sandbox`·`nosniff`. 고정된 Starlette 버전에서 통과.
  - 관련 원칙: C3, C5, C8

- [ ] **T017. PDF 수업 슬라이드의 서버 상태**
  - 대응 AC: AC6, AC13, AC14, AC16, AC20
  - 의존: T016
  - 먼저 쓸 테스트: `test_pdf_class_state.py`: `as_slides=true` 선택, Slidev 해제 확인(`replace_deck`)과 반대 방향의 공개용 전환, 수업 중 409, `deck.kind`, `goto`는 1~K·`click=0`만, 공개 전환(수업 중 포함)과 `deck.updated`, 재시작 뒤 위치·공개 유지, 학생의 예정 회차 노출 규칙.
  - 완료 기준: 기존 Slidev 시험이 모두 통과한다. 위치는 저장 뒤 발행.
  - 관련 원칙: C8, C13

- [ ] **T018. 슬라이드 종류 선택 화면과 준비 요약**
  - 대응 AC: AC6, AC8, AC14, AC24
  - 의존: T014, T017
  - 먼저 쓸 테스트: `sessionSlides.test.ts`: Slidev/PDF 선택, 해제 확인 창, 공개 스위치, 준비 요약에 종류·파일 이름·`N~M쪽`·`K쪽`·공개 여부(아이콘+글).
  - 완료 기준: 수업 중에는 바꿀 수 없다는 안내. 390px 통과.
  - 관련 원칙: C14

- [ ] **T019. 교수·프로젝터·학생·다시 보기 연동**
  - 대응 AC: AC10, AC13, AC14, AC16
  - 의존: T006, T017
  - 먼저 쓸 테스트: `slideSrc.test.ts`와 기존 화면 시험: `kind`별 iframe 주소, `kind+id` key, PDF는 노트를 요청하지 않음, 다음 슬라이드 미리보기, 따라가기·직접 넘겨 보기·교수 화면으로, 마지막 쪽에서 다음 비활성.
  - 완료 기준: 교수가 넘기면 프로젝터·학생이 1초 안에 같은 쪽. 재접속 뒤 현재 쪽 복구.
  - 관련 원칙: C12, C13

- [ ] **T020. 공개 PDF 미리 받기**
  - 대응 AC: AC15
  - 의존: T016
  - 먼저 쓸 테스트: `deckPrefetch.test.ts`: `kind=pdf`이고 공개이며 10MB 이하일 때만 회차 PDF를 받고, 그 밖은 받지 않는다. 실패는 조용히 넘어간다. Slidev 분기는 그대로.
  - 완료 기준: Chrome·Safari에서 미리 받은 파일이 재사용되는지 확인해 notes에 적는다(plan 위험 5).
  - 관련 원칙: C12

### E2E·접근성·실측·문서 (묶음 5)

- [ ] **T021. 전체 흐름 E2E**
  - 대응 AC: AC1, AC9, AC12, AC13, AC16, AC17, AC18, AC19, AC25
  - 의존: T012~T020
  - 먼저 쓸 테스트: `e2e/pdf-slides.spec.ts`: 올리기→연결→미리 보기→수업(교수·학생·프로젝터)→재접속→공개, 외부 요청 차단 상태, 자료 포함·제외 복제.
  - 완료 기준: CI 통과. 외부 도메인 요청 0건.
  - 관련 원칙: C3, C12

- [ ] **T022. 접근성·권한 E2E**
  - 대응 AC: AC20, AC21, AC23, AC24
  - 의존: T021
  - 먼저 쓸 테스트: `e2e/pdf-slides-a11y.spec.ts`·`-authz.spec.ts`: axe, 키보드만으로 전 과정, 390px 넘침, 44px, 조교·학생·다른 교수의 직접 요청 거절.
  - 완료 기준: CI 통과.
  - 관련 원칙: C8, C14

- [ ] **T023. 실측(수동)**
  - 대응 AC: AC10, AC11, AC12, AC15, AC23
  - 의존: T021
  - 먼저 쓸 테스트: 점검표: PowerPoint·Google Slides·Keynote 내보내기 파일의 누출·글꼴·링크, 한글 글꼴 포함·비포함, 실제 iOS·Android, 화면 낭독기, 100MB 원본·큰 회차 PDF의 200명 부하와 1초 동기화, 50MB GitHub 커밋.
  - 완료 기준: 결과를 `notes/`와 plan 위험 표에 적는다. 실패 항목은 고치거나 사용자에게 보고한다.
  - 관련 원칙: C3, C12, C14

- [ ] **T024. 관련 문서 정렬**
  - 대응 AC: AC6, AC17, AC25, AC26
  - 의존: T012, T019
  - 먼저 쓸 테스트: (문서) 바꿀 문장 목록: 006 spec(AC7, AC12, AC18, 복제 때 PDF 미복사)·plan에 **공개 파일은 원본이 아닌 재작성본**, 002 AC42와 001 AC11의 자료 포함·제외, `docs/design/screens.md`, 사용 안내.
  - 완료 기준: 승인된 문서 수정은 별도 문서 PR로 올려 사용자 승인을 받는다. `sdd-check` 통과.
  - 관련 원칙: C16, C18

## AC 대응표

| AC | 작업 |
|---|---|
| AC1 | T009, T013, T021 |
| AC2 | T013 |
| AC3 | T001, T003, T009, T013 |
| AC4 | T009, T013 |
| AC5 | T009, T016 |
| AC6 | T010, T017, T018, T024 |
| AC7 | T010, T014 |
| AC8 | T018 |
| AC9 | T014, T021 |
| AC10 | T005, T019, T023 |
| AC11 | T005, T023 |
| AC12 | T004, T021, T023 |
| AC13 | T006, T017, T019, T021 |
| AC14 | T006, T017, T018, T019 |
| AC15 | T016, T020, T023 |
| AC16 | T008, T017, T019, T021 |
| AC17 | T002, T012, T021, T024 |
| AC18 | T012, T021 |
| AC19 | T012, T021 |
| AC20 | T009, T010, T017, T022 |
| AC21 | T002, T010, T016, T022 |
| AC22 | T007, T011 |
| AC23 | T006, T022, T023 |
| AC24 | T006, T013, T014, T015, T018, T022 |
| AC25 | T011, T015, T021, T024 |
| AC26 | T007, T008, T012, T024 |
