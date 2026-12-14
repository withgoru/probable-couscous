import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, student, typeCode } from './helpers';

// 005 T022: 실제 서버로 프로젝터의 퀴즈 카드를 연다(T013의 해상도 1280×720, 1920×1080). 스크린숏은 notes/T022에 둔다.
// 열기·마감·결과 보이기·내리기가 1초 안에 나타난다(AC21~AC23, AC13 프로젝터 쪽). 카드에는 조작이 없다(AC24).
// 학생이 한 명이라 10명 이상의 막대는 단위 테스트(ProjectorQuiz.test.ts)로만 본다.
// 알려진 한계(T013): 720p에서 출석 카드가 있는 동안 100자 선택지 5개는 2줄로 잘라도 잘린다. 여기서는 짧은 선택지로 기준(한 줄 5개)을 본다
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T022/', import.meta.url));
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
async function studentPage(browser: Browser, token: string, who: ReturnType<typeof student>): Promise<Page> {
	const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
	contexts.push(context);
	const page = await context.newPage();
	await requestCode(page, token, who.email);
	await typeCode(page, await lastCode(who.email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	// 출석을 받는 동안에는 출석코드 단계가 보여 수업 화면의 글자를 기다릴 수 없다. 입장이 끝나 조용해질 때까지 기다린다
	await page.waitForLoadState('networkidle');
	await expect(page.getByRole('button', { name: '확인하고 입장' })).toHaveCount(0);
	return page;
}
async function liveRoom(title: string, students: ReturnType<typeof student>[]) {
	const room = await classroomWith(students, `${title} ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '6주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const make = async (data: object) => {
		const res = await room.api.post(base, { data });
		expect(res.status(), await res.text()).toBe(201);
		return (await res.json()).quiz as { id: number; prompt: string; choices: { id: number }[] };
	};
	const run = async (id: number, action: string) => expect((await room.api.post(`${base}/${id}/${action}`)).status()).toBe(200);
	return { ...room, sessionId: session.id as number, make, run };
}
async function answer(pupil: Page, roomId: number, sessionId: number, quizId: number, body: object) {
	const status = await pupil.evaluate(
		async ([url, data]) => (await fetch(url as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) })).status,
		[`/api/class/${roomId}/sessions/${sessionId}/quizzes/${quizId}/answers`, { ...body, client_key: `k-${Math.random()}` }]
	);
	expect(status).toBe(201);
}

const FIVE = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'];

test('720p: 출석 배너·퀴즈 카드·채팅이 함께 있어도 퀴즈 카드가 잘리지 않고, 열기→응답→마감→결과→내리기가 1초 안에 나타난다 (AC21~AC24)', async ({ browser }) => {
	test.setTimeout(120_000);
	const kim = student('quiz-proj', '김철수');
	const room = await liveRoom('프로젝터 퀴즈', [kim]);
	const quiz = await room.make({ kind: 'choice', prompt: 'HTTP 메서드 가운데 서버의 상태를 바꾸지 않는 안전한 메서드는 무엇인가요?', choices: FIVE, correct: 0 });
	const pupil = await studentPage(browser, room.token, kim);
	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	const code = projector.getByRole('region', { name: '출석코드' });
	const card = projector.getByRole('region', { name: '퀴즈' });
	const chat = projector.getByRole('region', { name: '채팅' });
	const aside = projector.locator('aside[data-projector-sidebar]');
	await expect(code).toBeVisible();
	await teacher.getByRole('banner').getByRole('switch', { name: '프로젝터에 채팅 표시' }).click();
	await expect(chat).toBeVisible({ timeout: 1_000 }); // 퀴즈 전에는 출석 카드 아래에 보인다
	await expect(card).toHaveCount(0); // 열기 전에는 없다

	await room.run(quiz.id, 'open');
	await expect(card).toBeVisible({ timeout: 1_000 });
	await expect(card.getByRole('listitem')).toHaveCount(5);
	await expect(card).toContainText('응답 0명');
	await expect(card).not.toContainText(/정답|%/);
	await expect(card.locator('button, input, a')).toHaveCount(0); // 조작이 없다(AC24)
	// 출석코드는 사이드바가 아니라 슬라이드 위 배너다(010 AC4). 사이드바 순서는 퀴즈 카드, 채팅
	expect((await code.boundingBox())!.x + (await code.boundingBox())!.width).toBeLessThanOrEqual((await aside.boundingBox())!.x);
	// T013 기준: 한 줄짜리 선택지 5개 카드가 잘리지 않는다(카드 아래 끝이 사이드바 안쪽 여백 24px 안에 있다)
	const cardBox = (await card.boundingBox())!;
	const asideBox = (await aside.boundingBox())!;
	expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(asideBox.y + asideBox.height - 24 + 1);
	// 출석코드가 배너로 나가 사이드바 높이를 쓰지 않으므로 720p에서도 퀴즈 카드 아래에 채팅이 보인다(010 AC4).
	// 남는 자리가 160px 이하일 때 채팅이 사라지는 규칙은 ProjectorQuiz·화면 단위 시험이 지킨다
	await expect(chat).toBeVisible();
	expect((await chat.boundingBox())!.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
	await projector.screenshot({ path: `${SHOTS}01-open-720p-attendance-chat.png` });
	await expectNoAxeViolations(projector, '프로젝터(출석·퀴즈·채팅)');

	await answer(pupil, room.id, room.sessionId, quiz.id, { choice_id: quiz.choices[0].id });
	await expect(card).toContainText('응답 1명', { timeout: 1_000 });
	await room.run(quiz.id, 'close');
	await expect(card).toContainText('마감되었습니다', { timeout: 1_000 });
	await expect(card).toContainText('응답 1명');
	await expect(card).not.toContainText(/정답|%/); // 결과 전에는 정답·분포가 없다

	await room.run(quiz.id, 'show');
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: GET', { timeout: 1_000 });
	await expect(card).toContainText('응답이 10명 미만이라 선택지 분포는 보이지 않습니다.');
	await expect(card).toContainText('정답률 75% 이상');
	await expect(card).toContainText('응답 1명');
	await expect(card).not.toContainText('마감되었습니다');
	await expect(card.locator('button, input, a')).toHaveCount(0);
	await projector.screenshot({ path: `${SHOTS}02-result-720p-attendance-chat.png` });
	await expectNoAxeViolations(projector, '프로젝터(결과)');

	await room.run(quiz.id, 'dismiss');
	await expect(card).toHaveCount(0, { timeout: 1_000 });
	await expect(chat).toBeVisible(); // 퀴즈를 내리면 자리가 생겨 채팅이 다시 보인다. 출석 배너도 남는다
	await expect(code).toBeVisible();
	expect((await code.boundingBox())!.x + (await code.boundingBox())!.width).toBeLessThanOrEqual((await chat.boundingBox())!.x);
	await projector.screenshot({ path: `${SHOTS}05-dismissed-720p-attendance-chat.png` });
});

test('1080p: 퀴즈만 있으면 사이드바가 생기고, 내리면 사라져 슬라이드가 화면 가득으로 돌아간다. 단답은 응답 인원만 (AC22, AC23)', async ({ browser }) => {
	test.setTimeout(120_000);
	const kim = student('quiz-proj-b', '김철수');
	const room = await liveRoom('프로젝터 퀴즈 단답', [kim]);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/attendance/close`)).status()).toBe(200);
	const choice = await room.make({ kind: 'choice', prompt: '가장 알맞은 것은?', choices: ['가', '나'], correct: 0 });
	const short = await room.make({ kind: 'short', prompt: '우리나라의 수도는?' });
	const pupil = await studentPage(browser, room.token, kim);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P1080);
	const card = projector.getByRole('region', { name: '퀴즈' });
	const aside = projector.locator('aside[data-projector-sidebar]:not([inert])');
	const stage = projector.locator('[data-stage]');
	await expect(aside).toHaveCount(0);
	const full = (await stage.boundingBox())!.width;
	expect(full).toBeGreaterThan(1800);

	await room.run(choice.id, 'open');
	await expect(card).toBeVisible({ timeout: 1_000 });
	await expect(aside).toHaveCount(1);
	await expect(card.getByRole('listitem')).toHaveCount(2);
	expect((await stage.boundingBox())!.width).toBeLessThan(full - 300); // 슬라이드는 남은 폭에 맞춘다
	await projector.screenshot({ path: `${SHOTS}03-open-1080p-only-quiz.png` });
	await room.run(choice.id, 'close');
	await room.run(choice.id, 'show');
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: 가', { timeout: 1_000 });
	await expect(card).toContainText('응답이 없습니다.');
	await room.run(choice.id, 'dismiss');
	await expect(card).toHaveCount(0, { timeout: 1_000 });
	await expect(aside).toHaveCount(0);
	expect((await stage.boundingBox())!.width).toBeGreaterThan(1800); // 화면 가득으로 돌아간다

	await room.run(short.id, 'open');
	await expect(card).toBeVisible({ timeout: 1_000 });
	await expect(card.getByRole('listitem')).toHaveCount(0);
	await answer(pupil, room.id, room.sessionId, short.id, { text: '서울' });
	await expect(card).toContainText('응답 1명', { timeout: 1_000 });
	await room.run(short.id, 'close');
	await room.run(short.id, 'show');
	await expect(card).toContainText('응답 1명', { timeout: 1_000 });
	await expect(card).not.toContainText('서울'); // 단답 글은 프로젝터에 나오지 않는다(C4)
	await expect(card.locator('[data-quiz-correct], [data-bar]')).toHaveCount(0);
	await projector.screenshot({ path: `${SHOTS}04-result-short-1080p.png` });
	await expectNoAxeViolations(projector, '프로젝터(단답 결과)');
});
