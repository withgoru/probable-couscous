import { fileURLToPath } from 'node:url';
import { expect, test, type Browser } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T024: 실제 서버로 관리 페이지의 작성자 확인 카드를 연다(노트북 1280×800, 좁은 화면 390px).
// 끝난 회차의 학생 글(숨긴 글 포함)에서 하나와 사유를 골라 확인 창을 거치면 학번·이름이 보인다(AC23~AC27)
const SHOTS = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T024/', import.meta.url));
const SHOTS_T025 = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T025/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const NOTICE =
	'심각한 사안에 한해 사용합니다. 모든 조회는 사유와 함께 기록되며 지울 수 없습니다. 채팅 내용은 참여 점수에 반영되지 않습니다.';

test.use({ viewport: LAPTOP });

async function adminPage(browser: Browser, id: number, sessionId: number, viewport = LAPTOP) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await openCourse(page, id, `sessions/${sessionId}`);
	await noTransitions(page);
	return page;
}

test('끝난 회차의 숨긴 학생 글을 골라 사유와 확인 창을 거쳐 작성자의 학번·이름을 본다 (004 AC23~AC27)', async ({ browser }) => {
	test.setTimeout(90_000);
	const han = student('lookup', '한지민', '20241234');
	const room = await classroomWith([han], `작성자 확인 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '7주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;
	await skipAttendance(room.api, room.id, session.id); // 출석 단계를 지나 채팅 입력 줄이 보이게 한다
	expect((await room.api.post(chatUrl, { data: { body: '교수의 안내 글', client_key: `p-${Date.now()}` } })).status()).toBe(201);

	// 학생이 입장해 글 셋을 쓴다(같은 학생은 3초에 한 번)
	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, han.email);
	await typeCode(pupil, await lastCode(han.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	const bodies = ['과제 마감이 언제인가요?', '이 글은 문제가 있는 글입니다', '감사합니다'];
	const box = pupil.getByRole('textbox', { name: '채팅 입력' });
	for (const [i, body] of bodies.entries()) {
		if (i > 0) await pupil.waitForTimeout(3_200);
		await box.fill(body);
		await box.press('Enter');
		await expect(box).toHaveValue('');
	}
	await expect
		.poll(async () => (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/chat/messages`)).json()).messages.length)
		.toBe(3);
	const listed = (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/chat/messages`)).json()).messages as {
		id: number;
		body: string;
		nickname: string;
	}[];
	const bad = listed.find((m) => m.body === bodies[1])!;
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/chat/${bad.id}/hide`)).ok()).toBe(true);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);

	const page = await adminPage(browser, room.id, session.id);
	const card = page.getByRole('region', { name: '작성자 확인', exact: true });
	await expect(card).toContainText(NOTICE);
	const messages = card.getByRole('radiogroup', { name: '1. 대상 글 (7주차)' });
	await expect(messages.getByRole('radio')).toHaveCount(3); // 교수의 글은 없다
	await expect(card).not.toContainText('교수의 안내 글');
	const hiddenRow = messages.locator('label', { hasText: bodies[1] });
	await expect(hiddenRow).toContainText('숨김');
	await expect(hiddenRow).toContainText(bad.nickname);

	const button = card.getByRole('button', { name: '작성자 확인 (기록됩니다)' });
	await expect(button).toBeDisabled();
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}admin-1280x800-card.png`, fullPage: false });

	// 키보드로 글과 사유를 고른다
	await hiddenRow.getByRole('radio').focus();
	await page.keyboard.press('Space');
	await expect(button).toBeDisabled();
	await card.getByRole('combobox', { name: /사유/ }).selectOption({ label: '심한 괴롭힘·혐오 표현' });
	await expect(button).toBeEnabled();
	await expectNoAxeViolations(page, '관리 페이지(작성자 확인, 고름)');

	await button.click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('이 조회는 기록되며 지울 수 없습니다.');
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await page.screenshot({ path: `${SHOTS}admin-1280x800-confirm.png` });
	await dialog.getByRole('button', { name: '작성자 확인', exact: true }).click();
	await expect(dialog).toHaveCount(0);

	const result = card.locator('[data-lookup-result]');
	await expect(result).toContainText(`조회 결과 · ${bad.nickname}`);
	await expect(result).toContainText('20241234');
	await expect(result).toContainText('한지민');
	await expect(button).toBeFocused();
	expect(await card.innerText()).not.toContain(han.email); // 명단 카드에는 원래 이메일이 있다. 작성자 확인 결과에는 없다
	await expectNoAxeViolations(page, '관리 페이지(작성자 확인 결과)');
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}admin-1280x800-result.png` });

	// 서버에 조회 기록이 한 줄 남았다(학번·이름 없이)
	const lookups = (await (await room.api.get(`/api/classrooms/${room.id}/identity-lookups`)).json()).lookups;
	expect(lookups).toHaveLength(1);
	expect(JSON.stringify(lookups)).not.toContain('20241234');

	// 004 T025: 작성자 확인 바로 아래의 조회 기록에 한 줄이 생긴다(시각·사유·대상 글·조회자, 학번·이름 없음, 고치거나 지우는 버튼 없음)
	const history = page.getByRole('region', { name: '조회 기록' });
	const entries = history.getByRole('listitem');
	await expect(entries).toHaveCount(1);
	await expect(entries.first()).toContainText('심한 괴롭힘·혐오 표현');
	await expect(entries.first()).toContainText(`대상 글: 7주차 · ${bad.nickname}`);
	await expect(entries.first()).toContainText(/조회자: [^—\s]+/); // 교수의 GitHub 로그인
	await expect(history).not.toContainText('20241234');
	await expect(history).not.toContainText('한지민');
	await expect(history.getByRole('button')).toHaveText(['다시 불러오기']);
	await history.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS_T025}admin-1280x800-history.png` });

	// 다른 글을 고르면 결과가 사라진다
	await messages.locator('label', { hasText: bodies[0] }).click();
	await expect(result).toHaveCount(0);
	await expect(card).not.toContainText('20241234');

	// 좁은 화면에서도 가로로 넘치지 않는다
	const narrow = await adminPage(browser, room.id, session.id, { width: 390, height: 844 });
	const narrowCard = narrow.getByRole('region', { name: '작성자 확인', exact: true });
	await expect(narrowCard.getByRole('radio')).toHaveCount(3);
	expect(await narrow.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await narrowCard.scrollIntoViewIfNeeded();
	await narrow.screenshot({ path: `${SHOTS}admin-390-card.png` });
	const narrowHistory = narrow.getByRole('region', { name: '조회 기록' });
	await expect(narrowHistory.getByRole('listitem')).toHaveCount(1);
	expect(await narrow.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
	await narrowHistory.scrollIntoViewIfNeeded();
	await narrow.screenshot({ path: `${SHOTS_T025}admin-390-history.png` });
});
