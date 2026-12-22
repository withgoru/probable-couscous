import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode, type Student } from './helpers';

// T034(AC50, AC51, C14): 키보드만으로 끝까지 가는지, 지나가는 모든 요소의 포커스 링과 44px, 390px 가로 스크롤,
// 그리고 axe로 화면마다 WCAG 2.2 AA 자동 점검.
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
// 슬라이드 템플릿으로 빌드한 4장짜리 테스트용 묶음(서버 테스트와 같은 파일)
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));

test('키보드만으로 교수 로그인 → 강좌 만들기 → 명단 올리기 → 학생 입장을 끝낸다 (AC51)', async ({ browser }) => {
	const issues: FocusIssue[] = [];
	const email = student('keyboard').email;

	// --- 교수: 노트북 화면 ---
	const prof = await (await browser.newContext({ viewport: DESKTOP })).newPage();
	await prof.goto('/login');
	await noTransitions(prof);
	await tabTo(prof, prof.getByRole('link', { name: 'GitHub로 로그인' }), issues);
	await prof.keyboard.press('Enter');
	await prof.waitForURL('**/courses');
	await noTransitions(prof);

	await tabTo(prof, prof.getByRole('button', { name: '새 강좌 만들기' }), issues);
	await prof.keyboard.press('Enter');
	await expect(prof.getByLabel('강좌 이름')).toBeFocused(); // 폼이 열리면 이름 칸으로 간다
	await prof.keyboard.type('키보드 강좌');
	await tabTo(prof, prof.getByRole('button', { name: '만들기', exact: true }), issues);
	await prof.keyboard.press('Enter');
	await expect(prof.getByRole('heading', { level: 2, name: '키보드 강좌' })).toBeVisible();

	await tabTo(prof, prof.getByRole('link', { name: '열기' }).first(), issues);
	await prof.keyboard.press('Enter');
	// 009: 열기는 회차 탭으로 간다. 명단은 수강생 탭에 있다(키보드 이동은 T022에서 따로 점검한다)
	await expect(prof.getByRole('tab', { name: '회차', selected: true })).toBeVisible();
	await noTransitions(prof);
	await prof.getByRole('tab', { name: '수강생' }).click();
	await expect(prof.getByRole('tab', { name: '수강생', selected: true })).toBeVisible();

	// CSV 올리기: 파일 칸에서 Space로 파일 선택 창을 연다
	await tabTo(prof, prof.getByLabel('CSV 파일'), issues);
	const chooser = prof.waitForEvent('filechooser');
	await prof.keyboard.press('Space');
	await (await chooser).setFiles({
		name: 'roster.csv',
		mimeType: 'text/csv',
		buffer: Buffer.from(`학번,이름,이메일\n20240001,김철수,${email}\n20240002,이영희,lee-${email}\n`)
	});
	await tabTo(prof, prof.getByRole('button', { name: '올리기' }), issues);
	await prof.keyboard.press('Enter');
	const table = prof.getByRole('region', { name: '수강생 명단 표' });
	await expect(table.getByRole('cell', { name: '김철수', exact: true })).toBeVisible();
	await prof.getByRole('tab', { name: '초대 링크' }).click();
	const link = await prof.getByLabel('초대 링크 주소').inputValue();
	await prof.getByRole('tab', { name: '수강생' }).click();

	// --- 학생: 휴대폰 화면 ---
	const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
	await phone.goto(link);
	await noTransitions(phone);
	await tabTo(phone, phone.getByLabel('이메일'), issues);
	await phone.keyboard.type(email);
	await phone.keyboard.press('Enter');
	await expect(phone.getByRole('heading', { level: 1, name: '메일로 받은 코드' })).toBeVisible();
	await tabTo(phone, phone.getByLabel('인증 코드 6자리'), issues);
	await phone.keyboard.type(await lastCode(email));
	await phone.keyboard.press('Enter');
	await expect(phone.getByRole('region', { name: '채팅 이용 안내' })).toBeVisible();
	await tabTo(phone, phone.getByRole('button', { name: '확인하고 입장' }), issues);
	await phone.keyboard.press('Enter');
	await expect(phone.getByText('입장했습니다')).toBeVisible();

	// --- 교수: 학생이 입장한 것이 명단에 보인다 ---
	await prof.reload();
	await expect(table.getByText('입장함')).toBeVisible();

	expect(unique(issues), '키보드로 지나간 요소의 포커스 링·크기 문제').toEqual([]);
});

/** 화면의 모든 포커스 가능한 요소를 Tab으로 한 바퀴 돌며 점검한다. */
async function tabAround(page: Page, issues: FocusIssue[], max = 80) {
	await page.locator('body').click({ position: { x: 1, y: 1 } }).catch(() => {});
	const seen = new Set<string>();
	for (let i = 0; i < max; i++) {
		await page.keyboard.press('Tab');
		const key = await page.evaluate(() => {
			const el = document.activeElement;
			return el ? `${el.tagName}#${el.id}|${el.getAttribute('aria-label') ?? ''}|${el.textContent?.slice(0, 20)}` : '';
		});
		if (seen.has(key)) break; // 한 바퀴 돌았다
		seen.add(key);
		issues.push(...(await checkFocused(page)));
	}
}

test.describe('교수 화면 (노트북)', () => {
	test.use({ viewport: DESKTOP });

	test('로그인 화면', async ({ page }) => {
		await page.goto('/login');
		await noTransitions(page);
		await expectNoAxeViolations(page, '로그인');
		await expectNoHorizontalScroll(page, '로그인');
		const issues: FocusIssue[] = [];
		await tabAround(page, issues);
		expect(unique(issues)).toEqual([]);
	});

	test('내 강좌, 새 강좌 폼, 보관 확인 창, 마이페이지, 수강생 탭, 빼기 확인 창, 회차 만들기와 회차 화면', async ({ page, context }) => {
		const room = await classroomWith([student('a11y'), student('a11y', '이영희', '20240002')], '접근성 강좌');
		// 같은 브라우저로 교수 로그인(가짜 GitHub)
		await page.goto('/api/auth/github/login');
		await page.waitForURL('**/courses');
		await noTransitions(page);
		const issues: FocusIssue[] = [];

		await expectNoAxeViolations(page, '내 강좌');
		await tabAround(page, issues);
		await page.getByRole('button', { name: '새 강좌 만들기' }).click();
		await expectNoAxeViolations(page, '새 강좌 폼');
		await page.getByRole('button', { name: '취소' }).click();

		await page.getByRole('button', { name: /^보관: 접근성 강좌/ }).click();
		await expect(page.getByRole('alertdialog')).toBeVisible();
		await expectNoAxeViolations(page, '보관 확인 창');
		await page.keyboard.press('Escape');

		await page.goto('/mypage');
		await noTransitions(page);
		await expectNoAxeViolations(page, '마이페이지');
		await tabAround(page, issues);

		// 관리 페이지: 입장 요청과 대기 중인 인증이 하나씩 있는 상태
		const s = await (await context.browser()!.newContext()).newPage();
		await s.goto(`/join/${room.token}`);
		await s.request.post(`/api/join/${room.token}/request-access`, {
			headers: { Origin: new URL(page.url()).origin },
			data: { email: student('req').email, name: '박민수', student_no: '9' }
		});
		await openCourse(page, room.id, 'roster');
		await noTransitions(page);
		await expect(page.getByText('박민수')).toBeVisible();
		await expectNoAxeViolations(page, '수강생 탭');
		await tabAround(page, issues, 120);
		await page.getByRole('button', { name: /^빼기: / }).first().click();
		await expect(page.getByRole('alertdialog')).toBeVisible();
		await expectNoAxeViolations(page, '빼기 확인 창');
		await page.keyboard.press('Escape');

		// 회차 만들기(002 AC1~AC4, 009 AC22): 회차 탭에서 키보드만으로 만들고, 회차 화면에서 자료를 올리고, 지우기 확인 창까지 간다
		await openCourse(page, room.id, 'sessions');
		await noTransitions(page);
		await page.getByRole('button', { name: '첫 회차 만들기' }).focus();
		await page.keyboard.press('Enter');
		await page.keyboard.type('1주차 1회차');
		await page.keyboard.press('Enter');
		await expect(page.getByText('회차를 만들었습니다: 1주차 1회차')).toBeVisible();
		await expectNoAxeViolations(page, '회차를 만든 회차 탭');
		await page.getByRole('link', { name: '1주차 1회차' }).click();
		await expect(page.getByRole('heading', { level: 1, name: '1주차 1회차' })).toBeVisible();
		await noTransitions(page);
		await expectNoAxeViolations(page, '회차를 만든 회차 화면');
		// 수업 시작은 항상 먼저 묻고, 슬라이드가 없으면 그 문장도 보인다(AC53). 여기서는 취소한다
		await page.getByRole('button', { name: '수업 시작' }).click();
		await expect(page.getByRole('alertdialog')).toContainText('슬라이드 없이 시작할까요?');
		await expectNoAxeViolations(page, '슬라이드 없는 수업 시작 확인 창');
		await page.keyboard.press('Escape');
		// 이 회차의 자료(AC5): 테스트용 묶음을 올린다
		await page.getByLabel('슬라이드 묶음(zip) 올리기').setInputFiles(DECK_ZIP);
		const materials = page.getByRole('region', { name: '이 회차의 자료' });
		await expect(materials.getByText('업로드됨')).toBeVisible();
		await expect(materials.getByText('저장되었습니다.')).toBeVisible(); // AC52
		await expect(materials.getByText('슬라이드 4장')).toBeVisible();
		await expectNoAxeViolations(page, '묶음을 올린 회차 화면');
		// 학생에게 공개(AC47): 키보드만으로 켠다
		const publicSwitch = page.getByRole('switch', { name: '학생에게 공개' });
		await publicSwitch.focus();
		issues.push(...(await checkFocused(page))); // 포커스 링과 눌리는 범위(44px)
		await page.keyboard.press('Space');
		await expect(publicSwitch).toHaveAttribute('aria-checked', 'true');
		await expect(materials.getByText('공개 · 학생이 언제든 처음부터 끝까지 볼 수 있습니다.')).toBeVisible();
		await expectNoAxeViolations(page, '슬라이드를 공개한 회차 화면');
		await page.getByRole('button', { name: '삭제', exact: true }).click();
		await expect(page.getByRole('alertdialog')).toContainText('1주차 1회차 회차를 삭제할까요?');
		await expectNoAxeViolations(page, '회차 삭제 확인 창');
		await tabAround(page, issues, 40);

		expect(unique(issues), '교수 화면의 포커스 링·크기 문제').toEqual([]);
	});
});

