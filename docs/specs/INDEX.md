# 스펙 목록

한 번에 하나씩 spec → plan → tasks → implement를 끝낸 뒤 다음으로 넘어갑니다.

| id | 제목 | 마일스톤 | spec | plan | tasks | 구현 |
|---|---|---|---|---|---|---|
| 000-prototype-validation | 프로토타입 검증 (스펙 아님, 결과 메모) | M1 전 | - | - | - | 완료 |
| 001-classroom-entry | 로그인, 강좌, 학생 입장 | M1 | approved | approved | approved | 진행 중 |
| 002-slide-sync | 슬라이드 동기화와 교수 메시지·자료 푸시 | M1 | approved | approved | approved | 진행 중 |
| 003-attendance | 출석 (코드, 수기 보정) | M1 | approved | approved | approved | 완료 |
| 004-chat-identity | 채팅 최소형 + 작성자 확인 최소형 | M1 | approved | approved | approved | 완료 |
| 005-quiz-min | 퀴즈 최소형 | M2 | approved | approved | approved | 완료 |
| 006-publish | 수업 후 공개 | M3 | approved | approved | approved | 진행 중 |
| 007-chat-moderation | 채팅 보강(승인제, 필터, 조교) | M2 | approved | approved | approved | 완료 |
| 008-daily-participation | 데일리퀴즈, 참여 점수 | M3 | approved | approved | approved | 완료 |
| 009-information-architecture | 화면 구조와 이동 (계정·강좌·회차) | M2 | approved | approved | approved | 완료 |
| 010-class-screen | 수업 화면 개선 (프로젝터 사이드바, 학생 데스크톱 화면, 출석 안내) | M2 | approved | approved | approved | 완료 |
| 011-pdf-slides | PDF 수업 슬라이드 (#324) | M3 | approved | approved | approved | 대기 |
| 012-slidev-repo-sync | Slidev 저장소 연동과 회차 자동 구성 (#323) | M3 | approved | approved | approved | 대기 |

상태 값: 없음 / draft / approved / stale

데일리퀴즈와 참여 점수는 006에서 분리해 008로 묶었다(2026-12-09).

## 진행 중 스펙 남은 작업

- `001-classroom-entry` (47/48): `T036` 부하 측정과 수동 확인 기록
- `002-slide-sync` (53/54): `T052` 실기기에서 초대 링크 복사 확인(사람)
- `006-publish` (27/28): `T027` 전체 흐름 E2E와 실제 GitHub 확인(자동 E2E 완료, 수동 확인 최종 체크 남음)
