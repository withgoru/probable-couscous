# 배포 및 운영 가이드 (Fly.io)

> **수업 시간 배포 금지 (C18)**: 배포는 반드시 수업이 없는 시간에만 수동으로 실행합니다. `main` 머지와 배포는 분리되어 있습니다.

## 1. 구성 요약

| 항목 | 설정 |
| --- | --- |
| 플랫폼 / 리전 | **Fly.io** · `nrt`(도쿄/서울 인근) **단일 머신** |
| 영구 저장소 | **Fly Volume** `data` → `/data` 마운트 (`DATABASE_PATH=/data/classroom.db`, `DATA_DIR=/data`) |
| 실행 프로세스 | `uvicorn --workers 1` (SQLite WAL + 인메모리 WebSocket `RoomBus` 단일 프로세스 전제) |
| 네트워크 / HTTPS | Fly.io 자동 HTTPS + 커스텀 도메인(`fly certs add`) |
| 배포 트리거 | `vYYYY.MM.DD-N` 태그 push → GitHub Actions **`Deploy`** `workflow_dispatch` 수동 실행 |

---

## 2. 최초 1회 설정

### 2.1 Fly.io 앱 · 볼륨 · 도메인

```bash
fly apps create <앱-이름> --org <조직>
fly volumes create data --size 10 --region nrt --app <앱-이름>
fly certs add <도메인> --app <앱-이름>
```

- `fly certs show <도메인>` 안내에 따라 DNS에 `A`/`AAAA`(또는 `CNAME`) 레코드를 등록합니다.
- 단일 머신(`--workers 1`) 구성을 유지하세요. 스케일 아웃하면 SQLite 잠금과 WebSocket 방 상태가 어긋납니다.

### 2.2 시크릿 설정 (`.env.example` 전수 체크)

```bash
fly secrets set --app <앱-이름> \
  PROFESSOR_GITHUB_IDS="123456,789012" \
  GITHUB_CLIENT_ID="..." \
  GITHUB_CLIENT_SECRET="..." \
  SERVER_SECRET="<길고 무작위인 문자열>" \
  BASE_URL="https://<도메인>" \
  RESEND_API_KEY="re_..." \
  MAIL_FROM="강의 도구 <no-reply@인증한도메인>" \
  GITHUB_APP_ID="..." \
  GITHUB_APP_SLUG="..." \
  GITHUB_APP_CLIENT_ID="..." \
  GITHUB_APP_CLIENT_SECRET="..." \
  GITHUB_APP_PRIVATE_KEY="$(cat private-key.pem)"
```

| 환경 변수 | 필수 여부 | 설명 |
| --- | --- | --- |
| `PROFESSOR_GITHUB_IDS` | 필수 | 로그인 허용 GitHub 숫자 ID (쉼표 구분) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | 필수 | 교수 로그인용 GitHub OAuth 앱 |
| `SERVER_SECRET` | 필수 | 세션·인증 코드 서명 비밀값 |
| `BASE_URL` | 필수 | 브라우저 접속 주소(`https://<도메인>`, 끝 슬래시 없음) |
| `RESEND_API_KEY` / `MAIL_FROM` | 운영 필수 | 인증 코드 메일 발송(Resend 인증 도메인 필요). 선택: `MAIL_RATE_PER_SEC`(기본 `8`) |
| `GITHUB_APP_ID` / `GITHUB_APP_SLUG` / `GITHUB_APP_CLIENT_ID` / `GITHUB_APP_CLIENT_SECRET` / `GITHUB_APP_PRIVATE_KEY` | 006/012 사용 시 필수 | 수업 후 공개(006)·Slidev 소스 저장소 연동(012). PEM 줄바꿈은 그대로 또는 `\n`으로 전달 |
| `DATABASE_PATH` / `DATA_DIR` / `CLIENT_DIST` | `fly.toml` 기본값 | `/data/classroom.db`, `/data`, 정적 빌드 경로 |
| `DECK_MAX_BYTES` / `DECK_MAX_UNZIPPED_BYTES` / `DECK_MAX_FILES` | 선택 | 기본 100MB / 300MB / 5,000개 |
| `PDF_MAX_BYTES` / `PDF_MAX_PAGES` | 선택 | 기본 100MB / 500쪽 |

> GitHub 저장소 **Settings → Environments → `production`** 환경을 만들고 **Deployment branches**를 `main` 전용으로 제한한 뒤 **`FLY_API_TOKEN`** 시크릿을 등록해야 `Deploy` 워크플로우가 실행됩니다(`deploy.yml`의 `environment: production`과 일치). 시크릿 값은 저장소에 커밋하지 마세요(C17).

---

## 3. 외부 서비스 설정

1. **GitHub OAuth App (교수 로그인)**
   - Homepage URL: `https://<도메인>`
   - Authorization callback URL: **`https://<도메인>/api/auth/github/callback`**
2. **GitHub App (006 수업 후 공개 · 012 Slidev 소스 저장소 연동)**
   - 단일 Callback URL: **`https://<도메인>/api/publish/github/setup`**
   - "Request user authorization (OAuth) during installation" 켜기 (Setup URL은 비워 둠)
   - 저장소 권한:
     - `Metadata`: Read-only
     - `Contents`: Read and write (006 공개 저장소용; 012 소스 저장소 토큰 발급 시 코드에서 `contents:read`로 다운스코핑)
     - `Pages`: Read-only (006 GitHub Pages 상태 확인용)
     - **`Actions`: Read-only** (012 산출물 조회용 — 기존 설치가 있으면 권한 변경 승인 필요)
