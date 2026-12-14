import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith } from './helpers';

// 010 T010: 프로젝터의 접근성(AC3 대비, AC13 움직임 줄이기, AC25 버튼 크기·초점·키보드, C14).
// 사이드바·배너가 있을 때의 axe는 projector-sidebar(T005)가, 학생 넓은 화면과 320px의 axe는 student-responsive(T009)가 이미 본다.
// 여기서는 그 둘이 보지 못하는 것만 본다: 조작 버튼이 나타난 화면의 axe, 글자 대비 수치, 움직임 줄이기, 키보드로 닿기, S 키와 버튼이 같은 결과.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SIZE = { width: 1280, height: 720 };

let contexts: BrowserContext[] = [];
test.afterEach(async () => {
	await Promise.all(contexts.map((c) => c.close()));
	contexts = [];
});

async function liveRoom(title: string) {
	const room = await classroomWith([], `${title} ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '10주차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}`;
	const upload = await room.api.put(`${base}/deck?filename=deck.zip`, { headers: { 'Content-Type': 'application/zip' }, data: readFileSync(DECK_ZIP) });
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`${base}/start`)).status()).toBe(200);
	const quiz = (await (await room.api.post(`${base}/quizzes`, { data: { kind: 'choice', prompt: '접근성 시험 문제', choices: ['가', '나'], correct: 0 } })).json()).quiz as { id: number };
	const openQuiz = async () => expect((await room.api.post(`${base}/quizzes/${quiz.id}/open`)).status()).toBe(200);
	return { ...room, openQuiz };
}

async function projectorPage(browser: Browser, path: string, reducedMotion: 'reduce' | 'no-preference' = 'no-preference'): Promise<Page> {
	const context = await browser.newContext({ viewport: SIZE, reducedMotion });
	contexts.push(context);
	const page = await context.newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	return page;
}

/** 요소 안의 글자마다 색과 겹쳐 보이는 바탕색으로 대비를 잰다. 바탕이 반투명이면 슬라이드가 비치는 최악(검정, 흰색) 둘 다 본다. */
async function contrastsOf(locator: Locator) {
	return locator.evaluate((root) => {
		// 계산된 색은 oklab() 같은 모양일 수 있어, 캔버스로 sRGB 값을 얻는다
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 1;
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		const parse = (c: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = '#000';
			ctx.fillStyle = c;
			ctx.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
			// 반투명은 캔버스에서 미리 곱해져 나오므로 알파로 되돌린다
			return a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r: Math.min(255, (r * 255) / a), g: Math.min(255, (g * 255) / a), b: Math.min(255, (b * 255) / a), a: a / 255 };
		};
		const over = (top: ReturnType<typeof parse>, bottom: { r: number; g: number; b: number }) => ({
			r: top.r * top.a + bottom.r * (1 - top.a),
			g: top.g * top.a + bottom.g * (1 - top.a),
			b: top.b * top.a + bottom.b * (1 - top.a)
		});
		const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
			const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
			return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
		};
		const ratio = (a: { r: number; g: number; b: number }, b: { r: number; g: number; b: number }) => {
			const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
			return (hi + 0.05) / (lo + 0.05);
		};
		const results: { text: string; ratio: number; ground: string }[] = [];
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const text = (n.textContent ?? '').trim();
			const el = n.parentElement;
			if (!text || !el) continue;
			const fg = parse(getComputedStyle(el).color);
			for (const [ground, base] of [['검정', { r: 0, g: 0, b: 0 }], ['흰색', { r: 255, g: 255, b: 255 }]] as const) {
				// 바깥으로 올라가며 바탕색을 겹친다(불투명한 바탕에서 멈춘다)
				const layers: ReturnType<typeof parse>[] = [];
				for (let e: Element | null = el; e; e = e.parentElement) {
					const bg = parse(getComputedStyle(e).backgroundColor);
					if (bg.a > 0) layers.push(bg);
					if (bg.a >= 1) break;
				}
				let ground2: { r: number; g: number; b: number } = base;
				for (const layer of layers.reverse()) ground2 = over(layer, ground2);
				const fgOver = over(fg, ground2);
				results.push({ text: text.slice(0, 20), ratio: ratio(fgOver, ground2), ground });
			}
		}
		return results;
	});
}

