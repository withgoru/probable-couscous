---
spec: 011-pdf-slides
status: approved        # draft | approved | stale
updated: 2026-12-27
---

# 계획: PDF 수업 슬라이드

> 규칙: 스펙의 요구사항을 다시 쓰지 않습니다. "어떻게 만들 것인가"만 씁니다. 확인되지 않은 가정은 아래 "위험과 검증"으로 보냅니다.

전제: spec.md가 `draft`입니다. 스펙이 승인되기 전에는 이 계획을 승인하지 않습니다. 확정한 결정은 맨 아래 "결정 사항"에 모았습니다.

## 접근 요약

강좌 PDF 원본은 **교수 관리 경로에서만** 읽고, 회차 연결을 저장할 때 서버가 쪽 범위만 담은 **회차 PDF(잘라 낸 파일)** 를 만들어 둡니다. 교수 미리 보기, 수업 화면, 학생·프로젝터, 006 공개는 모두 이 파일 하나만 씁니다. 그래서 범위 밖 쪽은 권한 검사가 아니라 **파일에 없어서** 나가지 않습니다(AC17, AC21, C3). 뷰어는 SPA 안의 PDF 전용 화면을 iframe으로 띄우고 기존 `deck:*` 메시지 5종을 그대로 씁니다. 그래서 교수·학생·프로젝터·다시 보기의 동기화 코드는 거의 바뀌지 않습니다.

## 기술 선택과 근거

| 영역 | 선택 | 근거 | 대안 |
|---|---|---|---|
| 쪽 범위 잘라 내기 | `pypdf` 7.4.2(2026-12-19, BSD-3, 주간 약 6,670만, Python 3.11+ 필수 의존성 없음). `pyproject.toml`·`constraints.txt`에 고정 | 순수 파이썬이라 설치가 단순. 쪽 수·암호·손상 검사에도 사용 | `pikepdf`(리소스 정리를 내장하지만 네이티브·MPL-2.0), 쪽별 이미지 변환(AC23 불가) |
| PDF 처리 실행 위치 | 요청마다 **별도 프로세스**(시간 제한 30초, 메모리 상한) | pypdf의 알려진 취약점은 대부분 악성 PDF의 CPU·메모리 소모. 단일 서버 프로세스의 WebSocket을 멈추지 않게(C12) | 스레드풀(GIL을 잡고, 중단할 수 없음) |
| 뷰어 | `pdfjs-dist` 6.5.438 **정확히 고정**(2026-11-01, Apache-2.0, 주간 약 6,690만, Mozilla). `legacy` 빌드 | GHSA-hq66-cqwq-w95j(악성 PDF의 임의 JS 실행)는 6.2.108에서 수정. 학생 휴대폰이 다양해 legacy | 브라우저 내장 PDF 표시(쪽 동기화 불가) |
| 글꼴·문자 표 | 빌드 때 `node_modules/pdfjs-dist`의 `cmaps/`, `standard_fonts/`, `wasm/`, `iccs/`(합 약 3.4MB)를 `static/pdfjs/{버전}/`로 복사하는 작은 스크립트. 산출물은 git에 넣지 않음 | CDN 없이 같은 출처에서 제공(AC12). 새 의존성 없음 | `vite-plugin-static-copy`(의존성 추가) |
| 뷰어 연동 | SPA의 `/viewer/pdf` 화면(앱 틀 없는 레이아웃)을 iframe으로 | `connectDeck`, `ClassLive`, 다시 보기 재사용. 키보드·초점 동작이 Slidev와 같음 | 컴포넌트를 화면에 직접 삽입(화면 4곳의 연동을 다시 작성) |

## 데이터 모델 변경

`server/app/migrations/0013_course_pdfs.sql`. 모든 표에 `classroom_id`(C5), 이메일·닉네임 열 없음(C7). 006처럼 파일이 바뀌면 새 행이고 `removed_at`만 앞으로 한 번 바뀝니다.

