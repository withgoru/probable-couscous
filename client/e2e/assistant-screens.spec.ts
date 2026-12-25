import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { addAssistant, enterAsAssistant, taEmail, watchDenied } from './assistant-helpers';
import { expectNoAxeViolations, expectNoHorizontalScroll, expectTargets44, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 007 T026·T027·T028: 조교 대기·수업·출석 화면을 실제 서버에서 돌린다.
// 입장(이메일·코드) → 대기 화면 → 교수가 수업을 시작하면 새로 고치지 않고 수업 화면으로 → 종료하면 대기 화면으로 → 지난 회차 출석 화면.
// 접근성: axe 위반 0, 390px 가로 넘침 0, 44px, 키보드·포커스 링. 조교 화면이 받은 응답 중 401·403은 0건(plan 위험 8).
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };

let contexts: BrowserContext[] = [];
test.afterEach(async () => {
	await Promise.all(contexts.map((c) => c.close()));
	contexts = [];
});
async function open(browser: Browser, viewport: { width: number; height: number }) {
	const context = await browser.newContext({ viewport });
	contexts.push(context);
	return context.newPage();
}
async function professorPage(browser: Browser, path: string, viewport: { width: number; height: number }) {
	const page = await open(browser, viewport);
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return page;
}
async function enterStudent(page: Page, token: string, email: string) {
	await requestCode(page, token, email);
	await typeCode(page, await lastCode(email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByRole('log', { name: '채팅' })).toBeVisible();
	await noTransitions(page);
}

test('조교 대기 → 수업 시작 자동 전환 → 수업 화면 → 종료 시 대기 복귀 → 회차 출석 화면, 접근성 (007 T026·T027·T028)', async ({ browser }) => {
	test.setTimeout(180_000);
	const kid = student('ta-flow', '한지민', '20241212');
	const room = await classroomWith([kid], `조교 화면 ${Date.now()}`);
	const first = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '10주차' } })).json();
	const second = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '11주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${first.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, first.id);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${first.id}/end`)).status()).toBe(200);
	const email = taEmail('flow');
	const ta = await addAssistant(room, '김조교', email);

	const page = await open(browser, PHONE);
	await noTransitions(page);
	const net = watchDenied(page);
	// 대기 ↔ 수업 ↔ 출석 화면을 오가도 수업 연결은 하나다(레이아웃이 연결을 쥔다). 화면을 옮길 때마다 다시 열지 않는다
	const sockets: string[] = [];
	page.on('websocket', (ws) => ws.url().includes('/ws/class/') && sockets.push(ws.url()));
	await enterAsAssistant(page, room.id, ta.token, email);

	// 1) 대기 화면: 진행 중인 수업이 없다는 안내와 지난 회차 출석 현황 링크. 로그아웃·교수 화면 길은 없다
	await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}$`));
	await expect(page.getByRole('heading', { level: 1, name: '진행 중인 수업이 없습니다.' })).toBeVisible();
	const past = page.getByRole('list', { name: '회차별 출석 현황' });
	await expect(past.getByRole('link', { name: '10주차' })).toBeVisible();
	await noTransitions(page);
	await expect(page.getByRole('button', { name: /로그아웃|나가기/ })).toHaveCount(0);
	await expect(page.getByText(/로그아웃/)).toHaveCount(0);
	await expectNoAxeViolations(page, '조교 대기 화면(390px)');
	await expectNoHorizontalScroll(page, '조교 대기 화면(390px)');
	await expectTargets44(page, '조교 대기 화면');
	const waitFocus: FocusIssue[] = [];
	await page.locator('body').click({ position: { x: 1, y: 1 } });
	await tabTo(page, past.getByRole('link', { name: '10주차' }), waitFocus);
	expect(unique(waitFocus), '대기 화면의 포커스 링').toEqual([]);

	// 2) 교수가 수업을 시작하면 새로 고치지 않아도 수업 화면으로 바뀐다(AC24)
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/start`)).status()).toBe(200);
	await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}/live$`), { timeout: 5_000 });
	await expect(page.getByRole('heading', { level: 1, name: '11주차' })).toBeVisible();
	await noTransitions(page);

	// 3) 수업 화면: 출석(코드 상자 없음)·채팅·퀴즈·보내기. 교수 전용은 없다
	await expect(page.getByText(/출석 \d+ \/ \d+/).first()).toBeVisible();
	await expect(page.getByRole('region', { name: '출석코드' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: '5분 연장' })).toBeVisible();
	await expect(page.getByRole('radiogroup', { name: '채팅 모드' })).toBeVisible();
	await expect(page.getByRole('switch', { name: '프로젝터에 채팅 표시' })).toBeVisible();
	for (const name of [/수업 종료/, /수업 시작/, /프로젝터 화면 열기/, /초대/, /로그아웃/, /더보기/, /작성자 확인/]) {
		await expect(page.getByRole('button', { name }), String(name)).toHaveCount(0);
		await expect(page.getByRole('link', { name }), String(name)).toHaveCount(0);
	}
	await expect(page.locator('iframe')).toHaveCount(0);
	await expectNoAxeViolations(page, '조교 수업 화면(390px)');
	await expectNoHorizontalScroll(page, '조교 수업 화면(390px)');
	await expectTargets44(page, '조교 수업 화면');

	// 3-a) 5분 연장 → 출석 마감(확인 창) → 출석 다시 받기: 서버가 조교의 조작을 받는다
	await page.getByRole('button', { name: '5분 연장' }).click();
	await expect.poll(async () => (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${second.id}/attendance`)).json()).started).toBe(true);
	await page.getByRole('button', { name: '출석 마감' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('출석을 마감할까요?');
	await expectNoAxeViolations(page, '조교 출석 마감 확인 창');
	await dialog.getByRole('button', { name: '출석 마감' }).click();
	await expect(page.getByRole('button', { name: '출석 다시 받기' })).toBeVisible();
	await expect(page.getByText(/출석 마감 · 출석/)).toBeVisible();

	// 3-b) 키보드 순서와 포커스 링(44px 이상)
	const liveFocus: FocusIssue[] = [];
	await page.locator('body').click({ position: { x: 1, y: 1 } });
	await tabTo(page, page.getByRole('button', { name: '출석 다시 받기' }), liveFocus);
	await tabTo(page, page.getByRole('radio', { name: '자유' }), liveFocus);
	await tabTo(page, page.getByRole('switch', { name: '프로젝터에 채팅 표시' }), liveFocus);
	await tabTo(page, page.getByRole('link', { name: '출석 현황' }), liveFocus);
	await tabTo(page, page.getByRole('tab', { name: /^채팅/ }), liveFocus);
	expect(unique(liveFocus), '수업 화면의 포커스 링').toEqual([]);

	// 3-c) 1280px 노트북 폭에서도 같다
	await page.setViewportSize(LAPTOP);
	await expectNoAxeViolations(page, '조교 수업 화면(1280px)');
	await expectNoHorizontalScroll(page, '조교 수업 화면(1280px)');
	await page.setViewportSize(PHONE);

	// 4) 수업이 끝나면 운영 조작이 닫히고 대기 화면으로 돌아간다. 방금 끝난 회차가 목록에 있다
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/end`)).status()).toBe(200);
	await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}$`), { timeout: 5_000 });
	await expect(page.getByRole('heading', { level: 1, name: '진행 중인 수업이 없습니다.' })).toBeVisible();
	await expect(page.getByRole('list', { name: '회차별 출석 현황' }).getByRole('link', { name: '11주차' })).toBeVisible();

	// 5) 지난 회차 출석 화면: 현황 표·수기 보정만. 작성자 확인·채팅 기록·공개·퀴즈·로그아웃은 없다(AC26, AC28)
	await page.getByRole('list', { name: '회차별 출석 현황' }).getByRole('link', { name: '10주차' }).click();
	await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}/sessions/${first.id}$`));
	await expect(page.getByRole('heading', { level: 1, name: '10주차' })).toBeVisible();
	const table = page.getByRole('table', { name: '출석 현황' });
	await expect(table).toContainText('20241212');
	await expect(table).toContainText('한지민');
	await noTransitions(page);
	await expect(page.getByText(/작성자 확인|조회 기록|채팅 기록|수업 후 공개|퀴즈|로그아웃/)).toHaveCount(0);
	await expectNoAxeViolations(page, '조교 회차 출석 화면(390px)');
	await expectNoHorizontalScroll(page, '조교 회차 출석 화면(390px)');
	await expectTargets44(page, '조교 회차 출석 화면');
	// 키보드 순서와 포커스 링: 조교 화면으로 → 다시 불러오기 → 상태 거르기 → 수기 보정 단추
	const sessionFocus: FocusIssue[] = [];
	await page.locator('body').click({ position: { x: 1, y: 1 } });
	await tabTo(page, page.getByRole('link', { name: '조교 화면으로' }), sessionFocus);
	await tabTo(page, page.getByRole('button', { name: '다시 불러오기' }), sessionFocus);
	await tabTo(page, page.getByRole('group', { name: '상태로 거르기' }).getByRole('button').first(), sessionFocus);
	await tabTo(page, page.getByRole('button', { name: '출석으로 바꾸기: 한지민' }), sessionFocus);
	expect(unique(sessionFocus), '회차 출석 화면의 포커스 링').toEqual([]);
	await page.getByRole('button', { name: '출석으로 바꾸기: 한지민' }).click(); // 수기 보정(AC26)
	await expect(table.getByText('출석 (수기)')).toBeVisible();
	const back = page.getByRole('link', { name: '조교 화면으로' });
	await expect(back).toBeVisible();
	await back.click();
	await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}$`));

	// 6) 조교 화면의 네트워크 응답 중 거절(401·403)은 0건, 수업 연결은 처음부터 끝까지 하나
	net.stop();
	expect(net.denied, '조교 화면이 받은 401·403 응답').toEqual([]);
	expect(sockets, '화면을 옮겨도 수업 연결은 하나').toHaveLength(1);
	expect(sockets[0]).toContain('as=assistant');
});