3. **Resend (이메일 인증 코드)**
   - 발송 도메인의 DNS(SPF/DKIM) 인증 완료 후 `MAIL_FROM`을 해당 도메인 주소로 설정합니다.

---

## 4. 배포 절차

> **수업 시간에는 절대 배포하지 않습니다 (C18).**

1. **배포 전 백업(권장)**: 아래 [6. 백업·복구 절차](#6-백업복구-절차)로 현재 DB와 `/data`를 먼저 백업합니다.
2. **릴리스 태그 생성 및 push**:
   ```bash
   git checkout main && git pull --ff-only
   git tag -a v2027.01.02-1 -m "deploy: v2027.01.02-1"
   git push origin v2027.01.02-1
   ```
3. **GitHub Actions 수동 배포 실행**:
   - GitHub → **Actions** → **`Deploy`** → **Run workflow** (`workflow_dispatch`) → **`ref`** 입력칸에 방금 push한 `vYYYY.MM.DD-N` 태그(또는 `main`의 커밋 SHA)를 입력하고 실행.
4. **배포 후 확인**:
   - `GET https://<도메인>/api/health` → `200 OK`
   - 교수 GitHub 로그인 및 강좌 목록 진입 확인
   - 테스트 회차에서 WebSocket 연결·슬라이드 전환 확인

---

## 5. 롤백 절차

1. GitHub → **Actions** → **`Deploy`** → **Run workflow** (`workflow_dispatch`)
2. **`ref`** 입력칸에 직전 정상 **`vYYYY.MM.DD-N` 태그**(또는 `main`의 커밋 SHA)를 입력해 재실행합니다.
3. `/api/health`, 로그인, WebSocket 연결을 다시 확인합니다.

> **DB 마이그레이션 주의**: 롤백 시 이전 앱 버전이 새 스키마(마이그레이션)와 호환되지 않을 수 있습니다. 스키마 변경은 가급적 추가·호환 방식(비파괴)으로 작성하고, 파괴적 변경이 있었다면 배포 전 백업본으로 복구하세요.

---

## 6. 백업·복구 절차

- **백업**: Fly 머신 안의 `/app/scripts/backup-data.sh`를 실행합니다(인자는 출력 파일 경로 1개, 생략 가능). **SQLite 온라인 백업**(`classroom.db`)과 **`decks/`·`pdfs/`**(`slices/`는 `pdfs/` 안에 포함)를 하나의 `.tar.gz` 묶음으로 만듭니다.
  ```bash
  fly ssh console -a <앱-이름> -C "/app/scripts/backup-data.sh /tmp/backup.tar.gz"
  fly ssh sftp get /tmp/backup.tar.gz ./backups/backup.tar.gz -a <앱-이름>
  fly ssh console -a <앱-이름> -C "rm /tmp/backup.tar.gz"
  ```
- 실행 중인 SQLite 파일(`classroom.db`)을 단순 복사(`cp`)하지 마세요. 반드시 위 스크립트의 온라인 백업을 써야 WAL 일관성이 유지됩니다.
- 로컬 `backups/` 폴더에는 학생 개인정보가 포함될 수 있으므로 저장소에 커밋하지 마세요(`.gitignore` 등록됨, C11).
- **복구**:
  1. 쓰기 중단을 위해 앱을 잠시 중지하거나 유지보수 시간에 진행합니다.
  2. `fly ssh sftp`로 백업 파일(`backup.tar.gz`)을 머신에 올린 뒤, `/data`의 기존 DB(`classroom.db`, `classroom.db-wal`, `classroom.db-shm`)와 `decks/`, `pdfs/`를 치우고 압축을 풉니다.
     ```bash
     tar -xzf /tmp/backup.tar.gz -C /data
     ```
  3. 앱을 다시 시작하고 `/api/health` 및 강좌/회차 파일 열람을 확인합니다.

---

## 7. 운영 체크리스트

### 수업 전 10분 점검
- [ ] `https://<도메인>/api/health` 정상 응답(`200 OK`)
- [ ] 교수 로그인 및 오늘 진행할 회차의 슬라이드(Slidev 또는 PDF) 열람 확인
- [ ] 프로젝터 화면 열기 및 출석코드 표시 확인
- [ ] 학생 초대 링크·조교 입장 링크 동작 확인(필요 시 이메일 인증 메일 1건 테스트)
- [ ] 장애 대비: 이메일 지연 시 **대기 중인 인증**, 슬라이드 오류 시 노트북 원본 발표 경로 숙지

### 실기기 · 수동 확인 연계 항목
- [ ] **001 T036**: 부하 측정과 수동 확인 (이메일 인증 코드 대량 요청 포함)
- [ ] **002 T052**: 실기기 초대 링크 복사 확인
- [ ] **006 T027**: 실제 GitHub 저장소 공개 확인 최종 체크(Pages·`.nojekyll`·`published/` 외 미수정)
- [ ] **011 T023**: PDF 실측 점검표 (`docs/specs/011-pdf-slides/notes/T023.md`)
- [ ] **이슈 #9**: 실기기 200브라우저 슬라이드 동기화 재측정 (`docs/specs/002-slide-sync/notes.md`)
