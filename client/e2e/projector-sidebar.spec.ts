import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith } from './helpers';

// 010 T005: 프로젝터 화면을 사람이 하는 흐름으로 묶어 본다(AC1~AC12, AC14).
// 퀴즈 카드·채팅의 내용, 코드 경계의 일치(003 AC3), 채팅 목록 같은 것은 quiz-projector·projector-chat·attendance-flow가 이미 본다.
// 여기서는 사이드바가 기본으로 숨고, 액션으로 나타나고, 직접 숨김이 유지되고, 그 창에만 영향을 주는 것을 본다.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P720 = { width: 1280, height: 720 };
const P1080 = { width: 1920, height: 1080 };

let contexts: BrowserContext[] = [];
test.afterEach(async () => {
	await Promise.all(contexts.map((c) => c.close()));
	contexts = [];
});
async function professorPage(browser: Browser, path: string, viewport: { width: number; height: number }): Promise<Page> {
	const context = await browser.newContext({ viewport });
	contexts.push(context);
	const page = await context.newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return page;
}
async function liveRoom(title: string) {
	const room = await classroomWith([], `${title} ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '10주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const sessionBase = `/api/classrooms/${room.id}/sessions/${session.id}`;
	const quizBase = `${sessionBase}/quizzes`;
	const makeQuiz = async (prompt: string) => {
		const res = await room.api.post(quizBase, { data: { kind: 'choice', prompt, choices: ['가', '나'], correct: 0 } });
		expect(res.status(), await res.text()).toBe(201);
		return (await res.json()).quiz as { id: number };
	};
	const run = async (id: number, action: string) => expect((await room.api.post(`${quizBase}/${id}/${action}`)).status()).toBe(200);
	const chatOn = async (on: boolean) => expect((await room.api.put(`${sessionBase}/chat-settings`, { data: { on_projector: on } })).ok()).toBe(true);
	const attendance = async (action: 'close' | 'reopen') => expect((await room.api.post(`${sessionBase}/attendance/${action}`)).status()).toBe(200);
	/** 서버가 가진 수업 상태 가운데 사이드바 조작이 바꾸면 안 되는 것(슬라이드 위치, 퀴즈, 채팅 표시). */
	const serverState = async () => {
		const live = await (await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).json();
		const quizzes = await (await room.api.get(quizBase)).json();
		return JSON.stringify({ current: live.current, quizzes });
	};
	return { ...room, sessionId: session.id as number, makeQuiz, run, chatOn, attendance, serverState };
}

/** 슬라이드 iframe이 다시 불러와지지 않았음을 보이려고 요소와 문서에 표시를 붙이고, 나중에 같은 표시를 읽는다. */
async function markSlide(page: Page) {
	// iframe은 슬라이드가 뜨기 전에도 보인다. Slidev 라우터가 첫 위치를 주소에 쓴 뒤에 표시해야 나중에 읽은 값과 비교할 수 있다
	await expect.poll(async () => (await slideMark(page)).hash).toBe('#/1');
	await page.locator('iframe[title="슬라이드"]').evaluate((el) => {
		(el as HTMLIFrameElement & { __e2e?: number }).__e2e = 1;
		(el.contentWindow as Window & { __e2e?: number }).__e2e = 1;
	});
}
async function slideMark(page: Page) {
	return page.locator('iframe[title="슬라이드"]').evaluate((el) => ({
		element: (el as HTMLIFrameElement & { __e2e?: number }).__e2e ?? 0,
		document: (el.contentWindow as Window & { __e2e?: number } | null)?.__e2e ?? 0,
		hash: el.contentWindow?.location.hash ?? ''
	}));
}

test('사이드바는 기본으로 숨고, 퀴즈 열기로 나타나며, S로 직접 숨기면 마감해도 안 나타나고 결과 보이기로 다시 나타나 내리면 숨는다 (AC1, AC6, AC7, AC9, AC12)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await liveRoom('프로젝터 사이드바');
	await room.attendance('close'); // 배너가 없는 상태에서 시작한다(배너는 아래 시험)
	const quiz = await room.makeQuiz('프로젝터 사이드바 시험 문제');
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P1080);
	const stage = projector.locator('[data-stage]');
	const open = projector.locator('aside[data-projector-sidebar]:not([inert])');
	const card = projector.getByRole('region', { name: '퀴즈' });
	const toggle = projector.getByRole('button', { name: /^사이드바 (숨기기|보이기)$/ });

	// AC1: 처음에는 사이드바가 없고 슬라이드가 화면 가득이다. 출석도 없으니 슬라이드 위에 얹히는 것이 없다
	await expect(projector.locator('iframe[title="슬라이드"]')).toBeVisible();
	await expect(open).toHaveCount(0);
	await expect(projector.getByRole('region')).toHaveCount(0);
	await expect(projector.getByRole('region', { name: '출석코드' })).toHaveCount(0);
	await expect(toggle).toHaveCount(0); // 내용이 없으면 조작이 나타나지 않는다(AC10)
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(P1080.width);
	await markSlide(projector);
	const slide = await slideMark(projector);
	expect(slide.element).toBe(1);

	// 퀴즈 열기: 1초 안에 나타나고 슬라이드는 남은 폭에 16:9로 맞는다(AC6)
	await room.run(quiz.id, 'open');
	await expect(card).toBeVisible({ timeout: 1_000 });
	await expect(open).toHaveCount(1);
	const server = await room.serverState(); // 이 뒤로 사이드바 조작이 서버 상태를 바꾸면 안 된다
	await expect.poll(async () => (await stage.boundingBox())!.width).toBeLessThan(P1080.width - 300);
	const frame = (await projector.locator('iframe[title="슬라이드"]').boundingBox())!;
	expect(frame.width / frame.height).toBeCloseTo(16 / 9, 1);
	await expect(projector.getByRole('region', { name: '출석코드' })).toHaveCount(0); // 사이드바에 출석코드 카드가 없다(AC4)
	await expectNoAxeViolations(projector, '프로젝터(사이드바)');

	// 다른 창은 열어 둔 채로 이 창에서만 S로 숨긴다(AC9, AC12)
	const other = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	await expect(other.getByRole('region', { name: '퀴즈' })).toBeVisible();
	const otherSidebar = other.locator('aside[data-projector-sidebar]:not([inert])');
	await expect(otherSidebar).toHaveCount(1);
	await projector.keyboard.press('s');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(P1080.width);
	await expect(otherSidebar).toHaveCount(1); // 다른 프로젝터 창은 그대로다
	await expect(other.getByRole('region', { name: '퀴즈' })).toBeVisible();
	expect(await slideMark(projector)).toEqual(slide); // 슬라이드를 다시 불러오지 않았고 위치(번호·단계)도 그대로다
	expect(await room.serverState()).toBe(server); // 서버의 수업 상태가 바뀌지 않았다

	// 직접 숨긴 뒤 마감·응답 변화는 액션이 아니다(AC9). 한참 지켜봐도 나타나지 않는다
	await room.run(quiz.id, 'close');
	await expect(other.getByRole('region', { name: '퀴즈' })).toContainText('마감되었습니다', { timeout: 1_000 });
	await projector.waitForTimeout(1_200);
	await expect(open).toHaveCount(0);

	// 보이기 버튼(마우스를 움직이면 나타난다): 내용이 있으니 누르면 다시 나타나고 이름과 상태가 바뀐다(AC10, AC11)
	await projector.mouse.move(400, 400);
	await projector.mouse.move(420, 420);
	await expect(toggle).toHaveText('사이드바 보이기');
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');
	await toggle.click();
	await expect(open).toHaveCount(1, { timeout: 1_000 });
	await expect(toggle).toHaveText('사이드바 숨기기');
	await expect(toggle).toHaveAttribute('aria-expanded', 'true');
	await toggle.click(); // 버튼으로도 같은 결과로 숨는다
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	await expect(toggle).toHaveAttribute('aria-expanded', 'false');

	// 결과 보이기는 새 액션이라 다시 나타난다(AC6, AC9)
	await room.run(quiz.id, 'show');
	await expect(open).toHaveCount(1, { timeout: 1_000 });
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: 가');

	// 내리면 내용이 없어져 숨고, 그 창의 직접 숨김도 풀린다(AC7). 조작도 사라진다
	await projector.keyboard.press('s');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	await room.run(quiz.id, 'dismiss');
	await expect(other.getByRole('region', { name: '퀴즈' })).toHaveCount(0, { timeout: 1_000 });
	await expect(otherSidebar).toHaveCount(0);
	await projector.keyboard.press('s'); // 내용이 없으면 S는 아무 일도 하지 않는다(AC10)
	await expect(open).toHaveCount(0);
	await expect(toggle).toHaveCount(0);
	const reopened = await room.makeQuiz('다음 문제');
	await room.run(reopened.id, 'open'); // 숨김이 풀렸으니 새 내용은 나타난다
	await expect(open).toHaveCount(1, { timeout: 1_000 });
	expect(await slideMark(projector)).toEqual(slide);
});

test('직접 숨긴 사이드바는 창을 새로 열면 기본 상태에서 내용이 있으면 나타나고, 연결이 끊겼다 돌아와도 숨김이 유지된다 (AC12, AC14)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await liveRoom('프로젝터 재연결');
	await room.attendance('close');
	const quiz = await room.makeQuiz('재연결 시험 문제');
	await room.run(quiz.id, 'open');

	const context = await browser.newContext({ viewport: P720 });
	contexts.push(context);
	const projector = await context.newPage();
	const sockets = await controlSockets(projector);
	await projector.goto('/api/auth/github/login');
	await projector.waitForURL('**/courses');
	await projector.goto(`/courses/${room.id}/projector`);
	await noTransitions(projector);
	const open = projector.locator('aside[data-projector-sidebar]:not([inert])');
	// 열자마자 내용이 있으면 나타난다(AC14: 처음 불러온 상태)
	await expect(open).toHaveCount(1);

	await projector.keyboard.press('s');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	await sockets.drop();
	await expect(projector.getByText('연결 끊김')).toBeVisible();
	await sockets.restore();
	await expect(projector.getByText('연결 끊김')).toHaveCount(0, { timeout: 20_000 });
	await expect(open).toHaveCount(0); // 같은 내용이면 직접 숨김이 유지된다
	await room.run(quiz.id, 'close');
	await expect(open).toHaveCount(0);

	// 창을 닫았다 다시 열면 기본 상태에서 시작하고 내용이 있으니 나타난다(AC12)
	await projector.reload();
	await expect(open).toHaveCount(1);
});

test('출석 배너는 슬라이드 오른쪽 위에 얹히고 슬라이드 크기를 바꾸지 않으며, 마감하면 사라지고 다시 열면 나타난다. 1280×720과 1920×1080의 코드 높이를 기록한다 (AC2, AC3, AC4)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await liveRoom('프로젝터 배너');
	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const teacherCode = teacher.getByTestId('attendance-code');
	await expect(teacherCode).toHaveText(/^\d{4,8}$/);

	for (const size of [P720, P1080]) {
		const projector = await professorPage(browser, `/courses/${room.id}/projector`, size);
		const stage = projector.locator('[data-stage]');
		const banner = projector.getByRole('region', { name: '출석코드' });
		const digits = projector.getByTestId('projector-code');
		const open = projector.locator('aside[data-projector-sidebar]:not([inert])');
		await expect(banner).toBeVisible();
		await expect(digits).toHaveText(/^\d{4,8}$/);
		await expect(projector.getByText('15초마다 바뀝니다')).toHaveCount(0);
		await expect(open).toHaveCount(0); // 출석만으로는 사이드바가 나타나지 않는다(AC4)
		await expect(banner.locator('[data-ring]')).toBeVisible(); // 남은 시간 원

		// 배너는 슬라이드 상자(16:9) 안 오른쪽 위에 있고, 슬라이드는 화면 가득이다
		const frame = (await projector.locator('iframe[title="슬라이드"]').boundingBox())!;
		const box = (await banner.boundingBox())!;
		expect(frame.width).toBeGreaterThanOrEqual(size.width - 1);
		expect(box.x).toBeGreaterThanOrEqual(frame.x + frame.width / 2);
		expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
		expect(box.y).toBeGreaterThanOrEqual(frame.y);
		expect(box.y + box.height).toBeLessThanOrEqual(frame.y + frame.height / 2);
		// 왼쪽 위에는 아무것도 얹히지 않는다(AC3)
		const leftTop = await projector.evaluate(
			([x, y, w, h]) =>
				[...document.querySelectorAll('[data-stage] *')].filter((el) => {
					if (el.tagName === 'IFRAME' || !(el.textContent ?? '').trim() || el.children.length > 0) return false;
					const r = el.getBoundingClientRect();
					return r.width > 2 && r.height > 2 && r.x < x + w / 2 && r.y < y + h / 2 && r.x + r.width > x && r.y + r.height > y;
				}).length,
			[frame.x, frame.y, frame.width, frame.height]
		);
		expect(leftTop).toBe(0);

		// 코드 숫자 높이 기록: 수동 확인 T011의 입력이다
		const height = (await digits.boundingBox())!.height;
		test.info().annotations.push({ type: `코드 숫자 높이 ${size.width}×${size.height}`, description: `${Math.round(height)}px` });
		console.log(`[T005] 코드 숫자 높이 ${size.width}×${size.height}: ${height.toFixed(1)}px`);
		expect(height).toBeGreaterThan(30);
		expect(await digits.evaluate((el) => (el.parentElement as HTMLElement).scrollWidth <= (el.parentElement as HTMLElement).clientWidth + 1)).toBe(true); // 상자를 넘지 않는다

		// 교수 화면과 같은 코드(코드 경계 순간은 attendance-flow가 본다. 경계 근처는 피한다)
		await expect.poll(async () => (await digits.textContent()) === (await teacherCode.textContent()), { timeout: 5_000 }).toBe(true);
		await expectNoAxeViolations(projector, `프로젝터(배너 ${size.width}×${size.height})`);

		// 마감하면 사라지고, 다시 열면 나타난다. 그동안 슬라이드 크기는 같다
		await markSlide(projector);
		const slide = await slideMark(projector);
		await room.attendance('close');
		await expect(banner).toHaveCount(0, { timeout: 2_000 });
		expect((await projector.locator('iframe[title="슬라이드"]').boundingBox())!.width).toBeCloseTo(frame.width, 0);
		await room.attendance('reopen');
		await expect(banner).toBeVisible({ timeout: 2_000 });
		await expect(digits).toHaveText(/^\d{4,8}$/);
		expect((await projector.locator('iframe[title="슬라이드"]').boundingBox())!.width).toBeCloseTo(frame.width, 0);
		expect(await slideMark(projector)).toEqual(slide);
	}
});

test('채팅 표시를 켜면 사이드바가 나타나 슬라이드가 남은 폭에 16:9로 맞고, 끄면 사라진다. 출석 배너는 슬라이드 위에 그대로 있다 (AC4, AC6, AC7)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await liveRoom('프로젝터 채팅 사이드바');
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	const stage = projector.locator('[data-stage]');
	const open = projector.locator('aside[data-projector-sidebar]:not([inert])');
	const chat = projector.getByRole('region', { name: '채팅' });
	const banner = projector.getByRole('region', { name: '출석코드' });
	await expect(banner).toBeVisible();
	await expect(open).toHaveCount(0);
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(P720.width);

	await room.chatOn(true); // 글이 없어도 채팅을 켜 둔 동안은 내용이 있다(AC7)
	await expect(chat).toBeVisible({ timeout: 1_000 });
	await expect(open).toHaveCount(1);
	await expect.poll(async () => (await stage.boundingBox())!.width).toBeLessThan(P720.width - 300);
	const frame = (await projector.locator('iframe[title="슬라이드"]').boundingBox())!;
	expect(frame.width / frame.height).toBeCloseTo(16 / 9, 1);
	expect(frame.x + frame.width).toBeLessThanOrEqual((await open.boundingBox())!.x + 1);
	await expect(banner).toBeVisible(); // 배너는 사이드바가 아니라 슬라이드 위(AC4)
	expect((await banner.boundingBox())!.x + (await banner.boundingBox())!.width).toBeLessThanOrEqual((await open.boundingBox())!.x);

	// 직접 숨기면 새 채팅 글은 나타나지 않는다(AC8)
	await projector.keyboard.press('s');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	expect((await room.api.post(`/api/class/${room.id}/sessions/${room.sessionId}/chat`, { data: { body: '숨긴 동안의 새 글', client_key: `k-${Math.random()}` } })).status()).toBe(201);
	await projector.waitForTimeout(1_200);
	await expect(open).toHaveCount(0);

	await room.chatOn(false);
	await expect(open).toHaveCount(0);
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(P720.width);
});