const NEUTRAL = '닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다.';

test('승인제 전체 흐름을 조교가 운영한다: 승인·동시 승인·모드 전환·복원 규칙·종료 후 비공개, 대기 N 배지 (007 T026·T028)', async ({ browser }) => {
	test.setTimeout(300_000);
	const han = student('ta-appr-a', '한지민', '20241111');
	const lee = student('ta-appr-b', '이서준', '20242222');
	const room = await classroomWith([han, lee], `조교 승인제 ${Date.now()}`);
	expect((await room.api.put(`/api/classrooms/${room.id}/chat-start-mode`, { data: { mode: 'approval' } })).status()).toBe(200);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '12주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;
	const email = taEmail('appr');
	const ta = await addAssistant(room, '박조교', email);

	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, { width: 1280, height: 720 });
	const assistant = await open(browser, LAPTOP);
	const net = watchDenied(assistant);
	await enterAsAssistant(assistant, room.id, ta.token, email);
	await expect(assistant).toHaveURL(new RegExp(`/assistant/${room.id}/live$`), { timeout: 5_000 });
	await noTransitions(assistant);
	const a = await open(browser, PHONE);
	await enterStudent(a, room.token, han.email);
	const b = await open(browser, PHONE);
	await enterStudent(b, room.token, lee.email);
	const alog = a.getByRole('log', { name: '채팅' });
	const blog = b.getByRole('log', { name: '채팅' });
	const tlog = teacher.getByRole('log', { name: '채팅' });
	const xlog = assistant.getByRole('log', { name: '채팅' });
	const pchat = projector.getByRole('region', { name: '채팅' });
	const pbodies = pchat.locator('[data-body]');
	const mode = (name: string) => assistant.getByRole('radio', { name, exact: true });
	const postApi = async (page: Page, body: string) => {
		await page.waitForTimeout(3_100); // 학생 글 사이 3초 제한
		const r = await page.request.post(chatUrl, { headers: { Origin: new URL(page.url()).origin }, data: { body, client_key: `k-${body}-${Date.now()}` } });
		expect(r.status(), await r.text()).toBe(201);
		return ((await r.json()) as { message: { id: number } }).message.id;
	};
	// 그 학생 화면에서 직접 쓴다(자기 화면이 자기 글을 아는 경우: 승인 대기 중·숨김 표시를 그 화면에서 본다)
	const postUi = async (page: Page, body: string) => {
		await page.waitForTimeout(3_100);
		const box = page.getByRole('textbox', { name: '채팅 입력' });
		await box.fill(body);
		await box.press('Enter');
	};
	const row = (log: ReturnType<Page['getByRole']>, text: string) => log.locator('li', { hasText: text });

	// 1) 조교가 프로젝터에 채팅 표시를 켠다(AC25). 시작 모드가 승인제라 모드 줄은 승인제다(AC1)
	await expect(assistant.locator('[data-chat-mode]')).toContainText('승인제');
	await assistant.getByRole('switch', { name: '프로젝터에 채팅 표시' }).click();
	await expect(pchat).toBeVisible({ timeout: 1_000 });
	await expect(pchat).toContainText(NEUTRAL);

	// 2) A의 글: A에게는 "승인 대기 중", 조교와 교수에게는 "승인 대기"와 승인·숨김. B·프로젝터에는 없다(AC2)
	await a.getByRole('textbox', { name: '채팅 입력' }).fill('첫째 글');
	await a.getByRole('textbox', { name: '채팅 입력' }).press('Enter');
	await expect(row(alog, '첫째 글')).toContainText('승인 대기 중', { timeout: 1_000 });
	await expect(row(xlog, '첫째 글')).toContainText('승인 대기', { timeout: 1_000 });
	await expect(row(xlog, '첫째 글').getByRole('button', { name: /^승인:/ })).toBeVisible();
	await expect(row(tlog, '첫째 글').getByRole('button', { name: /^승인:/ })).toBeVisible({ timeout: 1_000 });
	await expect(blog).not.toContainText('첫째 글');
	await expect(pbodies.getByText('첫째 글')).toHaveCount(0);

	// 3) 교수와 조교가 같은 글을 동시에 승인한다: 먼저 기록된 상태가 이기고 한 번만 공개된다. 두 화면 모두 1초 안에 맞춰진다
	// (Playwright의 클릭은 단추가 안정될 때까지 기다리므로, 한쪽이 먼저 승인되면 다른 쪽 단추가 사라져 기다리다 만다. 눌림 자체를 동시에 보낸다)
	const approveByTeacher = row(tlog, '첫째 글').getByRole('button', { name: /^승인:/ });
	const approveByAssistant = row(xlog, '첫째 글').getByRole('button', { name: /^승인:/ });
	await expect(approveByTeacher).toBeVisible();
	await expect(approveByAssistant).toBeVisible();
	await Promise.all([approveByTeacher.evaluate((el) => (el as HTMLElement).click()), approveByAssistant.evaluate((el) => (el as HTMLElement).click())]);
	await expect(row(blog, '첫째 글')).toHaveCount(1, { timeout: 1_000 });
	await expect(pbodies.getByText('첫째 글')).toHaveCount(1, { timeout: 1_000 });
	await expect(row(alog, '첫째 글')).not.toContainText('승인 대기 중', { timeout: 1_000 });
	await expect(row(xlog, '첫째 글')).not.toContainText('승인 대기', { timeout: 1_000 });
	await expect(row(tlog, '첫째 글')).not.toContainText('승인 대기', { timeout: 1_000 });
	await expect(row(xlog, '첫째 글').getByRole('button', { name: /^승인:/ })).toHaveCount(0);

	// 4) 조교만 승인하면 교수 화면에 1초 안에 반영된다(AC30). 나중에 승인한 글이 맨 아래다. 새로 고쳐도 순서가 같다(AC4)
	await postApi(a, '둘째 글');
	await postApi(a, '셋째 글');
	await expect(row(xlog, '셋째 글').getByRole('button', { name: /^승인:/ })).toBeVisible({ timeout: 2_000 });
	await row(xlog, '셋째 글').getByRole('button', { name: /^승인:/ }).click();
	await expect(row(tlog, '셋째 글')).not.toContainText('승인 대기', { timeout: 1_000 });
	await row(xlog, '둘째 글').getByRole('button', { name: /^승인:/ }).click();
	await expect(pbodies).toHaveText(['첫째 글', '셋째 글', '둘째 글'], { timeout: 1_000 });
	await expect(blog.locator('li [data-body], li p').filter({ hasText: /첫째 글|셋째 글|둘째 글/ })).toHaveCount(3);
	await b.reload();
	await expect(b.getByRole('log', { name: '채팅' })).toContainText('둘째 글');
	const order = await b.getByRole('log', { name: '채팅' }).locator('li').allInnerTexts();
	const at = (text: string) => order.findIndex((t) => t.includes(text));
	expect(at('첫째 글')).toBeLessThan(at('셋째 글'));
	expect(at('셋째 글')).toBeLessThan(at('둘째 글'));

	// 5) 자유 → 승인제: 5초 공개 대기 중이던 글도 승인 대기로 바뀐다(AC8)
	await mode('자유').click();
	await expect(assistant.locator('[data-chat-mode]')).toContainText('자유');
	await postUi(a, '넷째 글');
	await expect(row(alog, '넷째 글')).toBeVisible();
	await mode('승인제').click();
	await expect(row(alog, '넷째 글')).toContainText('승인 대기 중', { timeout: 1_500 });
	await expect(row(xlog, '넷째 글')).toContainText('승인 대기', { timeout: 1_500 });
	await b.waitForTimeout(6_000);
	await expect(blog).not.toContainText('넷째 글'); // 5초가 지나도 공개되지 않는다

	// 6) 승인제 → 자유: 이미 승인 대기인 글은 그대로 미승인이고, 새로 들어오는 글만 자유 모드를 따른다(AC8)
	await mode('자유').click();
	await expect(assistant.locator('[data-chat-mode]')).toContainText('자유');
	await expect(row(alog, '넷째 글')).toContainText('승인 대기 중');
	await postApi(b, '다섯째 글');
	await expect(row(alog, '다섯째 글')).toBeVisible({ timeout: 8_000 }); // 5초 대기 뒤 공개
	await expect(blog).not.toContainText('넷째 글');

	// 7) 읽기 전용: 학생은 새 글을 못 쓰고, 기존 승인 대기 글은 그대로 승인할 수 있다(AC9)
	await mode('읽기 전용').click();
	await expect(assistant.locator('[data-chat-mode]')).toContainText('읽기 전용');
	await expect(a.getByRole('textbox', { name: '채팅 입력' })).toHaveAttribute('readonly', '', { timeout: 2_000 });
	await row(xlog, '넷째 글').getByRole('button', { name: /^승인:/ }).click();
	await expect(row(blog, '넷째 글')).toBeVisible({ timeout: 1_000 });

	// 8) 복원 규칙: 승인 대기 글을 숨겼다가(A에게 "이 글이 숨겨졌습니다.") 모드가 자유로 바뀐 뒤 복원해도 공개되지 않고 승인 대기로 돌아간다(AC6, AC7)
	await mode('승인제').click();
	await expect(assistant.locator('[data-chat-mode]')).toContainText('승인제');
	await postUi(a, '여섯째 글');
	await expect(row(xlog, '여섯째 글').getByRole('button', { name: /^숨김:/ })).toBeVisible({ timeout: 2_000 });
	await row(xlog, '여섯째 글').getByRole('button', { name: /^숨김:/ }).click();
	await expect(a.getByRole('log', { name: '채팅' }).locator('li[data-kind="mine"]').last()).toContainText('이 글이 숨겨졌습니다.', { timeout: 1_000 });
	await mode('자유').click();
	await expect(assistant.locator('[data-chat-mode]')).toContainText('자유');
	const hiddenRow = xlog.locator('[data-hidden]'); // 숨기면 원문은 접히고 숨김 문구가 보인다. 이 시험에서 숨긴 글은 하나다
	await expect(hiddenRow).toContainText('숨김 처리됨 · ');
	await hiddenRow.getByRole('button', { name: /^복원:/ }).click();
	await expect(row(xlog, '여섯째 글')).toContainText('승인 대기', { timeout: 1_000 });
	await b.waitForTimeout(6_000);
	await expect(blog).not.toContainText('여섯째 글'); // 자유 모드여도 바로 공개되지 않는다
	// 서버는 승인 대기 글의 복원을 운영 화면에만 알린다(chat.py). 글쓴이 화면은 새로 고칠 때까지 "숨겨졌습니다"로 남는다(보고 항목)
	await expect(a.getByRole('log', { name: '채팅' }).locator('li[data-kind="mine"]').last()).toContainText('이 글이 숨겨졌습니다.');

	// 9) 본인 글 유지: A가 새로 고치면 "승인 대기 중"이 돌아오고 승인 전 글은 계속 비공개다(AC10)
	await a.reload();
	await expect(row(a.getByRole('log', { name: '채팅' }), '여섯째 글')).toContainText('승인 대기 중');
	await expect(row(a.getByRole('log', { name: '채팅' }), '넷째 글')).toBeVisible();

	// 10) 다른 탭을 보는 조교에게는 채팅 탭 옆 "대기 N" 배지가 보이고 별도 영역이 0→양수에서 한 번만 알린다(AC11, AC31)
	await assistant.getByRole('tab', { name: '퀴즈' }).click();
	const badge = assistant.locator('[data-pending-badge]');
	await expect(badge).toContainText('대기 1');
	await expect(badge).toHaveAttribute('aria-live', 'off');
	await expect(assistant.locator('[data-pending-notice]')).toHaveText('대기 중인 글이 1건 있습니다.');
	await mode('승인제').click();
	await postApi(b, '일곱째 글'); // 1 → 2: 숫자는 바뀌지만 다시 알리지 않는다
	await expect(badge).toContainText('대기 2', { timeout: 2_000 });
	await expect(assistant.locator('[data-pending-notice]')).toHaveText('대기 중인 글이 1건 있습니다.');
	await expectNoAxeViolations(assistant, '대기 N 배지가 있는 조교 수업 화면(1280px)');
	await assistant.getByRole('tab', { name: /^채팅/ }).click();
	await expect(badge).toHaveCount(0);
	await expectNoAxeViolations(assistant, '승인 대기 글이 있는 조교 채팅 탭(1280px)');

	// 11) 조교가 "조교"로 쓴다: 공개 대기 없이 1초 안에 학생·프로젝터에 배지로 보인다(AC27)
	const taBox = assistant.getByRole('textbox', { name: '채팅 입력' });
	await taBox.fill('조교가 알립니다');
	await taBox.press('Enter');
	await expect(blog.locator('li[data-kind="assistant"]')).toContainText('조교가 알립니다', { timeout: 1_000 });
	await expect(blog.locator('li[data-kind="assistant"] [data-assistant-badge]')).toHaveText('조교');
	await expect(pbodies.getByText('조교가 알립니다')).toBeVisible({ timeout: 1_000 });
	await expect(row(tlog, '조교가 알립니다')).toBeVisible({ timeout: 1_000 });

	// 12) 수업이 끝나면 승인 대기 글은 비공개로 남는다: 학생 다시 보기와 프로젝터에 없다(AC12). 조교는 대기 화면으로 돌아온다
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);
	await expect(assistant).toHaveURL(new RegExp(`/assistant/${room.id}$`), { timeout: 5_000 });
	const replay = await b.request.get(chatUrl, { headers: { Origin: new URL(b.url()).origin } });
	expect(replay.status(), await replay.text()).toBe(200);
	const bodies = ((await replay.json()) as { messages: { body: string }[] }).messages.map((m) => m.body);
	expect(bodies).toContain('조교가 알립니다');
	expect(bodies).not.toContain('여섯째 글');
	expect(bodies).not.toContain('일곱째 글');
	await expect(pbodies.getByText('여섯째 글')).toHaveCount(0);

	// 13) 조교 화면이 받은 응답 중 401·403은 0건(plan 위험 8)
	net.stop();
	expect(net.denied, '조교 화면이 받은 401·403 응답').toEqual([]);
});

