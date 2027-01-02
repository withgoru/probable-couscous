# 작업 방식: GitHub Flow + 위험도에 맞춘 스펙 주도 개발

GitHub Flow를 씁니다. **main은 언제나 수업에 쓸 수 있는 상태**이고, 모든 변경은 짧게 사는 브랜치와 PR을 거칩니다. SDD의 승인 관문은 요구사항과 설계가 실질적으로 바뀔 때 적용하고, 승인된 범위 안의 구현은 간결한 변경 기록과 검증으로 진행합니다.

## 한눈에 보기

```
main ──●──────────────●──────────────●──▶
        \            /  \           /
         spec/001 ──●    feat/001-T001 ──●   (PR → 검토 → squash merge → 브랜치 삭제)
```

1. main에서 브랜치를 만든다.
2. 커밋하고 push한 뒤 **Draft PR**을 연다.
3. CI와 자기 검토(PR 체크리스트)를 거친다.
4. Draft를 풀고(Ready) **Squash and merge**로 합친다.
5. 브랜치는 지운다.

## 변경 수준과 SDD 절차

변경 전에 아래 수준을 정하고 PR 본문에 관련 스펙·AC 또는 버그 재현 조건을 적습니다. 여러 종류가 섞이면 가장 높은 수준을 적용합니다.

| 수준 | 해당 변경 | 문서·승인 |
|---|---|---|
| **구현** | 승인된 plan 안의 작업, 테스트 보강, 내부 리팩터링, 구현을 기존 spec 동작에 맞추는 버그 수정 | spec/plan/tasks 상태를 바꾸지 않는다. 구현 판단은 해당 작업의 `notes/TNNN.md`에 적거나 PR 본문에 남긴다. |
| **설계** | AC는 그대로지만 승인된 기술 선택, 데이터 모델, 인터페이스, 위험 대응을 바꿈 | plan을 draft로 바꾸고 tasks를 stale로 표시한다. 같은 문서 PR에서 갱신해 함께 검토받을 수 있다. 사용자가 승인 상태를 직접 바꾼 뒤 Ready로 전환한다. |
| **요구사항** | 기능 범위, 사용자 동작, AC 또는 개인정보·권한 약속을 바꿈 | spec을 draft로 바꾸고 plan/tasks를 stale로 표시한다. 변경된 spec부터 순서대로 다시 검토·승인한다. |

문구 정리, 근거 링크 추가, 이미 결정된 동작을 노트에 기록하는 일은 의미를 바꾸지 않는 한 승인 상태를 내리지 않는다. 구현 중 plan을 벗어나는 판단이 필요하면 임의로 적용하지 말고 설계 수준으로 올린다. constitution(C1–C18)의 원칙과 필수 회귀 테스트는 어떤 수준에서도 완화하지 않는다.

## SDD 단계와 PR의 대응

| 단계 | 브랜치 | PR 제목 | 머지 조건 |
|---|---|---|---|
| spec | `spec/<번호>-<이름>` | `docs(001): spec 작성` | 사용자가 읽고 spec.md의 status를 **직접** approved로 바꿈, CI 통과 |
| plan | `plan/<번호>-<이름>` | `docs(001): plan 작성` | 동일 |
| tasks | `tasks/<번호>-<이름>` | `docs(001): tasks 작성` | 동일 |
| 구현 | `feat/<번호>-T<nnn>-<요약>` 또는 `feat/<번호>-T<nnn>-T<mmm>-<요약>` | `feat(001): T003 이메일 인증 코드 발송` | 테스트와 CI 통과, 포함한 모든 작업 체크, AC 대조, 사용자 확인 |
| 버그 | `fix/<요약>` | `fix: ...` | 재현 테스트 추가 후 통과 |
| 기타 | `chore/…`, `docs/…`, `ci/…` | `chore: ...` | CI 통과 |

- **main에는 draft 상태의 문서가 들어갈 수 없습니다.** draft는 Draft PR 안에서만 존재합니다. 승인은 "Draft PR에서 검토 → 사용자가 status를 approved로 바꾸는 커밋 → Ready로 전환 → 머지"입니다.
- 구현 브랜치는 spec, plan, tasks가 모두 approved일 때만 CI를 통과합니다. 승인 전 구현은 CI가 막습니다.
- 설계 변경 PR은 Draft 상태에서 문서를 갱신하고 사용자가 같은 PR에서 승인할 수 있습니다. 요구사항 변경도 spec → plan → tasks 순으로 승인하며, 승인된 문서만 main에 들어갑니다. 한 Draft PR 안에서 앞 문서 승인 뒤 다음 문서를 갱신하는 순차 진행을 허용해 문서 단계마다 별도 PR을 만들 필요는 없습니다.
- 의미 없는 편집은 승인 상태를 바꾸지 않는다. 의미 있는 spec 변경은 plan/tasks를, 의미 있는 plan 변경은 tasks를 stale로 만든다. 구현 PR이 이와 겹치면 CI가 승인 상태를 확인해 차단한다.

