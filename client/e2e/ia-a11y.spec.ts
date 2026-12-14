import { expect, test, type Browser, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T022(AC32, AC33, AC34, C14): 새 정보 구조 화면(강좌 레이아웃과 탭, 회차 목록, 회차 화면, 마이페이지 빈 상태, 보관된 강좌)의
// axe, 44px, 키보드, 초점 링, 390px, 한국어 문구. 공용 점검은 a11y-helpers.ts를 쓴다.
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

async function login(browser: Browser, viewport = DESKTOP) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await noTransitions(page);
	return page;
}

/** 보이는 링크·버튼·탭·입력은 모두 높이 44px 이상이다(AC32). */
async function expectTargets44(page: Page, screen: string) {
	const small = await page.evaluate(() => {
		const found: string[] = [];
		const targets = document.querySelectorAll<HTMLElement>('a[href], button, [role="tab"], [role="menuitem"], input:not([type="hidden"]), select, textarea');
		for (const el of targets) {
			// 줄 전체를 덮는 링크(after:absolute inset-0)는 눌리는 범위인 줄을 잰다(회차 줄)
			const stretched = getComputedStyle(el, '::after').position === 'absolute' ? el.closest('li') : null;
			const box = (stretched ?? el).getBoundingClientRect();
			// 화면 밖에 숨긴 파일 입력(aria-hidden, Tab으로 닿지 않음)은 사람이 쓰지 않는다
			if (box.width === 0 || box.height === 0 || getComputedStyle(el).visibility === 'hidden' || el.closest('[aria-hidden="true"]')) continue;
			const type = el.getAttribute('type');
			// 체크 상자와 스위치는 눌리는 범위(label)를 잰다
			const inner = (type === 'checkbox' || type === 'radio' || el.getAttribute('role') === 'switch') && el.closest('label') ? el.closest('label')!.getBoundingClientRect() : box;
			if (inner.height < 43.5) {
				found.push(`<${el.tagName.toLowerCase()}> ${(el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 30)}: ${inner.height.toFixed(1)}px`);
			}
		}
		return found;
	});
	expect(small, `${screen}: 44px 미만인 요소`).toEqual([]);
}

/** 화면의 글에 한글 없이 영어 낱말만 있는 것이 없다. 고유 명칭과 약어는 허용한다(AC34). */
async function expectKoreanText(page: Page, screen: string) {
	const words = await page.evaluate(() => {
		const allowed = new Set(['kim', 'UTF', 'published', 'dist', 'zip', 'GitHub', 'CSV', 'PDF', 'URL', 'ID', 'GB', 'MB', 'KB', 'AM', 'PM']);
		const text = document.body.innerText;
		return [...text.matchAll(/[A-Za-z][A-Za-z'-]{2,}/g)].map((m) => m[0].replace(/-$/, '')).filter((w) => !allowed.has(w));
	});
	// 강좌·회차 이름처럼 사용자가 정한 글은 시험이 영어가 섞이지 않게 만든다. 그래서 남는 영어 낱말은 화면 문구다
	expect(words, `${screen}: 한국어가 아닌 문구`).toEqual([]);
}

async function makeSession(room: Awaited<ReturnType<typeof classroomWith>>, title: string) {
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } });
	expect(made.ok(), await made.text()).toBeTruthy();
	return (await made.json()) as { id: number };
}

for (const [name, viewport] of [['노트북', DESKTOP], ['390px', PHONE]] as const) {
	test(`새 화면의 axe, 44px, 가로 넘침, 한국어 문구 (${name}) (AC32, AC33, AC34)`, async ({ browser }) => {
		const stamp = Date.now();
		const room = await classroomWith([], `점검 강좌 ${stamp}`);
		const session = await makeSession(room, '일주차 개요');
		await makeSession(room, '이주차 실습');
		const page = await login(browser, viewport);

		const screens: [string, string][] = [
			['회차 탭', `/courses/${room.id}/sessions`],
			['수강생 탭', `/courses/${room.id}/roster`],
			['초대 링크 탭', `/courses/${room.id}/invite`],
			['수업 후 공개 탭', `/courses/${room.id}/publish`],
			['설정 탭', `/courses/${room.id}/settings`],
			['회차 화면', `/courses/${room.id}/sessions/${session.id}`]
		];
		for (const [screen, url] of screens) {
			await page.goto(url);
			await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
			await expectNoAxeViolations(page, screen);
			await expectNoHorizontalScroll(page, screen);
			await expectTargets44(page, screen);
			await expectKoreanText(page, screen);
		}

		// 마이페이지 빈 상태(강좌가 하나도 없는 교수). E2E 서버는 교수가 한 명이라 요약 응답을 비워 본다
		await page.route('**/api/me/summary', (route) =>
			route.fulfill({ json: { login: 'kim', counts: { active: 0, archived: 0 }, active_students: 0, active_classrooms: [] } })
		);
		await page.goto('/mypage');
		await expect(page.getByText('아직 강좌가 없습니다.')).toBeVisible();
		await expectNoAxeViolations(page, '마이페이지 빈 상태');
		await expectNoHorizontalScroll(page, '마이페이지 빈 상태');
		await expectTargets44(page, '마이페이지 빈 상태');
		await expectKoreanText(page, '마이페이지 빈 상태');
		await page.unroute('**/api/me/summary');

		// 보관된 강좌: 배너와 다시 열기
		await page.goto(`/courses/${room.id}/settings`);
		await page.getByRole('button', { name: '보관', exact: true }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: '보관', exact: true }).click();
		await expect(page.getByText('보관된 강좌입니다. 기록만 볼 수 있습니다.')).toBeVisible();
		for (const [screen, url] of [['보관된 설정 탭', 'settings'], ['보관된 회차 탭', 'sessions'], ['보관된 회차 화면', `sessions/${session.id}`]]) {
			await page.goto(`/courses/${room.id}/${url}`);
			await expect(page.getByText('보관된 강좌입니다. 기록만 볼 수 있습니다.')).toBeVisible();
			await expectNoAxeViolations(page, screen);
			await expectNoHorizontalScroll(page, screen);
			await expectTargets44(page, screen);
			await expectKoreanText(page, screen);
		}
	});
}

