// 수업 후 공개 화면의 문구(006). 스펙·screens.md에 있는 문구와, 아직 정해지지 않아 임시로 쓴 문구를 나눠 둔다.
// 임시 문구는 notes/T021.md에 모아 사용자에게 확인을 요청했다. 확정되면 여기만 고친다.

/** 스펙(AC1~AC8)과 docs/design/screens.md에 있는 문구. */
export const SPEC = {
	title: '수업 후 공개',
	intro: '공개할 GitHub 저장소를 연결하세요. 연결하면 저장소의 published 폴더에만 올라갑니다.',
	connect: '저장소 연결',
	change: '저장소 바꾸기',
	disconnect: '연결 끊기',
	connected: '연결됨',
	unreachable: '접근 불가',
	visibility: {
		public: '누구나 볼 수 있는 저장소입니다.',
		private: '비공개 저장소입니다.',
		unknown: '저장소 공개 여부를 확인하지 못했습니다.'
	},
	confirmBreak:
		"연결을 끊거나 바꾸면 이 강좌의 모든 회차가 '공개 안 함'으로 표시됩니다. 이전 저장소에 올린 자료는 지워지지 않습니다.",
	archived: '보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.',
	needConnect: '공개하려면 먼저 저장소를 연결하세요.',
	sessions: '회차',
	expired: "GitHub 확인 시간이 지났습니다. '저장소 연결'을 다시 눌러 주세요." // 사용자 확정(T012)
} as const;

/** 공개 준비 화면(AC12, AC14, AC15)과 screens.md "스펙 밖 문구" 1~4번(사용자 확정 2026-12-12). */
export const PREPARE = {
	titleFirst: '공개 준비',
	back: '관리 페이지로',
	cancel: '취소',
	preview: '미리보기',
	previewClose: '미리보기 접기',
	summary: '올라갈 내용',
	publish: '공개하기',
	pickOne: '공개할 항목을 하나 이상 고르세요.',
	pdfNotes: 'PDF에 발표자 노트가 없는지 확인해 주세요.',
	pdfConfirm: '이 PDF에 발표자 노트가 없음을 확인했습니다',
	limit: '한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요.',
	ack: '공개하면 저장소 기록에 남아 지우거나 되돌리기 어렵습니다. 학생이 만든 채팅과 응답은 포함되지 않습니다.',
	warning: '학생 개인 정보로 보이는 내용이 있습니다.',
	pagesOff: '저장소에서 GitHub Pages를 켜야 묶음이 열립니다.',
	running: '공개하는 중…',
	checking: '공개 결과를 확인하는 중…',
	done: '공개했습니다.',
	viewRepo: '저장소에서 보기',
	again: '다시 공개',
	newItem: '새 항목',
	ackAgain: '이전 내용은 저장소 기록에 남습니다.',
	sections: { items: '보낸 항목', pdf: '슬라이드 PDF', deck: '슬라이드 묶음', quizzes: '퀴즈 결과' }
} as const;

/** 내리기와 공개 기록(AC20~AC25, screens.md "스펙 밖 문구" 8·9번). */
export const UNPUBLISH = {
	button: '내리기',
	title: '내리기',
	confirm: '저장소에서 이 회차 폴더를 지우는 새 기록을 남깁니다. 이전에 올린 내용은 저장소 기록에 계속 남아 있습니다.',
	republishButton: '다시 공개',
	hintAgain: '수업이 끝난 뒤 다시 공개할 수 있습니다.'
} as const;
export const RECORDS = {
	title: '공개 기록',
	noSession: '—',
	ok: '성공',
	failedPrefix: '실패 · '
} as const;

/** 임시 문구(스펙에 없음). 사용자 확인 대기. */
export const PROVISIONAL = {
	loadFailed: { title: '수업 후 공개 정보를 불러오지 못했습니다.', hint: '잠시 뒤 페이지를 다시 열어 주세요.' },
	linking: '저장소를 연결하는 중…',
	linkFailed: { title: '저장소를 연결하지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' },
	noRepos: '연결할 수 있는 저장소가 없습니다.',
	noReposHint: 'GitHub 설치 설정에서 저장소를 추가한 뒤 다시 눌러 주세요.',
	settingsLink: 'GitHub 설치 설정',
	returned: {
		cancelled: "GitHub 연결을 취소했습니다. 저장소를 연결하려면 '저장소 연결'을 다시 눌러 주세요.",
		github: "GitHub에서 연결을 마치지 못했습니다. 잠시 뒤 '저장소 연결'을 다시 눌러 주세요.",
		not_installed: "이 도구가 설치된 저장소가 없습니다. '저장소 연결'을 눌러 GitHub에서 저장소를 골라 주세요.",
		refused: '이 강좌에는 저장소를 연결할 수 없습니다. 보관된 강좌이거나 다른 교수님의 강좌일 수 있습니다.'
	} as Record<string, string>,
	expiredHint: '강좌의 관리 페이지를 열어 수업 후 공개 카드에서 눌러 주세요.',
	prepareLoadFailed: { title: '공개할 내용을 불러오지 못했습니다.', hint: '잠시 뒤 다시 열어 주세요.' },
	prepareLoading: '공개할 내용을 불러오는 중…',
	startFailed: { title: '공개를 시작하지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' },
	unpublishDetail: { repo: '저장소', folder: '폴더', files: '지울 파일' },
	unpublishLoadFailed: { title: '내리기 정보를 불러오지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' },
	unpublishStartFailed: { title: '내리기를 시작하지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' },
	unpublishing: '내리는 중…',
	unpublished: '내렸습니다.',
	recordsEmpty: '공개 기록이 없습니다.',
	recordsFailed: '공개 기록을 불러오지 못했습니다.',
	recordRunning: '결과 기다리는 중',
	disconnecting: '연결을 끊는 중…',
	moving: 'GitHub로 이동하는 중…',
	pdfLoadFailed: { title: 'PDF를 확인하지 못했습니다.', hint: '잠시 뒤 다시 열어 주세요.' },
	pdfUploadFailed: { title: 'PDF를 올리지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 올려 주세요.' },
	pdfRemoveFailed: { title: 'PDF를 지우지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' }
} as const;
