import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T010(AC18~AC21, AC23): 회차 탭의 목록과 줄.
async function login(browser: Browser, viewport = { width: 1280, height: 700 }) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

test('회차 줄의 글과 링크, 긴 목록에서 같은 높이와 고정된 이동 경로·탭, axe (AC18~AC21, AC23)', async ({ browser }) => {
	const room = await classroomWith([], `회차 목록 ${Date.now()}`);
	for (let i = 1; i <= 25; i++) {
		const r = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: `${i}주차` } });
		expect(r.status()).toBe(201);
	}
	const page = await login(browser);
	await page.goto(`/courses/${room.id}/sessions`);
	await noTransitions(page);

	await expect(page.getByRole('heading', { level: 1, name: '회차' })).toBeVisible();
	const rows = page.getByRole('list', { name: '회차 목록' }).getByRole('listitem');
	await expect(rows).toHaveCount(25);
	const first = rows.first();
	await expect(first).toContainText('1주차');
	await expect(first).toContainText('수업 전');
	await expect(first).toContainText('자료 없음');
	await expect(first).toContainText('저장소 미연결');
	await expect(page.getByRole('button', { name: '수업 시작' })).toHaveCount(0);
	await expect(page.getByRole('link', { name: '수업 화면으로' })).toHaveCount(0);

	const heights = await rows.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
	expect(new Set(heights).size, `줄 높이 ${heights.join(',')}`).toBe(1);
	const sizes = await rows.evaluateAll((els) => els.map((el) => getComputedStyle(el).fontSize));
	expect(new Set(sizes).size).toBe(1);

	const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(result.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);

	// 스크롤해도 이동 경로와 탭이 위에 남는다
	await rows.last().scrollIntoViewIfNeeded();
	await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
	const nav = await page.getByRole('navigation', { name: '이동 경로' }).boundingBox();
	const tab = await page.getByRole('tab', { name: '회차' }).boundingBox();
	expect(nav?.y ?? 99).toBeGreaterThanOrEqual(0);
	expect(nav?.y ?? 99).toBeLessThan(40);
	expect(tab?.y ?? 999).toBeGreaterThanOrEqual(40);
	expect(tab?.y ?? 999).toBeLessThan(100);

	// 줄을 누르면 회차 화면 주소로 간다
	await page.evaluate(() => window.scrollTo(0, 0));
	await page.getByRole('link', { name: '3주차', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions/\\d+$`));
});

test('수업 중인 줄에만 수업 화면으로가 있다 (AC21)', async ({ browser }) => {
	const room = await classroomWith([], `회차 수업 중 ${Date.now()}`);
	const a = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '진행' } })).json();
	await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '대기' } });
	const started = await room.api.post(`/api/classrooms/${room.id}/sessions/${a.id}/start`);
	expect(started.ok(), await started.text()).toBeTruthy();
	const page = await login(browser);
	await page.goto(`/courses/${room.id}/sessions`);
	await expect(page.getByRole('link', { name: '수업 화면으로' })).toHaveCount(1);
	await expect(page.getByRole('listitem').filter({ hasText: '진행' })).toContainText('수업 중');
	await page.getByRole('link', { name: '수업 화면으로' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
});