## 브랜치

- 이름 형식은 위 표를 따릅니다. 번호는 스펙 번호 3자리(`001`), 요약은 영문 소문자와 하이픈.
- main에서 따서 **며칠 안에** 합칩니다. 오래 열어 두지 않습니다.
- 합친 브랜치는 자동으로 지웁니다(저장소 설정).
- 프로토타입 코드는 `proto/<이름>` 브랜치에 두고 main에 합치지 않습니다. 끝나면 태그(`proto-<이름>-v1`)를 붙이고 브랜치를 지웁니다. 결과는 `docs/specs/000-prototype-validation/README.md`에만 남깁니다.

## 커밋과 PR 제목

Conventional Commits 형식입니다. 범위에는 스펙 번호를 씁니다.

```
feat(001): T003 이메일 인증 코드 발송
fix(003): 코드 유예 시간 경계에서 출석이 거부되는 문제
docs(001): spec 작성
test(004): 작성자 확인 사유 필수 회귀 테스트
chore: 의존성 갱신
```

- 유형: `feat`, `fix`, `docs`, `test`, `refactor`, `chore`, `ci`.
- 기본은 한 PR에 하나의 작업입니다. 다음 조건을 모두 만족하면 밀접하게 연결된 작업을 묶을 수 있습니다: 하나의 사용자 흐름이나 수직 기능 조각을 이룸, 선행 작업이 끝남, 모두 승인된 plan 범위 안임, 각 작업의 테스트·완료 기준·AC 대응을 PR에서 따로 확인할 수 있음. 별개로 검토·되돌릴 수 있는 작업은 묶지 않습니다.
- 구현 PR 제목과 본문은 포함한 작업 ID를 모두 드러냅니다. 한 작업이면 기존 형식(`feat/003-T023-...`), 여러 작업이면 ID를 이어 씁니다(`feat/003-T023-T024-admin-attendance`). 각 작업을 완료했을 때 tasks.md에서 따로 체크합니다.
- 머지는 **Squash and merge**만 씁니다. PR 제목이 main의 커밋 메시지가 되므로 제목 형식을 지킵니다.

## 이슈와 마일스톤

- 마일스톤 `M1`, `M2`, `M3`을 만들어 스펙 단위 이슈를 묶고 싶을 때만 씁니다. 작업 목록의 원본은 `tasks.md`입니다(이슈로 복제하지 않습니다).
- **스펙 변경 제안**과 **버그**는 이슈 템플릿으로 올립니다. 라벨은 `Type: Spec Change`, `Type: Bug`.
- 구현 중 스펙에 없는 필요가 생기면 구현하지 않고 `Type: Spec Change` 이슈로 올립니다(GitHub CLI가 없으면 `docs/specs/<id>/change-requests.md`).

## CI가 점검하는 것

| 작업 | 내용 |
|---|---|
| `sdd-check` | `scripts/sdd-check.py`. status 값, draft 금지(Draft PR 제외), 앞 단계 승인 순서, 구현 브랜치의 승인 상태와 작업 체크, **Claude가 approved로 바꾼 커밋 탐지** |
| `server` | 서버 린트와 테스트(필수 회귀 테스트 제외) |
| `client` | 클라이언트 린트, 타입 검사, 테스트, 빌드 |
| `constitution-tests` | constitution의 필수 회귀 테스트만 따로 실행(`pytest -m constitution`, `npm run test:constitution`) |

`server/`, `client/` 폴더가 아직 없으면 해당 작업은 건너뛰고 통과합니다. 필수 회귀 테스트는 해당 기능이 만들어지는 스펙에서 먼저 작성하고, 반드시 `constitution` 표시(마커)를 붙입니다.

## Node 26 / npm 11과 lockfile

CI는 Node 26 LTS(`>=26.15.1`, 번들 npm 11)로 `npm ci`를 실행합니다. `client/package-lock.json`은 같은 major의 npm으로 씁니다. 다른 major로 다시 쓰면 optional 항목이 달라져 CI가 실패할 수 있습니다.

