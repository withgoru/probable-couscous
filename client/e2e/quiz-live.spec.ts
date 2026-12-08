import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 005 T017·T018: 실제 서버로 교수 수업 화면의 퀴즈 탭에서 목록을 보고 열고(AC7, AC8), 학생 답이 들어오는 것을 보고
// 마감한다(AC9, AC10). T019: 마감한 퀴즈의 결과를 보고 보이기·내리기(AC12, AC13, AC15). 스크린숏은 notes/T017~T019에 둔다
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T017/', import.meta.url));
const SHOTS_T018 = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T018/', import.meta.url));
const SHOTS_T019 = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T019/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };

test.use({ viewport: LAPTOP });

test('교수 퀴즈 탭에서 목록을 보고, 새 퀴즈가 저절로 나타나고, 하나를 열면 다른 열기는 막힌다 (005 AC7, AC8)', async ({ browser }) => {
	test.setTimeout(60_000);
	const room = await classroomWith([], `퀴즈 수업 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const make = async (data: object) => {
		const res = await room.api.post(base, { data });
		expect(res.status(), await res.text()).toBe(201);
	};
	await make({ kind: 'choice', prompt: 'HTTP에서 안전한 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 0 });
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);

	const page = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${room.id}/live`);
	await noTransitions(page);

	// 탭: 채팅 N / 퀴즈 / 메시지·자료 보내기(AC7)
	await expect(page.getByRole('tablist').getByRole('tab')).toHaveText([/^\s*채팅\s*0\s*$/, /^\s*퀴즈\s*$/, /^\s*메시지·자료 보내기\s*$/]); // 아이콘 앞 줄바꿈
	await page.getByRole('tab', { name: '퀴즈' }).click();
	const panel = page.getByRole('tabpanel', { name: '퀴즈' });
	const items = panel.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(items).toHaveCount(1);
	await expect(items.nth(0)).toContainText('준비됨');

	// 관리 페이지에서 만든 퀴즈가 새로 고치지 않아도 나타난다(quiz.list)
	await make({ kind: 'short', prompt: '상태 코드 404의 뜻을 한 단어로 쓰세요.' });
	await expect(items).toHaveCount(2);
	await expect(items.nth(1)).toContainText('단답');
	await panel.screenshot({ path: `${SHOTS}01-list.png` });
	await expectNoAxeViolations(page);

	// 열기: 확인 없이 바로 열린다(AC8)
	await items.nth(0).getByRole('button', { name: '열기' }).click();
	await expect(items.nth(0)).toContainText('열림');
	await expect(items.nth(0).getByRole('button', { name: '마감' })).toBeFocused();
	await expect(items.nth(0)).toContainText('응답 0명 / 접속 0명');
	const stored = (await (await room.api.get(base)).json()).quizzes;
	expect(stored.map((q: { state: string }) => q.state)).toEqual(['open', 'ready']);

	// 다른 퀴즈가 열려 있으면 열기를 누를 수 없고 AC8 문구가 보인다
	await expect(panel.getByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeVisible();
	const other = items.nth(1).getByRole('button', { name: '열기' });
	await expect(other).toHaveAttribute('aria-disabled', 'true');
	await other.dispatchEvent('click'); // aria-disabled라 click()은 기다리기만 한다. 눌러도 아무 일이 없는지 본다
	expect((await (await room.api.get(base)).json()).quizzes[1].state).toBe('ready');
	await panel.screenshot({ path: `${SHOTS}02-opened.png` });
	await expectNoAxeViolations(page);
});

test('열린 퀴즈에 학생 답이 들어오면 숫자가 바뀌고, 확인한 뒤 마감한다 (005 AC9, AC10, AC14)', async ({ browser }) => {
	test.setTimeout(90_000);
	const kim = student('quiz-tally', '김철수');
	const room = await classroomWith([kim], `퀴즈 응답 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '4주차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const make = async (data: object) => (await (await room.api.post(base, { data })).json()).quiz;
	const choice = await make({ kind: 'choice', prompt: 'HTTP에서 안전한 메서드는?', choices: ['GET', 'POST'], correct: 0 });
	const short = await make({ kind: 'short', prompt: '우리나라의 수도는?' });
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);

	const page = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${room.id}/live`);
	await noTransitions(page);
	await page.getByRole('tab', { name: '퀴즈' }).click();
	const panel = page.getByRole('tabpanel', { name: '퀴즈' });
	const items = panel.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');

	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, kim.email);
	await typeCode(pupil, await lastCode(kim.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	// 학생 화면 안에서 보낸다(서버는 같은 출처의 요청만 받는다)
	const answer = async (quizId: number, data: Record<string, unknown>) => {
		const url = `/api/class/${room.id}/sessions/${session.id}/quizzes/${quizId}/answers`;
		const status = await pupil.evaluate(
			async ([u, b]) => (await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status,
			[url, { ...data, client_key: `k-${quizId}-${Date.now()}` }] as const
		);
		expect(status).toBe(201);
	};

	await items.nth(0).getByRole('button', { name: '열기' }).click();
	await expect(items.nth(0)).toContainText('응답 0명 / 접속 1명');
	await answer(choice.id, { choice_id: choice.choices[1].id });
	await expect(items.nth(0)).toContainText('응답 1명 / 접속 1명');
	const bars = items.nth(0).getByRole('list', { name: '선택지별 답' }).getByRole('listitem');
	await expect(bars.nth(1)).toContainText('1명 · 100%');
	await answer(choice.id, { choice_id: choice.choices[0].id }); // 답 바꾸기
	await expect(bars.nth(0)).toContainText('1명 · 100%');
	await expect(bars.nth(1)).toContainText('0명 · 0%');
	await expect(panel).not.toContainText('김철수'); // 누가 냈는지는 없다(AC14)
	await panel.screenshot({ path: `${SHOTS_T018}01-open-choice.png` });
	await expectNoAxeViolations(page);

	// 마감: 확인 창, 화살표는 슬라이드를 넘기지 않는다
	await items.nth(0).getByRole('button', { name: '마감' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('퀴즈를 마감할까요?');
	await expect(dialog).toContainText('이후에는 답을 받지 않습니다.');
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await page.screenshot({ path: `${SHOTS_T018}02-confirm.png` });
	await expectNoAxeViolations(page);
	await dialog.getByRole('button', { name: '마감' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(items.nth(0)).toContainText('마감됨');
	const show = items.nth(0).getByRole('button', { name: '결과 보이기' });
	const dismiss = items.nth(0).getByRole('button', { name: '내리기' });
	// 초점은 누르면 공개되는 결과 보이기가 아니라 결과 접기에 있다(T019)
	await expect(items.nth(0).getByRole('button', { name: '결과 접기' })).toBeFocused();
	// 방금 마감한 퀴즈는 결과가 펼쳐지고, 카드는 아직 화면에 있다(AC12, AC13)
	await expect(items.nth(0)).toContainText('응답 1명');
	await expect(items.nth(0)).toContainText('정답률 100%');
	await expect(items.nth(0)).toContainText('화면에 표시');
	await expect(dismiss).toHaveAttribute('aria-disabled', 'false');
	await show.click();
	await expect(items.nth(0)).toContainText('결과 공개');
	await expect(show).toHaveAttribute('aria-disabled', 'true');
	await panel.screenshot({ path: `${SHOTS_T019}01-result-shown.png` });
	await expectNoAxeViolations(page);
	await dismiss.click();
	await expect(items.nth(0)).not.toContainText('결과 공개');
	await expect(dismiss).toHaveAttribute('aria-disabled', 'true');
	await expect(dismiss).toBeFocused();
	// 내린 퀴즈도 다시 보인다
	await show.click();
	await expect(items.nth(0)).toContainText('결과 공개');
	expect((await (await room.api.get(base)).json()).quizzes[0].state).toBe('closed');

	// 단답: 묶은 답이 나열된다
	await items.nth(1).getByRole('button', { name: '열기' }).click();
	await answer(short.id, { text: '  서울 ' });
	await expect(items.nth(1).getByRole('group', { name: '들어온 답' })).toContainText('서울');
	await expect(items.nth(1)).toContainText('응답 1명 / 접속 1명');
	await panel.screenshot({ path: `${SHOTS_T018}03-open-short.png` });
	await expectNoAxeViolations(page);

	// 다른 퀴즈를 열면 앞 카드는 내려가고, 열린 동안에는 결과를 보일 수 없다(AC13)
	await expect(items.nth(0)).not.toContainText('결과 공개');
	await expect(show).toHaveAttribute('aria-disabled', 'true');
	await expect(panel.getByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeVisible();

	// 단답을 마감하면 묶은 답이 펼쳐지고 앞 퀴즈의 결과는 접힌다(AC15)
	await items.nth(1).getByRole('button', { name: '마감' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await expect(items.nth(1).getByRole('group', { name: '들어온 답' })).toContainText('서울');
	await expect(items.nth(0).getByRole('button', { name: '결과 펼치기' })).toBeVisible();
	await items.nth(0).getByRole('button', { name: '결과 펼치기' }).click();
	await panel.screenshot({ path: `${SHOTS_T019}02-two-closed.png` });
	await expectNoAxeViolations(page);
});
