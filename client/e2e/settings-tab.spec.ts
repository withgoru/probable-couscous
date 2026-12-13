import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser } from '@playwright/test';
import { expectNoHorizontalScrollOf } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T017(AC16, AC17): 설정 탭과 보관 배너. 보관은 설정 탭에서 하고, 보관되면 위에 배너가 나타난다.
async function login(browser: Browser, viewport = { width: 1280, height: 900 }) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}
const axe = (page: import('@playwright/test').Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();

test('설정 탭에서 보관하면 배너가 나타나고 보관 버튼이 사라진다. 두 상태 모두 axe와 44px을 통과한다 (AC16, AC17)', async ({ browser }) => {
	const room = await classroomWith([], `설정 탭 ${Date.now()}`);
	for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
		const target = viewport.width === 1280 ? room : await classroomWith([], `설정 탭 모바일 ${Date.now()}`);
		const page = await login(browser, viewport);
		await page.goto(`/courses/${target.id}/settings`);
		await expect(page.getByRole('heading', { level: 1, name: '설정' })).toBeVisible();
		await expect(page.getByRole('radiogroup', { name: '출석 받는 시간' })).toBeVisible();
		await expect(page.getByRole('button', { name: '분반 만들기' })).toBeVisible();
		await expect(page.getByText('보관된 강좌입니다.')).toHaveCount(0);
		expect((await axe(page)).violations.map((v) => v.id), `진행 중(${viewport.width}px)`).toEqual([]);

		await page.getByRole('button', { name: '보관', exact: true }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: '보관', exact: true }).click();
		await expect(page.getByText('보관된 강좌입니다. 기록만 볼 수 있습니다.')).toBeVisible();
		await expect(page.getByRole('button', { name: '보관', exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: '새 학기로 복제' })).toBeVisible();
		expect((await axe(page)).violations.map((v) => v.id), `보관됨(${viewport.width}px)`).toEqual([]);
		for (const button of await page.getByRole('button', { name: '새 학기로 복제' }).all()) {
			expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		}
		await expectNoHorizontalScrollOf(page, `설정 탭(${viewport.width}px)`);
	}
});