test.describe('학생 화면 (390px)', () => {
	test.use({ viewport: PHONE });

	test('이메일, 명단 밖 안내, 입장 요청, 코드, 안내, 입장 완료, 닫힌 링크', async ({ page }) => {
		const kim = student('kim');
		const room = await classroomWith([kim], '학생 접근성 강좌');
		const issues: FocusIssue[] = [];
		const check = async (screen: string) => {
			await noTransitions(page);
			await expectNoAxeViolations(page, screen);
			await expectNoHorizontalScroll(page, screen);
			await tabAround(page, issues);
		};

		await page.goto(`/join/${room.token}`);
		await check('이메일 단계');
		await page.getByLabel('이메일').fill('kim@');
		await page.getByRole('button', { name: '인증 코드 받기' }).click();
		await check('이메일 형식 오류');

		await page.getByLabel('이메일').fill(student('stranger').email);
		await page.getByRole('button', { name: '인증 코드 받기' }).click();
		await expect(page.getByRole('button', { name: '입장 요청 보내기' })).toBeVisible();
		await check('명단 밖 안내');
		await page.getByRole('button', { name: '입장 요청 보내기' }).click();
		await check('입장 요청 폼');
		await page.getByRole('button', { name: '요청 보내기' }).click(); // 빈 칸 → 서버 안내
		await expect(page.getByText('학번을 입력해 주세요.')).toBeVisible(); // 서버는 칸 순서(학번 → 이름)대로 첫 오류를 준다
		await check('입장 요청 폼 오류');

		await page.getByRole('button', { name: '이메일 다시 입력' }).click();
		await page.getByLabel('이메일').fill(kim.email);
		await page.getByRole('button', { name: '인증 코드 받기' }).click();
		await expect(page.getByLabel('인증 코드 6자리')).toBeVisible();
		await check('코드 단계');
		await page.getByLabel('인증 코드 6자리').fill('12');
		await page.getByRole('button', { name: '확인하고 계속' }).click();
		await check('코드 단계 오류');

		await page.getByLabel('인증 코드 6자리').fill(await lastCode(kim.email));
		await page.getByRole('button', { name: '확인하고 계속' }).click();
		await expect(page.getByRole('region', { name: '채팅 이용 안내' })).toBeVisible();
		await check('채팅 이용 안내');
		await page.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(page.getByText('입장했습니다')).toBeVisible();
		await check('입장 완료');

		await page.goto('/join/not-a-real-link');
		await check('닫힌 링크');

		expect(unique(issues), '학생 화면의 포커스 링·크기 문제').toEqual([]);
	});
});

// --- 002 T029(AC45, C14): 회차 관리·교수 수업 화면·프로젝터·학생 수업 화면 ----------------------------------------
// 키보드만으로 수업을 시작하고 넘기고 보내고 거두며, 학생은 이전·다음·교수 화면으로·복사를 키보드로 한다.
// 지나가는 모든 요소의 포커스 링과 44px, axe, iframe 제목, 학생 화면 390px 가로 넘침을 본다.

async function classroomWithDeck(title: string, publish: boolean) {
	const kim = student('a11y-class');
	const room = await classroomWith([kim], `접근성 수업 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	if (publish) await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck/visibility`, { data: { public: true } });
	const state = async () => (await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).json();
	return { ...room, sessionId: session.id as number, student: kim, state };
}

/** 화면의 모든 iframe에 제목이 있다(화면 낭독기가 무엇인지 읽는다). */
async function expectTitledFrames(page: Page, screen: string) {
	const untitled = await page.locator('iframe').evaluateAll((frames) => frames.filter((f) => !f.getAttribute('title')?.trim()).length);
	expect(untitled, `${screen}: 제목 없는 iframe`).toBe(0);
}

/** 슬라이드가 그 위치를 그려 넘길 수 있게 될 때까지 기다린다(그 전에 누르면 화면이 받지 않는다). */
async function ready(page: Page, name: string) {
	await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-disabled', 'false');
}

test.describe('002 수업 화면 (AC45)', () => {
	test('교수: 키보드만으로 수업 시작 → 넘기기 → 보내기·거두기 → 프로젝터 열기', async ({ browser }) => {
		const issues: FocusIssue[] = [];
		const room = await classroomWithDeck('6주차 1회차', false);
		const context = await browser.newContext({ viewport: DESKTOP });
		const prof = await context.newPage();
		await prof.goto('/api/auth/github/login');
		await prof.waitForURL('**/courses');
		await openCourse(prof, room.id, `sessions/${room.sessionId}`);
		await noTransitions(prof);
		await expectNoAxeViolations(prof, '회차와 묶음이 있는 관리 페이지');
		await tabAround(prof, issues, 80); // 회차 선택, 이 회차의 자료, 수업 시작 등 지나가는 모든 요소

		// 회차 관리: 학생에게 공개 스위치와 수업 시작(AC47, AC9)
		await tabTo(prof, prof.getByRole('switch', { name: '학생에게 공개' }), issues);
		await prof.keyboard.press('Space');
		await expect(prof.getByRole('switch', { name: '학생에게 공개' })).toHaveAttribute('aria-checked', 'true');
		await expect.poll(async () => (await room.state()).deck.public).toBe(true);
		await tabTo(prof, prof.getByRole('button', { name: '수업 시작' }), issues);
		await prof.keyboard.press('Enter');
		// 확인 창은 '취소'에 초점을 두고 열린다. 창의 수업 시작까지 Tab으로 간다(AC53)
		await tabTo(prof, prof.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }), issues);
		await prof.keyboard.press('Enter');
		await expect(prof).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(prof);

		// 교수 수업 화면: 다음 버튼을 Enter로, 그다음은 →키로 넘긴다(AC13)
		await ready(prof, '다음');
		await tabTo(prof, prof.getByRole('button', { name: '다음', exact: true }), issues);
		await prof.keyboard.press('Enter');
		await expect.poll(async () => (await room.state()).current).toEqual({ slide: 2, click: 0 });
		await ready(prof, '다음');
		await prof.keyboard.press('ArrowRight');
		await expect.poll(async () => (await room.state()).current).toEqual({ slide: 2, click: 1 });
		await expectTitledFrames(prof, '교수 수업 화면');
		await expectNoAxeViolations(prof, '교수 수업 화면');

		// 슬라이드 안으로 Tab해 들어가면 링이 보이고(checkFocused), 그 안에서 →를 눌러도 넘어간다(AC13)
		await tabTo(prof, prof.getByTitle('현재 슬라이드'), issues);
		await ready(prof, '다음');
		await prof.keyboard.press('ArrowRight');
		await expect.poll(async () => (await room.state()).current).toEqual({ slide: 2, click: 2 });

		// 오른쪽 카드의 탭(004 AC12, 005 AC7): 채팅 탭에 닿고 →→로 퀴즈를 지나 메시지·자료 보내기 탭을 연다
		await tabTo(prof, prof.getByRole('tab', { name: /^채팅/ }), issues);
		await prof.keyboard.press('ArrowRight');
		await expect(prof.getByRole('tab', { name: '퀴즈' })).toHaveAttribute('aria-selected', 'true');
		await prof.keyboard.press('ArrowRight');
		await expect(prof.getByRole('tab', { name: '메시지·자료 보내기' })).toHaveAttribute('aria-selected', 'true');
		// 보내기와 거두기(AC31, AC35). 글 칸에서는 →가 넘기기가 아니다
		await tabTo(prof, prof.getByLabel('글'), issues);
		await prof.keyboard.type('키보드로 보낸 안내');
		await prof.keyboard.press('ArrowRight');
		await tabTo(prof, prof.getByRole('button', { name: '학생에게 보내기' }), issues);
		await prof.keyboard.press('Enter');
		await expect.poll(async () => (await room.state()).items.map((i: { body: string }) => i.body)).toEqual(['키보드로 보낸 안내']);
		expect((await room.state()).current).toEqual({ slide: 2, click: 2 }); // 글 칸의 →는 넘기지 않았다(보내기가 끝난 뒤에도)
		await tabTo(prof, prof.getByRole('button', { name: '거두기: 키보드로 보낸 안내' }), issues);
		await prof.keyboard.press('Enter');
		const dialog = prof.getByRole('alertdialog');
		await expect(dialog).toBeVisible();
		await expectNoAxeViolations(prof, '거두기 확인 창');
		await tabTo(prof, dialog.getByRole('button', { name: '거두기' }), issues, 10);
		await prof.keyboard.press('Enter');
		await expect.poll(async () => (await room.state()).items[0].retracted_at).not.toBeNull();
		await tabAround(prof, issues, 60);

		// 프로젝터 화면(AC19): Enter로 열고, 슬라이드에 제목이 있으며 전체 화면 버튼에 이름이 있다
		await tabTo(prof, prof.getByRole('button', { name: '프로젝터 화면 열기' }), issues);
		const popup = context.waitForEvent('page');
		await prof.keyboard.press('Enter');
		const projector = await popup;
		await noTransitions(projector);
		await expect(projector.getByTitle('슬라이드')).toBeVisible();
		await expectTitledFrames(projector, '프로젝터 화면');
		await expectNoAxeViolations(projector, '프로젝터 화면');
		await tabTo(projector, projector.getByRole('button', { name: '전체 화면' }), issues, 10);

		// 수업 종료 확인 창(AC37)
		await tabTo(prof, prof.getByRole('button', { name: '수업 종료' }), issues);
		await prof.keyboard.press('Enter');
		await expect(prof.getByRole('alertdialog')).toContainText('수업을 끝낼까요?');
		await expectNoAxeViolations(prof, '수업 종료 확인 창');
		await prof.keyboard.press('Escape');
		await expect(prof.getByRole('button', { name: '수업 종료' })).toBeFocused(); // 초점이 돌아온다

		expect(unique(issues), '교수 수업 화면의 포커스 링·크기 문제').toEqual([]);
		await context.close();
	});

	test('학생(390px): 키보드만으로 이전·다음, 교수 화면으로, 복사', async ({ browser }) => {
		const issues: FocusIssue[] = [];
		const room = await classroomWithDeck('6주차 2회차', true);
		await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/start`);
		await skipAttendance(room.api, room.id, room.sessionId); // 출석 단계를 건너뛴다(003)
		await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/items`, {
			data: { body: '키보드로 복사할 글', client_key: 'k1' }
		});
		const context = await browser.newContext({ viewport: PHONE });
		await context.grantPermissions(['clipboard-read', 'clipboard-write']);
		const phone = await context.newPage();
		await requestCode(phone, room.token, room.student.email);
		await typeCode(phone, await lastCode(room.student.email));
		await phone.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(phone.getByText('교수 화면 따라가는 중')).toBeVisible();
		await noTransitions(phone);
		await expectTitledFrames(phone, '학생 수업 화면');
		await expectNoAxeViolations(phone, '학생 수업 화면');
		await expectNoHorizontalScroll(phone, '학생 수업 화면');

		// 다음을 Enter로 누르면 따라가기가 풀리고 넘어간다(AC26)
		await ready(phone, '다음');
		await tabTo(phone, phone.getByRole('button', { name: '다음', exact: true }), issues);
		await phone.keyboard.press('Enter');
		await expect(phone.getByText('직접 넘겨 보는 중 · 교수 화면은 1번 슬라이드입니다.')).toBeVisible();
		await expect(phone.getByRole('button', { name: '다음', exact: true })).toBeFocused(); // 초점을 잃지 않는다
		await ready(phone, '이전');
		await tabTo(phone, phone.getByRole('button', { name: '이전', exact: true }), issues);
		await phone.keyboard.press('Enter');
		await expectNoAxeViolations(phone, '직접 넘겨 보는 학생 화면');
		await expectNoHorizontalScroll(phone, '직접 넘겨 보는 학생 화면');

		// 교수 화면으로(AC28): 누른 버튼이 사라지면 초점은 넘기기 버튼으로 간다
		await tabTo(phone, phone.getByRole('button', { name: '교수 화면으로' }), issues);
		await phone.keyboard.press('Enter');
		await expect(phone.getByText('교수 화면 따라가는 중', { exact: true })).toBeVisible();
		await expect(phone.getByRole('button', { name: '다음', exact: true })).toBeFocused();

		// 자료 탭으로(004 AC1, 처음은 채팅): 탭 목록은 고른 탭 하나만 Tab으로 닿고 화살표로 옮긴다(WAI-ARIA 탭)
		await tabTo(phone, phone.getByRole('tab', { name: '채팅' }), issues);
		await phone.keyboard.press('ArrowRight');
		await expect(phone.getByRole('tab', { name: /^자료/ })).toHaveAttribute('aria-selected', 'true');
		// 복사(AC34)
		await tabTo(phone, phone.getByRole('button', { name: '복사: 키보드로 복사할 글' }), issues);
		await phone.keyboard.press('Enter');
		await expect(phone.getByRole('list', { name: '자료' }).getByText('복사했습니다.')).toBeVisible();
		expect(await phone.evaluate(() => navigator.clipboard.readText())).toBe('키보드로 복사할 글');
		await tabAround(phone, issues, 40);

		expect(unique(issues), '학생 수업 화면의 포커스 링·크기 문제').toEqual([]);
		await context.close();
	});

	test('학생(390px): 대기 화면, 미리 보기, 다시 보기', async ({ browser }) => {
		const issues: FocusIssue[] = [];
		const room = await classroomWithDeck('7주차 1회차', true); // 공개 묶음이 있는 예정 회차 → 미리 보기
		const ended = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '6주차 3회차' } })).json();
		await room.api.post(`/api/classrooms/${room.id}/sessions/${ended.id}/start`);
		await room.api.post(`/api/classrooms/${room.id}/sessions/${ended.id}/items`, { data: { body: '지난 자료', client_key: 'p1' } });
		await room.api.post(`/api/classrooms/${room.id}/sessions/${ended.id}/end`);
		const context = await browser.newContext({ viewport: PHONE });
		const phone = await context.newPage();
		await requestCode(phone, room.token, room.student.email);
		await typeCode(phone, await lastCode(room.student.email));
		await phone.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(phone.getByRole('heading', { name: '미리 볼 수 있는 회차' })).toBeVisible();
		await noTransitions(phone);
		await expectNoAxeViolations(phone, '미리 볼 수 있는 회차와 지난 회차가 있는 대기 화면');
		await expectNoHorizontalScroll(phone, '대기 화면');
		await tabAround(phone, issues, 30);

		// 미리 보기: 키보드로 열고, 슬라이드 안으로 들어가면 링이 보인다
		await tabTo(phone, phone.getByRole('button', { name: '7주차 1회차 미리 보기' }), issues);
		await phone.keyboard.press('Enter');
		await expect(phone.getByRole('heading', { level: 1, name: '7주차 1회차 미리 보기' })).toBeFocused();
		await expectTitledFrames(phone, '미리 보기');
		await expectNoAxeViolations(phone, '미리 보기');
		await expectNoHorizontalScroll(phone, '미리 보기');
		await tabTo(phone, phone.getByTitle('미리 보는 슬라이드'), issues);
		await tabTo(phone, phone.getByRole('button', { name: '회차 목록으로' }), issues);
		await phone.keyboard.press('Enter');

		// 다시 보기
		await tabTo(phone, phone.getByRole('button', { name: '6주차 3회차 다시 보기' }), issues);
		await phone.keyboard.press('Enter');
		await expect(phone.getByRole('heading', { level: 1, name: '6주차 3회차 다시 보기' })).toBeFocused();
		await expect(phone.getByText('이 회차는 슬라이드 없이 진행했습니다.')).toBeVisible(); // 묶음 없이 진행한 회차
		await expect(phone.getByRole('list', { name: '자료' })).toContainText('지난 자료');
		await expectNoAxeViolations(phone, '다시 보기');
		await expectNoHorizontalScroll(phone, '다시 보기');
		await tabAround(phone, issues, 30);

		expect(unique(issues), '대기·미리 보기·다시 보기의 포커스 링·크기 문제').toEqual([]);
		await context.close();
	});
});

