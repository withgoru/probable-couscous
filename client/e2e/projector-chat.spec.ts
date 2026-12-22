import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T022: 실제 서버로 프로젝터의 채팅을 연다(T013의 해상도 1280×720, 1920×1080).
// 교수가 "프로젝터에 채팅 표시"를 켜면 1초 안에 오른쪽 사이드바에 채팅이 나타나고(출석코드는 사이드바가 아니라 슬라이드 위 배너), 끄면 사라진다(AC20, AC22).
// 공개된 글만 보이고 최근 글이 아래, 넘치는 옛 글은 위로 밀린다(AC21). 여러 화면이 함께 도는 흐름 전체는 T026에서 본다
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T022/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P720 = { width: 1280, height: 720 };
const P1080 = { width: 1920, height: 1080 };
const NOTICE = '닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다.';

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
async function professorPage(browser: Browser, path: string, viewport: { width: number; height: number }): Promise<Page> {
	const page = await open(browser, viewport);
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return page;
}
async function liveRoom(title: string, students: ReturnType<typeof student>[] = []) {
	const room = await classroomWith(students, `${title} ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '20주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;
	const say = async (body: string) => {
		const r = await room.api.post(chatUrl, { data: { body, client_key: `${body}-${Math.random()}` } });
		expect(r.status(), await r.text()).toBe(201);
		return (await r.json()).message as { id: number };
	};
	return { ...room, sessionId: session.id as number, chatUrl, say };
}

test('교수가 켜면 프로젝터 사이드바에 채팅이 나타나고(출석코드는 배너), 끄면 사라져 슬라이드가 화면 가득이 된다 (004 AC20, AC22)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await liveRoom('프로젝터 채팅');
	await room.say('오늘은 HTTP 메서드를 봅니다.');
	await room.say('질문은 채팅으로 남겨 주세요.');

	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	const card = projector.getByRole('region', { name: '출석코드' });
	const chat = projector.getByRole('region', { name: '채팅' });
	const stage = projector.locator('[data-stage]');
	await expect(card).toBeVisible(); // 수업을 시작하면 출석을 받는다
	await expect(chat).toHaveCount(0); // 처음에는 꺼져 있다

	// 교수 화면의 스위치로 켠다: 1초 안에 사이드바가 열리고 채팅이 나타난다. 출석코드는 사이드바가 아니라 슬라이드 위 배너다(010 AC4)
	await teacher.getByRole('banner').getByRole('switch', { name: '프로젝터에 채팅 표시' }).click();
	await expect(chat).toBeVisible({ timeout: 1_000 });
	const cardBox = (await card.boundingBox())!;
	const stageBox = (await stage.boundingBox())!;
	expect(cardBox.x).toBeGreaterThanOrEqual(stageBox.x);
	expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(stageBox.x + stageBox.width); // 배너는 슬라이드 자리 안
	expect(cardBox.x + cardBox.width).toBeLessThanOrEqual((await chat.boundingBox())!.x); // 사이드바(채팅) 위가 아니다
	await expect(chat.getByRole('listitem')).toHaveCount(2);
	await expect(chat.getByRole('listitem').first()).toContainText('교수');
	await expect(chat).toContainText(NOTICE);
	// 슬라이드는 사이드바에 가리지 않는다
	await expect.poll(async () => (await stage.boundingBox())!.x + (await stage.boundingBox())!.width).toBeLessThanOrEqual((await chat.boundingBox())!.x);
	await expect(projector.getByRole('switch')).toHaveCount(0); // 프로젝터에는 켜고 끄는 조작이 없다(AC22)
	await projector.screenshot({ path: `${SHOTS}projector-1280x720-card.png` });
	await expectNoAxeViolations(projector, '프로젝터(출석 배너와 채팅 사이드바)');

	// 출석을 닫으면 채팅이 사이드바 전체를 채운다
	await skipAttendance(room.api, room.id, room.sessionId);
	await expect(card).toHaveCount(0);
	await expect(chat).toBeVisible();
	const aside = projector.locator('aside[data-projector-sidebar]');
	expect((await chat.boundingBox())!.height).toBeGreaterThan(P720.height * 0.8);
	await projector.screenshot({ path: `${SHOTS}projector-1280x720-nocard.png` });

	// 끄면 1초 안에 채팅과 사이드바가 사라지고 슬라이드가 화면 가득으로 돌아간다
	await teacher.getByRole('banner').getByRole('switch', { name: '프로젝터에 채팅 표시' }).click();
	await expect(chat).toHaveCount(0, { timeout: 1_000 });
	await expect(aside).toBeHidden();
	await expect.poll(async () => (await stage.boundingBox())!.width).toBe(P720.width);
});

test('프로젝터에는 공개된 글만 보이고, 최근 글이 아래이며 넘치는 옛 글은 위로 밀린다 (004 AC21)', async ({ browser }) => {
	test.setTimeout(120_000);
	const yoon = student('proj-chat');
	const room = await liveRoom('프로젝터 채팅 글', [yoon]);
	await skipAttendance(room.api, room.id, room.sessionId);
	expect((await room.api.put(`/api/classrooms/${room.id}/sessions/${room.sessionId}/chat-settings`, { data: { on_projector: true } })).ok()).toBe(true);
	for (let i = 1; i <= 14; i += 1) await room.say(`교수 안내 ${i}번: 오늘 실습은 ${i}단계까지 진행합니다.`);

	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P1080);
	const chat = projector.getByRole('region', { name: '채팅' });
	await expect(chat).toBeVisible();
	const items = chat.getByRole('listitem');
	await expect(items).toHaveCount(14);
	// 최근 글이 아래에 보이고, 넘친 옛 글은 목록 위로 밀려 잘린다
	const viewport = chat.locator('ol').locator('..');
	const view = (await viewport.boundingBox())!;
	const last = (await items.last().boundingBox())!;
	const first = (await items.first().boundingBox())!;
	expect(last.y + last.height).toBeLessThanOrEqual(view.y + view.height + 1);
	expect(first.y).toBeLessThan(view.y);
	await expect(items.last()).toContainText('14번');

	// 학생 글은 공개 대기(5초) 동안 나타나지 않고, 공개되면 아래에 붙는다
	const pupil = await open(browser, { width: 390, height: 844 });
	await requestCode(pupil, room.token, yoon.email);
	await typeCode(pupil, await lastCode(yoon.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	const box = pupil.getByRole('textbox', { name: '채팅 입력' });
	await box.fill('404는 클라이언트 오류인가요?');
	const sentAt = Date.now();
	await box.press('Enter');
	const row = items.filter({ hasText: '404는 클라이언트 오류인가요?' });
	// 공개 대기 동안(보낸 뒤 4.5초까지) 한 번도 나타나지 않는다: 그동안 계속 지켜본다(리뷰)
	while (Date.now() < sentAt + 4_500) {
		expect(await row.count()).toBe(0);
		await projector.waitForTimeout(100);
	}
	await expect(row).toBeVisible({ timeout: 3_000 });
	await expect(items.last()).toContainText('404는 클라이언트 오류인가요?');
	const nickname = (await row.locator('span').first().textContent())!.trim();
	expect(nickname).not.toBe('교수');
	expect(await projector.locator('body').innerText()).not.toContain(yoon.email);
	await projector.screenshot({ path: `${SHOTS}projector-1920x1080-nocard.png` });

	// 교수가 숨기면 1초 안에 사라진다
	const id = (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${room.sessionId}/chat/messages`)).json()).messages.find(
		(m: { body?: string }) => m.body === '404는 클라이언트 오류인가요?'
	)?.id;
	expect(id).toBeTruthy();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/chat/${id}/hide`)).ok()).toBe(true);
	await expect(row).toHaveCount(0, { timeout: 1_000 });
	await expectNoAxeViolations(projector, '프로젝터(채팅만)');

	// 출석을 다시 받으면 배너가 슬라이드 위에 나타나고 채팅은 사이드바에 그대로 있다(1080p)
	const reopened = await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/attendance/reopen`);
	expect(reopened.status(), await reopened.text()).toBe(200);
	const card = projector.getByRole('region', { name: '출석코드' });
	await expect(card).toBeVisible();
	await expect(projector.getByTestId('projector-code')).toHaveText(/^\d{4,8}$/); // 자릿수에 의존하지 않는다
	const banner = (await card.boundingBox())!;
	expect(banner.x + banner.width).toBeLessThanOrEqual((await chat.boundingBox())!.x);
	await expect(items.last()).toBeInViewport();
	await projector.screenshot({ path: `${SHOTS}projector-1920x1080-card.png` });
});
