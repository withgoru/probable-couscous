import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 002 T046: 교수 수업 화면의 더보기 메뉴와 수업 시작 취소(AC12, AC55, AC57). 교수 쪽만 본다. 전체 흐름은 T051이 본다.
test.use({ viewport: { width: 1280, height: 800 } });

async function openLive(page: Page, id: number) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${id}/live`);
	await noTransitions(page);
}

test('더보기 메뉴에서 수업 시작을 취소하면 회차 화면이 수업 전으로 열리고, 기록이 있으면 항목이 흐려지고 이유가 보인다 (AC55, AC57)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `시작 취소 ${Date.now()}`);
	const make = async (title: string) => (await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json()) as { id: number };
	const first = await make('1주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${first.id}/start`)).status()).toBe(200);

	const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
	await openLive(page, room.id);
	const more = page.getByRole('button', { name: '더보기' });
	await expect(more).toBeVisible();

	// 키보드로 연다: 항목은 44px 이상이고 axe 위반이 없으며 Esc로 닫으면 초점이 더보기로 돌아온다
	await more.focus();
	await page.keyboard.press('Enter');
	const item = page.getByRole('menuitem', { name: '수업 시작 취소' });
	await expect(item).toBeVisible();
	await expect(item).not.toHaveAttribute('aria-disabled', 'true'); // 조회가 끝나 쓸 수 있다
	expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	await expectNoAxeViolations(page, '더보기 메뉴');
	await page.keyboard.press('Escape');
	await expect(item).toBeHidden();
	await expect(more).toBeFocused();

	// 다시 열어 고르면 확인 창이 뜨고, 초점은 창의 취소에 있다
	await page.keyboard.press('Enter');
	await item.click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByRole('heading', { name: '수업 시작을 취소할까요?' })).toBeVisible();
	await expect(dialog).toContainText("회차가 '수업 전'으로 돌아갑니다.");
	await expect(dialog).toContainText('올린 자료는 그대로 남습니다.');
	await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeFocused();
	await dialog.getByRole('button', { name: '수업 시작 취소' }).click();

	// 회차 화면: 알림이 한 번 보이고, 수업 전 배지와 삭제 버튼이 쓸 수 있다
	await page.waitForURL(`**/courses/${room.id}/sessions/${first.id}`);
	await expect(page.getByRole('status').filter({ hasText: '수업 시작을 취소했습니다.' })).toBeVisible();
	await expect(page.getByText('수업 전', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: '삭제', exact: true })).toBeEnabled();
	await page.reload();
	await expect(page.getByText('수업 시작을 취소했습니다.')).toHaveCount(0);

	// 보낸 항목이 있는 회차는 취소할 수 없고 이유가 보인다
	const second = await make('2주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/start`)).status()).toBe(200);
	const sent = await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/items`, { data: { body: '오늘 자료입니다.', url: null, client_key: `cancel-${Date.now()}` } });
	expect(sent.status(), await sent.text()).toBe(201);
	await page.goto(`/courses/${room.id}/live`);
	await noTransitions(page);
	await page.getByRole('button', { name: '더보기' }).click();
	const blocked = page.getByRole('menuitem', { name: '수업 시작 취소' });
	await expect(blocked).toHaveAttribute('aria-disabled', 'true');
	await expect(page.getByRole('menu').getByText('출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요.')).toBeVisible();
	await expectNoAxeViolations(page, '더보기 메뉴(취소 불가)');
	// 키보드 초점은 받는다(사유가 읽히도록). 골라도 아무 일도 없고 메뉴는 그대로다
	await blocked.focus();
	await expect(blocked).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByRole('menu')).toBeVisible();
	await blocked.click({ force: true });
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByRole('menu')).toBeVisible();
});
