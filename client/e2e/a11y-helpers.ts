import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

/** 전환 효과를 끈다. 포커스 링(box-shadow)이 전환 중일 때 읽으면 아직 그려지지 않은 값이 나온다. */
export async function noTransitions(page: Page) {
	// 새로 연 창(프로젝터 팝업)은 아직 문서가 없을 수 있다. head가 생긴 뒤에 넣는다(CI에서 null.appendChild로 실패했다)
	await page.waitForLoadState('domcontentloaded');
	await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
}

export type FocusIssue = { element: string; problem: string };

/**
 * 지금 키보드 포커스를 받은 요소를 점검한다(AC50, C14).
 * - 포커스 링: 불투명 2px 이상(링 색 #0a2463의 box-shadow 또는 outline)
 * - 크기: 버튼·입력·버튼 모양 링크는 높이 44px 이상. 체크 상자와 스위치는 눌리는 범위(label)가 44px 이상
 */
export async function checkFocused(page: Page): Promise<FocusIssue[]> {
	// 슬라이드 iframe은 :focus가 걸리지 않아, 화면이 초점을 알아보고 옆의 덮개([data-frame-ring])로 링을 그린다.
	// 덮개가 보일 때까지 잠깐(최대 1초) 기다린 뒤 그 덮개의 링을 본다
	if (await page.evaluate(() => document.activeElement?.tagName === 'IFRAME'))
		await page
			.waitForFunction(
				() => {
					const ring = document.activeElement?.parentElement?.querySelector('[data-frame-ring]');
					return !!ring && getComputedStyle(ring).display !== 'none';
				},
				undefined,
				{ timeout: 1_000 }
			)
			.catch(() => {});
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return [];
		const issues: { element: string; problem: string }[] = [];
		const name = (el.getAttribute('aria-label') || el.textContent || (el as HTMLInputElement).placeholder || el.id || '')
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 40);
		const element = `<${el.tagName.toLowerCase()}${el.getAttribute('type') ? ` type=${el.getAttribute('type')}` : ''}> ${name}`;
		// 슬라이드 iframe의 링은 옆의 덮개가 그린다(보이지 않으면 링이 없는 것이다)
		const ringBox = el.tagName === 'IFRAME' ? el.parentElement?.querySelector<HTMLElement>('[data-frame-ring]') : null;
		// 라디오·체크 상자는 입력 자체에는 링이 없고 감싼 label이 링을 그리는 것도 허용한다(has-focus-visible, 005 학생 퀴즈 선택지)
		const own = getComputedStyle(el);
		const inputType = (el.getAttribute('type') || '').toLowerCase();
		const label = el.tagName === 'INPUT' && (inputType === 'radio' || inputType === 'checkbox') ? el.closest('label') : null;
		const ownRing = own.boxShadow !== 'none' || (own.outlineStyle !== 'none' && parseFloat(own.outlineWidth) >= 2);
		const style = label && !ownRing ? getComputedStyle(label) : getComputedStyle(ringBox && getComputedStyle(ringBox).display !== 'none' ? ringBox : el);

		// 링: box-shadow 중 링 색이고 퍼짐이 2px 이상인 것, 또는 2px 이상 실선 outline
		const RING = 'rgb(10, 36, 99)';
		const shadows = style.boxShadow === 'none' ? [] : style.boxShadow.split(/,(?![^(]*\))/);
		const parsed = shadows.map((s) => {
			const color = s.match(/rgba?\([^)]*\)/)?.[0] ?? '';
			const lengths = s.replace(/rgba?\([^)]*\)/, '').trim().split(/\s+/).map((v) => parseFloat(v));
			return { color: color.replace(/\s/g, ''), spread: lengths[3] ?? 0 };
		});
		// 앞에 적힌 그림자가 위에 그려진다. 링 색 그림자가 그 위의 그림자(링 간격)보다 2px 이상 넓어야 보인다
		// (focus-visible:ring-0처럼 링을 줄이면 간격 그림자가 덮어 보이지 않는다, 004 T027 변형 검사)
		const ringShadow = parsed.some(
			(p, i) => p.color === RING.replace(/\s/g, '') && p.spread - Math.max(0, ...parsed.slice(0, i).map((q) => q.spread)) >= 2
		);
		const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2 && !/rgba\([^)]*,\s*0\)/.test(style.outlineColor);
		if (!ringShadow && !outline) issues.push({ element, problem: `포커스 링이 보이지 않음 (box-shadow: ${style.boxShadow}, outline: ${style.outlineStyle} ${style.outlineWidth})` });

		// 크기
		const tag = el.tagName.toLowerCase();
		const type = (el.getAttribute('type') || '').toLowerCase();
		const isTarget = tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' || el.classList.contains('btn') || el.getAttribute('role') === 'tab' || el.getAttribute('role') === 'menuitem';
		if (isTarget) {
			const labelled = type === 'checkbox' || type === 'radio' || el.getAttribute('role') === 'switch';
			const box = (labelled ? (el.closest('label') ?? el) : el).getBoundingClientRect();
			if (box.height < 44 - 0.5) issues.push({ element, problem: `높이 ${box.height.toFixed(1)}px (44px 미만)` });
		}
		return issues;
	});
}

