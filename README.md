# 스펙 주도 개발 키트 (가벼운 버전)

Claude Code에서 쓰는 스펙 주도 개발 틀입니다. 외부 도구 없이 마크다운 템플릿과 프로젝트 스킬 5개로 운영합니다.

## 설치

1. 이 폴더의 `.claude/`, `docs/`, `CLAUDE.md`를 프로젝트 저장소 루트에 복사합니다.
2. **Claude Code를 다시 시작합니다.** 저장소에 `.claude/skills/` 폴더가 처음 생겼다면 재시작해야 스킬이 인식됩니다.
3. 대화에서 `/sdd-spec`을 입력해 스킬 목록에 나오는지 확인합니다.

스킬 이름에 `sdd-` 접두어를 붙인 것은 Claude Code의 기본 제공 스킬과 이름이 겹치면 프로젝트 스킬이 조용히 덮어쓰기 때문입니다.

## 구성

```
CLAUDE.md                       프로젝트 개요, 확정 스택, 항상 지킬 규칙 (Claude가 매번 읽음)
docs/constitution.md            원칙 C1~C17 + 필수 회귀 테스트 (사용자만 수정)
docs/templates/                 spec.md, plan.md, tasks.md 템플릿
docs/specs/INDEX.md             스펙 목록과 단계별 상태
docs/design/                    화면 설명(screens.md), 토큰(tokens.md), theme.css, 목업 원본
docs/workflow.md                GitHub Flow + SDD 작업 방식 (브랜치, 커밋, PR, GitHub 설정 체크리스트)
.github/                        PR 템플릿, 이슈 템플릿, CI(ci.yml), dependabot.yml
scripts/sdd-check.py            스펙 규칙 자동 점검 (CI의 sdd-check)
docs/specs/000-prototype-validation/README.md   plan의 가정을 확인하는 실험 목록
.claude/skills/                 /sdd-spec /sdd-plan /sdd-tasks /sdd-analyze /sdd-implement
```

## 작업 방식

GitHub Flow를 씁니다. 스펙·계획·작업 문서와 구현 작업마다 브랜치 하나, Draft PR 하나입니다. 승인(`status: approved`)은 Draft PR 안에서 사용자가 직접 하며, `sdd-check`가 이를 CI에서 점검합니다. **먼저 `docs/workflow.md`의 "GitHub에서 직접 설정할 것"을 한 번 해 주세요.**

## 진행 순서

스펙 하나마다 아래를 끝낸 뒤 다음 스펙으로 갑니다.

| 단계 | 호출 | 산출물 | 사용자가 할 일 |
|---|---|---|---|
| 1 | `/sdd-spec 001-classroom-entry` | spec.md (질문에 먼저 답함) | 읽고 `status: approved` |
| 2 | `/sdd-plan 001-classroom-entry` | plan.md | 읽고 `status: approved` |
| 3 | `/sdd-tasks 001-classroom-entry` | tasks.md | 읽고 `status: approved` |
| 4 | `/sdd-analyze 001-classroom-entry` | 점검 보고 (파일 수정 없음) | 문제 있으면 고치게 함 |
| 5 | `/sdd-implement 001-classroom-entry T003 [T004]` | 작업 하나 또는 연결된 작업 묶음 구현 | 결과 확인 후 "계속" |

- 새 기능과 요구사항·설계 변경은 전체 SDD 승인을 거칩니다. 승인 범위 안의 버그 수정, 테스트 보강, 내부 구현 변경은 새 스펙 문서를 만들지 않습니다. 변경 분류는 `docs/workflow.md`를 따릅니다.
- 작업 목록은 작고 검토하기 쉬운 단위로 유지합니다. 하나의 기능 흐름을 이루는 작업은 각 작업의 테스트·AC를 확인할 수 있을 때 구현 PR에서 묶을 수 있습니다.

- 모든 스킬은 `disable-model-invocation: true`라서 사용자가 직접 입력할 때만 실행됩니다.
- **`approved`로 바꾸는 것은 사용자의 유일한 관문입니다.** 스킬은 스스로 바꾸지 않습니다.
- spec을 고치면 plan, tasks가 `stale`이 되어 다시 검토해야 합니다.
- 구현 중 스펙에 없는 필요가 생기면 `change-requests.md`에 제안이 쌓이고, 다음 `/sdd-spec` 때 반영합니다.

## 권장 순서

1. `docs/specs/000-prototype-validation/README.md`의 실험부터 합니다(Slidev 동기화, 200명 동시 제출, 재접속 복구 등). 결과 표를 채우고 plan에서 참조합니다.
2. M1 스펙 4개를 001 → 004 순서로 진행합니다.
3. 001을 끝낸 직후, 템플릿과 스킬에서 불편했던 점을 고칩니다. (스킬은 코드처럼 버전 관리하고 검토합니다.)

## 한계

- 승인 관문은 CI(`sdd-check`)가 일부 강제하지만, GitHub 브랜치 규칙을 설정하지 않으면 CI를 우회해 머지할 수 있습니다. 규칙 설정은 직접 해야 합니다.
- `sdd-check`는 status와 순서, 승인 커밋의 Claude 공동 작성자 표시만 봅니다. 스펙의 내용이 좋은지는 판단하지 못합니다.
- 스킬의 정확한 인식 방식은 Claude Code 버전에 따라 다를 수 있습니다. 동작하지 않으면 현재 버전의 스킬 문서를 확인하세요.