| 표 | 주요 열 | 비고 |
|---|---|---|
| `course_pdfs` | id, classroom_id, original_name, size_bytes, page_count(NULL 허용), **backfill_status**, uploaded_at, removed_at | 강좌 원본. 파일 `DATA_DIR/pdfs/{classroom}/{id}.pdf` |
| `session_pdf_links` | id, classroom_id, session_id, course_pdf_id, first_page, last_page(NULL 허용), **as_slides**, public, slice_bytes(NULL 허용), **backfill_status**, created_at, removed_at | 회차당 살아 있는 행 하나(부분 고유 색인). 범위나 원본이 바뀌면 새 id → 회차 PDF `pdfs/{classroom}/slices/{id}.pdf`(불변) |

- **슬라이드 종류**는 따로 저장하지 않습니다. 살아 있는 `decks` 행이 있으면 Slidev, 살아 있는 `as_slides=1` 연결이 있으면 PDF입니다. 둘이 함께 있지 못하게 두 표의 트리거와 한 트랜잭션의 해제로 막습니다(AC6).
- `as_slides=0`은 "수업에는 Slidev를 띄우고 PDF는 006 공개용으로만 연결"입니다. 006에서는 Slidev 묶음과 PDF를 함께 공개할 수 있어 그 동작을 유지합니다(AC6).
- **슬라이드 쪽수**는 `last_page - first_page + 1`입니다. `ws_class._goto`, `class_state._SESSION_SQL`, `sessions._LIST_SQL`은 `decks.slide_count`와 이 값을 합쳐 읽습니다. PDF 회차의 `goto`는 `click = 0`만 받습니다(AC13).
- PDF로 연결하거나 범위·원본이 바뀌면 `current_slide=1, current_click=0`으로 되돌립니다. Slidev에서 남은 클릭 단계가 있으면 뷰어가 "위치 도착"을 판정하지 못합니다.
- 상태의 `deck` 객체에 `kind: 'slidev' | 'pdf'`를 더합니다. 두 표의 id가 겹칠 수 있으므로 화면의 key와 공개 선택은 `kind + id`로 구분합니다.

### 기존 006 회차 PDF 이전

- `session_pdfs`의 살아 있는 행을 `course_pdfs`와 `session_pdf_links`(전체 범위, `as_slides=0`, `public=0`)로 옮깁니다. **두 표의 id를 기존 id로** 해서 파일을 옮기지 않고, 지난 공개 선택(`selection.pdf`)의 "체크됨" 표시도 유지합니다.
- `as_slides=0`인 이유: 지금까지 학생에게 보인 적이 없는 파일이 이전만으로 수업 화면에 나가면 안 됩니다(C3).
- 새 상한(100MB·500쪽)은 올리기에만 적용하고 이전한 파일은 그대로 둡니다(AC26).
- SQL 마이그레이션은 쪽수를 알 수 없으므로 `page_count`, **`last_page`**, `slice_bytes`를 NULL로 두고 `backfill_status='pending'`으로 넣습니다. `last_page`가 NULL이면 "마지막 쪽까지"이고, 새로 만드는 연결은 API가 항상 값을 채웁니다. 시작 뒤 배경 작업이 채웁니다("회차 PDF 배경 생성").
- `session_pdfs` 표는 되돌리기용으로 남기고 더 쓰지 않습니다. 강좌 정리(`purge.PUBLISH_TABLES`)에는 그대로 둡니다.
- 마이그레이션 전 DB 백업을 배포 절차에 적습니다.

### 회차 PDF 배경 생성

이전한 자료와 교체 뒤의 연결은 회차 PDF를 배경 작업 하나가 **차례대로** 만듭니다. `backfill_status`는 `pending`(아직 없음), `ready`, `unreadable`(영구 실패) 셋입니다. `course_pdfs`의 값은 쪽수, `session_pdf_links`의 값은 회차 PDF의 상태입니다.