/**
 * Tab만 눌러 target에 포커스가 갈 때까지 이동한다. 지나가는 모든 요소를 점검해 issues에 모은다.
 * max번 안에 닿지 못하면 실패한다(키보드로 닿을 수 없다).
 */
export async function tabTo(page: Page, target: Locator, issues: FocusIssue[], max = 60) {
	for (let i = 0; i < max; i++) {
		await page.keyboard.press('Tab');
		issues.push(...(await checkFocused(page)));
		if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
	}
	throw new Error(`Tab을 ${max}번 눌러도 닿지 않았습니다: ${target}`);
}

/** 같은 문제를 한 번만 보이게 정리한다. */
export function unique(issues: FocusIssue[]) {
	return [...new Map(issues.map((i) => [`${i.element}|${i.problem}`, i])).values()];
}

/** axe로 WCAG 2.2 AA까지 자동 점검한다. 위반이 있으면 규칙, 영향, 대상 요소를 읽기 쉽게 보인다. */
export async function expectNoAxeViolations(page: Page, screen: string) {
	// SPA라 그리기 전에 점검하면 빈 화면을 통과시킨다. 화면 제목이 보일 때까지 기다린다
	await expect(page.locator('h1').first(), `${screen}: 화면이 그려지지 않았다`).toBeVisible();
	const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	const report = result.violations.map(
		(v) => `[${v.impact}] ${v.id}: ${v.help}\n    ${v.nodes.map((n) => n.target.join(' ')).slice(0, 5).join('\n    ')}`
	);
	expect(report, `${screen}의 접근성 위반`).toEqual([]);
}

/** 문서 전체가 가로로 넘치지 않는다(가로 스크롤 없음). */
export async function expectNoHorizontalScroll(page: Page, screen: string) {
	await expect(page.locator('h1').first(), `${screen}: 화면이 그려지지 않았다`).toBeVisible();
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
	expect(overflow, `${screen}: 가로로 ${overflow}px 넘침`).toBeLessThanOrEqual(0);
}

/** 제목이 아직 없는 화면용: 화면이 그려진 뒤 문서 전체가 가로로 넘치지 않는지만 본다. */
export async function expectNoHorizontalScrollOf(page: Page, screen: string) {
	const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
	expect(overflow, `${screen}: 가로로 ${overflow}px 넘침`).toBeLessThanOrEqual(0);
}

/** 보이는 링크·버튼·탭·입력은 모두 높이 44px 이상이다(AC32). */
export async function expectTargets44(page: Page, screen: string) {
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
