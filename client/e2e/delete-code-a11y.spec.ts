import { expect, test, type Browser, type Page } from '@playwright/test';
import {
	checkFocused,
	expectNoAxeViolations,
	expectNoHorizontalScroll,
	expectTargets44,
	noTransitions,
	tabTo,
	unique,
	type FocusIssue
} from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, student, typeCode } from './helpers';

// 001 T048(AC50, AC51, AC54~AC57, AC58~AC62, C14): 강좌 삭제 확인 창과 학생 코드 단계 거절 화면의 접근성.
// 코드 단계의 빈 화면·"6자리" 오류·키보드 입장은 a11y.spec.ts가, 삭제 흐름(마우스)은 classroom-delete.spec.ts가 이미 본다.
const SIZES = [
	['노트북', { width: 1280, height: 800 }],
	['390px', { width: 390, height: 844 }]
] as const;
const MISMATCH = (name: string) => `입력한 이름이 강좌 이름과 다릅니다. 강좌 이름 "${name}"를 그대로 입력해 주세요.`;
const BLOCKED = '수업을 시작한 강좌는 먼저 보관해야 삭제할 수 있습니다.';
const WRONG_CODE = /코드가 맞지 않습니다\. \d번 더 입력할 수 있습니다\.$/;
const OTHER_DEVICE = '이 코드는 요청한 기기에서만 쓸 수 있습니다. 코드를 받은 기기에서 입력하거나, 이 기기에서 코드를 다시 받아 주세요.';
// 띄어쓰기 없는 긴 낱말이 들어 있는 100자 이내의 이름
const LONG_NAME = `${'가'.repeat(60)} 강좌 이름이 아주 긴 경우 ${Date.now()}`;

async function login(browser: Browser, viewport: { width: number; height: number }) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

/** 창 안에 포커스가 있다. */
const focusInDialog = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[role="alertdialog"]'));

async function expectFocusIn(page: Page, what: string, issues: FocusIssue[]) {
	expect(await focusInDialog(page), `${what}: 포커스가 창 밖으로 나감`).toBe(true);
	issues.push(...(await checkFocused(page)));
}

