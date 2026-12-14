import { expect, test } from '@playwright/test';
import { classroomWith } from './helpers';

// 009 T019(AC9): 이동 경로의 강좌 칸에서 강좌 바꾸기.
test('강좌 칸을 키보드로 열어 다른 강좌의 회차 탭으로 가고, 새 강좌 만들기가 맨 아래에 있다 (AC9)', async ({ browser }) => {
	const stamp = Date.now();
	const a = await classroomWith([], `바꾸기 가 ${stamp}`);
	const b = await classroomWith([], `바꾸기 나 ${stamp}`);
	const page = await (await browser.newContext()).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${a.id}/sessions`);

	const crumb = page.getByRole('navigation', { name: '이동 경로' });
	const trigger = crumb.getByRole('button', { name: new RegExp(`바꾸기 가 ${stamp}`) });
	await trigger.focus();
	await page.keyboard.press('Enter');
	const menu = page.getByRole('menu');
	await expect(menu.getByRole('menuitem', { name: `바꾸기 나 ${stamp}` })).toBeVisible();
	const items = menu.getByRole('menuitem');
	await expect(items.last()).toHaveText('새 강좌 만들기');

	// Esc로 닫으면 강좌 칸으로 초점이 돌아온다
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(trigger).toBeFocused();

	await page.keyboard.press('Enter');
	await page.getByRole('menuitem', { name: `바꾸기 나 ${stamp}` }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${b.id}/sessions$`));
	await expect(crumb.getByRole('button', { name: new RegExp(`바꾸기 나 ${stamp}`) })).toBeVisible();

	// 새 강좌 만들기는 내 강좌의 만들기 폼을 연다
	await crumb.getByRole('button', { name: new RegExp(`바꾸기 나 ${stamp}`) }).click();
	await page.getByRole('menuitem', { name: '새 강좌 만들기' }).click();
	await expect(page).toHaveURL(/\/courses$/);
	await expect(page.getByRole('textbox', { name: /강좌 이름/ })).toBeVisible();
});