## 사용자 매뉴얼

- [교수용 사용자 매뉴얼](docs/guide/professor.md) — 로그인, 강좌·명단·초대 링크·조교 관리, 수업 진행, 출석, 채팅(자유·승인제·읽기 전용)·금칙어·작성자 확인, 퀴즈, 수업 후 공개, 장애 대응
- [조교용 사용자 매뉴얼](docs/guide/assistant.md) — 조교 초대 링크 입장, 대기 화면과 자동 전환, 수업 중 채팅·출석·자료·퀴즈 운영, 지난 회차 출석 현황, 권한 경계
- [학생용 사용자 매뉴얼](docs/guide/student.md) — 초대 링크 입장, 채팅 이용 안내, 수업 화면, 출석, 채팅(승인제·금칙어 포함), 퀴즈

## 수업 후 공개

수업이 끝난 뒤 회차 자료를 연결한 GitHub 저장소의 `published/` 아래에 올리는 기능입니다.

### GitHub 앱 설치와 서버 `.env` 설정

1. GitHub에서 GitHub 앱을 만들고 아래 권한과 인증 설정을 맞춥니다.
   - 저장소 권한: **Contents** 읽기/쓰기(`Read and write`), **Metadata** 읽기(`Read-only`), **Pages** 읽기(`Read-only`, Pages 상태·주소 확인용). 이벤트 구독은 필요하지 않습니다. (이미 만든 앱에 권한을 더했다면 설치한 쪽에서 새 권한을 승인해야 합니다.)
   - **설치할 때 사용자 인증(OAuth) 요청**을 켭니다. Setup URL은 비워 두고, Callback URL을 `{BASE_URL}/api/publish/github/setup`으로 지정합니다.
2. 저장소 루트 `.env`에 아래 5개 값을 모두 채운 뒤 서버를 다시 시작합니다(`.env.example` 참고).

   | 변수명 | 값 |
   | --- | --- |
   | `GITHUB_APP_ID` | 앱 설정 화면의 App ID(숫자) |
   | `GITHUB_APP_SLUG` | 앱 주소(`github.com/apps/<이름>`)의 `<이름>` |
   | `GITHUB_APP_CLIENT_ID` | 앱의 Client ID(로그인용 OAuth 앱과 다른 값) |
   | `GITHUB_APP_CLIENT_SECRET` | 앱의 Client secret(로그인용 OAuth 앱과 다른 값) |
   | `GITHUB_APP_PRIVATE_KEY` | 앱의 비밀키(PEM 파일 내용) |

   - 다섯 값 중 하나라도 비어 있으면 공개 기능만 꺼지고, 공개 카드에 `"공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요."`가 표시됩니다. 수업 기능에는 영향이 없습니다.
   - **`GITHUB_APP_PRIVATE_KEY`는 PEM 내용의 줄바꿈을 `\n`으로 바꾼 한 줄 형식이어야 합니다.** 줄바꿈이 빠진 한 줄 등 잘못된 형식으로 넣으면 개인 키를 읽지 못해 연결·공개가 막힙니다. 현재 버전에서는 `"서버의 GitHub 앱 개인 키를 읽을 수 없습니다. 서버 .env의 GITHUB_APP_PRIVATE_KEY가 PEM 형식인지 (한 줄로 쓸 때는 줄바꿈을 \n으로) 확인하고 서버를 다시 시작해 주세요."` 오류가 표시됩니다(이전 버전에서는 `"저장소에 접근할 수 없습니다..."` 오류로 표시됐습니다).
   - 비밀키는 저장소에 커밋하지 마세요. 유출이 의심되면 GitHub 앱 설정에서 기존 키를 삭제하고 새로 발급합니다.

### GitHub Pages 켜기와 배포 확인

1. 공개할 저장소에서 **Settings → Pages → Build and deployment**로 이동합니다.
2. Source는 **Deploy from a branch**, Branch는 **기본 브랜치**, Folder는 **`/ (root)`**로 선택하고 저장합니다(`published/`는 고를 수 없습니다).
3. **Actions** 탭의 `pages build and deployment`가 끝난 뒤 `https://<계정>.github.io/<저장소>/published/...` 주소에서 공개된 자료(슬라이드 묶음 포함)를 확인합니다.

### `.nojekyll` 안내

이 도구는 `published/` 밖을 건드리지 않으므로 저장소 루트에 `.nojekyll` 파일을 자동으로 만들지 않습니다. GitHub Pages(Jekyll)는 기본으로 `_`로 시작하는 파일·폴더를 서비스하지 않으므로, 슬라이드 묶음에 `_`로 시작하는 파일이 있어 Pages에서 열리지 않는다면 저장소 루트에 빈 `.nojekyll` 파일을 직접 추가하세요.

### 이력 잔존 안내

공개 취소(내리기)는 저장소의 현재 파일만 지우며, 이전 커밋 이력에는 이미 올린 자료가 그대로 남습니다. 민감한 자료를 잘못 올렸다면 GitHub 저장소 이력에서 직접 제거해야 합니다.