for (const [label, viewport] of SIZES) {
	test(`${label}: 키보드만으로 강좌 삭제를 끝낸다 (AC61, AC62, C14)`, async ({ browser }) => {
		const room = await classroomWith([], `키보드 삭제 ${Date.now()}`);
		const page = await login(browser, viewport);
		const issues: FocusIssue[] = [];
		await openCourse(page, room.id, 'settings');
		await noTransitions(page);

		const open = page.getByRole('button', { name: '강좌 삭제' });
		await tabTo(page, open, issues);
		await page.keyboard.press('Enter');
		const dialog = page.getByRole('alertdialog');
		const cancel = dialog.getByRole('button', { name: '취소' });
		const field = dialog.getByLabel('강좌 이름');
		const remove = dialog.getByRole('button', { name: '삭제', exact: true });
		await expect(dialog).toBeVisible();
		await expect(cancel, '처음 포커스는 취소').toBeFocused();
		issues.push(...(await checkFocused(page)));

		// 포커스는 창 안에서만 돈다(삭제는 꺼져 있어 건너뛴다)
		for (const key of ['Tab', 'Shift+Tab']) {
			for (let i = 0; i < 5; i++) {
				await page.keyboard.press(key);
				await expectFocusIn(page, `${key} ${i + 1}번째`, issues);
			}
		}

		// Esc는 닫고 포커스를 강좌 삭제 버튼으로 돌려 준다
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await expect(open, 'Esc 뒤 포커스').toBeFocused();
		issues.push(...(await checkFocused(page)));

		// 다시 열고 틀린 이름을 쓴다
		await page.keyboard.press('Enter');
		await expect(cancel).toBeFocused();
		await page.keyboard.press('Shift+Tab');
		await expect(field).toBeFocused();
		issues.push(...(await checkFocused(page)));
		await page.keyboard.type(`${room.name} 아님`);
		const help = dialog.getByText(MISMATCH(room.name), { exact: true });
		await expect(help).toBeVisible();
		await expect(field).toHaveAttribute('aria-invalid', 'true');
		const describedBy = await field.getAttribute('aria-describedby');
		expect(describedBy, '불일치 글과 입력 칸을 잇는 aria-describedby').toBeTruthy();
		await expect(page.locator(`[id="${describedBy}"]`)).toHaveText(MISMATCH(room.name));
		await expect(remove).toBeDisabled();

		// 이름이 틀리면 Enter는 아무것도 보내지 않는다
		const sent: string[] = [];
		page.on('request', (r) => {
			if (r.url().includes('/delete')) sent.push(r.url());
		});
		await page.keyboard.press('Enter');
		await expect(dialog).toBeVisible();
		await expect(field).toBeFocused();
		expect(sent, '이름이 틀린데 삭제 요청이 감').toEqual([]);

		// 맞는 이름 → 삭제로 Tab → Enter
		await field.fill(room.name);
		await expect(field).not.toHaveAttribute('aria-invalid', 'true');
		await expect(remove).toBeEnabled();
		await page.keyboard.press('Tab');
		await expect(cancel).toBeFocused();
		await page.keyboard.press('Tab');
		await expect(remove).toBeFocused();
		issues.push(...(await checkFocused(page)));
		await page.keyboard.press('Enter');
		await expect(page.getByRole('status').getByText('강좌를 삭제했습니다.')).toBeVisible();

		// 삭제 뒤 포커스: 사라진 요소에 남아 있지 않아야 한다. 어디에 있는지 적어 둔다
		const where = await page.evaluate(() => {
			const el = document.activeElement;
			return {
				connected: !!el?.isConnected,
				desc: el ? `<${el.tagName.toLowerCase()}> ${(el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 30)}` : 'null',
				url: location.pathname
			};
		});
		test.info().annotations.push({ type: '삭제 뒤 포커스', description: `${where.url} ${where.desc}` });
		expect(where.connected, `삭제 뒤 포커스가 사라진 요소에 있음: ${where.desc}`).toBe(true);
		expect(where.url).toBe('/courses');
		// 이어서 Tab으로 갈 수 있다(포커스가 막다른 곳이 아니다)
		await page.keyboard.press('Tab');
		expect(await page.evaluate(() => document.activeElement !== document.body), '삭제 뒤 Tab이 아무 데도 닿지 않음').toBe(true);

		expect(unique(issues), '삭제 흐름에서 지나간 요소의 포커스 링·크기 문제').toEqual([]);
	});

	test(`${label}: 삭제 확인 창의 세 상태와 막힌 상태 (AC60, AC61, C14)`, async ({ browser }) => {
		const page = await login(browser, viewport);
		const size = page.viewportSize()!;

		for (const name of [`삭제 모양 ${Date.now()}`, LONG_NAME]) {
			const room = await classroomWith([], name);
			await openCourse(page, room.id, 'settings');
			await noTransitions(page);
			await page.getByRole('button', { name: '강좌 삭제' }).click();
			const dialog = page.getByRole('alertdialog');
			const field = dialog.getByLabel('강좌 이름');
			await expect(field).toBeVisible();

			const states: [string, () => Promise<void>][] = [
				['빈 칸', async () => {}],
				['이름 불일치', async () => field.fill(`${name} 아님`)],
				['이름 일치', async () => field.fill(name)]
			];
			for (const [state, setUp] of states) {
				const what = `${label} ${name.length > 40 ? '긴 이름 ' : ''}${state}`;
				await setUp();
				if (state === '이름 불일치') await expect(dialog.getByText(MISMATCH(name), { exact: true })).toBeVisible();
				if (state === '이름 일치') await expect(dialog.getByRole('button', { name: '삭제', exact: true })).toBeEnabled();
				await expectNoAxeViolations(page, what);
				await expectNoHorizontalScroll(page, what);
				await expectTargets44(page, what);
				// 이름표는 보이는 label이고 입력 칸과 이어져 있다
				await expect(dialog.locator('label[for="delete-name"]'), `${what}: 보이는 이름표`).toBeVisible();
				await expect(dialog.locator('label[for="delete-name"]')).toHaveText('강좌 이름');

				// 창 전체가 화면 안에 있거나 스크롤로 닿는다
				const fit = await dialog.evaluate((el) => {
					const r = el.getBoundingClientRect();
					const style = getComputedStyle(el);
					const scrolls = /(auto|scroll)/.test(style.overflowY);
					const overflowX = el.scrollWidth - el.clientWidth;
					// 안쪽 요소가 창 오른쪽·왼쪽 밖으로 나가지 않는다
					const outside = [...el.querySelectorAll<HTMLElement>('*')].filter((c) => {
						const b = c.getBoundingClientRect();
						return b.width > 0 && (b.right > r.right + 0.5 || b.left < r.left - 0.5);
					}).map((c) => c.tagName.toLowerCase() + ' ' + (c.textContent ?? '').slice(0, 20));
					return { r: { x: r.x, y: r.y, w: r.width, h: r.height }, scrolls, overflowX, outside };
				});
				expect(fit.overflowX, `${what}: 창이 가로로 넘침`).toBeLessThanOrEqual(0);
				expect(fit.outside, `${what}: 창 밖으로 나간 요소`).toEqual([]);
				expect(fit.r.x, `${what}: 창 왼쪽이 화면 밖`).toBeGreaterThanOrEqual(-0.5);
				expect(fit.r.x + fit.r.w, `${what}: 창 오른쪽이 화면 밖`).toBeLessThanOrEqual(size.width + 0.5);
				if (!fit.scrolls) {
					expect(fit.r.y, `${what}: 창 위쪽이 화면 밖`).toBeGreaterThanOrEqual(-0.5);
					expect(fit.r.y + fit.r.h, `${what}: 창 아래쪽이 화면 밖`).toBeLessThanOrEqual(size.height + 0.5);
				}
			}
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
		}

		// 수업을 시작한 강좌: 꺼진 버튼의 이유는 글로 보이고 버튼에 이어져 있다
		const started = await classroomWith([], `막힌 강좌 ${Date.now()}`);
		const made = await started.api.post(`/api/classrooms/${started.id}/sessions`, { data: { title: '1주차' } });
		const session = (await made.json()) as { id: number };
		expect((await started.api.post(`/api/classrooms/${started.id}/sessions/${session.id}/start`)).status()).toBe(200);
		await openCourse(page, started.id, 'settings');
		await noTransitions(page);
		const button = page.getByRole('button', { name: '강좌 삭제' });
		await expect(button).toBeDisabled();
		const reason = page.getByText(BLOCKED, { exact: true });
		await expect(reason).toBeVisible();
		const id = await button.getAttribute('aria-describedby');
		expect(id, '꺼진 버튼과 이유를 잇는 aria-describedby').toBeTruthy();
		await expect(page.locator(`[id="${id}"]`)).toHaveText(BLOCKED);
		const box = (await reason.boundingBox())!;
		expect(box.x + box.width, '이유 글이 화면 오른쪽을 넘음').toBeLessThanOrEqual(size.width + 0.5);
		await expectNoAxeViolations(page, `${label} 막힌 삭제`); // 이유 글의 대비 포함
		await expectNoHorizontalScroll(page, `${label} 막힌 삭제`);
		await expectTargets44(page, `${label} 막힌 삭제`);
	});
}

