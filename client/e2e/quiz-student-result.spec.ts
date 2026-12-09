import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 005 T021: 실제 서버로 학생 퀴즈 카드의 마감과 결과(AC18~AC20, AC13 학생 쪽 1초). 390×844. 스크린숏은 notes/T021에 둔다.
// 학생이 한 명이라 10명 이상의 막대와 "기타"로 합친 모양은 단위 테스트(PublicQuizResult.test.ts)로만 확인한다
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T021/', import.meta.url));
test.use({ viewport: { width: 390, height: 844 } });

test('마감하면 내 답이 남고, 결과를 보이면 정답과 맞음·틀림이 1초 안에 보이며, 내리면 사라진다', async ({ page }) => {
	test.setTimeout(120_000);
	const kim = student('quiz-result', '김철수');
	const room = await classroomWith([kim], `퀴즈 결과 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '6주차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const make = async (data: object) => {
		const res = await room.api.post(base, { data });
		expect(res.status(), await res.text()).toBe(201);
		return (await res.json()).quiz;
	};
	const run = async (id: number, action: string) => expect((await room.api.post(`${base}/${id}/${action}`)).status()).toBe(200);
	const right = await make({ kind: 'choice', prompt: '안전한 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 0 });
	const wrong = await make({ kind: 'choice', prompt: '멱등하지 않은 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 1 });
	const silent = await make({ kind: 'choice', prompt: '가장 알맞은 것은?', choices: ['가', '나'], correct: 0 });
	const short = await make({ kind: 'short', prompt: '우리나라의 수도는?' });
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);

	await requestCode(page, room.token, kim.email);
	await typeCode(page, await lastCode(kim.email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByText('내 닉네임')).toBeVisible();
	await noTransitions(page);
	const card = page.locator('[data-quiz-card]');
	const status = card.locator('[data-quiz-status]');
	const spoken = page.locator('[data-quiz-announce]');
	const answer = async (label: string) => {
		await card.getByText(label, { exact: true }).click();
		await card.getByRole('button', { name: '답 내기' }).click();
		await expect(card.getByRole('radio', { name: new RegExp(`${label}.*내 답`) })).toBeChecked();
	};

	// 맞은 답: 마감 → 결과 보이기 → 내리기 → 다시 보이기
	await run(right.id, 'open');
	await answer('GET');
	await run(right.id, 'close');
	await expect(status).toHaveText('퀴즈가 마감되었습니다.');
	await expect(card.getByRole('radio', { name: /GET.*내 답/ })).toBeChecked();
	await expect(card.getByRole('radio', { name: 'POST' })).toBeDisabled();
	await expect(card.getByRole('button', { name: '답 내기' })).toHaveAttribute('aria-disabled', 'true');
	await expect(card).not.toContainText(/\d+%|\d+명|정답|맞았습니다|틀렸습니다/); // 결과 전: 분포·응답 수·정답 없음(AC20)
	await page.screenshot({ path: `${SHOTS}01-closed.png`, fullPage: true });
	await expectNoAxeViolations(page, '마감된 카드');

	await run(right.id, 'show');
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: GET', { timeout: 1000 });
	await expect(card.locator('[data-quiz-verdict]')).toHaveText('맞았습니다');
	await expect(card).toContainText('내 답: GET');
	await expect(card).toContainText('응답이 10명 미만이라 선택지 분포는 보이지 않습니다.');
	await expect(card).toContainText('정답률 75% 이상');
	await expect(card).not.toContainText(/응답 \d+명/); // 객관식에는 응답 인원이 없다(AC20)
	await expect(card.getByRole('radio')).toHaveCount(0);
	await expect(spoken).toHaveText('결과가 공개되었습니다. 맞았습니다.');
	await page.screenshot({ path: `${SHOTS}02-result-correct.png`, fullPage: true });
	await expectNoAxeViolations(page, '결과 카드');
	await expectNoHorizontalScroll(page, '결과 카드');

	await page.reload(); // 늦게 들어온 학생: 결과와 내 답이 함께 보인다
	await noTransitions(page);
	await expect(card.locator('[data-quiz-verdict]')).toHaveText('맞았습니다');

	await run(right.id, 'dismiss');
	await expect(card).toHaveCount(0, { timeout: 1000 });
	await run(right.id, 'show');
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: GET', { timeout: 1000 });

	// 틀린 답
	await run(wrong.id, 'open');
	await expect(card.getByRole('group', { name: wrong.prompt })).toBeVisible();
	await answer('PUT');
	await run(wrong.id, 'close');
	await run(wrong.id, 'show');
	await expect(card.locator('[data-quiz-verdict]')).toHaveText('틀렸습니다', { timeout: 1000 });
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: POST');
	await expect(card).toContainText('내 답: PUT');
	await expect(spoken).toHaveText('결과가 공개되었습니다. 틀렸습니다.');
	await page.screenshot({ path: `${SHOTS}03-result-wrong.png`, fullPage: true });

	// 답을 내지 않음, 응답 0명
	await run(silent.id, 'open');
	await expect(card.getByRole('group', { name: silent.prompt })).toBeVisible();
	await run(silent.id, 'close');
	await expect(card).toContainText('답을 내지 않았습니다.');
	await run(silent.id, 'show');
	await expect(card).toContainText('응답이 없습니다.', { timeout: 1000 });
	await expect(card.locator('[data-quiz-verdict]')).toHaveCount(0);
	await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: 가');
	await expect(spoken).toHaveText('결과가 공개되었습니다. 답을 내지 않았습니다.');
	await page.screenshot({ path: `${SHOTS}04-result-none.png`, fullPage: true });

	// 단답: 응답 인원과 내 답만
	await run(short.id, 'open');
	await card.getByRole('textbox', { name: short.prompt }).fill('서울');
	await card.getByRole('button', { name: '답 내기' }).click();
	await expect(card.locator('[data-quiz-mine]')).toContainText('서울');
	await run(short.id, 'close');
	await expect(status).toHaveText('퀴즈가 마감되었습니다.');
	await run(short.id, 'show');
	await expect(card).toContainText('응답 1명', { timeout: 1000 });
	await expect(card).toContainText('내 답: 서울');
	await expect(card.locator('[data-quiz-verdict], [data-quiz-correct]')).toHaveCount(0);
	await expect(spoken).toHaveText('결과가 공개되었습니다.');
	await page.screenshot({ path: `${SHOTS}05-result-short.png`, fullPage: true });
	await expectNoAxeViolations(page, '단답 결과');

	// 내리면 사라진다
	await run(short.id, 'dismiss');
	await expect(card).toHaveCount(0, { timeout: 1000 });
});