- 작업은 살아 있는 `pending` 행만 다룹니다(쪽 범위가 문서를 넘는 연결은 제외). 시작할 때와 새 `pending` 행이 생길 때 돕니다.
- 손상·암호·해석 불가·파일 없음·시간 초과·메모리 초과는 `unreadable`로 저장해 **다시 시도하지 않습니다**. 교수가 다시 올리거나 범위를 다시 저장해야 새 행이 `pending`이 됩니다. 디스크 부족 같은 일시 오류는 `pending`으로 두고 다음 시작 때 다시 합니다.
- 회차 PDF는 **임시 파일**에 만듭니다. 쓰기 트랜잭션 안에서 연결과 원본이 아직 살아 있는지(`removed_at IS NULL`) 다시 확인한 뒤에만 `slices/{id}.pdf`로 옮기고 `slice_bytes`, `last_page`, `ready`를 기록합니다. 그 사이 교체·해제·삭제됐으면 임시 파일을 지웁니다.
- `ready`가 아니면 수업·학생·공개에 쓰지 않고, 화면은 "만드는 중" 또는 "다시 올려 주세요"를 보입니다. 상태가 바뀌면 `session.updated`를 알립니다.
- 트리거는 `page_count`, `last_page`, `slice_bytes`가 NULL에서 값으로 한 번, `backfill_status`가 `pending`에서 `ready`·`unreadable`로 한 번 바뀌는 것만 허용합니다.

### PDF 교체(`PUT /pdfs/{pdf_id}`)

1. 새 파일을 올리기 검사(30초)로 확인합니다. 실패하면 아무것도 바뀌지 않습니다.
2. 한 트랜잭션에서 새 `course_pdfs` 행을 만들고 이전 행과 그 연결을 `removed_at` 처리한 뒤, 쓰던 회차마다 **새 `link_id`** 연결(`first_page`, `last_page`, `as_slides`는 그대로, `public=0`, `pending`)을 넣고 위치를 `1/0`으로 되돌립니다. 이전 회차 PDF는 고쳐 쓰지 않습니다.
3. 새 문서 쪽수를 넘는 범위의 회차는 회차 PDF를 만들지 않고 **열람 불가("범위를 다시 지정해 주세요")** 로 표시합니다(`last_page > page_count`로 판정).
4. 응답은 영향받은 회차와 상태를 돌려줍니다. 회차 PDF는 요청 안에서 만들지 않고 배경 생성이 하나씩 만듭니다. **30초 상한은 회차마다** 적용하며, 한 회차가 시간 초과면 그 회차만 `unreadable`이고 나머지는 계속합니다.
5. 커밋 뒤 이전 원본과 이전 회차 PDF 파일을 지웁니다.

### 회차 PDF 만들기(`pdf_slice.py`)

`add_page`만으로는 안전하지 않습니다(실측, 위험 1). 다음을 모두 적용합니다.

0. 상위 `/Pages` 트리에서 상속되는 `/Resources`, `/MediaBox`, `/CropBox`, `/Rotate`를 `/Parent`를 따라 **먼저 해석해 쪽에 복사**합니다. 그 다음 아래를 적용합니다.
1. 쪽 사전은 **허용 목록**만 복사: `/Type`, `/Contents`, `/Resources`, `/MediaBox`, `/CropBox`, `/Rotate`, `/Group`. 주석(`/Annots`)·동작(`/AA`)·썸네일·메타데이터는 버립니다.
2. `/Resources`는 그 쪽 내용이 이름으로 부르는 항목만 남깁니다(Form XObject, 패턴, Type3 글꼴 안까지 재귀).
3. 남기는 객체(리소스, XObject, 글꼴 등) **안의** `/Metadata`(XMP), `/PieceInfo`, `/StructParents`, `/StructParent`도 재귀로 지웁니다.
4. 새 문서로 씁니다. `PdfWriter`가 기본으로 넣는 `/Info`(Producer)는 `writer.metadata = None`으로 뺍니다(7.4.2에서 확인). 원본의 문서 정보, 책갈피, 첨부, 자바스크립트, 구조 트리는 복사하지 않습니다.
5. 해석할 수 없는 구조를 만나면 만들지 않고 실패합니다(fail closed).

그 결과 회차 PDF에서는 쪽 안의 링크와 **주석으로 넣은 도장·글상자가 사라집니다**. 미리 보기가 같은 파일을 보여 주므로 교수가 수업 전에 확인할 수 있습니다.

### 파일 지우기

- 회차 삭제(`sessions.delete_session`): 연결 행과 회차 PDF를 지웁니다. 강좌 원본은 남습니다.
- 강좌 삭제·6개월 정리: `purge`에 두 표를 더합니다. 파일은 기존 `remove_pdf_files`가 `pdfs/{classroom}/`을 통째로 지웁니다(AC22).
- 복제: 아래 "복제"를 따릅니다.