test('조교 로그인 끊기·해제·강좌 보관: 열린 화면에 안내가 보이고 연결이 끝난다, 재입장 링크 (007 T026·T028, AC22)', async ({ browser }) => {
	test.setTimeout(240_000);
	const kid = student('ta-gone', '한지민', '20241212');
	const room = await classroomWith([kid], `조교 종료 안내 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '13주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const signedEmail = taEmail('signed');
	const removedEmail = taEmail('removed');
	const archivedEmail = taEmail('archived');
	const signed = await addAssistant(room, '로그인조교', signedEmail);
	const removed = await addAssistant(room, '해제조교', removedEmail);
	const archived = await addAssistant(room, '보관조교', archivedEmail);
	const token = (await (await room.api.get(`/api/classrooms/${room.id}/assistants/invite`)).json()).token as string;

	const enter = async (email: string) => {
		const page = await open(browser, PHONE);
		await noTransitions(page);
		const net = watchDenied(page);
		await enterAsAssistant(page, room.id, token, email);
		await expect(page).toHaveURL(new RegExp(`/assistant/${room.id}/live$`), { timeout: 5_000 });
		return { page, net };
	};
	const one = await enter(signedEmail);
	const two = await enter(removedEmail);
	const three = await enter(archivedEmail);
	for (const t of [one, two, three]) await expect(t.page.getByRole('heading', { level: 1, name: '13주차' })).toBeVisible();
	// 권한이 있는 동안 조교 화면이 받은 401·403은 0건이다(끊기기 전까지만 센다)
	for (const t of [one, two, three]) {
		t.net.stop();
		expect(t.net.denied, '끊기기 전 조교 화면이 받은 401·403 응답').toEqual([]);
	}

	// 1) 로그인 끊기: 그 조교의 화면만 끝난다. 서버 문구와 다시 입장 링크, 로그아웃 단추는 없다
	expect((await room.api.post(`/api/classrooms/${room.id}/assistants/${signed.id}/logout`)).status()).toBe(200);
	await expect(one.page.getByRole('heading', { level: 1, name: '연결이 끝났습니다' })).toBeVisible({ timeout: 2_000 });
	await expect(one.page.getByRole('alert')).toContainText('로그인이 끊겼습니다. 다시 입장해 주세요.');
	await expect(two.page.getByRole('heading', { level: 1, name: '13주차' })).toBeVisible(); // 다른 조교는 그대로
	await expect(one.page.getByRole('button')).toHaveCount(0);
	await expectNoAxeViolations(one.page, '조교 로그인 끊김 안내(390px)');
	await expectNoHorizontalScroll(one.page, '조교 로그인 끊김 안내(390px)');
	const again = one.page.getByRole('link', { name: '다시 입장하기' });
	await expect(again).toBeVisible();
	const goneFocus: FocusIssue[] = [];
	await noTransitions(one.page); // 입장하며 페이지가 새로 열려 전환 끄기가 풀렸다. 포커스 링은 전환이 끝난 값으로 읽는다
	await tabTo(one.page, again, goneFocus); // 키보드로 닿고 포커스 링이 보이며 44px 이상이다
	expect(unique(goneFocus), '연결 종료 안내의 포커스 링').toEqual([]);
	expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
	const probe = await one.page.request.get(`/api/class/${room.id}/sessions`, { headers: { 'X-Actor': 'assistant' } });
	expect([401, 403]).toContain(probe.status()); // 이후 요청은 거절된다
	await again.click();
	await expect(one.page.getByRole('heading', { level: 1 })).toContainText('조교로 입장'); // 다시 이메일 인증부터
	await expect((await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).status()).toBe(200); // 교수의 수업 진행은 그대로

	// 2) 해제: 권한 해제 안내, 다시 입장 링크는 없다. 해제된 이메일은 다시 입장할 수 없다
	expect((await room.api.delete(`/api/classrooms/${room.id}/assistants/${removed.id}`)).status()).toBe(200);
	await expect(two.page.getByRole('heading', { level: 1, name: '연결이 끝났습니다' })).toBeVisible({ timeout: 2_000 });
	await expect(two.page.getByRole('alert')).toContainText('이 강좌의 조교 권한이 해제되었습니다.');
	await expect(two.page.getByRole('link')).toHaveCount(0);
	await expect(two.page.getByText('이 강좌에는 다시 입장할 수 없습니다.')).toBeVisible();
	await expectNoAxeViolations(two.page, '조교 권한 해제 안내(390px)');
	const denied = await two.page.request.post(`/api/class/${room.id}/sessions/${session.id}/chat`, {
		headers: { Origin: new URL(two.page.url()).origin, 'X-Actor': 'assistant' },
		data: { body: '해제된 조교의 글', client_key: 'gone-1' }
	});
	expect([401, 403]).toContain(denied.status());
	await two.page.goto(`/assistant/join/${token}`);
	await two.page.getByLabel('이메일').fill(removedEmail);
	await two.page.getByLabel('이메일').press('Enter');
	await expect(two.page.getByText('이 강좌의 조교로 등록되지 않은 이메일입니다.')).toBeVisible();

	// 3) 강좌 보관: 수업을 끝내면 조교는 대기 화면에 있다. 보관하면 그 화면에 안내가 보이고 연결이 끝난다
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);
	await expect(three.page).toHaveURL(new RegExp(`/assistant/${room.id}$`), { timeout: 5_000 });
	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBe(200);
	await expect(three.page.getByRole('heading', { level: 1, name: '연결이 끝났습니다' })).toBeVisible({ timeout: 2_000 });
	await expect(three.page.getByRole('alert')).toContainText(/로그인이 끊겼습니다|권한이 해제/);
	await expectNoAxeViolations(three.page, '강좌 보관 안내(390px)');
	await three.page.goto(`/assistant/join/${token}`);
	await expect(three.page.getByRole('heading', { level: 1, name: '입장할 수 없습니다' })).toBeVisible(); // 보관된 강좌는 입장할 수 없다
	void archived;
});

/** 같은 이메일이 수강생 명단과 조교에 모두 있는 강좌에서, 한 브라우저(같은 쿠키 저장소)에 학생 화면과 조교 화면을 함께 연다. */
async function dualEntry(browser: Browser) {
	const both = student('ta-dual', '정다은', '20243333');
	const room = await classroomWith([both], `이중 입장 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '14주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const ta = await addAssistant(room, '정다은 조교', both.email); // 같은 이메일을 조교로도 등록한다
	// 쿠키가 섞이면 여기서 드러난다
	const context = await browser.newContext({ viewport: PHONE });
	contexts.push(context);
	const pupil = await context.newPage();
	const helper = await context.newPage();
	await enterStudent(pupil, room.token, both.email);
	const studentCode = await lastCode(both.email); // 같은 이메일로 학생 코드가 먼저 왔다. 조교 코드는 그다음에 온다
	await enterAsAssistant(helper, room.id, ta.token, both.email, studentCode);
	await expect(helper).toHaveURL(new RegExp(`/assistant/${room.id}/live$`), { timeout: 5_000 });
	await noTransitions(helper);
	return { room, session, ta, both, pupil, helper };
}

test('같은 이메일의 학생·조교 이중 입장: 두 화면이 각자 권한으로 열리고 조교 로그인 끊기는 학생에게 영향이 없다 (007 T028, AC23)', async ({ browser }) => {
	test.setTimeout(180_000);
	const { room, session, ta, pupil, helper } = await dualEntry(browser);
	await expect(pupil.getByRole('textbox', { name: '채팅 입력' })).toBeVisible(); // 학생 화면은 학생 권한이다(조교 쿠키를 읽지 않는다)
	await expect(pupil.getByRole('heading', { name: /조교 화면/ })).toHaveCount(0);

	// 조교 화면의 글은 "조교", 학생 화면의 글은 학생 닉네임이다. 조교는 명단·출석 인원에 들어가지 않는다
	const taBox = helper.getByRole('textbox', { name: '채팅 입력' });
	await taBox.fill('조교 계정으로 쓴 글');
	await taBox.press('Enter');
	await expect(pupil.locator('li[data-kind="assistant"]')).toContainText('조교 계정으로 쓴 글', { timeout: 1_000 });
	const pBox = pupil.getByRole('textbox', { name: '채팅 입력' });
	await pBox.fill('학생 계정으로 쓴 글');
	await pBox.press('Enter');
	await expect(pupil.locator('li[data-kind="mine"]')).toContainText('학생 계정으로 쓴 글');
	const table = await (await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/attendance`)).json();
	expect(table.roster).toBe(1);

	// 조교 로그인 끊기는 학생 세션에 영향이 없다
	expect((await room.api.post(`/api/classrooms/${room.id}/assistants/${ta.id}/logout`)).status()).toBe(200);
	await expect(helper.getByRole('heading', { level: 1, name: '연결이 끝났습니다' })).toBeVisible({ timeout: 2_000 });
	await expect(pupil.getByRole('textbox', { name: '채팅 입력' })).toBeVisible();
	await pupil.waitForTimeout(3_100);
	await pBox.fill('조교가 끊긴 뒤에도 쓰는 글');
	await pBox.press('Enter');
	await expect(pupil.locator('li[data-kind="mine"]').last()).toContainText('조교가 끊긴 뒤에도 쓰는 글');
});

test('같은 이메일의 학생·조교 이중 입장: 학생 로그인 끊기는 조교 세션에 영향이 없다 (007 T028, AC23)', async ({ browser }) => {
	test.setTimeout(180_000);
	const { room, pupil, helper } = await dualEntry(browser);
	const roster = (await (await room.api.get(`/api/classrooms/${room.id}/roster`)).json()) as { entries: { id: number }[] };
	const entryId = roster.entries[0].id;
	expect((await room.api.post(`/api/classrooms/${room.id}/roster/${entryId}/revoke-login`)).status()).toBe(200);
	await expect(pupil.getByRole('textbox', { name: '채팅 입력' })).toHaveCount(0, { timeout: 3_000 }); // 학생 화면은 끝났다
	await expect(helper.getByRole('heading', { level: 1, name: '14주차' })).toBeVisible();
	const taBox = helper.getByRole('textbox', { name: '채팅 입력' });
	await taBox.fill('학생 로그인이 끊긴 뒤에도 쓰는 조교 글');
	await taBox.press('Enter');
	await expect(helper.getByRole('log', { name: '채팅' })).toContainText('학생 로그인이 끊긴 뒤에도 쓰는 조교 글', { timeout: 2_000 });
	await helper.reload(); // 새로 고쳐도 조교 세션이 살아 있다
	await expect(helper.getByRole('heading', { level: 1, name: '14주차' })).toBeVisible();
});