test.describe('003 출석 (AC28)', () => {

	/** 명단 학생 둘, 묶음이 있는 회차 하나. 학생 화면은 각자의 컨텍스트로 들어와 둔다. */
	async function attendanceClass(browser: Browser, title: string) {
		const one = student('a11y-att', '김철수', '20240001');
		const two = student('a11y-att', '이영희', '20240002');
		const room = await classroomWith([one, two], `접근성 출석 ${Date.now()}`);
		const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json();
		const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
			headers: { 'Content-Type': 'application/zip' },
			data: readFileSync(DECK_ZIP)
		});
		expect(upload.status(), await upload.text()).toBe(200);
		const enter = async (s: Student) => {
			const context = await browser.newContext({ viewport: PHONE });
			const page = await context.newPage();
			await requestCode(page, room.token, s.email);
			await typeCode(page, await lastCode(s.email));
			await page.getByRole('button', { name: '확인하고 입장' }).click();
			await expect(page.getByText('입장했습니다')).toBeVisible();
			await noTransitions(page);
			return { context, page };
		};
		const code = async () =>
			(await (await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/attendance/code`)).json()).current
				.code as string;
		return { ...room, sessionId: session.id as number, one, two, enter, code };
	}

	const LIVE = '[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]';

	/**
	 * 결과 글이 화면 낭독기가 읽는 자리(role=status·alert, aria-live=polite·assertive) 안에 있다.
	 * 자리는 글과 함께 새로 생기면 읽히지 않으므로 늘 두어야 한다(각 컴포넌트 단위 테스트가 본다).
	 */
	async function expectAnnounced(page: Page, text: string) {
		const node = page.getByText(text, { exact: true });
		await expect(node).toBeVisible();
		const live = await node.evaluate((el, selector) => !!el.closest(selector), LIVE);
		expect(live, `"${text}"가 aria-live 자리에 있다`).toBe(true);
	}

	/** 15초마다 바뀌는 코드는 낭독하지 않는다(plan C14). */
	async function expectNotAnnounced(code: Locator) {
		expect(await code.evaluate((el, selector) => !!el.closest(selector), LIVE)).toBe(false);
	}

	test('교수: 키보드만으로 출석 시간 고르기 → 마감·다시 받기 → 요청 승인 → 프로젝터 → 직접 바꾸기 → CSV', async ({
		browser
	}) => {
		test.setTimeout(120_000);
		const issues: FocusIssue[] = [];
		const room = await attendanceClass(browser, '8주차 1회차');
		const [one, two] = [await room.enter(room.one), await room.enter(room.two)];
		const context = await browser.newContext({ viewport: DESKTOP, acceptDownloads: true });
		const prof = await context.newPage();
		await prof.goto('/api/auth/github/login');
		await prof.waitForURL('**/courses');
		await openCourse(prof, room.id, 'settings');
		await noTransitions(prof);

		// 설정 탭: 출석 받는 시간(라디오, 화살표로 고른다)(AC1)
		await expectNoAxeViolations(prof, '출석 받는 시간이 있는 설정 탭');
		await tabTo(prof, prof.getByRole('radio', { name: '10분', exact: true }), issues);
		await prof.keyboard.press('ArrowLeft');
		await expect(prof.getByRole('radio', { name: '5분', exact: true })).toBeChecked();
		await expectAnnounced(prof, '저장했습니다.');
		await tabAround(prof, issues, 80);
		await openCourse(prof, room.id, `sessions/${room.sessionId}`);
		await noTransitions(prof);

		// 수업 시작 → 교수 수업 화면의 출석코드 상자(AC2~AC5)
		await tabTo(prof, prof.getByRole('button', { name: '수업 시작' }), issues);
		await prof.keyboard.press('Enter');
		// 확인 창은 '취소'에 초점을 두고 열린다. 창의 수업 시작까지 Tab으로 간다(AC53)
		await tabTo(prof, prof.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }), issues);
		await prof.keyboard.press('Enter');
		await expect(prof).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(prof);
		await expect(prof.getByTestId('attendance-code')).toHaveText(/^\d{6}$/);
		await expectNoAxeViolations(prof, '출석코드 상자가 있는 교수 수업 화면');
		await expectNotAnnounced(prof.getByTestId('attendance-code'));
		await tabTo(prof, prof.getByRole('button', { name: '5분 연장' }), issues);
		const extended = prof.waitForResponse((r) => r.request().method() === 'POST' && r.url().endsWith('/attendance/extend'));
		await prof.keyboard.press('Enter');
		expect((await extended).status()).toBe(200); // 연장이 끝난 뒤에 마감한다(받는 동안은 마감 창이 열리지 않는다)
		await expect(prof.getByRole('button', { name: '5분 연장' })).toHaveAttribute('aria-disabled', 'false');
		await tabTo(prof, prof.getByRole('button', { name: '출석 마감' }), issues);
		await prof.keyboard.press('Enter');
		const closeDialog = prof.getByRole('alertdialog');
		await expect(closeDialog).toContainText('출석을 마감할까요?');
		await expectNoAxeViolations(prof, '출석 마감 확인 창');
		await tabTo(prof, closeDialog.getByRole('button', { name: '출석 마감' }), issues, 5);
		await prof.keyboard.press('Enter');
		await expect(prof.getByText('출석 마감 · 출석 0 / 2')).toBeVisible();
		await expect(prof.getByRole('button', { name: '출석 다시 받기' })).toBeFocused(); // 초점을 잃지 않는다
		issues.push(...(await checkFocused(prof))); // 화면이 옮긴 초점도 링과 44px를 본다
		await prof.keyboard.press('Enter');
		await expect(prof.getByTestId('attendance-code')).toHaveText(/^\d{6}$/);

		// 학생 하나는 코드로, 하나는 수기 요청(교수 화면 쪽 확인이라 학생 조작은 API로 한다)
		const origin = { Origin: new URL(one.page.url()).origin };
		const checkIn = await one.page.request.post(`/api/class/${room.id}/sessions/${room.sessionId}/attendance`, {
			data: { code: await room.code(), client_key: 'a11y-1' },
			headers: origin
		});
		expect(checkIn.status(), await checkIn.text()).toBe(200);
		const asked = await two.page.request.post(`/api/class/${room.id}/sessions/${room.sessionId}/attendance-requests`, {
			data: { reason: '배터리가 없었습니다' },
			headers: origin
		});
		expect(asked.status(), await asked.text()).toBe(201);

		// 수기 출석 요청 펼침과 승인(AC18, AC19)
		await tabTo(prof, prof.getByRole('button', { name: '수기 출석 요청 1' }), issues);
		await prof.keyboard.press('Enter');
		await expect(prof.getByRole('list', { name: '수기 출석 요청 목록' })).toContainText('배터리가 없었습니다');
		await expectNoAxeViolations(prof, '수기 출석 요청을 펼친 교수 수업 화면');
		await tabTo(prof, prof.getByRole('button', { name: '승인: 이영희' }), issues);
		await prof.keyboard.press('Enter');
		await expect(prof.getByText('출석 2 / 2', { exact: true })).toBeVisible();
		await expect(prof.getByRole('button', { name: /^수기 출석 요청/ })).toBeFocused(); // 마지막 요청이면 펼침 버튼으로
		issues.push(...(await checkFocused(prof)));
		await tabAround(prof, issues, 80);

		// 프로젝터 출석코드 배너(AC8, 010 AC2)
		await tabTo(prof, prof.getByRole('button', { name: '프로젝터 화면 열기' }), issues);
		const popup = context.waitForEvent('page');
		await prof.keyboard.press('Enter');
		const projector = await popup;
		await projector.setViewportSize({ width: 1920, height: 1080 });
		await noTransitions(projector);
		await expect(projector.getByRole('region', { name: '출석코드' })).toBeVisible();
		await expect(projector.getByText('15초마다 바뀝니다')).toHaveCount(0);
		await expectNotAnnounced(projector.getByTestId('projector-code'));
		await expectNoAxeViolations(projector, '출석코드 배너가 있는 프로젝터 화면');
		await projector.close();

		// 관리 페이지의 출석 현황 표(AC21, AC22): 상태는 아이콘과 글, 키보드로 거르고 바꾼다
		await openCourse(prof, room.id, `sessions/${room.sessionId}`);
		await noTransitions(prof);
		const card = prof.getByRole('region', { name: '출석 현황' });
		await expect(card.getByText('출석 2 / 2')).toBeVisible();
		await expectNoAxeViolations(prof, '출석 현황 표가 있는 관리 페이지');
		// 상태는 색만이 아니라 아이콘과 글(AC28)
		const statusOf = (name: string) => card.getByRole('row', { name: new RegExp(name) }).getByRole('cell').nth(2);
		await expect(statusOf('김철수')).toHaveText('출석');
		await expect(statusOf('이영희')).toHaveText('출석 (수기)');
		for (const name of ['김철수', '이영희']) await expect(statusOf(name).locator('svg')).toHaveCount(1);
		await tabTo(prof, card.getByRole('button', { name: '결석으로 바꾸기: 김철수' }), issues);
		await prof.keyboard.press('Enter');
		const confirm = prof.getByRole('alertdialog');
		await expect(confirm).toContainText('코드로 출석한 학생입니다. 결석으로 바꿀까요?');
		await expectNoAxeViolations(prof, '코드 출석을 결석으로 바꾸는 확인 창');
		await tabTo(prof, confirm.getByRole('button', { name: '결석으로 바꾸기' }), issues, 5);
		await prof.keyboard.press('Enter');
		await expect(card.getByText('출석 1 / 2')).toBeVisible();
		await expect(card.getByRole('button', { name: '출석으로 바꾸기: 김철수' })).toBeFocused();
		issues.push(...(await checkFocused(prof)));
		await expect(statusOf('김철수')).toHaveText('결석');
		await expect(statusOf('김철수').locator('svg')).toHaveCount(1);
		await tabTo(prof, card.getByRole('button', { name: /^결석 1/ }), issues);
		await prof.keyboard.press('Enter');
		await expect(card.getByRole('button', { name: /^결석 1/ })).toHaveAttribute('aria-pressed', 'true');
		await expect(card.getByRole('table', { name: '출석 현황' }).getByRole('row')).toHaveCount(2); // 머리 줄 + 김철수

		// 출석부 내려받기(AC24): 강좌 단위라 회차 탭 위쪽에 있다
		await openCourse(prof, room.id, 'sessions');
		await noTransitions(prof);
		const downloading = prof.waitForEvent('download');
		await tabTo(prof, prof.getByRole('button', { name: '출석부 내려받기(CSV)' }), issues);
		await prof.keyboard.press('Enter');
		await downloading;
		await expectAnnounced(prof, '출석부 파일을 받았습니다.');
		await tabAround(prof, issues, 100);
		await prof.setViewportSize(PHONE);
		await expectNoHorizontalScroll(prof, '관리 페이지 390px');

		expect(unique(issues), '003 교수 화면의 포커스 링·크기 문제').toEqual([]);
		await Promise.all([context.close(), one.context.close(), two.context.close()]);
	});

	test('학생(390px): 키보드만으로 출석코드 넣기(틀림·맞음)와 수기 출석 요청, 결과는 낭독된다', async ({ browser }) => {
		test.setTimeout(90_000);
		const issues: FocusIssue[] = [];
		const room = await attendanceClass(browser, '8주차 2회차');
		const [one, two] = [await room.enter(room.one), await room.enter(room.two)];
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/start`)).status()).toBe(200);

		// 출석코드 단계: 휴대폰 숫자 자판(inputmode, AC28)과 자동 완성 끄기(plan C14)
		const phone = one.page;
		await expect(phone.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
		const field = phone.getByLabel('출석코드 6자리');
		await expect(field).toHaveAttribute('inputmode', 'numeric');
		await expect(field).toHaveAttribute('autocomplete', 'off'); // 메일로 받은 입장 인증 코드를 제안하지 않는다(plan C14, T027 결정)
		await expectNoAxeViolations(phone, '학생 출석코드 단계');
		await expectNoHorizontalScroll(phone, '학생 출석코드 단계');
		await tabAround(phone, issues, 30);

		// 틀린 코드: 무엇이 틀렸는지 알림으로 읽힌다(AC13)
		const right = await room.code();
		const wrong = right === '000000' ? '111111' : '000000';
		await tabTo(phone, field, issues);
		await phone.keyboard.type(wrong);
		await phone.keyboard.press('Enter');
		await expectAnnounced(phone, '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.');
		await expect(field).toHaveAttribute('aria-invalid', 'true');
		await expectNoAxeViolations(phone, '틀린 코드 안내가 있는 출석코드 단계');

		// 맞는 코드: 보이는 성공 문구 없이 "출석했습니다"만 낭독되고(010 AC21, AC22) 배지는 아이콘과 글(AC12, AC28).
		// 틀리면 칸이 비고 초점이 칸에 남는다(키보드로 바로 다시 넣는다)
		await expect(field).toBeFocused();
		await expect(field).toHaveValue('');
		await phone.keyboard.type(await room.code());
		await phone.keyboard.press('Enter');
		await expectAnnounced(phone, '출석했습니다');
		await expect(phone.getByText('출석했습니다.', { exact: true })).toHaveCount(0);
		const badge = phone.locator('[data-attendance-badge]');
		await expect(badge).toHaveText('출석 완료');
		await expect(badge.locator('svg')).toHaveCount(1);
		await expectNoAxeViolations(phone, '출석 완료 배지가 있는 학생 수업 화면');
		await expectNoHorizontalScroll(phone, '출석 완료 배지가 있는 학생 수업 화면');

		// 다른 학생: 단계의 도움 카드에서 키보드로 수기 출석 요청(AC17)
		const other = two.page;
		await tabTo(other, other.getByRole('button', { name: '수기 출석 요청 보내기' }), issues);
		await other.keyboard.press('Enter');
		const dialog = other.getByRole('dialog', { name: '수기 출석 요청' });
		await expect(dialog.getByLabel('사유')).toBeFocused();
		await expectNoAxeViolations(other, '수기 출석 요청 창');
		await expectNoHorizontalScroll(other, '수기 출석 요청 창');
		// 창은 위에 떠 있어 문서 너비에 잡히지 않는다. 창 자체가 화면 안에 있고 안에서도 넘치지 않는지 본다
		const box = (await dialog.boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(0);
		expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
		expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), '수기 출석 요청 창 안의 가로 넘침').toBeLessThanOrEqual(0);
		// 비운 채 보내면 무엇을 고칠지 읽히고 사유 칸으로 돌아온다
		await tabTo(other, dialog.getByRole('button', { name: '요청 보내기' }), issues, 5);
		await other.keyboard.press('Enter');
		await expectAnnounced(other, '사유를 1~200자로 적어 주세요.');
		await expect(dialog.getByLabel('사유')).toBeFocused();
		await other.keyboard.type('휴대폰 배터리가 없었습니다');
		await tabTo(other, dialog.getByRole('button', { name: '요청 보내기' }), issues, 5);
		await other.keyboard.press('Enter');
		await expectAnnounced(other, '요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.');
		await expect(other.getByRole('heading', { level: 1, name: room.name })).toBeFocused(); // 연 버튼이 사라진다
		await expectNoAxeViolations(other, '요청을 보낸 학생 수업 화면');
		await tabAround(other, issues, 30);

		expect(unique(issues), '003 학생 화면의 포커스 링·크기 문제').toEqual([]);
		await Promise.all([one.context.close(), two.context.close()]);
	});
});