### 복제(AC25)

- `POST /api/classrooms/{cid}/clone` 본문에 `materials: "include" | "exclude"`를 더합니다. 보내지 않으면 `include`(지금 동작), 다른 값은 422입니다.
- `include`: 살아 있는 `course_pdfs`와 `session_pdf_links`를 새 번호로 만들고 원본·회차 PDF 파일을 새 강좌 폴더에 복사합니다. `as_slides`와 범위는 그대로, `public=0`. Slidev 묶음은 지금처럼 복사합니다. 실패하면 강좌와 둔 파일을 모두 되돌립니다. 원본 파일이 없는 자료는 건너뜁니다. `unreadable`인 이전 PDF와 그 연결도 건너뜁니다. `pending`은 `pending`으로 복사해 배경 생성이 만듭니다.
- `exclude`: `session_clone.copy_sessions`가 묶음·PDF·연결을 건너뜁니다. 회차·퀴즈·금칙어·설정은 같습니다.
- 화면: `ClassroomForm`을 복제에 쓸 때만 라디오 두 개("자료 제외(템플릿만)", "자료 포함(전체 복사한 뒤 수정)")를 보이고, 미리 고르지 않으며 고르기 전에는 **만들기**를 쓸 수 없습니다. 값이 바뀌면 저장 안 한 입력으로 봅니다. 새 강좌 만들기 폼은 그대로입니다.

## 인터페이스

### HTTP

새 권한 `Action.COURSE_PDF_MANAGE`를 `_SESSION_OWNER_ONLY`에 넣고, 회차 연결은 `SESSION_MANAGE`를 씁니다(C8, AC20). 조교 허용 목록에는 넣지 않습니다. 모두 `/api` 아래라 `GUARDED_PREFIXES`는 바꾸지 않습니다.

| 메서드·경로(`/api/classrooms/{cid}` 아래) | 동작 |
|---|---|
| `GET /pdfs` | 목록(이름, 크기, 쪽수, 올린 시각, 쓰는 회차) |
| `POST /pdfs?filename=` | 올리기(본문 = PDF) |
| `PUT /pdfs/{pdf_id}?filename=&confirmed=` | 교체. 쓰는 회차가 있으면 확인 없이는 409와 영향 목록. 수업 중 회차가 쓰면 409(AC4) |
| `DELETE /pdfs/{pdf_id}?confirmed=` | 삭제. 규칙은 교체와 같음 |
| `PUT /sessions/{sid}/pdf` | **본문을 JSON으로 바꿈**: `{pdf_id, first_page, last_page, as_slides, replace_deck}`. 수업 중 409, 범위 오류 422(칸 이름 포함), Slidev를 해제해야 하는데 `replace_deck`이 아니면 409 |
| `DELETE /sessions/{sid}/pdf` | 연결 해제 |
| `GET /sessions/{sid}/pdf` | 교수 미리 보기·내려받기. 회차 PDF. `private, no-store`, `CSP: sandbox`, `nosniff`(006 유지) |

- 학생 공개 전환은 기존 `PUT …/sessions/{sid}/deck/visibility`가 살아 있는 쪽(묶음 또는 PDF 연결)에 적용합니다. 수업 중에도 됩니다(002 AC47과 같음).
- Slidev 올리기(`PUT …/deck`)는 PDF 슬라이드가 있으면 그 연결을 `as_slides=0, public=0`으로 내립니다. 확인은 화면에서 받습니다.
- 원본 PDF를 학생에게 주는 라우트는 없습니다.

**수업용 경로(새 라우트, 006 교수 전용 경로를 재사용하지 않음)**

`GET /api/class/{cid}/sessions/{sid}/slides/{link_id}.pdf`, `guard_class(CLASS_VIEW)`(`deck_files`와 같은 규칙)

| 조건 | 결과 | `Cache-Control` |
|---|---|---|
| 살아 있는 `as_slides=1` 연결이고 공개 | 교수·학생 200/206 | `private, max-age=31536000, immutable` |
| 비공개, 수업 중 | 교수·입장한 학생 200/206 | `private, no-store` |
| 비공개, 수업 밖 | 교수만 | `private, no-store` |
| 그 밖(다른 강좌·회차, 지운 연결, `as_slides=0`) | 404 | `no-store` |