- 저장소 루트에서 `fnm use`(또는 `nvm use`)를 실행하면 `.nvmrc`의 Node 26을 씁니다. 설치돼 있지 않으면 `fnm install 26`(또는 `nvm install 26`)으로 26.15.1 이상을 받습니다.
- 의존성을 바꿀 때는 기존 lockfile을 지우지 말고, `client/`에서 `npx -y npm@11.21.3 install --package-lock-only`로 갱신합니다.
- 커밋 전에 `npx -y npm@11.21.3 ci`가 통과하는지 확인하고 lockfile diff를 검토합니다. 바꾸지 않은 패키지의 항목이 사라졌다면 되돌리고 위 명령으로 다시 만듭니다.
- `package.json`의 `engines`와 `packageManager`는 안내용입니다. 버전이 달라도 설치는 막지 않고 경고만 냅니다(`engine-strict`를 켜지 않습니다). Node 26에는 Corepack이 들어 있지 않습니다.
- `slides-template/`은 별도 lockfile을 쓰며 이 절의 대상이 아닙니다(`slides-template/README.md`).

## Claude Code가 해도 되는 것 / 안 되는 것

| 해도 됨 | 하면 안 됨 |
|---|---|
| 브랜치 생성, 커밋, push | main에 직접 push |
| Draft PR 열기, 본문 작성 | PR 머지 |
| 문서와 코드 작성, 테스트 실행 | `status: approved`로 변경 |
| `Type: Spec Change` 이슈 제안 | force push, 브랜치 보호 규칙 변경 |
| tasks.md 체크 | 시크릿·토큰을 커밋에 포함 |

Claude가 만든 커밋에는 공동 작성자 표시가 붙을 수 있고, `approved` 변경 커밋에 그 표시가 있으면 CI가 실패합니다. 승인 변경은 사용자가 직접 커밋하세요.

`sdd-check`는 구현 브랜치 이름에 적힌 작업 ID 각각이 tasks.md에서 체크됐는지 확인합니다. 따라서 묶음 PR도 작업 완료를 빠뜨리면 CI를 통과하지 못합니다.

## GitHub에서 직접 설정할 것 (한 번만)

CI와 규칙 파일은 저장소에 들어 있지만, **아래 설정은 GitHub 웹 화면에서 직접 해야 합니다.** 화면 이름은 GitHub가 바꾸기도 하니 설정 화면에서 확인하세요.

1. **저장소 일반 설정**: 머지 방식은 Squash만 허용, 머지 후 브랜치 자동 삭제 켜기.
2. **브랜치 규칙(Rulesets)** → 기본 브랜치(main) 대상:
   - Require a pull request before merging (필요한 승인 수는 **0**: 혼자 쓸 때 본인 PR은 본인이 승인할 수 없다. 대신 PR 체크리스트로 자기 검토), 대화 해결 필수
   - Require status checks to pass: `sdd-check`, `server`, `client`, `constitution-tests`
   - Block force pushes, Restrict deletions
   - Require linear history (Squash만 쓰므로 가능)
   - 우회 허용 목록은 **비워서** 본인도 규칙을 따르게 한다
3. **보안**: Dependabot alerts와 security updates 켜기. 갱신 PR은 CI와 변경 내용을 확인한 뒤 합칩니다.
4. **라벨과 마일스톤**: 라벨은 [Sane GitHub Labels](https://medium.com/@dave_lunny/sane-github-labels-c5d2e6004b63) 체계(`Status:`, `Type:`, `Priority:` 접두어, 20개), 마일스톤 `M1`, `M2`, `M3`.
5. **GitHub CLI**: Claude Code가 PR을 열려면 `gh auth login`이 필요합니다. 없으면 Claude Code가 PR 제목과 본문만 출력합니다.

## 배포

GitHub Flow는 "main은 배포 가능"을 전제로 합니다. 이 프로젝트는 수업 중에 서비스가 바뀌면 안 되므로 머지와 배포를 분리합니다.

- 배포 대상은 **Fly.io**(`nrt` 리전 단일 머신 + 영구 Volume `/data`, 커스텀 도메인 자동 HTTPS)입니다.
- `vYYYY.MM.DD-N` 태그를 push한 뒤 GitHub Actions **`Deploy`**(`workflow_dispatch`)를 **수동 실행**해 배포합니다.
- **수업 시간에는 배포하지 않습니다**(constitution C18). 되돌리기는 이전 `vYYYY.MM.DD-N` 태그로 다시 배포합니다.
- 최초 설정, 시크릿, 백업·복구, 수업 전 점검 절차는 [docs/deploy.md](deploy.md)에 정리되어 있습니다.