test.describe('004 채팅 (AC33)', () => {
	const LIVE = '[role="status"], [role="alert"], [role="log"], [aria-live="polite"], [aria-live="assertive"]';

	/** 묶음이 있는 진행 중 회차(출석은 건너뜀)와 명단 학생 하나. 학생은 자기 컨텍스트로 들어와 둔다. */
	async function chatClass(browser: Browser) {
		const one = student('a11y-chat', '박지우', '20245555');
		const room = await classroomWith([one], `접근성 채팅 ${Date.now()}`);
		const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '10주차' } })).json();
		const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
			headers: { 'Content-Type': 'application/zip' },
			data: readFileSync(DECK_ZIP)
		});
		expect(upload.status(), await upload.text()).toBe(200);
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
		await skipAttendance(room.api, room.id, session.id);
		const context = await browser.newContext({ viewport: PHONE });
		const phone = await context.newPage();
		await requestCode(phone, room.token, one.email);
		await typeCode(phone, await lastCode(one.email));
		await phone.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(phone.getByRole('log', { name: '채팅' })).toBeVisible();
		await noTransitions(phone);
		const base = `/api/classrooms/${room.id}/sessions/${session.id}`;
		return { ...room, sessionId: session.id as number, base, chatUrl: `/api/class/${room.id}/sessions/${session.id}/chat`, phone, context };
	}

	/** 새 글은 채팅 낭독 자리(role=log, polite) 안에 들어간다. */
	async function expectInLog(row: Locator) {
		const live = await row.evaluate((el) => {
			const log = el.closest('[role="log"]');
			return log ? log.getAttribute('aria-live') : null;
		});
		expect(live, '새 글이 role="log"(polite) 안에 있다').toBe('polite');
	}

	/** 상태는 색만이 아니라 아이콘과 글로 보인다. */
	async function expectIconAndText(node: Locator, text: string | RegExp) {
		await expect(node).toBeVisible();
		await expect(node).toContainText(text);
		expect(await node.locator('svg').count(), `${text}: 아이콘이 있다`).toBeGreaterThan(0);
	}

	/** Shift+Tab만 눌러 거꾸로 target에 닿는다(앞쪽 요소에 페이지를 한 바퀴 돌지 않고 닿게, 리뷰). */
	async function tabBackTo(page: Page, target: Locator, issues: FocusIssue[], max = 30) {
		for (let i = 0; i < max; i++) {
			await page.keyboard.press('Shift+Tab');
			issues.push(...(await checkFocused(page)));
			if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
		}
		throw new Error(`Shift+Tab을 ${max}번 눌러도 닿지 않았습니다: ${target}`);
	}

	/** 공개 대기 표시를 한 번에 읽는다. 5초 뒤 사라지므로 나눠 읽으면 느린 환경에서 흔들린다(리뷰). */
	async function pendingState(row: Locator, selector: string) {
		return row.evaluate(
			(li, [sel, live]) => {
				const node = li.querySelector(sel);
				if (!node) return null;
				const countdown = [...node.querySelectorAll('*')].filter((e) => /초 뒤 공개/.test(e.textContent ?? ''));
				return {
					text: node.textContent ?? '',
					icon: !!node.querySelector('svg'),
					log: li.closest('[role="log"]')?.getAttribute('aria-live') ?? null,
					spoken: node.querySelector('.sr-only')?.textContent ?? null,
					countdownSilent: countdown.every((e) => !!e.closest('[aria-hidden="true"]') || !e.closest(live))
				};
			},
			[selector, LIVE] as const
		);
	}

	const confirmButton0 = (lookup: Locator) => lookup.getByRole('button', { name: '작성자 확인 (기록됩니다)' });

	test('교수: 키보드만으로 채팅 탭 → 보내기 → 숨김·원문·복원 → 스위치 → 프로젝터 → 설정 탭 시작 모드, 회차 화면 작성자 확인·조회 기록', async ({
		browser
	}) => {
		test.setTimeout(150_000);
		const issues: FocusIssue[] = [];
		const room = await chatClass(browser);
		const context = await browser.newContext({ viewport: DESKTOP });
		const prof = await context.newPage();
		await prof.goto('/api/auth/github/login');
		await prof.waitForURL('**/courses');
		await prof.goto(`/courses/${room.id}/live`);
		await noTransitions(prof);
		const log = prof.getByRole('log', { name: '채팅' });
		const header = prof.getByRole('banner');

		// 채팅 탭과 모드 줄(AC12): 모드는 아이콘과 글
		await tabTo(prof, prof.getByRole('tab', { name: /^채팅/ }), issues);
		await expect(prof.getByRole('tab', { name: /^채팅/ })).toHaveAttribute('aria-selected', 'true');
		await expectIconAndText(prof.locator('[data-chat-mode]'), '자유 모드');
		await expectNoAxeViolations(prof, '채팅 탭이 열린 교수 수업 화면');

		// 학생 글(공개 대기): 줄은 log 안, "N초 뒤 공개"는 아이콘과 글로 보이되 남은 초는 읽지 않는다(AC13, AC33)
		const studentBox = room.phone.getByRole('textbox', { name: '채팅 입력' });
		await studentBox.fill('키보드 확인용 학생 글');
		await studentBox.press('Enter');
		const row = log.locator('li', { hasText: '키보드 확인용 학생 글' });
		await expect(row).toBeVisible();
		const pending = await pendingState(row, '[data-pending]');
		expect(pending, '공개 대기 표시가 있다').not.toBeNull();
		expect(pending!.text).toMatch(/초 뒤 공개/);
		expect(pending!.icon, '공개 대기 아이콘').toBe(true);
		expect(pending!.log, '새 글은 role="log"(polite) 안').toBe('polite');
		expect(pending!.spoken, '대기 중이라는 것만 글로 읽힌다').toBe('공개 대기');
		expect(pending!.countdownSilent, '남은 초는 낭독 자리 밖').toBe(true);
		await expectNoAxeViolations(prof, '학생 글이 있는 교수 채팅 탭');

		// 교수 입력 줄로 보낸다(AC14)
		await tabTo(prof, prof.getByRole('textbox', { name: '채팅 입력' }), issues);
		await prof.keyboard.type('키보드로 쓴 교수 글');
		await prof.keyboard.press('Enter');
		const mine = log.locator('li', { hasText: '키보드로 쓴 교수 글' });
		await expect(mine).toBeVisible();
		await expectInLog(mine);

		// 숨김 → 원문 보기 → 복원(AC15, AC18): 초점은 같은 줄의 바뀐 버튼으로
		const hide = prof.getByRole('button', { name: /^숨김: .+, 키보드 확인용 학생 글$/ });
		await tabBackTo(prof, hide, issues);
		await prof.keyboard.press('Enter');
		const restore = prof.getByRole('button', { name: /^복원: .+, 키보드 확인용 학생 글$/ });
		await expect(restore).toBeFocused();
		issues.push(...(await checkFocused(prof)));
		const hiddenRow = log.locator('li', { hasText: '숨김 처리됨' }); // 숨기면 본문 대신 숨김 표시가 보인다
		await expectIconAndText(hiddenRow.locator('[data-hidden]'), '숨김 처리됨');
		await expect(hiddenRow.locator('[data-hidden] > span > svg')).toHaveCount(1); // 버튼 아이콘이 아니라 숨김 표시의 아이콘(리뷰)
		const original = hiddenRow.getByRole('button', { name: /원문 보기/ });
		await tabTo(prof, original, issues, 5);
		await prof.keyboard.press('Enter');
		await expect(original).toHaveAttribute('aria-expanded', 'true');
		await expectNoAxeViolations(prof, '숨긴 글의 원문을 펼친 교수 채팅 탭');
		await tabBackTo(prof, restore, issues, 3);
		await prof.keyboard.press('Enter');
		await expect(hide).toBeFocused();
		issues.push(...(await checkFocused(prof)));

		// 다른 탭(메시지·자료 보내기)에서는 새 글을 읽지 않는다(plan 위험 6)
		const chatTab = prof.getByRole('tab', { name: /^채팅/ });
		await tabTo(prof, chatTab, issues);
		await prof.keyboard.press('ArrowRight');
		await prof.keyboard.press('ArrowRight'); // 퀴즈를 지난다(005 AC7)
		await expect(prof.getByRole('tab', { name: '메시지·자료 보내기' })).toHaveAttribute('aria-selected', 'true');
		expect(await prof.locator('[role="log"][aria-label="채팅"]').evaluate((el) => el.getAttribute('aria-live') === 'off' || !!el.closest('[hidden]'))).toBe(true);
		await prof.keyboard.press('ArrowLeft');
		await prof.keyboard.press('ArrowLeft');
		await expect(chatTab).toHaveAttribute('aria-selected', 'true');

		// 3단 모드(007 AC1, AC31)와 스위치(AC9, AC20): 화살표로 초점을 옮기고 Space로 고른다. 승인제·읽기 전용 모드도 아이콘과 글
		const freeMode = header.getByRole('radio', { name: '자유' });
		const approval = header.getByRole('radio', { name: '승인제' });
		const readOnly = header.getByRole('radio', { name: '읽기 전용' });
		await tabTo(prof, freeMode, issues);
		await prof.keyboard.press('ArrowRight');
		await expect(approval).toBeFocused();
		await expect(freeMode).toHaveAttribute('aria-checked', 'true'); // 지나가는 것만으로 바뀌지 않는다
		await prof.keyboard.press('Space');
		await expect(approval).toHaveAttribute('aria-checked', 'true');
		await expectIconAndText(prof.locator('[data-chat-mode]'), '승인제');
		await expectNoAxeViolations(prof, '승인제인 교수 수업 화면');
		await prof.keyboard.press('ArrowRight');
		await prof.keyboard.press('Space');
		await expect(readOnly).toHaveAttribute('aria-checked', 'true');
		await expectIconAndText(prof.locator('[data-chat-mode]'), '읽기 전용');
		await expectNoAxeViolations(prof, '읽기 전용인 교수 수업 화면');
		await prof.keyboard.press('Home');
		await prof.keyboard.press('Space');
		await expect(freeMode).toHaveAttribute('aria-checked', 'true');
		const onProjector = header.getByRole('switch', { name: '프로젝터에 채팅 표시' });
		await tabTo(prof, onProjector, issues);
		await prof.keyboard.press('Space');
		await expect(onProjector).toHaveAttribute('aria-checked', 'true');
		await tabAround(prof, issues, 80);

		// 프로젝터 채팅(AC20): 조작 없이 보이기만
		await tabTo(prof, prof.getByRole('button', { name: '프로젝터 화면 열기' }), issues);
		const popup = context.waitForEvent('page');
		await prof.keyboard.press('Enter');
		const projector = await popup;
		await projector.setViewportSize({ width: 1280, height: 720 });
		await noTransitions(projector);
		await expect(projector.getByRole('region', { name: '채팅' })).toContainText('키보드로 쓴 교수 글');
		await expectNoAxeViolations(projector, '채팅이 있는 프로젝터 화면');
		await projector.close();

		// 설정 탭: 채팅 시작 모드(AC31)
		await openCourse(prof, room.id, 'settings');
		await noTransitions(prof);
		await expectNoAxeViolations(prof, '채팅 시작 모드가 있는 설정 탭');
		const startMode = prof.getByRole('region', { name: '채팅 시작 모드' });
		await tabTo(prof, startMode.getByRole('radio', { name: '자유' }), issues);
		await prof.keyboard.press('ArrowRight'); // 승인제
		await expect(startMode.getByRole('radio', { name: '승인제' })).toBeChecked();
		await expect(startMode.getByRole('status')).toHaveText('저장했습니다.');
		await prof.keyboard.press('ArrowRight');
		await expect(startMode.getByRole('radio', { name: '읽기 전용' })).toBeChecked();
		await expect(startMode.getByRole('status')).toHaveText('저장했습니다.');

		// 회차 화면: 작성자 확인과 조회 기록
		await openCourse(prof, room.id, `sessions/${room.sessionId}`);
		await noTransitions(prof);
		await expectNoAxeViolations(prof, '작성자 확인·조회 기록이 있는 회차 화면');

		// 작성자 확인(AC24~AC27): 글은 화살표, 사유는 선택 칸, 확인 창은 취소에서 시작하고 닫히면 버튼으로 돌아온다
		const lookup = prof.getByRole('region', { name: '작성자 확인', exact: true });
		await tabTo(prof, lookup.getByRole('radio').first(), issues);
		await prof.keyboard.press('Space');
		await expect(lookup.getByRole('radio').first()).toBeChecked();
		const reason = lookup.getByRole('combobox', { name: /사유/ });
		await tabTo(prof, reason, issues, 5);
		// 선택 칸에는 Tab으로 닿는다. 안의 화살표 조작은 브라우저 기본 선택 칸의 것이다(macOS는 ↓가 목록을 연다)
		await reason.selectOption({ label: '협박·위해 예고' });
		await expect(confirmButton0(lookup)).toBeEnabled();
		const confirmButton = confirmButton0(lookup);
		await tabTo(prof, confirmButton, issues, 5);
		await prof.keyboard.press('Enter');
		const dialog = prof.getByRole('alertdialog');
		await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
		await expectNoAxeViolations(prof, '작성자 확인 창');
		await tabTo(prof, dialog.getByRole('button', { name: '작성자 확인' }), issues, 5);
		await prof.keyboard.press('Enter');
		await expect(lookup.locator('[data-lookup-result]')).toContainText('20245555');
		await expect(confirmButton).toBeFocused();
		issues.push(...(await checkFocused(prof)));
		const resultLive = await lookup.locator('[data-lookup-result]').evaluate((el) => !!el.closest('[role="status"]'));
		expect(resultLive, '결과는 상태 알림 자리에 있다').toBe(true);

		// 조회 기록(AC28): 한 줄이 생기고 다시 불러오기에 닿는다
		const history = prof.getByRole('region', { name: '조회 기록' });
		await expect(history.getByRole('listitem')).toHaveCount(1);
		await tabTo(prof, history.getByRole('button', { name: '다시 불러오기' }), issues);
		await expectNoAxeViolations(prof, '작성자를 확인한 뒤의 회차 화면');
		await tabAround(prof, issues, 120);

		// 390px: 회차 화면의 채팅 카드들이 가로로 넘치지 않는다
		await prof.setViewportSize(PHONE);
		await expectNoHorizontalScroll(prof, '회차 화면(390px)');
		// 카드 안의 스크롤 상자(글 목록 등)도 가로로 넘치지 않는다. 문서 너비 검사로는 잘린 부분이 잡히지 않는다(변형 검사)
		const innerOverflow = (page: Page, name: string, exact = false) =>
			page.getByRole('region', { name, exact }).evaluate((card) =>
				[card, ...card.querySelectorAll<HTMLElement>('*')]
					.filter((el) => el.scrollWidth - el.clientWidth > 1 && getComputedStyle(el).overflowX !== 'visible')
					.map((el) => `${el.tagName.toLowerCase()} ${el.scrollWidth - el.clientWidth}px`)
			);
		for (const name of ['작성자 확인', '조회 기록']) {
			expect(await innerOverflow(prof, name, name === '작성자 확인'), `회차 화면(390px) ${name}: 안쪽 가로 넘침`).toEqual([]);
		}
		await openCourse(prof, room.id, 'settings');
		await expectNoHorizontalScroll(prof, '설정 탭(390px)');
		expect(await innerOverflow(prof, '채팅 시작 모드'), '설정 탭(390px) 채팅 시작 모드: 안쪽 가로 넘침').toEqual([]);

		expect(unique(issues), '교수 채팅·관리 화면의 포커스 링·크기 문제').toEqual([]);
		await context.close();
		await room.context.close();
	});

	test('학생(390px): 키보드만으로 쓰기, 공개 대기·숨김·읽기 전용은 아이콘과 글, 새 글은 log 안', async ({ browser }) => {
		test.setTimeout(90_000);
		const issues: FocusIssue[] = [];
		const room = await chatClass(browser);
		const phone = room.phone;
		const log = phone.getByRole('log', { name: '채팅' });
		await expect(phone.getByRole('tab', { name: '채팅' })).toHaveAttribute('aria-selected', 'true'); // 처음은 채팅 탭
		await expect(log).toHaveAttribute('aria-live', 'polite');
		await expectNoAxeViolations(phone, '학생 채팅 탭');

		// 키보드로 쓰고 보낸다(AC2): 내 글은 바로 붙고 "곧 모두에게 보입니다"는 아이콘과 글
		await tabTo(phone, phone.getByRole('textbox', { name: '채팅 입력' }), issues);
		await phone.keyboard.type('키보드로 쓴 학생 글');
		await tabTo(phone, phone.getByRole('button', { name: '보내기' }), issues, 5);
		await phone.keyboard.press('Enter');
		const mine = log.locator('li', { hasText: '키보드로 쓴 학생 글' });
		await expect(mine).toBeVisible();
		const soon = await mine.evaluate((li) => {
			const node = [...li.querySelectorAll('span')].find((e) => e.textContent?.trim() === '곧 모두에게 보입니다');
			return node ? { icon: !!node.querySelector('svg'), log: li.closest('[role="log"]')?.getAttribute('aria-live') ?? null } : null;
		});
		expect(soon, '"곧 모두에게 보입니다"가 있다').not.toBeNull();
		expect(soon!.icon, '공개 대기 아이콘').toBe(true);
		expect(soon!.log, '내 글은 role="log"(polite) 안').toBe('polite');
		await expectNoAxeViolations(phone, '내 글을 보낸 학생 채팅 탭');

		// 교수 글은 log 안에 들어온다(새 글 낭독)
		const posted = await room.api.post(room.chatUrl, { data: { body: '교수가 보낸 새 글', client_key: `a11y-${Date.now()}` } });
		expect(posted.status(), await posted.text()).toBe(201);
		const fromProf = log.locator('li', { hasText: '교수가 보낸 새 글' });
		await expect(fromProf).toBeVisible();
		await expectInLog(fromProf);

		// 교수가 숨기면 내 글 자리에 아이콘과 글로 숨김 안내(AC17)
		const listed = (await (await room.api.get(`${room.base}/chat/messages`)).json()).messages as { id: number; body: string }[];
		const id = listed.find((m) => m.body === '키보드로 쓴 학생 글')?.id;
		expect(id, '숨길 학생 글을 찾았다').toBeTruthy();
		expect((await room.api.post(`${room.base}/chat/${id}/hide`)).ok()).toBe(true);
		await expectIconAndText(log.locator('[data-hidden]'), '이 글이 숨겨졌습니다.');
		await expect(log.locator('[data-hidden] > span > svg')).toHaveCount(1);

		// 읽기 전용(AC9): 안내는 상태 알림 자리에 아이콘과 글, 입력과 보내기는 막힌다
		expect((await room.api.put(`${room.base}/chat-settings`, { data: { mode: 'read_only' } })).ok()).toBe(true);
		const notice = phone.getByText('교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.');
		await expectIconAndText(phone.getByRole('status').locator('p', { hasText: '읽기 전용' }), '읽기 전용');
		expect(await notice.evaluate((el) => !!el.closest('[role="status"]')), '읽기 전용 안내는 상태 알림 자리에 있다').toBe(true);
		await expect(phone.getByRole('textbox', { name: '채팅 입력' })).toHaveAttribute('readonly', '');
		await expect(phone.getByRole('button', { name: '보내기' })).toHaveAttribute('aria-disabled', 'true');
		await expectNoAxeViolations(phone, '읽기 전용인 학생 채팅 탭');
		// 띄어쓰기 없는 긴 글도 가로로 넘치지 않는다(리뷰)
		const long = 'ㅋ'.repeat(90) + 'https://example.com/' + 'a'.repeat(90); // 200자 안
		expect((await room.api.post(room.chatUrl, { data: { body: long, client_key: `a11y-long-${Date.now()}` } })).status()).toBe(201);
		await expect(log.getByText(long)).toBeVisible();
		await expectNoHorizontalScroll(phone, '학생 채팅 탭(390px)');

		// 자료 탭에서는 새 글을 읽지 않는다(plan 위험 6). 탭은 화살표로 옮긴다
		await tabTo(phone, phone.getByRole('tab', { name: '채팅' }), issues);
		await phone.keyboard.press('ArrowRight');
		await expect(phone.getByRole('tab', { name: /^자료/ })).toHaveAttribute('aria-selected', 'true');
		expect(await phone.locator('[role="log"][aria-label="채팅"]').evaluate((el) => el.getAttribute('aria-live') === 'off' || !!el.closest('[hidden]'))).toBe(true);
		await phone.keyboard.press('ArrowLeft');
		await expect(log).toHaveAttribute('aria-live', 'polite');
		await tabAround(phone, issues, 40);

		expect(unique(issues), '학생 채팅 탭의 포커스 링·크기 문제').toEqual([]);
		await room.context.close();
	});
});

