import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 005 T020: 실제 서버로 학생 퀴즈 카드(AC16, AC17, AC30). 390×844. 스크린숏은 notes/T020에 둔다
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T020/', import.meta.url));
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const PHONE = { width: 390, height: 844 };
test.use({ viewport: PHONE });

test('열린 퀴즈에 키보드로 답하고 바꾸며, 끊겼다 붙어도 내 답이 남는다', async ({ page }) => {
	test.setTimeout(90_000);
	const kim = student('quiz-card', '김철수');
	const room = await classroomWith([kim], `학생 퀴즈 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '5주차' } })).json();
	const deck = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(deck.status()).toBe(200);
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const make = async (data: object) => {
		const res = await room.api.post(base, { data });
		expect(res.status(), await res.text()).toBe(201);
		return (await res.json()).quiz;
	};
	const run = async (id: number, action: string) => expect((await room.api.post(`${base}/${id}/${action}`)).status()).toBe(200);
	const choice = await make({
		kind: 'choice',
		prompt: 'HTTP 메서드 가운데 서버의 상태를 바꾸지 않는 안전한 메서드는 무엇인가요?',
		choices: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
		correct: 0
	});
	const short = await make({ kind: 'short', prompt: '우리나라의 수도는?' });
	const long = await make({
		kind: 'choice',
		prompt: '가장 알맞은 설명은?',
		choices: ['가'.repeat(100), '나'.repeat(100)],
		correct: 0
	});
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id); // 결석인 채 창이 닫힘: 수기 출석 요청 버튼까지 있는 가장 높은 화면

	const sockets = await controlSockets(page);
	await requestCode(page, room.token, kim.email);
	await typeCode(page, await lastCode(kim.email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await noTransitions(page);
	const card = page.locator('[data-quiz-card]');
	await expect(card).toHaveCount(0);

	// 열면 새로 고치지 않고 카드가 나타나고, 답 내기까지 스크롤 없이 보인다(AC16, T013 위험 5)
	await run(choice.id, 'open');
	await expect(card.getByRole('group', { name: choice.prompt })).toBeVisible();
	await expect(page.locator('[data-quiz-announce]')).toHaveText('퀴즈가 열렸습니다.');
	const submit = card.getByRole('button', { name: /^답 (내기|바꾸기)$/ });
	await expect(submit).toBeInViewport({ ratio: 1 });
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	await page.screenshot({ path: `${SHOTS}01-open-choice.png` });
	await expectNoAxeViolations(page, '학생 퀴즈 카드');
	await expectNoHorizontalScroll(page, '학생 퀴즈 카드');

	// 키보드만으로: Tab으로 묶음에 들어가 화살표로 고르고 Enter(AC30). 화살표는 슬라이드를 넘기지 않는다
	await card.getByRole('radio', { name: 'GET' }).focus();
	await page.keyboard.press('ArrowDown');
	await expect(card.getByRole('radio', { name: 'POST' })).toBeChecked();
	await page.keyboard.press('ArrowRight');
	await expect(card.getByRole('radio', { name: 'PUT' })).toBeChecked();
	await expect(page.getByRole('button', { name: '교수 화면으로' })).toHaveCount(0);
	await page.keyboard.press('Tab');
	await expect(submit).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(card.locator('[data-quiz-status]')).toHaveText('답을 냈습니다. 마감 전까지 바꿀 수 있습니다.');
	await expect(card.getByRole('radio', { name: /PUT.*내 답/ })).toBeChecked();
	await expect(submit).toHaveText(/답 내기/);

	// 바꾸기
	await card.getByText('GET', { exact: true }).click();
	await expect(submit).toHaveText(/답 바꾸기/);
	await submit.click();
	await expect(card.getByRole('radio', { name: /GET.*내 답/ })).toBeChecked();
	await page.screenshot({ path: `${SHOTS}02-answered.png`, fullPage: true });
	await expectNoAxeViolations(page, '답을 낸 퀴즈 카드');

	// 끊기면 안내와 함께 막히고, 다시 붙으면 내 답이 돌아온다(오류 표)
	await sockets.drop();
	await expect(page.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeVisible();
	await expect(submit).toHaveAttribute('aria-disabled', 'true');
	await page.screenshot({ path: `${SHOTS}03-offline.png` });
	await sockets.restore();
	await expect(submit).toHaveAttribute('aria-disabled', 'false', { timeout: 20_000 });
	await page.reload(); // 새로 연 화면은 서버의 내 답만으로 그린다
	await noTransitions(page);
	await expect(card.getByRole('radio', { name: /GET.*내 답/ })).toBeChecked();
	await expect(page.frameLocator('iframe[title="수업 슬라이드"]').locator('body')).toContainText('표지');

	// 마감하면 고를 수 없고 답 내기를 쓸 수 없다(AC10)
	await run(choice.id, 'close');
	await expect(card.locator('[data-quiz-status]')).toHaveText('퀴즈가 마감되었습니다.');
	await expect(card.getByRole('radio', { name: 'POST' })).toBeDisabled();
	await expect(submit).toHaveAttribute('aria-disabled', 'true');
	await expect(submit).toHaveCSS('opacity', '0.5'); // 막힌 것이 눈에도 보인다
	await page.screenshot({ path: `${SHOTS}04-closed.png` });
	await expectNoAxeViolations(page, '마감된 퀴즈 카드');

	// 단답
	await run(short.id, 'open');
	const input = card.getByRole('textbox', { name: short.prompt });
	await expect(card.getByText('100자 남음')).toBeVisible();
	await submit.click();
	await expect(card.getByRole('alert')).toHaveText('답을 고르거나 써 주세요.');
	await input.fill('가'.repeat(103));
	await expect(card.getByText('3자 넘음')).toBeVisible();
	await submit.click();
	await expect(card.getByRole('alert')).toHaveText('답은 1~100자로 써 주세요.');
	await input.fill('  서울 ');
	await input.press('Enter');
	await expect(card.locator('[data-quiz-mine]')).toHaveText(/내 답:\s*서울/);
	await expect(submit).toHaveText(/답 내기/);
	await page.screenshot({ path: `${SHOTS}05-short.png` });
	await expectNoAxeViolations(page, '단답 퀴즈 카드');
	await run(short.id, 'close');

	// 긴 선택지는 한 칸(스크롤은 받아들임, T013). 끊긴 동안 열린 퀴즈도 다시 붙으면 보인다(오류 표)
	await sockets.drop();
	await expect(page.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeVisible();
	await run(long.id, 'open');
	await expect(card.getByRole('group', { name: long.prompt })).toHaveCount(0);
	await sockets.restore();
	await expect(card.getByRole('group', { name: long.prompt })).toBeVisible({ timeout: 20_000 });
	const boxes = card.locator('[data-quiz-choices] label');
	await expect(boxes).toHaveCount(2);
	const [first, second] = [await boxes.nth(0).boundingBox(), await boxes.nth(1).boundingBox()];
	expect(second!.y).toBeGreaterThan(first!.y + first!.height - 1);
	await page.screenshot({ path: `${SHOTS}06-long.png`, fullPage: true });
	await expectNoHorizontalScroll(page, '긴 선택지');

	// 내리면 카드가 사라진다
	await run(long.id, 'close');
	await run(long.id, 'dismiss');
	await expect(card).toHaveCount(0);
});
