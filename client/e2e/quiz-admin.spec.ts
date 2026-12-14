import { fileURLToPath } from 'node:url';
import { expect, test, type Browser } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';

const SHOTS_T016 = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T016/', import.meta.url));

// 005 T015: 실제 서버로 관리 페이지의 퀴즈 카드에서 만들고 고치고 지운다(AC1~AC5). 스크린숏은 notes/T015에 둔다
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T015/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };

test.use({ viewport: LAPTOP });

async function adminPage(browser: Browser, id: number, sessionId: number, viewport = LAPTOP) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await openCourse(page, id, `sessions/${sessionId}`);
	await noTransitions(page);
	return page;
}

test('관리 페이지 퀴즈 카드에서 객관식·단답을 만들고, 고치고, 지운다 (005 AC1~AC5)', async ({ browser }) => {
	test.setTimeout(60_000);
	const room = await classroomWith([], `퀴즈 준비 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차' } })).json();
	const page = await adminPage(browser, room.id, session.id);
	const card = page.locator('section', { has: page.getByRole('heading', { name: '퀴즈', exact: true }) });

	// 빈 회차(AC1)
	await expect(card.getByText('이 회차에는 퀴즈가 없습니다. 퀴즈를 만들어 수업을 준비하세요.')).toBeVisible();
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS}01-empty.png` });

	// 만들기 폼(AC2)과 칸별 오류(AC3): 문제를 비우고 같은 선택지를 둔다
	await card.getByRole('button', { name: '퀴즈 만들기' }).click();
	const form = card.getByRole('form', { name: '새 퀴즈' });
	await expect(form.getByRole('textbox', { name: '문제' })).toBeFocused();
	await form.getByRole('button', { name: '저장' }).click();
	await expect(form.getByText('문제는 1~300자로 써 주세요.')).toBeVisible();
	await expect(form.getByRole('textbox', { name: '문제' })).toBeFocused();
	await form.getByRole('textbox', { name: '문제' }).fill('HTTP에서 안전한 메서드는?');
	await form.getByRole('button', { name: '선택지 추가' }).click();
	await form.getByRole('textbox', { name: '선택지 1' }).fill('GET');
	await form.getByRole('textbox', { name: '선택지 2' }).fill('POST');
	await form.getByRole('textbox', { name: '선택지 3' }).fill('GET ');
	await form.getByRole('radio', { name: /^1\. GET$/ }).check();
	await form.getByRole('button', { name: '저장' }).click();
	await expect(form.getByText('같은 선택지가 있습니다. 하나를 고쳐 주세요.')).toBeVisible();
	await expect(form.getByRole('textbox', { name: '선택지 3' })).toHaveAttribute('aria-invalid', 'true');
	await form.screenshot({ path: `${SHOTS}02-form-errors.png` });
	await expectNoAxeViolations(page);
	await form.getByRole('textbox', { name: '선택지 3' }).fill('PUT');
	await form.getByRole('button', { name: '저장' }).click();

	// 단답(AC2): 선택지와 정답이 사라지고 안내가 보인다
	await card.getByRole('button', { name: '퀴즈 만들기' }).click();
	const short = card.getByRole('form', { name: '새 퀴즈' });
	await short.getByRole('radio', { name: '단답' }).check();
	await expect(short.getByText('단답은 채점하지 않습니다. 답은 교수 화면에만 나열됩니다.')).toBeVisible();
	await expect(short.getByRole('textbox', { name: '선택지 1' })).toHaveCount(0);
	await short.getByRole('textbox', { name: '문제' }).fill('상태 코드 404의 뜻을 한 단어로 쓰세요.');
	await short.screenshot({ path: `${SHOTS}03-short-form.png` });
	await short.getByRole('button', { name: '저장' }).click();

	// 목록: 만든 순서, 준비됨, 고치기·지우기(AC1, AC4)
	const items = card.getByRole('list', { name: '퀴즈 목록' }).getByRole('listitem');
	await expect(items).toHaveCount(2);
	await expect(items.nth(0)).toContainText('HTTP에서 안전한 메서드는?');
	await expect(items.nth(0)).toContainText('객관식');
	await expect(items.nth(1)).toContainText('단답');
	await expect(items.nth(1)).toContainText('준비됨');
	await card.screenshot({ path: `${SHOTS}04-list.png` });

	// 고치기
	await items.nth(0).getByRole('button', { name: '고치기' }).click();
	const edit = card.getByRole('form', { name: '퀴즈 고치기' });
	await expect(edit.getByRole('textbox', { name: '선택지 3' })).toHaveValue('PUT');
	await edit.getByRole('textbox', { name: '문제' }).fill('HTTP에서 안전한(safe) 메서드는?');
	await edit.getByRole('button', { name: '저장' }).click();
	await expect(items.nth(0)).toContainText('HTTP에서 안전한(safe) 메서드는?');
	const stored = (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/quizzes`)).json()).quizzes;
	expect(stored[0].choices.map((c: { label: string; correct: boolean }) => [c.label, c.correct])).toEqual([
		['GET', true],
		['POST', false],
		['PUT', false]
	]);

	// 지우기 확인(AC4)
	await items.nth(1).getByRole('button', { name: '지우기' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('이 퀴즈를 지울까요?');
	await page.screenshot({ path: `${SHOTS}05-delete-confirm.png` });
	await dialog.getByRole('button', { name: '지우기' }).click();
	await expect(items).toHaveCount(1);

	// 연 퀴즈에는 버튼이 없다(AC5)
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/quizzes/${stored[0].id}/open`)).status()).toBe(200);
	await page.reload();
	await noTransitions(page);
	await expect(items.nth(0)).toContainText('열림');
	await expect(items.nth(0).getByRole('button')).toHaveCount(0);
	await card.screenshot({ path: `${SHOTS}06-opened.png` });
});

