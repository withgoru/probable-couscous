import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, expectTargets44, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { LAPTOP, PHONE, makeQuiz, newRoom, newSession, pastSession, windows } from './daily-helpers';
import { openCourse, type CourseTab } from './helpers';

// 008 T035: 참여 탭·면제 카드·지정 UI의 axe(WCAG 2.2 AA), 키보드·포커스 링·44px·이름표, 390px 200명, 낭독 반복 없음.
const screens = windows();
test.afterEach(() => screens.close());

/** openCourse는 새 문서를 열어 전환 끄기가 사라진다. 다시 끈다. */
async function open(page: Page, id: number, tab: CourseTab) {
	await openCourse(page, id, tab);
	await noTransitions(page);
}

/** 키보드 포커스를 처음(문서 앞)으로 돌린다. */
const fromTop = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

async function tallEnough(...targets: Locator[]) {
	for (const t of targets) expect((await t.boundingBox())!.height, `${t}`).toBeGreaterThanOrEqual(43.9);
}

for (const [width, viewport] of [['1280px', LAPTOP], ['390px', PHONE]] as const) {
	test(`지정 UI·참여 탭·면제 카드: 키보드, 포커스 링, 44px, 이름표, axe (${width}, 008 AC34)`, async ({ browser }) => {
		test.setTimeout(120_000);
		const room = await newRoom(`참여 접근성 ${width}`, ['김접근', '이접근']);
		await pastSession(room, '1주차', [room.students[0].no]);
		const session = await newSession(room, '2주차');
		await makeQuiz(room, session, '지정할 퀴즈');
		await makeQuiz(room, session, '둘째 퀴즈');
		const page = await screens.professor(browser, `/courses/${room.id}/sessions/${session}`, viewport);
		const issues: FocusIssue[] = [];

		// 지정·해제(키보드). 눌러도 초점이 사라지지 않아야 이어서 쓸 수 있다
		const card = page.locator('section', { has: page.getByRole('heading', { name: '퀴즈', exact: true }) });
		const first = card.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li').nth(0);
		const set = first.getByRole('button', { name: '오늘의 퀴즈로 지정' });
		await expect(set).toBeVisible();
		await tallEnough(set);
		await tabTo(page, set, issues, 80);
		await page.keyboard.press('Enter');
		const unset = first.getByRole('button', { name: '지정 해제' });
		await expect(unset).toBeVisible();
		await expect(first.locator('[data-daily-badge]')).toHaveText('오늘의 퀴즈');
		await expect(first.locator('[data-daily-badge] svg, [data-daily-badge] [aria-hidden="true"]').first()).toBeVisible(); // 색만이 아니라 아이콘과 글
		await expectNoAxeViolations(page, `회차 화면(지정됨, ${width})`);
		await expectNoHorizontalScroll(page, `회차 화면(지정됨, ${width})`);
		await fromTop(page);
		await tabTo(page, unset, issues, 80);
		await tallEnough(unset);
		await page.keyboard.press('Space');
		await expect(set).toBeVisible();
		await expect(first.locator('[data-daily-badge]')).toHaveCount(0);

		// 참여 탭: CSV, 다시 불러오기, 설정 링크
		await open(page, room.id, 'participation');
		const link = page.getByRole('link', { name: '결석 자동 면제 횟수 설정' });
		const csv = page.getByRole('button', { name: '참여 점수 CSV 내려받기' });
		const reload = page.getByRole('button', { name: '다시 불러오기' });
		await expect(page.getByRole('table')).toBeVisible();
		await tallEnough(link, csv, reload);
		await fromTop(page);
		await tabTo(page, link, issues);
		await tabTo(page, csv, issues);
		const downloading = page.waitForEvent('download');
		await page.keyboard.press('Enter');
		await downloading;
		await tabTo(page, reload, issues);
		const reloaded = page.waitForResponse((r) => r.url().endsWith(`/api/classrooms/${room.id}/participation`));
		await page.keyboard.press('Enter');
		await reloaded;
		// 미산정은 보이는 '-'(낭독 제외)와 낭독용 글로 전한다(AC16): 열린 오늘의 퀴즈가 없어 응답 칸 둘
		await expect(page.locator('td .sr-only', { hasText: '미산정' })).toHaveCount(4);
		await expect(page.locator('td [aria-hidden="true"]', { hasText: '-' })).toHaveCount(4);
		await expectNoAxeViolations(page, `참여 탭(${width})`);
		await expectNoHorizontalScroll(page, `참여 탭(${width})`);
		await expectTargets44(page, `참여 탭(${width})`);

		// 면제 카드: 보이는 이름표, 저장, 잘못된 값 안내
		await open(page, room.id, 'settings');
		const exemption = page.getByRole('region', { name: '결석 자동 면제 횟수' });
		const input = exemption.getByRole('textbox', { name: '면제 횟수 (0~100)' });
		const save = exemption.getByRole('button', { name: '저장' });
		await expect(exemption.locator('label', { hasText: '면제 횟수 (0~100)' })).toBeVisible();
		await tallEnough(input, save);
		await fromTop(page);
		await tabTo(page, input, issues, 80);
		await page.keyboard.press('ControlOrMeta+A');
		await page.keyboard.type('101');
		await tabTo(page, save, issues);
		await page.keyboard.press('Enter');
		await expect(exemption.getByRole('alert')).toHaveText('0 이상 100 이하의 정수로 입력해 주세요.');
		await expectNoAxeViolations(page, `면제 카드 오류(${width})`);
		await input.fill('1');
		await input.press('Enter');
		await expect(exemption.getByRole('status')).toHaveText('저장했습니다.');
		await expectNoAxeViolations(page, `설정 탭(${width})`);
		await expectNoHorizontalScroll(page, `설정 탭(${width})`);

		expect(unique(issues), `포커스 링(${width})`).toEqual([]);
	});
}