test('390px: 탭이 가로로 넘치지 않고 회차 줄의 상태가 아래로 쌓인다 (AC33)', async ({ browser }) => {
	const room = await classroomWith([], `폭 점검 ${Date.now()}`);
	const live = await makeSession(room, '긴 이름의 회차입니다 이 이름은 한 줄에 다 들어가지 않을 만큼 깁니다');
	await makeSession(room, '짧은 회차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${live.id}/start`)).ok()).toBeTruthy();
	const page = await login(browser, PHONE);
	await page.goto(`/courses/${room.id}/sessions`);
	const rows = page.getByRole('list', { name: '회차 목록' }).getByRole('listitem');
	await expect(rows).toHaveCount(2);

	// 탭: 줄바꿈하거나 안에서 가로로 밀어 본다. 문서는 넘치지 않고 탭끼리 겹치지 않는다
	await expectNoHorizontalScroll(page, '회차 탭');
	const tabs = await page.getByRole('tab').evaluateAll((els) =>
		els.map((el) => {
			const b = el.getBoundingClientRect();
			return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
		})
	);
	for (let i = 0; i < tabs.length; i++)
		for (let j = i + 1; j < tabs.length; j++) {
			const a = tabs[i];
			const b = tabs[j];
			const overlap = a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
			expect(overlap, `탭 ${i}와 ${j}가 겹침`).toBe(false);
		}

	// 줄: 이름 아래에 상태가 쌓이고, 상태끼리·수업 화면으로 버튼과 겹치지 않는다
	for (const row of await rows.all()) {
		const parts = await row.evaluate((el) => {
			const box = (e: Element) => {
				const b = e.getBoundingClientRect();
				return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
			};
			const link = el.querySelector('a')!;
			const items = [...el.querySelectorAll('.badge, a.btn')].map(box);
			return { row: box(el), title: box(link), items };
		});
		for (const item of parts.items) {
			expect(item.top, '상태는 이름 아래에 쌓인다').toBeGreaterThanOrEqual(parts.title.bottom - 0.5);
			expect(item.right, '줄 밖으로 나가지 않는다').toBeLessThanOrEqual(parts.row.right + 0.5);
			expect(item.left).toBeGreaterThanOrEqual(parts.row.left - 0.5);
		}
		for (let i = 0; i < parts.items.length; i++)
			for (let j = i + 1; j < parts.items.length; j++) {
				const a = parts.items[i];
				const b = parts.items[j];
				expect(a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5, '상태끼리 겹침').toBe(false);
			}
	}
});

test('키보드만으로 이동 경로, 탭(방향키), 강좌 바꾸기, 회차 줄을 쓴다. 모든 초점에 링이 있다 (AC32)', async ({ browser }) => {
	const stamp = Date.now();
	const a = await classroomWith([], `키보드 가 ${stamp}`);
	const b = await classroomWith([], `키보드 나 ${stamp}`);
	const session = await makeSession(a, '키보드 회차');
	const issues: FocusIssue[] = [];
	const page = await login(browser);
	await page.goto(`/courses/${a.id}/sessions`);
	await noTransitions(page); // 전체 불러오기를 하면 전환 끄기가 사라진다
	await expect(page.getByRole('tab', { name: '회차', selected: true })).toBeVisible();

	// 이동 경로는 구역이고 현재 칸이 현재 위치로 읽힌다
	const crumb = page.getByRole('navigation', { name: '이동 경로' });
	await expect(crumb.locator('[aria-current="page"]')).toHaveCount(1);

	// 이동 경로의 "내 강좌" 링크로 Tab 이동 → Enter
	await tabTo(page, crumb.getByRole('link', { name: '내 강좌' }), issues);
	// 강좌 칸(강좌 바꾸기 메뉴)
	const trigger = crumb.getByRole('button', { name: new RegExp(`키보드 가 ${stamp}`) });
	await tabTo(page, trigger, issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('menu')).toBeVisible();
	issues.push(...(await checkFocused(page)));
	await page.keyboard.press('ArrowDown');
	issues.push(...(await checkFocused(page)));
	await page.keyboard.press('Escape');
	await expect(trigger).toBeFocused();
	await page.keyboard.press('Enter');
	await page.getByRole('menuitem', { name: `키보드 나 ${stamp}` }).focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/courses/${b.id}/sessions$`));
	await page.goto(`/courses/${a.id}/sessions`);
	await noTransitions(page);

	// 탭: Tab으로 선택된 탭에 닿고 방향키로 옮긴다. Home·End도 된다
	await tabTo(page, page.getByRole('tab', { name: '회차' }), issues);
	await page.keyboard.press('ArrowRight');
	await expect(page).toHaveURL(new RegExp(`/courses/${a.id}/roster$`));
	await expect(page.getByRole('tab', { name: '수강생' })).toBeFocused();
	issues.push(...(await checkFocused(page)));
	await page.keyboard.press('ArrowLeft');
	await expect(page).toHaveURL(new RegExp(`/courses/${a.id}/sessions$`));
	await expect(page.getByRole('tab', { name: '회차' })).toBeFocused();
	issues.push(...(await checkFocused(page)));

	// 회차 줄: Tab으로 닿아 Enter로 회차 화면을 연다
	await tabTo(page, page.getByRole('link', { name: '키보드 회차', exact: true }), issues);
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(new RegExp(`/courses/${a.id}/sessions/${session.id}$`));

	// 회차 화면의 이동 경로로 돌아오는 길
	await noTransitions(page);
	await expect(page.getByRole('navigation', { name: '이동 경로' }).locator('[aria-current="page"]')).toHaveText('키보드 회차');
	await tabTo(page, page.getByRole('navigation', { name: '이동 경로' }).getByRole('link', { name: new RegExp(`키보드 가 ${stamp}`) }).or(page.getByRole('navigation', { name: '이동 경로' }).getByRole('button', { name: new RegExp(`키보드 가 ${stamp}`) })).first(), issues);

	// 회차 화면의 나머지 컨트롤도 Tab으로 끝까지 지나가며 링과 크기를 본다
	for (let i = 0; i < 40; i++) {
		await page.keyboard.press('Tab');
		issues.push(...(await checkFocused(page)));
	}
	expect(unique(issues), '키보드로 지나간 요소의 포커스 링·크기 문제').toEqual([]);
});

test('오류 문구는 무엇이 잘못됐고 어떻게 고치는지 말한다 (AC34)', async ({ browser }) => {
	const room = await classroomWith([], `오류 문구 ${Date.now()}`);
	const page = await login(browser, PHONE);

	// 없는 강좌와 없는 회차
	await page.goto('/courses/999999/sessions');
	await expect(page.getByText('찾을 수 없습니다. 주소를 확인하거나 내 강좌에서 다시 열어 주세요.')).toBeVisible();
	await expect(page.getByRole('link', { name: '내 강좌로 돌아가기' })).toBeVisible();
	await expectKoreanText(page, '없는 강좌');
	await page.goto(`/courses/${room.id}/sessions/999999`);
	await expect(page.getByText('찾을 수 없습니다. 주소를 확인하거나 회차 목록에서 다시 열어 주세요.')).toBeVisible();
	await expectKoreanText(page, '없는 회차');

	// 불러오기 실패: 다시 시도 버튼이 있다
	await page.route(`**/api/classrooms/${room.id}`, (route) => route.abort());
	await page.goto(`/courses/${room.id}/sessions`);
	await expect(page.getByText('강좌를 불러오지 못했습니다. 네트워크를 확인하고 다시 시도해 주세요.')).toBeVisible();
	await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
	await expectKoreanText(page, '강좌 불러오기 실패');
	await page.unroute(`**/api/classrooms/${room.id}`);

	// 회차 만들기: 이름이 비면 안내가 있고 만들기가 막힌다. 저장이 실패하면 무엇이 잘못됐고 어떻게 하면 되는지 말한다
	await page.goto(`/courses/${room.id}/sessions`);
	await page.getByRole('button', { name: /첫 회차 만들기|새 회차/ }).first().click();
	await expect(page.getByText('회차 이름을 입력해 주세요.')).toBeVisible();
	await expect(page.getByRole('button', { name: '만들기', exact: true })).toBeDisabled();
	await page.route(`**/api/classrooms/${room.id}/sessions`, (route) => (route.request().method() === 'POST' ? route.abort() : route.continue()));
	await page.getByRole('textbox', { name: '회차 이름' }).fill('실패할 회차');
	await page.getByRole('button', { name: '만들기', exact: true }).click();
	const alert = page.getByRole('alert').first();
	await expect(alert).toBeVisible();
	const message = (await alert.innerText()).trim();
	expect(message, '무엇이 잘못됐는지').toMatch(/저장하지 못했습니다/);
	expect(message, '어떻게 고치는지').toMatch(/확인하고 다시 시도/);
	await expectKoreanText(page, '회차 만들기 오류');
});
