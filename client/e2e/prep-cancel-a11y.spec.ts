import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
import { classroomWith } from './helpers';

// 002 T050(AC45, C14): 준비 요약, 시작 확인, 더보기 메뉴, 복사 알림, 취소 확인, 수업 화면 상단 줄의 접근성과 반응형.
// 1280px에서 이미 보는 axe(열린 더보기, 취소 확인, 복사 실패 안내)는 cancel-start·invite-copy가 맡는다. 여기서는 좁은 폭과 겹침·넘침을 본다.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LONG_NAME = `${'긴파일이름'.repeat(1)}${'x'.repeat(90)}.zip`;
const SIZES = [
	['노트북', { width: 1280, height: 800 }],
	['390px', { width: 390, height: 844 }]
] as const;

async function login(browser: Browser, viewport: { width: number; height: number }) {
	const context = await browser.newContext({ viewport });
	await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: 'http://127.0.0.1:8799' });
	const page = await context.newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

type Room = Awaited<ReturnType<typeof classroomWith>>;
async function makeSession(room: Room, title: string) {
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } });
	expect(made.ok(), await made.text()).toBeTruthy();
	return (await made.json()) as { id: number };
}

async function startedRoom(name: string) {
	const room = await classroomWith([], `${name} ${Date.now()}`);
	const session = await makeSession(room, '1주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	return { room, session };
}

async function openLive(page: Page, id: number) {
	await page.goto(`/courses/${id}/live`);
	await noTransitions(page);
	const header = page.getByRole('banner');
	// 헤더에 늦게 들어오는 것이 다 그려진 뒤에 잰다(그때까지 헤더가 자란다)
	for (const name of ['수업 종료', '더보기', '출석 마감', '초대 링크 복사']) await expect(header.getByRole('button', { name })).toBeVisible();
	await expect(header.getByText(/접속 \d+명/)).toBeVisible();
	await expect(header.getByText(/경과/)).toBeVisible();
	return header;
}

/** 상자가 화면 안에 있다. */
async function expectInViewport(page: Page, box: { x: number; y: number; width: number; height: number } | null, what: string) {
	const size = page.viewportSize()!;
	expect(box, `${what}: 보이지 않음`).not.toBeNull();
	expect(box!.x, `${what}: 왼쪽이 화면 밖`).toBeGreaterThanOrEqual(-0.5);
	expect(box!.y, `${what}: 위쪽이 화면 밖`).toBeGreaterThanOrEqual(-0.5);
	expect(box!.x + box!.width, `${what}: 오른쪽이 화면 밖`).toBeLessThanOrEqual(size.width + 0.5);
	expect(box!.y + box!.height, `${what}: 아래쪽이 화면 밖`).toBeLessThanOrEqual(size.height + 0.5);
}

/** 상단 줄의 눌리는 것들: 서로 겹치지 않고, 화면을 넘지 않고, 높이 44px 이상이며, 이름이 있다. */
async function expectHeaderSound(page: Page, screen: string) {
	const found = await page.evaluate(() => {
		const header = document.querySelector('header')!;
		const els = [...header.querySelectorAll<HTMLElement>('a[href], button, input:not([type="hidden"]), select, textarea, [role="menuitem"]')].filter((el) => {
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"]');
		});
		// 이름은 aria-label, aria-labelledby, 안의 글, title 순이다
		const label = (el: HTMLElement) => {
			const by = el.getAttribute('aria-labelledby')?.split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
			return (el.getAttribute('aria-label') || by || el.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
		};
		const problems: string[] = [];
		// 스위치는 눌리는 범위(감싼 label)를 잰다
		const box = (el: HTMLElement) => (el.getAttribute('role') === 'switch' ? (el.closest('label') ?? el) : el).getBoundingClientRect();
		const rects = els.map(box);
		els.forEach((el, i) => {
			const r = rects[i];
			const name = label(el);
			if (!name) problems.push(`이름 없음: <${el.tagName.toLowerCase()}>`);
			if (r.height < 43.5) problems.push(`높이 ${r.height.toFixed(1)}px: ${name}`);
			if (r.left < -0.5 || r.right > window.innerWidth + 0.5) problems.push(`화면을 넘음(${r.left.toFixed(0)}~${r.right.toFixed(0)}): ${name}`);
			for (let j = i + 1; j < els.length; j++) {
				if (el.contains(els[j]) || els[j].contains(el)) continue;
				const o = rects[j];
				const w = Math.min(r.right, o.right) - Math.max(r.left, o.left);
				const h = Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top);
				if (w > 1 && h > 1) problems.push(`겹침: ${name} / ${label(els[j])}`);
			}
		});
		return { problems, count: els.length };
	});
	expect(found.count, `${screen}: 상단 줄에 눌리는 것이 없음`).toBeGreaterThanOrEqual(6);
	expect(found.problems, `${screen}: 상단 줄`).toEqual([]);
}

for (const [name, viewport] of SIZES) {
	test(`회차 화면 준비 요약(빈 것·채운 것)과 시작 확인 창 (${name}) (AC45, AC51, AC53)`, async ({ browser }) => {
		test.setTimeout(90_000);
		const room = await classroomWith([], `준비 점검 ${Date.now()}`);
		const empty = await makeSession(room, '빈 회차');
		const filled = await makeSession(room, '채운 회차');
		const up = await room.api.put(`/api/classrooms/${room.id}/sessions/${filled.id}/deck?filename=${LONG_NAME}`, {
			headers: { 'Content-Type': 'application/zip' },
			data: readFileSync(DECK_ZIP)
		});
		expect(up.status(), await up.text()).toBe(200);
		expect((await room.api.put(`/api/classrooms/${room.id}/sessions/${filled.id}/deck/visibility`, { data: { public: true } })).status()).toBe(200);
		const quiz = await room.api.post(`/api/classrooms/${room.id}/sessions/${filled.id}/quizzes`, { data: { kind: 'short', prompt: '점검용 질문' } });
		expect(quiz.status(), await quiz.text()).toBe(201);
		const page = await login(browser, viewport);

		for (const [label, session, rows] of [['빈 회차', empty, 3], ['채운 회차', filled, 4]] as const) {
			await page.goto(`/courses/${room.id}/sessions/${session.id}`);
			await noTransitions(page);
			const summary = page.getByRole('list', { name: '준비 요약' });
			await expect(summary.getByRole('listitem')).toHaveCount(rows);
			if (session === filled) await expect(summary).toContainText(LONG_NAME);
			// 줄마다 아이콘(svg)과 글이 함께 있다(색만으로 구분하지 않는다)
			for (const row of await summary.getByRole('listitem').all()) {
				await expect(row.locator('svg')).toHaveCount(1);
				expect(((await row.innerText()) || '').trim().length).toBeGreaterThan(4);
			}
			const box = await summary.boundingBox();
			await expectInViewport(page, { ...box!, y: 0, height: 0 }, `${label} 준비 요약`);
			await expectNoAxeViolations(page, `${label} 준비 요약`);
			await expectNoHorizontalScroll(page, `${label} 준비 요약`);
			await expectTargets44(page, `${label} 준비 요약`);

			// 시작 확인 창: 초점은 취소, 버튼 44px, 창이 화면 안(안에서 스크롤), 링
			// 키보드로 연다(마우스로 연 뒤 코드로 옮긴 초점에는 :focus-visible이 걸리지 않는다)
			await page.getByRole('button', { name: '수업 시작' }).focus();
			await page.keyboard.press('Enter');
			const dialog = page.getByRole('alertdialog');
			await expect(dialog.getByRole('heading', { name: '수업을 시작할까요?' })).toBeVisible();
			const cancel = dialog.getByRole('button', { name: '취소', exact: true });
			await expect(cancel).toBeFocused();
			expect(await checkFocused(page)).toEqual([]);
			await expectInViewport(page, await dialog.boundingBox(), `${label} 시작 확인 창`);
			for (const b of await dialog.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
			await expectNoAxeViolations(page, `${label} 시작 확인 창`);
			await expectNoHorizontalScroll(page, `${label} 시작 확인 창`);
			await page.keyboard.press('Tab');
			expect(await checkFocused(page)).toEqual([]);
			await cancel.click();
			await expect(dialog).toHaveCount(0);
		}
	});
}

for (const [name, viewport] of [...SIZES.slice(0, 1), ['1024px', { width: 1024, height: 768 }], ...SIZES.slice(1)] as const) {
	test(`수업 화면 상단 줄: 출석 상자가 열린 채 겹치지 않고 넘치지 않는다 (${name}) (AC45)`, async ({ browser }) => {
		test.setTimeout(60_000);
		const { room } = await startedRoom('상단 줄');
		const page = await login(browser, viewport);
		await openLive(page, room.id);
		await expectNoHorizontalScroll(page, '수업 화면');
		await expectHeaderSound(page, `수업 화면 ${name}`);
	});
}

for (const [name, viewport] of SIZES) {
	test(`더보기 메뉴(쓸 수 있음·막힘), 취소 확인, 복사 알림 (${name}) (AC45, AC55, AC57, AC58)`, async ({ browser }) => {
		test.setTimeout(90_000);
		const { room } = await startedRoom('메뉴 점검');
		const page = await login(browser, viewport);
		const header = await openLive(page, room.id);
		const height = (await header.boundingBox())!.height;

		// 복사 알림: 화면 안, 헤더 높이 그대로, axe
		await page.getByRole('button', { name: '초대 링크 복사' }).click();
		const notice = page.getByRole('status').filter({ hasText: '초대 링크를 복사했습니다.' });
		await expect(notice).toBeVisible();
		await expectInViewport(page, await notice.boundingBox(), '복사 알림');
		expect((await header.boundingBox())!.height).toBe(height);
		await expectNoAxeViolations(page, '복사 알림');
		await expectNoHorizontalScroll(page, '복사 알림');

		// 더보기(쓸 수 있음): 화면 안, 항목 44px, 키보드 초점 링
		const more = header.getByRole('button', { name: '더보기' });
		await more.focus();
		await page.keyboard.press('Enter');
		const item = page.getByRole('menuitem', { name: '수업 시작 취소' });
		await expect(item).toBeVisible();
		await expect(item).not.toHaveAttribute('aria-disabled', 'true');
		await item.focus();
		await expect(item).toBeFocused();
		expect(await checkFocused(page)).toEqual([]);
		await expectInViewport(page, await page.getByRole('menu').boundingBox(), '더보기 메뉴');
		expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await expectNoAxeViolations(page, '더보기 메뉴');
		await expectNoHorizontalScroll(page, '더보기 메뉴');

		// 취소 확인 창
		await page.keyboard.press('Enter');
		const dialog = page.getByRole('alertdialog');
		await expect(dialog.getByRole('heading', { name: '수업 시작을 취소할까요?' })).toBeVisible();
		await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeFocused();
		expect(await checkFocused(page)).toEqual([]);
		await expectInViewport(page, await dialog.boundingBox(), '취소 확인 창');
		for (const b of await dialog.getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await expectNoAxeViolations(page, '취소 확인 창');
		await expectNoHorizontalScroll(page, '취소 확인 창');
		await dialog.getByRole('button', { name: '취소', exact: true }).click();
		await expect(dialog).toHaveCount(0);

		// 더보기(막힘): 보낸 항목이 있으면 이유가 보이고 메뉴는 화면 안이다
		const blocked = await startedRoom('메뉴 막힘');
		const sent = await blocked.room.api.post(`/api/classrooms/${blocked.room.id}/sessions/${blocked.session.id}/items`, {
			data: { body: '오늘 자료입니다.', url: null, client_key: `a11y-${Date.now()}` }
		});
		expect(sent.status(), await sent.text()).toBe(201);
		await openLive(page, blocked.room.id);
		await page.getByRole('button', { name: '더보기' }).focus();
		await page.keyboard.press('Enter');
		const off = page.getByRole('menuitem', { name: '수업 시작 취소' });
		await expect(off).toHaveAttribute('aria-disabled', 'true');
		const reason = page.getByRole('menu').getByText('출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요.');
		await expect(reason).toBeVisible();
		await off.focus();
		expect(await checkFocused(page)).toEqual([]);
		await expectInViewport(page, await page.getByRole('menu').boundingBox(), '더보기 메뉴(막힘)');
		await expectInViewport(page, await reason.boundingBox(), '막힘 이유');
		expect((await off.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await expectNoAxeViolations(page, '더보기 메뉴(막힘)');
		await expectNoHorizontalScroll(page, '더보기 메뉴(막힘)');
	});
}

for (const [name, viewport] of SIZES) {
	test(`키보드만으로 상단 줄의 초대 링크 복사와 더보기에 닿는다 (${name}) (AC45, AC58)`, async ({ browser }) => {
		test.setTimeout(60_000);
		const { room } = await startedRoom('키보드');
		const page = await login(browser, viewport);
		const header = await openLive(page, room.id);
		const issues: FocusIssue[] = [];
		await tabTo(page, header.getByRole('button', { name: '초대 링크 복사' }), issues);
		await page.keyboard.press('Enter');
		await expect(page.getByRole('status').filter({ hasText: '초대 링크를 복사했습니다.' })).toBeVisible();
		await tabTo(page, header.getByRole('button', { name: '더보기' }), issues);
		expect(unique(issues)).toEqual([]);
	});
}
