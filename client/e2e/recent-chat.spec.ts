import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T033: 다시 받는 목록의 최근 30개와 '이전 글 더 보기'를 실제 서버에서 확인한다(AC34, AC35, AC12, AC21, AC33).
// 글은 교수 글로 채운다(학생의 3초 보내기 간격을 피한다, tasks T033). 본문은 "최근 글 001"처럼 세 자리로 써서
// "글 1"이 "글 10"에 걸리지 않게 한다.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P720 = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };
const MORE = '이전 글 더 보기';
const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';
const body = (n: number) => `최근 글 ${String(n).padStart(3, '0')}`;
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => body(from + i));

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

/** 묶음이 있는 진행 중 회차(출석은 건너뜀)와 명단 학생 하나. 교수 글을 보내는 함수를 함께 준다. */
async function recentClass(prefix: string, no: string) {
	const one = student(prefix, '정하린', no);
	const writer = student(`${prefix}-w`, '오세훈', `${no}9`); // 숨길 학생 글을 쓴다(교수 글은 숨길 수 없다)
	const room = await classroomWith([one, writer], `최근 30개 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '11주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;
	const base = `/api/classrooms/${room.id}/sessions/${session.id}`;
	const ids = new Map<number, number>(); // 본문 번호 → 글 번호
	const post = async (from: number, to: number) => {
		for (let n = from; n <= to; n++) {
			const r = await room.api.post(chatUrl, { data: { body: body(n), client_key: `${prefix}-${n}-${Date.now()}` } });
			expect(r.status(), await r.text()).toBe(201);
			ids.set(n, (await r.json()).message.id);
		}
	};
	/** 학생 글 하나를 그 학생의 입력 줄로 쓴다. 공개 대기 5초 뒤 모두에게 보인다. */
	const postAs = async (page: Page, n: number) => {
		const box = page.getByRole('textbox', { name: '채팅 입력' });
		const sent = page.waitForResponse((r) => r.url().endsWith(chatUrl) && r.request().method() === 'POST');
		await box.fill(body(n));
		await box.press('Enter');
		const r = await sent;
		expect(r.status(), await r.text()).toBe(201);
		ids.set(n, (await r.json()).message.id);
	};
	const hide = async (n: number) => {
		const r = await room.api.post(`${base}/chat/${ids.get(n)}/hide`);
		expect(r.status(), await r.text()).toBe(200);
	};
	return { ...room, one, writer, sessionId: session.id as number, base, post, postAs, hide };
}
async function enter(page: Page, token: string, email: string) {
	await requestCode(page, token, email);
	await typeCode(page, await lastCode(email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByRole('log', { name: '채팅' })).toBeVisible();
	await noTransitions(page);
}
const bodies = (list: Locator) => list.locator('[data-body]').allInnerTexts();

/**
 * 맨 위로 올려 버튼을 누르고(키보드 또는 마우스), 붙기 전 맨 위 글이 화면에서 제자리에 있는지 본다(AC34).
 * 붙은 뒤 글 수를 돌려준다.
 */
async function pressMore(log: Locator, expected: number, press: (button: Locator) => Promise<void> = (b) => b.click()) {
	await log.evaluate((el) => (el.scrollTop = 0));
	const anchorText = await log.locator('[data-body]').first().innerText();
	const anchor = log.getByText(anchorText, { exact: true });
	// 목록 상자 안에서의 위치로 잰다. 누를 때 페이지가 스크롤해도 섞이지 않는다(리뷰)
	const inBox = () => anchor.evaluate((a) => a.getBoundingClientRect().top - a.closest('[role="log"]')!.getBoundingClientRect().top);
	const before = await inBox();
	await press(log.getByRole('button', { name: MORE }));
	await expect(log.locator('li')).toHaveCount(expected);
	await expect(log).toHaveAttribute('aria-live', 'polite'); // 붙인 뒤 polite다(붙이는 동안 끄는 것은 vitest가 본다, 위험 10)
	const after = await inBox();
	expect(Math.abs(after - before), `${anchorText}: 보던 글이 ${after - before}px 움직였다`).toBeLessThanOrEqual(1);
}

test('최근 30개와 이전 글 더 보기: 위에 붙고 제자리, 새 글은 쌓임, 끊긴 동안의 글도 모두 되찾음, 프로젝터·교수 화면 (004 T033)', async ({
	browser
}) => {
	test.setTimeout(180_000);
	const room = await recentClass('recent-flow', '20246565');
	await room.post(1, 65);
	expect((await room.api.put(`${room.base}/chat-settings`, { data: { on_projector: true } })).ok()).toBe(true);

	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	const phone = await open(browser, PHONE);
	const sockets = await controlSockets(phone);
	await enter(phone, room.token, room.one.email);
	const writer = await open(browser, PHONE);
	await enter(writer, room.token, room.writer.email);
	const log = phone.getByRole('log', { name: '채팅' });
	const more = log.getByRole('button', { name: MORE });
	const tlog = teacher.getByRole('log', { name: '채팅' });
	const pchat = projector.getByRole('region', { name: '채팅' });

	// 1) 학생: 최근 30개와 맨 위의 버튼(AC34)
	await expect(log.locator('li')).toHaveCount(30);
	expect(await bodies(log)).toEqual(range(36, 65));
	await log.evaluate((el) => (el.scrollTop = 0));
	await expect(more).toBeInViewport();
	expect(await more.evaluate((b, list) => !!(b.compareDocumentPosition(list!) & Node.DOCUMENT_POSITION_FOLLOWING), await log.locator('ol').elementHandle())).toBe(true);

	// 누를 때마다 30개씩 위에 붙고 보던 글은 제자리. 모두 붙으면 버튼이 사라진다
	await pressMore(log, 60);
	expect(await bodies(log)).toEqual(range(6, 65));
	await expect(more).toBeVisible();
	await pressMore(log, 65);
	expect(await bodies(log)).toEqual(range(1, 65));
	await expect(more).toHaveCount(0);

	// 2) 프로젝터는 30개이고 버튼이 없다(AC21). 교수 화면은 모든 글이고 버튼이 없다(AC12)
	await expect(pchat.locator('[data-body]')).toHaveCount(30);
	expect(await bodies(pchat)).toEqual(range(36, 65));
	await expect(projector.getByRole('button', { name: MORE })).toHaveCount(0);
	await expect(tlog.locator('[data-body]')).toHaveCount(65);
	await expect(teacher.getByRole('button', { name: MORE })).toHaveCount(0);

	// 3) 그 뒤 새 글이 와도 목록은 줄지 않는다. 새로 고치면 30개로 돌아간다(AC35)
	await room.post(66, 66);
	await expect(log.locator('li')).toHaveCount(66);
	expect((await bodies(log)).at(-1)).toBe(body(66));
	await expect(pchat.getByText(body(66), { exact: true })).toBeVisible(); // 프로젝터에도 새 글이 보인다
	await phone.reload();
	await noTransitions(phone);
	await expect(log.locator('li')).toHaveCount(30);
	expect(await bodies(log)).toEqual(range(37, 66));
	await expect(more).toHaveCount(1);

	// 4) 끊긴 동안 31개 넘게 공개되고 그중 하나를 숨긴다. 다시 붙은 뒤 더 보기를 끝까지 누르면 교수 화면의 공개 목록과 같다
	//    (놓친 글 0, C12, 스펙 오류 표 "학생 연결이 끊김"). 숨기는 글은 다른 학생의 글이고, 공개된 뒤에 숨긴다
	await sockets.drop();
	await expect(phone.getByText(OFFLINE)).toBeVisible();
	//    숨긴 글(68)은 다시 받은 최근 30개 밖, 더 보기로 받는 쪽에 있다. 불러온 이전 글에도 숨김이 반영되는지 본다(AC34, 리뷰)
	await room.post(67, 67);
	await room.postAs(writer, 68);
	await room.post(69, 101);
	await expect(pchat.getByText(body(68), { exact: true })).toBeVisible({ timeout: 10_000 }); // 공개됐다(프로젝터는 공개 글만)
	await room.hide(68);
	await expect(pchat.getByText(body(68), { exact: true })).toHaveCount(0);
	await sockets.restore();
	await expect(phone.getByText(OFFLINE)).toBeHidden({ timeout: 20_000 });
	const published = [...range(1, 67), ...range(69, 101)];
	await expect.poll(() => bodies(log), { timeout: 5_000 }).toEqual(published.slice(-30));
	let count = 30;
	while ((await more.count()) > 0) {
		count = Math.min(count + 30, published.length);
		await pressMore(log, count);
	}
	expect(await bodies(log)).toEqual(published);
	await expect(log.locator('li')).toHaveCount(published.length); // 숨김 자리표시 같은 다른 줄이 없다

	// 교수 화면의 숨김 행에는 본문 자리([data-body])가 없다. 본문만 모으면 교수 화면의 공개 목록이다
	await expect(tlog.getByText('숨김 처리됨', { exact: false })).toHaveCount(1);
	expect(await bodies(tlog)).toEqual(published);
});

test('키보드로 이전 글 더 보기: 포커스 링·44px, 붙인 뒤 포커스 자리, axe 위반 없음, 390px 가로 넘침 없음 (004 T033, AC33, C14)', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const room = await recentClass('recent-a11y', '20246666');
	await room.post(1, 40);
	const phone = await open(browser, PHONE);
	await enter(phone, room.token, room.one.email);
	const log = phone.getByRole('log', { name: '채팅' });
	const more = log.getByRole('button', { name: MORE });
	await expect(log.locator('li')).toHaveCount(30);

	// 처음 화면(버튼이 있음)
	await expectNoAxeViolations(phone, '학생 채팅(이전 글 더 보기 있음)');
	await expectNoHorizontalScroll(phone, '학생 채팅(이전 글 더 보기 있음)');
	expect(await log.evaluate((e) => e.scrollWidth - e.clientWidth), '목록 상자 안도 가로로 넘치지 않는다').toBeLessThanOrEqual(0);

	// Tab만으로 버튼에 닿는다. 지나가는 요소와 버튼은 링이 보이고 44px 이상이다
	const issues: FocusIssue[] = [];
	await tabTo(phone, more, issues);
	expect(unique(issues)).toEqual([]);
	const box = (await more.boundingBox())!;
	expect(box.height).toBeGreaterThanOrEqual(44);

	// Enter로 누른다. 마지막 쪽이라 버튼이 사라지고, 포커스는 화면에 보이는 목록 상자로 간다(사용자 결정 2026-12-05)
	await pressMore(log, 40, () => phone.keyboard.press('Enter'));
	await expect(more).toHaveCount(0);
	await expect(log).toBeFocused();
	await expect(log).toBeInViewport();
	expect(await checkFocused(phone), '목록 상자의 포커스 링').toEqual([]);

	await expectNoAxeViolations(phone, '학생 채팅(이전 글을 모두 붙인 뒤)');
	await expectNoHorizontalScroll(phone, '학생 채팅(이전 글을 모두 붙인 뒤)');
	expect(await log.evaluate((e) => e.scrollWidth - e.clientWidth), '목록 상자 안도 가로로 넘치지 않는다').toBeLessThanOrEqual(0);
});

test('여러 쪽이면 키보드로 누른 뒤 포커스는 버튼에 남고, Space로도 누른다 (004 T033, AC34)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await recentClass('recent-keys', '20246767');
	await room.post(1, 70);
	const phone = await open(browser, PHONE);
	await enter(phone, room.token, room.one.email);
	const log = phone.getByRole('log', { name: '채팅' });
	const more = log.getByRole('button', { name: MORE });
	await expect(log.locator('li')).toHaveCount(30);
	await phone.keyboard.press('Shift'); // 키보드를 쓰는 중으로 알린다(포커스 링 판단, 리뷰)
	await more.focus();
	await pressMore(log, 60, () => phone.keyboard.press('Enter'));
	await expect(more).toBeFocused();
	expect(await checkFocused(phone)).toEqual([]);
	await pressMore(log, 70, () => phone.keyboard.press('Space'));
	await expect(more).toHaveCount(0);
	await expect(log).toBeFocused();
	expect(await bodies(log)).toEqual(range(1, 70));
});