Starlette `FileResponse`로 내려 Range(206·416·If-Range)를 지원합니다(AC15). `CSP: sandbox`와 `nosniff`를 붙입니다. 비공개라도 수업 중에는 따라가는 학생이 회차 PDF 전체를 받을 수 있습니다(Slidev 비공개 묶음과 같음).

### 올리기 검사와 상한(AC3)

| 항목 | 값 | 실패 |
|---|---|---|
| 크기 | 100MB(`pdf_max_bytes`의 기본값을 30MB에서 올림) | 413. 받는 도중 초과하면 중단(`zip_upload` 방식) |
| 쪽수 | 500쪽(`pdf_max_pages` 신설) | 422 |
| 형식 | 확장자 `.pdf` + `%PDF-` + pypdf 열기 | 422 |
| 암호 | 암호화 문서는 모두 거절 | 422 |
| 처리 시간 | 30초 | 422(다시 내보내기 안내), 원본을 남기지 않음 |

오류 문구는 spec "오류와 예외 동작" 그대로 씁니다. 저장 순서는 묶음 올리기처럼 임시 파일 → 검사 → 행 살리기이고, 실패하면 이전 파일을 그대로 둡니다.

### WebSocket

새 메시지는 없습니다. `goto`/`position`을 그대로 쓰고, `deck.updated`의 요약에 `kind`를 더합니다. 교체·연결 변경은 기존 `session.updated`로 알립니다. 위치는 DB에 먼저 기록합니다(C13, AC16).

## 클라이언트 설계

**뷰어(`/viewer/pdf?c=&s=&l=`, 미리 보기는 `&preview=1`)**

- 번호만 받아 같은 출처의 경로를 스스로 만듭니다. 임의 URL은 받지 않습니다. 수업 화면은 수업용 경로를, 교수 미리 보기는 교수 전용 `GET …/sessions/{sid}/pdf`를 씁니다(공개용 PDF는 수업용 경로에서 404이므로).
- `GlobalWorkerOptions.workerSrc`는 Vite `?url`로 번들합니다. `cMapUrl`(+`cMapPacked`), `standardFontDataUrl`, `wasmUrl`, `iccUrl`은 `/pdfjs/{버전}/…`. `disableAutoFetch`, `disableStream`을 켜 필요한 범위만 받습니다.
- **브리지 계약**은 `slides-template/setup/root.ts`와 같게 합니다.

| 방향 | 메시지 | PDF 뷰어 |
|---|---|---|
| 화면 → 뷰어 | `deck:goto{slide, click}` | 그 쪽을 그리고 받은 값을 그대로 `moved`로 답함(`click`은 0) |
| 화면 → 뷰어 | `deck:mode{follow\|browse\|present}` | `browse`만 스스로 이동 |
| 뷰어 → 화면 | `deck:ready{total}` | 문서를 연 뒤 |
| 뷰어 → 화면 | `deck:moved{slide, click: 0, clicksTotal: 0, total}` | 그릴 때마다(`ready`보다 먼저 한 번) |
| 뷰어 → 화면 | `deck:intent{next\|prev}` | `follow`·`present`에서 `←`·`→`·`Space`·눌러 넘기기 |

`clicksTotal`은 `null`이 아니라 `0`이어야 `nextPosition`이 다음 쪽으로 갑니다. 출처와 `window.parent`를 확인하고, 부모가 없으면 아무것도 보내지 않습니다.