test('좁은 화면(390px)에서도 폼이 가로로 넘치지 않는다 (005 AC2, C14)', async ({ browser }) => {
	const room = await classroomWith([], `퀴즈 좁은 화면 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차' } })).json();
	const page = await adminPage(browser, room.id, session.id, { width: 390, height: 844 });
	const card = page.locator('section', { has: page.getByRole('heading', { name: '퀴즈', exact: true }) });
	await card.getByRole('button', { name: '퀴즈 만들기' }).click();
	const form = card.getByRole('form', { name: '새 퀴즈' });
	for (let i = 0; i < 3; i++) await form.getByRole('button', { name: '선택지 추가' }).click();
	for (let i = 1; i <= 5; i++) await form.getByRole('textbox', { name: `선택지 ${i}` }).fill('아주 긴 선택지 글입니다 '.repeat(4).trim());
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await form.screenshot({ path: `${SHOTS}07-narrow-form.png` });
});

test('끝난 회차에서 마감한 퀴즈를 펼치면 실제 숫자 결과가 보인다 (005 AC12, AC15, AC25)', async ({ browser }) => {
	test.setTimeout(90_000);
	const kim = student('quizres', '김하늘', '20245678');
	const room = await classroomWith([kim], `퀴즈 결과 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '4주차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const choice = (
		await (await room.api.post(base, { data: { kind: 'choice', prompt: 'HTTP에서 안전한 메서드는?', choices: ['GET', 'POST'], correct: 0 } })).json()
	).quiz;
	const short = (await (await room.api.post(base, { data: { kind: 'short', prompt: '우리나라의 수도는?' } })).json()).quiz;
	const unanswered = (
		await (await room.api.post(base, { data: { kind: 'choice', prompt: '아무도 답하지 않은 문제', choices: ['예', '아니오'], correct: 1 } })).json()
	).quiz;
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);

	// 학생이 입장해 두 퀴즈에 답한다(학생 경로)
	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, kim.email);
	await typeCode(pupil, await lastCode(kim.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	const answer = async (quizId: number, data: Record<string, unknown>) => {
		expect((await room.api.post(`${base}/${quizId}/open`)).status()).toBe(200);
		// 학생 화면 안에서 보낸다(서버는 같은 출처의 요청만 받는다)
		const url = `/api/class/${room.id}/sessions/${session.id}/quizzes/${quizId}/answers`;
		const body = { ...data, client_key: `k-${quizId}-${Date.now()}` };
		const status = await pupil.evaluate(
			async ([u, b]) => (await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status,
			[url, body] as const
		);
		expect(status).toBe(201);
		expect((await room.api.post(`${base}/${quizId}/close`)).status()).toBe(200);
	};
	const choiceId = choice.choices[0].id;
	await answer(choice.id, { choice_id: choiceId });
	await answer(short.id, { text: '  서울 ' });
	expect((await room.api.post(`${base}/${unanswered.id}/open`)).status()).toBe(200);
	expect((await room.api.post(`${base}/${unanswered.id}/close`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);

	const page = await adminPage(browser, room.id, session.id);
	const card = page.locator('section', { has: page.getByRole('heading', { name: '퀴즈', exact: true }) });
	const items = card.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(items).toHaveCount(3);
	await expect(card.getByRole('button', { name: '퀴즈 만들기' })).toHaveCount(0);

	await items.nth(0).getByRole('button', { name: '결과 펼치기' }).click();
	const bars = items.nth(0).getByRole('list', { name: '선택지별 결과' });
	await expect(bars).toContainText('1명 · 100%');
	await expect(bars).toContainText('정답');
	await expect(items.nth(0)).toContainText('응답 1명');
	await expect(items.nth(0)).toContainText('정답률 100%');
	await items.nth(1).getByRole('button', { name: '결과 펼치기' }).click();
	// 앞뒤 공백은 정리되어 묶인다(AC15)
	await expect(items.nth(1).getByRole('list', { name: '들어온 답' }).getByRole('listitem')).toHaveText([/^\s*서울\s*1명\s*$/]);
	await items.nth(2).getByRole('button', { name: '결과 펼치기' }).click();
	await expect(items.nth(2)).toContainText('응답이 없습니다.');
	await expect(items.nth(0).getByRole('button', { name: '결과 접기' })).toHaveAttribute('aria-expanded', 'true');
	// 결과에는 학생을 알아볼 것이 없다(AC14)
	await expect(card).not.toContainText(kim.name);
	await expect(card).not.toContainText(kim.no);
	await expectNoAxeViolations(page);
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS_T016}01-results-expanded.png` });

	// 좁은 화면(390px)에서도 펼친 결과가 가로로 넘치지 않는다
	await page.setViewportSize({ width: 390, height: 844 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
	await items.nth(0).screenshot({ path: `${SHOTS_T016}02-narrow-expanded.png` });
});
