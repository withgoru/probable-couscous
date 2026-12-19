import { expect, test } from '@playwright/test';
import { classroomWith } from './helpers';

// 009 T011(AC22): 회차 탭에서 새 회차 만들기.
test('첫 회차 만들기와 새 회차: 이동 없이 안내가 보이고 목록 맨 아래에 줄이 생긴다 (AC22)', async ({ browser }) => {
	const room = await classroomWith([], `새 회차 ${Date.now()}`);
	const page = await (await browser.newContext()).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${room.id}/sessions`);

	await expect(page.getByText('아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.')).toBeVisible();
	await expect(page.getByRole('list', { name: '순서:' })).toBeVisible();
	// 390px에서 가로로 넘치지 않는다(AC54)
	const original = page.viewportSize();
	await page.setViewportSize({ width: 390, height: original?.height ?? 800 });
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
	if (original) await page.setViewportSize(original);
	await page.getByRole('button', { name: '첫 회차 만들기' }).click();
	await expect(page.getByRole('button', { name: '만들기' })).toBeDisabled();
	await page.getByRole('textbox', { name: '회차 이름' }).fill('1주차');
	await page.getByRole('button', { name: '만들기' }).click();
	await expect(page.getByRole('status').filter({ hasText: '회차를 만들었습니다' })).toContainText('회차를 만들었습니다: 1주차');
	await expect(page.getByRole('list', { name: '순서:' })).toHaveCount(0);
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));

	await page.getByRole('button', { name: '새 회차', exact: true }).click();
	await page.getByRole('textbox', { name: '회차 이름' }).fill('2주차');
	// 입력 중 이동 경로로 나가려 하면 입력 보호 확인이 나온다
	await page.getByRole('navigation', { name: '이동 경로' }).getByRole('link', { name: '내 강좌' }).click();
	await expect(page.getByText('입력한 내용이 사라집니다. 나갈까요?')).toBeVisible();
	await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));
	await page.getByRole('button', { name: '만들기' }).click();
	await expect(page.getByRole('status').filter({ hasText: '회차를 만들었습니다' })).toContainText('회차를 만들었습니다: 2주차');
	const rows = page.getByRole('list', { name: '회차 목록' }).getByRole('listitem');
	await expect(rows).toHaveCount(2);
	await expect(rows.last()).toContainText('2주차');
});