- **표시(AC10, AC11)**: 바깥 16:9 상자는 지금 그대로. 뷰어는 쪽의 viewport로 `scale = min(폭/쪽폭, 높이/쪽높이)`를 구해 가운데 놓고 어두운 배경(`#1e1b18`)을 채웁니다. `ResizeObserver`와 쪽 변경 때 다시 계산합니다. 캔버스 배율은 `devicePixelRatio`를 최대 2로 제한합니다. 앞뒤 한 쪽만 미리 그립니다. 늦게 끝난 그리기는 취소합니다.
- **접근성(AC23, AC24)**: 캔버스 위에 pdf.js `TextLayer`. 쪽 안내는 `aria-live="polite"` 영역 한 곳에 "3 / 20쪽"만 쓰고, 빠르게 넘기면 마지막 것만 알립니다. 캔버스는 `aria-hidden`. 390px에서 상자 폭을 따라 줄어듭니다.
- **실패(C12)**: 상자 안에 불러오는 중 / 실패 안내 + 44px **다시 시도**. 뷰어가 실패해도 부모 화면의 출석·채팅·퀴즈는 그대로입니다.
- **iframe 쓰는 곳**: 교수 수업 화면(현재·다음), 프로젝터, `StudentClass`, `ReplayView`의 `src`를 `slideSrc(deck)` 한 함수로 바꿉니다. 프로젝터는 지금처럼 `pointer-events-none`, 제어 없음(AC14). PDF에는 발표자 노트를 요청하지 않고 노트 칸에 안내만 둡니다.
- **`deckPrefetch`**: `kind='pdf'`면 index.html을 해석하지 않고, 공개이고 `slice_bytes ≤ 10MB`일 때만 회차 PDF를 미리 받습니다. 큰 파일은 미리 받지 않습니다(200명 동시 다운로드 방지).

**교수 화면**

- 강좌 화면에 **강좌 PDF 자료** 영역(올리기·목록·교체·삭제, PPTX·Google Slides 안내, 16:9 권장 문구 상시 표시). 탭을 늘리지 않고 `sessions` 탭 안에 둡니다.
- 회차 **자료** 구역: 슬라이드 종류 선택, PDF 선택, 시작·끝 쪽(보이는 이름표, 칸 옆 오류), "Slidev와 함께 공개용으로만 연결" 상태, 공개 스위치, 미리 보기(`/viewer/pdf`의 `browse`) + AC9 문구. 상태는 아이콘과 글로 함께 표시합니다.
- `SessionPdfLine`을 이 구성으로 대체하고, `PrepSummary`에 종류·파일 이름·`N~M쪽`·`K쪽`·공개 여부를 냅니다(AC8).

## 006 공개 연동

- 공개되는 파일은 **원본이 아니라 다시 만든 회차 PDF**입니다. 006 spec(AC7, AC12, AC18, 범위 밖의 "복제 때 PDF 미복사")과 006 plan(PDF 저장·상한·입력)에 이 점을 적습니다.
- 공개 후보 `pdf`의 id는 연결 id입니다. 미리 보기에 파일 이름, 쪽 범위, **회차 PDF 크기**를 보입니다. 확인 상자(`pdf_notes_confirmed`)와 `resolve_pdf` 흐름은 유지합니다(AC18).
- 올리는 바이트는 **교수가 미리 본 회차 PDF 그대로**입니다. 공개할 때 원본을 읽지 않습니다. 경로는 지금처럼 `published/…/slides.pdf`(AC19).
- 범위·원본이 바뀌면 연결 id가 바뀌어 `compute_snapshot`이 `stale`이 됩니다.
- 회차 PDF가 없으면(`pending` 또는 파일 유실) 한 번 만들고(`unreadable`·범위 초과는 후보에서 막음), 실패하면 GitHub에 아무것도 올리지 않고 시도·실패 결과(`pdf_slice`)를 기록한 뒤 spec 문구를 보입니다(C3).
- 기존 상한(300개 파일, 합계 60MB)은 그대로입니다. 회차 PDF가 넘으면 "범위를 줄이거나 다시 내보내 주세요"를 안내합니다. 60MB 이하라도 GitHub API 업로드가 되는지는 위험 6.
- C2: `publish_build`의 입력은 여전히 바이트 하나입니다. 학생 데이터 조회가 늘지 않습니다.
- C17: 새 서버 의존성은 `pypdf` 하나입니다.

## 확장 지점 (자리만)

- 만들지 않습니다. 서명 캐시·쪽별 이미지 변환은 실측 뒤 스펙에서 다시 정합니다.

## 위험과 검증

