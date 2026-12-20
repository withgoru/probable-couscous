import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 002 T048: 교수 수업 화면의 초대 링크 복사 버튼(AC12, AC58)
test.use({ viewport: { width: 1280, height: 800 } });

async function openLive(page: Page, id: number) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${id}/live`);
	await noTransitions(page);
}

test('초대 링크를 복사하고, 새로 만든 링크를 따라가며, 실패하면 선택된 칸을 보인다 (AC12, AC58)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `초대 복사 ${Date.now()}`);
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차' } });
	const session = (await made.json()) as { id: number };
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const invite = async () => ((await (await room.api.get(`/api/classrooms/${room.id}/invite`)).json()) as { url: string }).url;

	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:8799' });
	const page = await context.newPage();
	await openLive(page, room.id);
	const copy = page.getByRole('button', { name: '초대 링크 복사' });
	const header = page.getByRole('banner');
	await expect(copy).toBeVisible();
	// 헤더에 늦게 들어오는 것(수업 종료, 더보기, 접속·경과, 출석 상자)이 다 그려진 뒤에 높이를 잰다
	await expect(header.getByRole('button', { name: '수업 종료' })).toBeVisible();
	await expect(header.getByRole('button', { name: '더보기' })).toBeVisible();
	await expect(header.getByText(/접속 \d+명/)).toBeVisible();
	await expect(header.getByText(/경과/)).toBeVisible();
	await expect(header.getByRole('button', { name: '출석 마감' })).toBeVisible();
	await expect(header.getByTestId('attendance-code')).toBeVisible();
	const height = (await header.boundingBox())!.height;

	// 복사: 클립보드에 API의 링크가 들어가고 알림이 보이며 헤더 높이는 그대로다
	await copy.click();
	await expect(page.getByRole('status').filter({ hasText: '초대 링크를 복사했습니다.' })).toBeVisible();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await invite());
	expect((await header.boundingBox())!.height).toBe(height);

	// 다시 만든 뒤 창에 초점이 오면 다음 복사는 새 링크다
	const before = await invite();
	expect((await room.api.post(`/api/classrooms/${room.id}/invite/regenerate`)).status()).toBe(200);
	const after = await invite();
	expect(after).not.toBe(before);
	await page.evaluate(() => window.dispatchEvent(new Event('focus')));
	await expect.poll(async () => {
		await copy.click();
		return page.evaluate(() => navigator.clipboard.readText());
	}).toBe(after);

	// 실패: 경고, 선택된 링크, 접근성, Esc로 닫으면 초점이 버튼으로 돌아온다
	await page.evaluate(() => {
		Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new Error('denied')) }, configurable: true });
	});
	await copy.click();
	const alert = page.getByRole('alert').filter({ hasText: '복사하지 못했습니다. 링크를 직접 선택해 복사해 주세요.' });
	await expect(alert).toBeVisible();
	const field = page.getByRole('textbox', { name: '초대 링크 주소' });
	await expect(field).toBeFocused();
	expect(await field.evaluate((el: HTMLInputElement) => el.value.slice(el.selectionStart!, el.selectionEnd!))).toBe(after);
	await expectNoAxeViolations(page, '초대 링크 복사 실패 안내');
	await page.keyboard.press('Escape');
	await expect(alert).toHaveCount(0);
	await expect(copy).toBeFocused();

	// 좁은 폭: 실패 안내가 열려 있어도 가로로 넘치지 않는다
	await page.setViewportSize({ width: 390, height: 844 });
	await copy.click();
	await expect(alert).toBeVisible();
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
	await context.close();
});

test('수업 중 초대 링크 탭에서 다시 만들기는 확인을 거치고, 수업이 끝나면 바로 만든다 (AC59)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `초대 확인 ${Date.now()}`);
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차' } });
	const session = (await made.json()) as { id: number };
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);

	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${room.id}/invite`);
	await noTransitions(page);
	const field = page.getByRole('textbox', { name: '초대 링크 주소' });
	const regen = page.getByRole('button', { name: '링크 다시 만들기' });
	const first = await field.inputValue();

	await regen.click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('다시 만들면 이전 링크는 바로 사용할 수 없게 됩니다.');
	await expect(dialog).toContainText('진행 중인 수업이 있습니다. 이전 링크로는 새 학생이 입장할 수 없게 됩니다.');
	await expectNoAxeViolations(page, '초대 링크 다시 만들기 확인');
	await dialog.getByRole('button', { name: '취소' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(regen).toBeFocused();
	expect(await field.inputValue()).toBe(first);

	await regen.click();
	await dialog.getByRole('button', { name: '링크 다시 만들기' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(field).not.toHaveValue(first);
	const second = await field.inputValue();

	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);
	await regen.click();
	await expect(field).not.toHaveValue(second);
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await context.close();
});
