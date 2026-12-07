import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, skipAttendance } from './helpers';

// 005 T017: 실제 서버로 교수 수업 화면의 퀴즈 탭에서 목록을 보고 연다(AC7, AC8). 스크린숏은 notes/T017에 둔다
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T017/', import.meta.url));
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
	const items = panel.getByRole('list', { name: '퀴즈 목록' }).getByRole('listitem');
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
	await expect(items.nth(0).getByRole('button')).toHaveCount(0);
	await expect(items.nth(0)).toBeFocused();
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
