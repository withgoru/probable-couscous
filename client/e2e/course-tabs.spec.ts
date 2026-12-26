import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser } from '@playwright/test';
import { expectNoHorizontalScrollOf, noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T008(AC5, AC12, AC32, AC33): 강좌 화면의 탭 줄. 기존 ui/tabs가 "주소로 제어 + 본문은 라우트" 구조에서 방향키와 역할을 지원하는지(plan 위험 1) 실제 브라우저로 확인한다.
// 탭 본문은 이후 작업(T009~T016)이 채우므로 지금은 제목이 없다. 그래서 제목을 기다리는 공용 점검 대신 axe를 바로 돌린다.
async function login(browser: Browser, viewport = { width: 1280, height: 900 }) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

const axe = (page: import('@playwright/test').Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();

test('강좌 주소를 열면 회차 탭이 열리고, 방향키와 뒤로 가기가 주소를 따라간다 (009 AC5, AC12, AC32)', async ({ browser }) => {
	const room = await classroomWith([], `탭 ${Date.now()}`);
	const page = await login(browser);
	await page.goto(`/courses/${room.id}`);
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));
	await noTransitions(page);

	const names = ['회차', '수강생', '초대 링크', '참여', '수업 후 공개', '설정'];
	await expect(page.getByRole('tab')).toHaveText(names);
	await expect(page.getByRole('tab', { name: '회차' })).toHaveAttribute('aria-selected', 'true');

	await page.getByRole('tab', { name: '회차' }).focus();
	await page.keyboard.press('ArrowRight');
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/roster$`));
	await expect(page.getByRole('tab', { name: '수강생' })).toBeFocused();
	await expect(page.getByRole('tab', { name: '수강생' })).toHaveAttribute('aria-selected', 'true');
	await page.keyboard.press('ArrowRight');
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/invite$`));

	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/roster$`));
	await expect(page.getByRole('tab', { name: '수강생' })).toHaveAttribute('aria-selected', 'true');
	await page.reload();
	await expect(page.getByRole('tab', { name: '수강생' })).toHaveAttribute('aria-selected', 'true');

	// 탭 패널이 열린 탭과 연결돼 있다
	const selected = page.getByRole('tab', { selected: true });
	const panelId = await selected.getAttribute('aria-controls');
	await expect(page.locator(`#${panelId}`)).toHaveAttribute('role', 'tabpanel');
});

test('탭 줄의 접근성: axe, 44px 이상, 390px에서 가로로 넘치지 않는다 (009 AC32, AC33)', async ({ browser }) => {
	const room = await classroomWith([], `탭 접근성 ${Date.now()}`);
	for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
		const page = await login(browser, viewport);
		await page.goto(`/courses/${room.id}/sessions`);
		await expect(page.getByRole('tab', { name: '회차' })).toBeVisible();
		const result = await axe(page);
		const report = result.violations.map((v) => `[${v.impact}] ${v.id}: ${v.help}\n    ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join('\n    ')}`);
		expect(report, `탭 줄(${viewport.width}px)의 접근성 위반`).toEqual([]);
		for (const tab of await page.getByRole('tab').all()) {
			const box = await tab.boundingBox();
			expect(box?.height ?? 0, `탭 높이`).toBeGreaterThanOrEqual(44);
		}
		await expectNoHorizontalScrollOf(page, `탭 줄(${viewport.width}px)`);
	}
});