test('390px 200명: 페이지는 넘치지 않고 표만 키보드로도 가로로 밀린다, 자동 갱신은 낭독하지 않는다 (008 AC20, AC34)', async ({ browser }) => {
	test.setTimeout(180_000);
	const names = Array.from({ length: 200 }, (_, i) => `학생${String(i + 1).padStart(3, '0')}`);
	const room = await newRoom('참여 200명', []);
	for (const [i, name] of names.entries()) {
		const res = await room.api.post(`/api/classrooms/${room.id}/roster`, {
			data: { student_no: String(20250001 + i), name, email: `many${i}-${room.id}@e2e.kr` }
		});
		expect(res.status(), await res.text()).toBe(201);
	}
	// 수업 중인 회차가 있어 10초마다 다시 받는다
	const session = await newSession(room, '1주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session}/start`)).status()).toBe(200);

	const page = await screens.professor(browser, '/courses', PHONE);
	await open(page, room.id, 'participation');
	const table = page.getByRole('table');
	await expect(table.locator('tbody tr')).toHaveCount(200);
	await expect(page.getByText('진행 중인 회차가 포함되어 있습니다.')).toBeVisible();
	await expectNoHorizontalScroll(page, '참여 탭 200명(390px)');

	// 모든 줄의 높이가 같고 44px 이상
	const heights = await table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => Math.round(r.getBoundingClientRect().height)));
	expect(new Set(heights).size, `줄 높이 ${[...new Set(heights)]}`).toBe(1);
	expect(heights[0]).toBeGreaterThanOrEqual(44);

	// 표를 감싼 칸만 가로로 밀린다. 키보드로 닿고 링이 보이며 화살표로 밀 수 있다
	const scroller = table.locator('..');
	expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
	const issues: FocusIssue[] = [];
	await tabTo(page, scroller, issues);
	await page.keyboard.press('ArrowRight');
	await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
	expect(await page.evaluate(() => window.scrollX)).toBe(0);
	expect(unique(issues), '200명 표의 포커스 링').toEqual([]);
	await expectNoAxeViolations(page, '참여 탭 200명(390px)');

	// 표와 진행 중 안내는 live region 안에 있지 않고, 자동 갱신 뒤에도 그렇다
	const announced = () =>
		page.evaluate(() => {
			const live = '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
			const table = document.querySelector('table')!;
			return {
				aroundTable: !!table.closest(live) || !!table.querySelector(live),
				spoken: [...document.querySelectorAll(live)].map((el) => el.textContent?.trim()).filter(Boolean)
			};
		});
	expect(await announced()).toEqual({ aroundTable: false, spoken: [] });
	await page.waitForResponse((r) => r.url().endsWith(`/api/classrooms/${room.id}/participation`), { timeout: 15_000 });
	await expect(table.locator('tbody tr')).toHaveCount(200);
	expect(await announced()).toEqual({ aroundTable: false, spoken: [] });
});