| 위험·가정 | 확인 방법 | 결과 |
|---|---|---|
| 1. 잘라 낸 PDF에 범위 밖 내용이 따라옴(C3) | 표식을 넣은 3쪽 PDF에서 1~2쪽 추출(pypdf 7.4.2) | **확인됨**: `add_page`만 하면 링크 주석을 타고 3쪽 내용이, 공유 리소스로 안 쓰는 XObject가 들어감. 허용 목록 + 리소스 정리 뒤 둘 다 없음. 실제 PowerPoint·Google Slides·Keynote 내보내기 파일로 다시 확인 필요 |
| 2. 여러 쪽이 함께 쓰는 **글꼴 subset**에 다른 쪽 글자의 모양·ToUnicode가 남음 | 내보내기 파일의 글꼴 표 조사 | 남을 수 있음(문장 순서는 없음). 없애려면 글꼴을 다시 만들어야 해 하지 않음. 사용자 수용(2026-12-27) |
| 3. 글꼴이 포함되지 않은 한글 PDF는 CMap만으로 모양을 그릴 수 없음(기기 글꼴에 의존, AC12) | 외부망 차단 E2E에 포함·비포함 한글 PDF | 미확인. PowerPoint·Google Slides 내보내기는 보통 글꼴을 포함 |
| 4. legacy 빌드의 지원 브라우저 범위 | pdf.js 문서 + 실제 iOS Safari·Android 기기 | 미확인 |
| 5. Range를 쓰면 `immutable`이어도 브라우저가 206을 재사용하지 않을 수 있음. 미리 받은 200이 Range에 쓰이는지 | Chrome·Safari 네트워크 기록 | 미확인. 안 되면 작은 파일은 전체 받기로 바꿈 |
| 6. 큰 회차 PDF의 GitHub App 업로드 한도 | 테스트 저장소에 50MB 커밋 | 미확인 |
| 7. 200명 × Range 요청을 단일 프로세스가 감당 | 100MB·50MB 부하 측정, WebSocket 지연(1초, AC13) | 미확인. 조정: `rangeChunkSize` 상향, 미리 받기 기준 |
| 8. `constraints.txt`의 Starlette 1.11.1에서 Range | 새 라우트의 206·416 테스트 | 1.10.0에서만 확인 |
| 9. 악성·압축 폭탄 PDF | 별도 프로세스 시간·메모리 상한 테스트(Linux CI) | macOS는 메모리 상한이 적용되지 않을 수 있음 |
| 10. 태그를 버려 읽기 순서·대체 텍스트가 약해짐(AC23) | 화면 낭독기로 내보내기 PDF 확인 | 텍스트 계층은 유지. 구조 트리 보존은 누출 위험 때문에 하지 않음 |
| 11. npm lockfile | `npm@11.21.3`으로 갱신, `npm ci` | `@napi-rs/canvas`(선택 네이티브)가 함께 설치됨 |

## constitution 점검

| 원칙 | 충족 방법 |
|---|---|
| C1 | 해당 없음. 참여 점수를 건드리지 않음 |
| C2 | 공개 입력은 교수가 올린 PDF의 회차 쪽뿐. 학생 데이터 조회 추가 없음 |
| C3 | 허용 목록 잘라 내기, 원본 미제공, 확인 상자 유지, 실패 시 올리지 않음, 이전 데이터는 `as_slides=0`·비공개 |
| C4 | 해당 없음 |
| C5 | 새 표에 `classroom_id`, 외래 키로 같은 강좌만 연결, 파일 경로는 숫자 번호 |
| C6 | 올리기·교체·삭제·연결·공개 전환을 `events`에 추가(파일 이름 없음) |
| C7 | 새 표와 이벤트에 이메일 없음 |
| C8 | 판단은 `authz.decide` 한 곳. 라우트 전수 테스트에 새 라우트 포함 |
| C9, C10, C11 | 해당 없음. 신원·안내 문구·수집 항목 변화 없음 |
| C12 | PDF 처리는 별도 프로세스, 뷰어 실패는 상자 안에서 끝남 |
| C13 | 파일·연결·범위·공개·위치를 먼저 저장 |
| C14 | 텍스트 계층, 키보드, 44px, 포커스 링, 아이콘+글, 390px |
| C15 | 새 추상화 없음. 기존 브리지·저장소 구조 재사용 |
| C16 | 비율 경고 배지·스캔 경고는 스펙이 정하기 전에는 만들지 않음 |
| C17 | `pypdf`, `pdfjs-dist`의 다운로드·갱신 확인, 버전 고정, lockfile 커밋 |
| C18 | 아래 묶음마다 main이 동작. 006 PDF 전환은 한 PR에서 서버·화면을 함께 |

