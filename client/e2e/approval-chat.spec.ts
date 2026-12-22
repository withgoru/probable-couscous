import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 007 T010~T012: 승인제 채팅 흐름을 실제 서버에서 여러 화면으로 함께 돌린다.
// 교수 수업 화면(1280×800), 프로젝터(1280×720), 학생 A·B(390px).
// - 교수가 위쪽 줄의 3단 모드에서 승인제를 고른다(AC1). 학생 A의 글은 A와 교수에게만 보이고(AC2) B·프로젝터에는 나오지 않는다.
// - A에게는 "승인 대기 중", 교수에게는 "승인 대기"와 승인·숨김 버튼. 승인하면 1초 안에 B·프로젝터의 맨 아래에 나온다(AC4).
// - 교수가 다른 탭을 보면 채팅 탭 옆에 "대기 N"이 보인다(AC11). 숨기면 A에게 "이 글이 숨겨졌습니다."(AC5, AC6).
// - 대기 5개를 채우면 여섯째 글은 거절 안내가 보이고 글이 입력 줄에 남는다(AC3).
// - 프로젝터 하단 문구는 중립 문구다(004 AC21 갱신).
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P720 = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };
const FULL = '승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요.';
const NEUTRAL = '닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다.';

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
async function enter(page: Page, token: string, email: string) {
	await requestCode(page, token, email);
	await typeCode(page, await lastCode(email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByRole('log', { name: '채팅' })).toBeVisible();
	await noTransitions(page);
}

test('승인제: 승인 대기 → 승인(맨 아래 공개) → 숨김, 대기 N 배지, 5개 상한, 중립 문구 (007 T010~T012)', async ({ browser }) => {
	test.setTimeout(180_000);
	const han = student('appr-a', '한지민', '20241111');
	const lee = student('appr-b', '이서준', '20242222');
	const room = await classroomWith([han, lee], `승인제 채팅 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '10주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;

	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	await skipAttendance(room.api, room.id, session.id);
	const header = teacher.getByRole('banner');
	await header.getByRole('switch', { name: '프로젝터에 채팅 표시' }).click();
	const pchat = projector.getByRole('region', { name: '채팅' });
	await expect(pchat).toBeVisible({ timeout: 1_000 });
	await expect(pchat).toContainText(NEUTRAL); // 중립 문구(004 AC21 갱신)

	const a = await open(browser, PHONE);
	await enter(a, room.token, han.email);
	const b = await open(browser, PHONE);
	await enter(b, room.token, lee.email);
	const alog = a.getByRole('log', { name: '채팅' });
	const blog = b.getByRole('log', { name: '채팅' });
	const tlog = teacher.getByRole('log', { name: '채팅' });
	const pbodies = pchat.locator('[data-body]');

	// 1) 교수가 3단 모드에서 승인제를 고른다: 모드 줄이 승인제로 바뀐다(AC1)
	const approvalMode = header.getByRole('radio', { name: '승인제' });
	await approvalMode.click();
	await expect(approvalMode).toHaveAttribute('aria-checked', 'true');
	await expect(teacher.locator('[data-chat-mode]')).toContainText('승인제');
	await expect.poll(async () => (await (await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).json()).chat.mode).toBe('approval');
	await expect(a.getByRole('textbox', { name: '채팅 입력' })).not.toHaveAttribute('readonly');
	await expectNoAxeViolations(teacher, '승인제 교수 수업 화면');

	// 2) A가 글을 쓴다: A에게는 "승인 대기 중", 교수에게는 "승인 대기"와 승인·숨김. B와 프로젝터에는 나오지 않는다(AC2)
	const post = async (page: Page, body: string) => {
		const box = page.getByRole('textbox', { name: '채팅 입력' });
		const sent = page.waitForResponse((r) => r.url().endsWith(chatUrl) && r.request().method() === 'POST');
		await box.fill(body);
		await box.press('Enter');
		return sent;
	};
	const first = await post(a, '승인 전에는 아무도 못 보는 글');
	expect(first.status()).toBe(201);
	const firstMessage = (await first.json()).message as { id: number; nickname: string; review?: string };
	expect(firstMessage.review).toBe('pending');
	const mineRow = alog.locator('li', { hasText: '승인 전에는 아무도 못 보는 글' });
	await expect(mineRow).toContainText('승인 대기 중', { timeout: 1_000 });
	await expect(mineRow).not.toContainText('곧 모두에게 보입니다');
	const teacherRow = tlog.locator('li', { hasText: '승인 전에는 아무도 못 보는 글' });
	await expect(teacherRow).toBeVisible({ timeout: 1_000 });
	await expect(teacherRow).toContainText('승인 대기');
	await expect(teacherRow).not.toContainText('초 뒤 공개');
	await expect(teacherRow.getByRole('button', { name: /^승인:/ })).toBeVisible();
	await expect(teacherRow.getByRole('button', { name: /^숨김:/ })).toBeVisible();
	await b.waitForTimeout(6_000); // 자유 모드였다면 5초 뒤 공개됐을 시간. 승인제는 계속 비공개다
	await expect(blog).not.toContainText('승인 전에는 아무도 못 보는 글');
	await expect(pbodies.getByText('승인 전에는 아무도 못 보는 글')).toHaveCount(0);
	await expectNoAxeViolations(teacher, '승인 대기 글이 있는 교수 채팅 탭');
	await expectNoAxeViolations(a, '승인 대기 중인 학생 채팅 탭');

	// 3) 교수가 퀴즈 탭을 보면 채팅 탭 옆에 "대기 N" 배지가 보인다(AC11, AC31). 별도 상태 영역이 한 번 알린다
	await teacher.getByRole('tab', { name: /^퀴즈/ }).click();
	const badge = teacher.locator('[data-pending-badge]');
	await expect(badge).toContainText('대기 1');
	await expect(badge).toHaveAttribute('aria-live', 'off');
	await expect(teacher.locator('[data-pending-notice]')).toHaveText('대기 중인 글이 1건 있습니다.');
	await expectNoAxeViolations(teacher, '대기 N 배지가 있는 교수 수업 화면');
	await teacher.getByRole('tab', { name: /^채팅/ }).click();
	await expect(badge).toHaveCount(0);

	// 4) 승인: 확인 없이 바로, 1초 안에 B와 프로젝터의 맨 아래에 나온다. A의 "승인 대기 중"과 교수의 승인 버튼이 사라진다(AC4)
	const second = await post(b, 'B가 승인 없이 보내는 글');
	expect(second.status()).toBe(201);
	await expect(tlog.locator('li', { hasText: 'B가 승인 없이 보내는 글' })).toContainText('승인 대기', { timeout: 1_000 });
	const approve = teacherRow.getByRole('button', { name: /^승인:/ });
	await approve.click();
	await expect(teacherRow.getByRole('button', { name: /^승인:/ })).toHaveCount(0, { timeout: 1_000 });
	await expect(blog.locator('li', { hasText: '승인 전에는 아무도 못 보는 글' })).toBeVisible({ timeout: 1_000 });
	await expect(pbodies.getByText('승인 전에는 아무도 못 보는 글')).toBeVisible({ timeout: 1_000 });
	await expect(mineRow).not.toContainText('승인 대기 중', { timeout: 1_000 });
	await expect(mineRow).toContainText('승인 전에는 아무도 못 보는 글');
	await expect(teacherRow).not.toContainText('승인 대기');
	// 승인된 글은 목록 맨 아래다: B의 글(승인 안 됨)은 비공개, A의 글만 공개
	await expect(pbodies).toHaveText(['승인 전에는 아무도 못 보는 글']);
	await expect(pchat).not.toContainText('B가 승인 없이 보내는 글');

	// 5) 숨김: A에게는 "이 글이 숨겨졌습니다."(AC6). 교수 화면에는 숨김 문구·원문 보기·복원(AC5)
	await tlog.locator('li', { hasText: 'B가 승인 없이 보내는 글' }).getByRole('button', { name: /^숨김:/ }).click();
	const hiddenRow = tlog.locator('[data-hidden]'); // 숨기면 원문은 접히고 숨김 문구가 보인다
	await expect(hiddenRow).toContainText('숨김 처리됨 · ', { timeout: 1_000 });
	await expect(hiddenRow).toContainText('학생에게 보이지 않습니다. 원문은 보존됩니다.');
	await expect(hiddenRow.getByRole('button', { name: /^복원:/ })).toBeVisible();
	await expect(b.getByRole('log', { name: '채팅' }).locator('li[data-kind="mine"]')).toContainText('이 글이 숨겨졌습니다.', { timeout: 1_000 });
	await expect(blog).not.toContainText('B가 승인 없이 보내는 글');

	// 6) 대기 5개 상한: A가 5개를 채우고(요청, 3초 간격), 여섯째는 화면에서 거절 안내가 보이고 글이 입력 줄에 남는다(AC3)
	for (let i = 1; i <= 5; i++) {
		await a.waitForTimeout(3_100);
		const r = await a.request.post(chatUrl, {
			headers: { Origin: new URL(a.url()).origin },
			data: { body: `대기 글 ${i}`, client_key: `cap-${i}-${Date.now()}` }
		});
		expect(r.status(), await r.text()).toBe(201);
	}
	await a.waitForTimeout(3_100);
	const sixth = a.getByRole('textbox', { name: '채팅 입력' });
	await sixth.fill('여섯 번째 대기 글');
	await sixth.press('Enter');
	await expect(a.getByRole('alert').filter({ hasText: FULL })).toBeVisible({ timeout: 2_000 });
	await expect(sixth).toHaveValue('여섯 번째 대기 글');
	await expectNoAxeViolations(a, '대기 5개 거절 안내');
});