test.describe('005 퀴즈 (AC30)', () => {
	const LIVE = '[role="status"], [role="alert"], [role="log"], [aria-live="polite"], [aria-live="assertive"]';

	/** 진행 중 회차(출석은 건너뜀), 명단 학생 하나, 준비된 퀴즈. 학생은 자기 컨텍스트로 들어와 둔다. */
	async function quizClass(browser: Browser, prefix: string, quizzes: object[] = []) {
		const one = student(prefix, '박지우', '20246666');
		const room = await classroomWith([one], `접근성 퀴즈 ${Date.now()}`);
		const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '11주차' } })).json();
		const base = `/api/classrooms/${room.id}/sessions/${session.id}`;
		const made: { id: number; prompt: string; choices: { id: number; label: string }[] }[] = [];
		for (const q of quizzes) {
			const res = await room.api.post(`${base}/quizzes`, { data: q });
			expect(res.status(), await res.text()).toBe(201);
			made.push((await res.json()).quiz);
		}
		const upload = await room.api.put(`${base}/deck?filename=deck.zip`, { headers: { 'Content-Type': 'application/zip' }, data: readFileSync(DECK_ZIP) });
		expect(upload.status(), await upload.text()).toBe(200);
		expect((await room.api.post(`${base}/start`)).status()).toBe(200);
		await skipAttendance(room.api, room.id, session.id);
		const run = async (id: number, action: string) => expect((await room.api.post(`${base}/quizzes/${id}/${action}`)).status()).toBe(200);
		const enterAs = async (viewport = PHONE) => {
			const context = await browser.newContext({ viewport });
			const phone = await context.newPage();
			await requestCode(phone, room.token, one.email);
			await typeCode(phone, await lastCode(one.email));
			await phone.getByRole('button', { name: '확인하고 입장' }).click();
			await expect(phone.getByTitle('수업 슬라이드')).toBeVisible();
			await noTransitions(phone);
			return { phone, context };
		};
		return { ...room, sessionId: session.id as number, base, made, run, enterAs };
	}

	/** 상태는 색만이 아니라 아이콘과 글로 보인다. */
	async function expectIconAndText(node: Locator, text: string | RegExp) {
		await expect(node).toBeVisible();
		await expect(node).toContainText(text);
		expect(await node.locator('svg').count(), `${text}: 아이콘이 있다`).toBeGreaterThan(0);
	}

	async function tabBackTo(page: Page, target: Locator, issues: FocusIssue[], max = 30) {
		for (let i = 0; i < max; i++) {
			await page.keyboard.press('Shift+Tab');
			issues.push(...(await checkFocused(page)));
			if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
		}
		throw new Error(`Shift+Tab을 ${max}번 눌러도 닿지 않았습니다: ${target}`);
	}

	/** 낭독 자리(`[data-quiz-announce]`, 카드 상태 줄)에 쓰인 글을 차례로 모은다. 비웠다 쓰는 것은 한 번으로 센다. */
	async function recordSpeech(page: Page) {
		await page.evaluate(() => {
			const w = window as unknown as { __spoken: string[] };
			w.__spoken = [];
			const last = new WeakMap<Element, string>();
			const watch = (el: Element) => {
				const take = () => {
					const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
					if (text && last.get(el) !== text) w.__spoken.push(text);
					last.set(el, text);
				};
				new MutationObserver(take).observe(el, { subtree: true, childList: true, characterData: true });
				take();
			};
			watch(document.querySelector('[data-quiz-announce]')!);
			// 카드는 나중에 생기므로 body에서 상태 줄(role=status)이 생기는 대로 본다
			const seen = new WeakSet<Element>();
			const scan = () => document.querySelectorAll('[data-quiz-card] [role="status"]').forEach((el) => !seen.has(el) && (seen.add(el), watch(el)));
			scan();
			new MutationObserver(scan).observe(document.body, { subtree: true, childList: true });
		});
		return () => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
	}

	const LONG = 'ㄱ'.repeat(100);

	test('학생(390px): 키보드만으로 고르고 답하며, 마감·결과에서도 초점이 남고, 상태는 아이콘과 글, 낭독은 한 번씩', async ({ browser }) => {
		test.setTimeout(180_000);
		const issues: FocusIssue[] = [];
		const room = await quizClass(browser, 'a11y-quiz-s', [
			{ kind: 'choice', prompt: '안전한 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 0 },
			{ kind: 'choice', prompt: '멱등하지 않은 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 1 },
			{ kind: 'choice', prompt: '가장 알맞은 것은?', choices: ['가', '나'], correct: 0 },
			{ kind: 'short', prompt: '우리나라의 수도는?' },
			{ kind: 'choice', prompt: '아주 긴 문제 '.repeat(25).trim(), choices: [LONG, LONG.replace(/ㄱ/g, 'ㄴ')], correct: 0 }
		]);
		const [right, wrong, silent, short, long] = room.made;
		const { phone, context } = await room.enterAs();
		const card = phone.locator('[data-quiz-card]');
		const heading = card.getByRole('heading', { name: '퀴즈' });
		const spoken = await recordSpeech(phone);
		const submit = card.getByRole('button', { name: /^답 (내기|바꾸기)$/ });

		// 열림: 선택지는 한 묶음(라디오 그룹)이고 문제가 이름이다. Tab으로 들어가 화살표로 고르고 Enter로 낸다
		await room.run(right.id, 'open');
		const group = card.getByRole('group', { name: '안전한 메서드는?' });
		await expect(group).toBeVisible();
		await expectNoAxeViolations(phone, '열린 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '열린 학생 퀴즈 카드(390px)');
		await tabTo(phone, card.getByRole('radio').first(), issues);
		await phone.keyboard.press('ArrowDown'); // POST
		await phone.keyboard.press('ArrowUp'); // GET
		await expect(card.getByRole('radio', { name: 'GET' })).toBeChecked();
		await tabTo(phone, submit, issues, 5);
		await phone.keyboard.press('Enter');
		await expect(card.getByRole('radio', { name: /^GET.*내 답/ })).toBeChecked();
		await expectIconAndText(card.getByRole('radio', { name: /^GET.*내 답/ }).locator('xpath=ancestor::label'), '내 답');
		await expect(card.locator('[data-quiz-count]')).toHaveCount(0); // 객관식에는 글자 수 줄이 없다
		await expectIconAndText(card.locator('[data-quiz-status]'), '답을 냈습니다. 마감 전까지 바꿀 수 있습니다.'); // 열림 상태의 답 낸 줄도 아이콘과 글

		// 마감: 선택지에 초점이 있어도 사라지지 않고 카드 제목으로 옮겨진다(초점이 body로 떨어지지 않는다)
		await card.getByRole('radio', { name: /^GET/ }).focus();
		await room.run(right.id, 'close');
		await expect(card.locator('[data-quiz-status]')).toHaveText('퀴즈가 마감되었습니다.');
		await expect(heading).toBeFocused();
		await expectIconAndText(card.locator('[data-quiz-status]'), '퀴즈가 마감되었습니다.'); // 마감 상태는 아이콘과 글
		await expect(submit).toHaveAttribute('aria-disabled', 'true');
		await expectNoAxeViolations(phone, '마감된 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '마감된 학생 퀴즈 카드(390px)');

		// 결과: 초점이 흐린 버튼에 있었으면 카드 제목으로 옮겨진다. 정답·맞았습니다는 아이콘과 글
		await tabTo(phone, submit, issues, 5);
		await room.run(right.id, 'show');
		await expectIconAndText(card.locator('[data-quiz-correct]'), '정답: GET');
		await expectIconAndText(card.locator('[data-quiz-verdict]'), '맞았습니다');
		await expectIconAndText(card.locator('[data-quiz-mine]'), '내 답: GET');
		await expect(heading).toBeFocused();
		await expectNoAxeViolations(phone, '맞은 결과 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '맞은 결과 학생 퀴즈 카드(390px)');
		const firstRound = await spoken(); // 첫 퀴즈(열림→답→마감→결과)까지 읽힌 글을 그때 한 번 받아 둔다

		// 결과 카드에서 Tab으로 닿는 요소(없으면 채팅 탭 등 다음 요소)도 링과 크기를 본다
		for (let i = 0; i < 3; i++) {
			await phone.keyboard.press('Tab');
			issues.push(...(await checkFocused(phone)));
		}

		// 틀린 답, 답 없음
		await room.run(wrong.id, 'open');
		await expect(card.getByRole('group', { name: '멱등하지 않은 메서드는?' })).toBeVisible();
		await tabTo(phone, card.getByRole('radio').first(), issues);
		await phone.keyboard.press('ArrowDown');
		await phone.keyboard.press('ArrowDown'); // PUT
		await tabTo(phone, submit, issues, 5);
		await phone.keyboard.press('Enter');
		await expect(card.getByRole('radio', { name: /^PUT.*내 답/ })).toBeChecked();
		await room.run(wrong.id, 'close');
		await room.run(wrong.id, 'show');
		await expectIconAndText(card.locator('[data-quiz-verdict]'), '틀렸습니다');
		await expectNoAxeViolations(phone, '틀린 결과 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '틀린 결과 학생 퀴즈 카드(390px)');
		await room.run(silent.id, 'open');
		await expect(card.getByRole('group', { name: '가장 알맞은 것은?' })).toBeVisible();
		await room.run(silent.id, 'close');
		await room.run(silent.id, 'show');
		await expect(card.locator('[data-quiz-none]')).toHaveText('답을 내지 않았습니다.');
		await expect(card.locator('[data-quiz-verdict]')).toHaveCount(0);
		await expectNoAxeViolations(phone, '답 없음 결과 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '답 없음 결과 학생 퀴즈 카드(390px)');

		// 단답: 글자 수 줄은 알림 자리가 아니고(쓸 때마다 읽지 않는다), 키보드로 쓰고 Enter로 낸다
		await room.run(short.id, 'open');
		const box = card.getByRole('textbox', { name: '우리나라의 수도는?' });
		await expect(box).toBeVisible();
		await tabTo(phone, box, issues);
		await phone.keyboard.type('서울');
		const counter = card.locator('[data-quiz-count]');
		await expect(counter).toHaveText('98자 남음');
		expect(await counter.evaluate((el, live) => el.closest(live) === null, LIVE), '글자 수는 알림 자리 밖').toBe(true);
		await expect(box).toHaveAttribute('aria-describedby', /count/);
		await phone.keyboard.press('Enter');
		await expect(card.locator('[data-quiz-mine]')).toContainText('서울');
		await expectIconAndText(card.locator('[data-quiz-mine]'), '내 답: 서울');
		await expectNoAxeViolations(phone, '답을 낸 단답 카드');
		await expectNoHorizontalScroll(phone, '답을 낸 단답 카드(390px)');
		await room.run(short.id, 'close');
		await room.run(short.id, 'show');
		await expect(card).toContainText('응답 1명');
		await expect(card).toContainText('내 답: 서울');
		await expectNoAxeViolations(phone, '단답 결과 학생 퀴즈 카드');
		await expectNoHorizontalScroll(phone, '단답 결과 학생 퀴즈 카드(390px)');

		// 100자 선택지와 긴 문제도 390px에서 가로로 넘치지 않는다(열림·마감·결과)
		await room.run(long.id, 'open');
		await expect(card.getByRole('radio')).toHaveCount(2);
		await expectNoHorizontalScroll(phone, '긴 선택지 열린 카드');
		await expectNoAxeViolations(phone, '긴 선택지 열린 카드');
		await room.run(long.id, 'close');
		await expect(card.locator('[data-quiz-status]')).toHaveText('퀴즈가 마감되었습니다.');
		await expectNoHorizontalScroll(phone, '긴 선택지 마감 카드');
		await room.run(long.id, 'show');
		await expect(card.locator('[data-quiz-correct]')).toBeVisible();
		await expectNoHorizontalScroll(phone, '긴 선택지 결과 카드');
		await expectNoAxeViolations(phone, '긴 선택지 결과 카드');

		// 낭독: 앞의 두 퀴즈(맞은 쪽)에서 열림·답·마감·결과가 각각 정확히 한 번씩 읽힌다
		const said = await spoken();
		expect(firstRound[0]).toBe('퀴즈가 열렸습니다.');
		expect(firstRound.filter((t) => t === '퀴즈가 열렸습니다.')).toHaveLength(1);
		expect(firstRound.filter((t) => t.startsWith('답을 냈습니다.'))).toHaveLength(1);
		expect(firstRound.filter((t) => t === '퀴즈가 마감되었습니다.')).toHaveLength(1);
		expect(firstRound.filter((t) => t === '결과가 공개되었습니다. 맞았습니다.')).toHaveLength(1);
		expect(firstRound.indexOf('퀴즈가 열렸습니다.')).toBeLessThan(firstRound.findIndex((t) => t.startsWith('답을 냈습니다.')));
		expect(firstRound.findIndex((t) => t.startsWith('답을 냈습니다.'))).toBeLessThan(firstRound.indexOf('퀴즈가 마감되었습니다.'));
		expect(firstRound.indexOf('퀴즈가 마감되었습니다.')).toBeLessThan(firstRound.indexOf('결과가 공개되었습니다. 맞았습니다.'));
		expect(said.join('|'), '응답 수나 글자 수 숫자는 읽지 않는다').not.toMatch(/\d+명|\d+자 남음/);
		// 틀림·답 없음·단답 결과도 각각 한 번씩 읽힌다
		expect(said.filter((t) => t === '결과가 공개되었습니다. 틀렸습니다.')).toHaveLength(1);
		expect(said.filter((t) => t === '결과가 공개되었습니다. 답을 내지 않았습니다.'), '답 없는 퀴즈 둘(가장 알맞은 것은?, 긴 선택지)').toHaveLength(2);
		expect(said.filter((t) => t === '결과가 공개되었습니다.')).toHaveLength(1);

		expect(unique(issues), '학생 퀴즈 카드의 포커스 링·크기 문제').toEqual([]);
		await context.close();
	});

	test('교수: 키보드만으로 관리 페이지에서 퀴즈 만들기 → 수업 화면에서 열기·마감·결과 보이기·내리기, 프로젝터 카드 점검', async ({ browser }) => {
		test.setTimeout(180_000);
		const issues: FocusIssue[] = [];
		const room = await quizClass(browser, 'a11y-quiz-p');
		const { phone, context: phoneContext } = await room.enterAs();
		const profContext = await browser.newContext({ viewport: DESKTOP });
		const admin = await profContext.newPage();
		await admin.goto('/api/auth/github/login');
		await admin.waitForURL('**/courses');
		await openCourse(admin, room.id, `sessions/${room.sessionId}`);
		await noTransitions(admin);

		// 1) 관리 페이지: 키보드만으로 객관식과 단답을 만든다(AC1~AC3). 작은 단추와 정답 라디오의 크기·링을 지나가며 본다
		const card = admin.locator('section', { has: admin.getByRole('heading', { name: '퀴즈', exact: true }) });
		await tabTo(admin, card.getByRole('button', { name: '퀴즈 만들기' }), issues, 120);
		await admin.keyboard.press('Enter');
		const form = card.getByRole('form', { name: '새 퀴즈' });
		await expect(form.getByRole('textbox', { name: '문제' })).toBeFocused();
		await admin.keyboard.type('안전한 HTTP 메서드는?');
		await tabTo(admin, form.getByRole('textbox', { name: '선택지 1' }), issues);
		await admin.keyboard.type('GET');
		await tabTo(admin, form.getByRole('textbox', { name: '선택지 2' }), issues);
		await admin.keyboard.type('POST');
		await tabTo(admin, form.getByRole('radio', { name: /^1\. GET$/ }), issues);
		await admin.keyboard.press('Space');
		await expect(form.getByRole('radio', { name: /^1\. GET$/ })).toBeChecked();
		await expectNoAxeViolations(admin, '관리 페이지 퀴즈 만들기 폼');
		await tabTo(admin, form.getByRole('button', { name: '저장' }), issues);
		await admin.keyboard.press('Enter');
		const adminItems = card.getByRole('list', { name: '퀴즈 목록' }).getByRole('listitem');
		await expect(adminItems).toHaveCount(1);
		await tabTo(admin, card.getByRole('button', { name: '퀴즈 만들기' }), issues, 60);
		await admin.keyboard.press('Enter');
		const shortForm = card.getByRole('form', { name: '새 퀴즈' });
		await tabTo(admin, shortForm.getByRole('radio', { name: '객관식' }), issues);
		await admin.keyboard.press('ArrowRight'); // 단답
		await expect(shortForm.getByRole('radio', { name: '단답' })).toBeChecked();
		await tabTo(admin, shortForm.getByRole('textbox', { name: '문제' }), issues);
		await admin.keyboard.type('우리나라의 수도는?');
		await tabTo(admin, shortForm.getByRole('button', { name: '저장' }), issues);
		await admin.keyboard.press('Enter');
		await expect(adminItems).toHaveCount(2);
		await expectNoAxeViolations(admin, '퀴즈를 만든 관리 페이지');

		// 2) 수업 화면(교수)과 프로젝터
		const teacher = await profContext.newPage();
		await teacher.goto(`/courses/${room.id}/live`);
		await noTransitions(teacher);
		const projector = await (await browser.newContext({ viewport: { width: 1920, height: 1080 } })).newPage();
		await projector.goto('/api/auth/github/login');
		await projector.waitForURL('**/courses');
		await projector.goto(`/courses/${room.id}/projector`);
		await noTransitions(projector);
		await tabTo(teacher, teacher.getByRole('tab', { name: /^채팅/ }), issues, 60);
		await teacher.keyboard.press('ArrowRight');
		await expect(teacher.getByRole('tab', { name: '퀴즈' })).toHaveAttribute('aria-selected', 'true');
		const panel = teacher.getByRole('tabpanel', { name: '퀴즈' });
		const items = panel.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
		await expect(items).toHaveCount(2);
		const first = items.nth(0);
		const badge = first.locator('.badge', { hasText: /준비됨|열림|마감됨/ });
		await expectIconAndText(badge, '준비됨');
		await expectNoAxeViolations(teacher, '교수 퀴즈 탭(준비됨)');

		// 3) 열기(Enter): 초점은 마감으로. 학생 답이 들어와 숫자가 바뀌어도 초점이 남고, 숫자는 알림 자리가 아니다(AC30)
		await tabTo(teacher, first.getByRole('button', { name: '열기' }), issues, 60);
		await teacher.keyboard.press('Enter');
		await expect(first.getByRole('button', { name: '마감' })).toBeFocused();
		await expectIconAndText(badge, '열림');
		const countLine = first.getByText(/응답 \d+명 \/ 접속 \d+명/);
		expect(await countLine.evaluate((el, live) => el.closest(live) === null, LIVE), '응답 수는 알림 자리 밖').toBe(true);
		await expectNoAxeViolations(teacher, '교수 퀴즈 탭(열림)');
		await expect(projector.getByRole('region', { name: '퀴즈' })).toBeVisible({ timeout: 5_000 });
		await expectNoAxeViolations(projector, '프로젝터(열림)');
		const listed = (await (await room.api.get(`${room.base}/quizzes`)).json()).quizzes as { id: number; choices: { id: number }[] }[];
		const answered = await phone.evaluate(
			async ([url, body]) => (await fetch(url as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).status,
			[`/api/class/${room.id}/sessions/${room.sessionId}/quizzes/${listed[0].id}/answers`, { choice_id: listed[0].choices[0].id, client_key: `a11y-${Date.now()}` }] as const
		);
		expect(answered).toBe(201);
		await expect(first).toContainText('응답 1명 / 접속 1명');
		await expect(first.getByRole('button', { name: '마감' })).toBeFocused(); // 숫자가 바뀌어도 초점이 남는다

		// 4) 마감(Enter) → 확인 창(초점은 취소) → Tab → 마감(Enter) → 초점은 결과 접기
		await teacher.keyboard.press('Enter');
		const dialog = teacher.getByRole('alertdialog');
		await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
		await expectNoAxeViolations(teacher, '마감 확인 창');
		await teacher.keyboard.press('Tab');
		await expect(dialog.getByRole('button', { name: '마감' })).toBeFocused();
		issues.push(...(await checkFocused(teacher)));
		await teacher.keyboard.press('Enter');
		await expect(dialog).toHaveCount(0);
		await expect(first.getByRole('button', { name: '결과 접기' })).toBeFocused();
		await expectIconAndText(badge, '마감됨');
		await expectNoAxeViolations(teacher, '교수 퀴즈 탭(마감, 결과 펼침)');
		await expect(projector.getByRole('region', { name: '퀴즈' })).toContainText('마감되었습니다', { timeout: 5_000 });
		await expectIconAndText(projector.getByRole('region', { name: '퀴즈' }).locator('p', { hasText: '마감되었습니다' }), '마감되었습니다');
		await expectNoAxeViolations(projector, '프로젝터(마감)');

		// 5) 결과 보이기(Enter) → 내리기(Enter): Shift+Tab으로 거꾸로 닿는다
		await tabBackTo(teacher, first.getByRole('button', { name: '결과 보이기' }), issues);
		await teacher.keyboard.press('Enter');
		await expect(first).toContainText('결과 공개');
		await expect(projector.getByRole('region', { name: '퀴즈' }).locator('[data-quiz-correct]')).toBeVisible({ timeout: 5_000 });
		await expectNoAxeViolations(projector, '프로젝터(결과)');
		await expectNoAxeViolations(teacher, '교수 퀴즈 탭(결과 공개)');
		await tabTo(teacher, first.getByRole('button', { name: '내리기' }), issues, 10);
		await teacher.keyboard.press('Enter');
		await expect(first).not.toContainText('결과 공개');
		await expect(projector.getByRole('region', { name: '퀴즈' })).toHaveCount(0, { timeout: 5_000 });

		expect(unique(issues), '관리 페이지와 교수 퀴즈 탭의 포커스 링·크기 문제').toEqual([]);
		await phoneContext.close();
		await profContext.close();
	});
});