/** 코드 단계의 서버 거절 화면: 글, 이어진 오류, 아이콘, 넘침 없음, 포커스가 입력 칸에 있다. */
async function expectCodeRejection(page: Page, text: string | RegExp, what: string) {
	const error = page.locator('#join-code-error');
	await expect(error, `${what}: 오류 글`).toContainText(text); // 아이콘 때문에 앞에 빈 줄이 붙는다
	const input = page.getByLabel('인증 코드 6자리');
	await expect(input, `${what}: 포커스가 입력 칸으로 돌아옴`).toBeFocused();
	expect(await checkFocused(page), `${what}: 입력 칸 포커스 링`).toEqual([]);
	await expect(input).toHaveAttribute('aria-invalid', 'true');
	await expect(input, `${what}: 오류와 입력 칸을 잇는 aria-describedby`).toHaveAttribute('aria-describedby', 'join-code-error');
	// 색만으로 알리지 않는다: 글과 함께 아이콘이 있고, 오류는 입력 칸 바로 아래(옆)에 있다
	await expect(error.locator('svg'), `${what}: 오류 아이콘`).toHaveCount(1);
	const [e, i] = [(await error.boundingBox())!, (await input.boundingBox())!];
	expect(e.y, `${what}: 오류가 입력 칸 아래에 붙어 있지 않음`).toBeGreaterThanOrEqual(i.y + i.height - 0.5);
	expect(e.y - (i.y + i.height), `${what}: 오류가 입력 칸에서 멂`).toBeLessThanOrEqual(24);
	expect(e.x + e.width, `${what}: 오류 글이 화면 밖`).toBeLessThanOrEqual(page.viewportSize()!.width + 0.5);
	await expectNoAxeViolations(page, what);
	await expectNoHorizontalScroll(page, what);
	await expectTargets44(page, what);
}

test('390px: 코드 단계의 서버 거절(다른 기기, 틀린 코드)은 입력 칸 옆의 글이고 넘치지 않는다 (AC56, AC57, AC30)', async ({ browser }) => {
	const kim = student('code-a11y');
	const room = await classroomWith([kim]);
	const newPhone = async () => {
		const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
		return page;
	};
	const a = await newPhone();
	const b = await newPhone();
	await requestCode(a, room.token, kim.email);
	const code = await lastCode(kim.email);

	// 다른 기기: 가장 긴 문구
	await b.goto(`/join/${room.token}`);
	await noTransitions(b);
	await b.getByLabel('이메일').fill(kim.email);
	await b.getByLabel('이메일').press('Enter');
	await expect(b.getByLabel('인증 코드 6자리')).toBeVisible();
	await typeCode(b, code);
	await expectCodeRejection(b, OTHER_DEVICE, '다른 기기');
	for (const width of [320, 360]) {
		await b.setViewportSize({ width, height: 640 });
		await expectNoHorizontalScroll(b, `다른 기기 ${width}px`);
	}

	// 틀린 코드
	await noTransitions(a);
	await typeCode(a, code === '000000' ? '111111' : '000000');
	await expectCodeRejection(a, WRONG_CODE, '틀린 코드');
	await a.setViewportSize({ width: 320, height: 640 });
	await expectNoHorizontalScroll(a, '틀린 코드 320px');
});