test('프로젝터: 배너, 사이드바, 조작 버튼이 모두 있는 화면에 axe 위반이 없고, 배너와 버튼의 글자 대비는 4.5:1 이상이다 (AC3, AC25)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await liveRoom('프로젝터 대비');
	await room.openQuiz();
	const page = await projectorPage(browser, `/courses/${room.id}/projector`);
	const banner = page.getByRole('region', { name: '출석코드' });
	const toggle = page.getByRole('button', { name: '사이드바 숨기기' });
	await expect(banner).toBeVisible();
	await expect(page.getByRole('region', { name: '퀴즈' })).toBeVisible();
	await page.mouse.move(300, 300);
	await page.mouse.move(320, 320); // 조작 버튼은 마우스를 움직이면 나타난다
	await expect(toggle).toBeVisible();
	await expect(page.getByRole('button', { name: '전체 화면' })).toBeVisible();
	await expectNoAxeViolations(page, '프로젝터(배너+사이드바+조작 버튼)');

	for (const [name, locator] of [
		['출석 배너', banner],
		['사이드바 숨기기 버튼', toggle],
		['전체 화면 버튼', page.getByRole('button', { name: '전체 화면' })]
	] as const) {
		const contrasts = await contrastsOf(locator);
		expect(contrasts.length, `${name}에 글자가 없다`).toBeGreaterThan(0);
		for (const c of contrasts) expect(c.ratio, `${name} "${c.text}" (${c.ground} 위) 대비 ${c.ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
	}

	// 버튼 높이 44px 이상(AC25)
	for (const button of [toggle, page.getByRole('button', { name: '전체 화면' })]) {
		expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
	}

	// 숨긴 뒤 "보이기" 이름과 아이콘으로 상태를 글로도 알린다(색만으로 전달하지 않는다)
	await toggle.click();
	await expect(page.getByRole('button', { name: '사이드바 보이기' })).toBeVisible();
	await expectNoAxeViolations(page, '프로젝터(사이드바 숨김, 보이기 버튼)');
});

test('움직임 줄이기: 사이드바가 전환 없이 바뀐다. 줄이지 않는 기기에서는 부드럽게 바뀐다 (AC13)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await liveRoom('프로젝터 움직임');
	await room.openQuiz();
	const durationOf = (page: Page) =>
		page.locator('aside[data-projector-sidebar]').evaluate((el) => {
			const s = getComputedStyle(el);
			return { duration: s.transitionDuration, property: s.transitionProperty };
		});

	const reduced = await projectorPage(browser, `/courses/${room.id}/projector`, 'reduce');
	const open = reduced.locator('aside[data-projector-sidebar]:not([inert])');
	await expect(open).toHaveCount(1);
	expect((await durationOf(reduced)).duration).toBe('0s');
	const stage = reduced.locator('[data-stage]');
	await reduced.keyboard.press('s');
	// 숨기자마자(전환이 있으면 200ms 동안 중간 폭이 보인다) 슬라이드 자리가 화면 가득이다
	await reduced.waitForFunction(() => document.querySelector('aside[data-projector-sidebar]')?.hasAttribute('inert'));
	expect((await stage.boundingBox())!.width).toBe(SIZE.width);
	await reduced.keyboard.press('s');
	await reduced.waitForFunction(() => !document.querySelector('aside[data-projector-sidebar]')?.hasAttribute('inert'));
	expect((await reduced.locator('aside[data-projector-sidebar]').boundingBox())!.width).toBe(400);

	// 대조: 움직임 줄이기가 없는 기기는 폭이 전환된다
	const normal = await projectorPage(browser, `/courses/${room.id}/projector`);
	await expect(normal.locator('aside[data-projector-sidebar]:not([inert])')).toHaveCount(1);
	const motion = await durationOf(normal);
	expect(motion.duration).not.toBe('0s');
	expect(motion.property).toContain('width');
});

test('키보드만으로 조작 버튼에 닿고, 초점 링이 보이며, S 키와 버튼이 같은 결과를 낸다 (AC25, AC11)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await liveRoom('프로젝터 키보드');
	await room.openQuiz();
	const page = await projectorPage(browser, `/courses/${room.id}/projector`);
	const toggle = page.getByRole('button', { name: /^사이드바 (숨기기|보이기)$/ });
	const open = page.locator('aside[data-projector-sidebar]:not([inert])');
	const stage = page.locator('[data-stage]');
	await expect(open).toHaveCount(1);
	await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' }); // 초점 링을 전환 중에 읽지 않게

	const state = async () => ({
		open: await open.count(),
		stage: Math.round((await stage.boundingBox())!.width),
		label: (await toggle.textContent())?.trim(),
		expanded: await toggle.getAttribute('aria-expanded')
	});

	// Tab만으로 닿는다. 지나가는 요소의 초점 링과 높이를 함께 본다
	const issues: FocusIssue[] = [];
	await tabTo(page, toggle, issues, 10);
	expect(unique(issues), '초점 링·크기 문제').toEqual([]);
	await expect(toggle).toBeFocused();

	const shown = await state();
	expect(shown).toMatchObject({ open: 1, label: '사이드바 숨기기', expanded: 'true' });

	// 버튼(Enter)으로 숨긴 결과
	await page.keyboard.press('Enter');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	const byButton = await state();
	expect(byButton).toMatchObject({ open: 0, label: '사이드바 보이기', expanded: 'false' });
	await page.keyboard.press('Space'); // 스페이스로도 다시 보인다
	await expect(open).toHaveCount(1, { timeout: 1_000 });
	expect(await state()).toEqual(shown);

	// S 키로 숨긴 결과가 버튼과 같다. 초점이 버튼에 있어도 S가 동작한다
	await page.keyboard.press('s');
	await expect(open).toHaveCount(0, { timeout: 1_000 });
	expect(await state()).toEqual(byButton);
	await page.keyboard.press('S');
	await expect(open).toHaveCount(1, { timeout: 1_000 });
	expect(await state()).toEqual(shown);

	// 초점이 버튼에 있는 동안은 가만히 두어도 버튼이 사라지지 않는다(키보드 사용자)
	await page.waitForTimeout(3_500);
	await expect(toggle).toBeVisible();
	await expect(toggle).toBeFocused();
	expect(unique(await checkFocused(page))).toEqual([]);
});