## 테스트 전략

- **먼저 쓰는 회귀 테스트**: (C3) 범위 밖 표식(쪽 내용, 링크 대상, 주석, 공유 XObject, 문서 정보, 첨부)이 회차 PDF와 006 공개 파일에 하나도 없다. (C5·C8) 다른 강좌·학생·조교의 모든 새 라우트 거절. (C2) 기존 공개 누출 테스트를 PDF 경로로 확장.
- **서버**: 올리기 검사(형식·암호·손상·크기·쪽수·시간), 범위 검증, Slidev와 배타, 교체·삭제와 수업 중 거절, `goto` 범위·`click=0`, 캐시 헤더 표와 206, 마이그레이션(006 데이터가 있는 DB), 정리·복제.
- **클라이언트(vitest)**: 브리지 메시지 순서와 `clicksTotal: 0`, contain 계산, `deckPrefetch` PDF 분기, 범위 입력 오류.
- **E2E**: 올리기 → 연결 → 미리 보기 → 수업(교수·학생·프로젝터 1초 동기화, 재접속) → 공개. 외부 요청 차단 상태, 390px, 키보드.
- **수동**: 실제 내보내기 PDF, 휴대폰, 200명 부하(위험 1·3~7).

## 구현 묶음 제안

| PR | 내용 | 주요 AC |
|---|---|---|
| 1 | `pypdf` 추가, `pdf_slice.py`(검사·잘라 내기·별도 프로세스)와 누출 테스트. 동작 변화 없음 | 3, 17 |
| 2 | `pdfjs-dist`, 정적 자산 복사, `/viewer/pdf`와 브리지. 아직 연결하지 않음 | 10~12, 23 |
| 3 | 마이그레이션, 강좌 PDF·회차 연결 API, 권한, 교수 화면, 006 공개 전환, 정리·복제. **006 데이터 이전과 한 번에**(크면 커밋으로 나눔) | 1~7, 9, 17~20, 22, 24~26 |
| 4 | 수업용 경로, 수업 상태·`goto`, 교수·학생·프로젝터·다시 보기 연동, 공개 전환, 미리 받기 | 6, 8, 13~16, 21 |
| 5 | E2E·접근성·부하 측정, `docs/design/screens.md`·사용 안내 갱신 | 전체 |

PR 3만 머지하면 PDF는 공개용으로만 쓸 수 있어야 하므로, `as_slides` 선택은 PR 4에서 화면과 API에 엽니다(PR 3의 API는 `as_slides=false`만 받습니다). 006·002·001 문서 갱신은 동작이 바뀌는 PR 3 뒤 PR 5에서 합니다.

## 결정 사항(사용자 결정 2026-12-27)

| 항목 | 결정 |
|---|---|
| 공개용 PDF(`as_slides=0`) | 허용. 스펙 AC1·AC6 |
| 상한 | 100MB / 500쪽. 스펙 AC3 |
| 복제 | 교수가 자료 제외·자료 포함을 직접 선택. 스펙 AC25 |
| 다시 만든 파일 | 링크·주석 소실, 글꼴 subset 잔여 수용. 006 문서에 명시. 스펙 AC17 |
| 경고 배지 | 만들지 않음. 안내 문구만. 스펙 AC2 |
| 기존 006 회차 PDF | 공개용 PDF로 자동 이전. 스펙 AC26 |

## 남은 확인

- **"자료"의 범위**: 이 계획은 자료 = 수업 슬라이드 자료(Slidev 묶음, 강좌 PDF, 연결·쪽 범위)로 읽었습니다. 퀴즈·금칙어·설정·회차 틀은 두 선택 모두 복사합니다. 002 AC42("묶음도 함께 있다")는 **자료 포함**을 골랐을 때로 좁혀지므로 002 스펙 갱신이 필요합니다.
- 스캔 PDF 경고 문구, 가로 모드·데스크톱의 상자 크기(spec 미결정)는 만들지 않습니다.
