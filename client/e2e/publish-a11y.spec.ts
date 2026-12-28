import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith, openCourse } from './helpers';

// 006 T026(AC26, C14): 수업 후 공개 화면 전체의 접근성.
// 회차·강좌는 실제 서버이고, GitHub에 닿는 카드·저장소 목록·연결·미리보기·공개·내리기·기록은 page.route 가짜다(서버에 GitHub 앱 설정이 없다).
// 한 세계(World)를 테스트가 들고 있어서, 가짜 서버가 키보드로 한 동작에 맞게 상태를 바꾼다.
const SHOTS = fileURLToPath(new URL('../../docs/specs/006-publish/notes/T026/', import.meta.url));
const LAPTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
const FOLDER = 'https://github.com/kim/web-notes/tree/' + 'a'.repeat(40) + '/published/c1/s3-week3';
const COMMIT = 'https://github.com/kim/web-notes/commit/' + 'a'.repeat(40);
const PUBLISHED_AT = '2026-12-03T07:42:00+00:00';
const FAILED = '공개하지 못했습니다. 저장소에는 아무것도 올라가지 않았습니다. 잠시 뒤 다시 눌러 주세요.';
const ACK = /^공개하면 저장소 기록에 남아/;
const MB = 1024 * 1024;

type CardState = 'none' | 'published' | 'publishing' | 'checking';
type Attempt = { state: 'running' | 'checking' | 'succeeded' | 'failed'; [k: string]: unknown };
type World = {
	connection: null | { repo: string; status: 'connected' | 'unreachable'; visibility: string; message: string | null };
	repos: { id: number; name: string; visibility: string }[];
	cards: Record<number, CardState>;
	attempt: Attempt;
	records: object[];
};

const cand = (id: number, preview: object, over: object = {}) => ({ id, checked: false, is_new: false, warning: null, blocked: null, file_count: 0, bytes: 0, preview, ...over });
const preview = (sessionId: number, republish = false) => ({
	session: { id: sessionId, title: '3주차 1회차', status: 'ended', version: 1, started_at: null },
	state: republish ? 'published' : 'none',
	republish,
	last_published_at: republish ? PUBLISHED_AT : null,
	blocked: null,
	repo: { name: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
	repo_url: 'https://github.com/kim/web-notes',
	pages: { state: 'off' },
	limits: { max_files: 300, max_bytes: 60 * MB },
	document: { file_count: 1, bytes: 4096 },
	items: {
		empty_message: null,
		candidates: [
			cand(1, { text: '실습 프롬프트: fetch로 /api/todos 불러오기', url: null }, { checked: true, bytes: 120 }),
			cand(2, { text: 'MDN 문서', url: 'https://developer.mozilla.org/ko/docs/Web/HTTP' }, { is_new: republish, bytes: 150 }),
			cand(3, { text: '수강생 07님이 물어본 내용을 정리했습니다', url: null }, { warning: '학생 개인 정보로 보이는 내용이 있습니다.', bytes: 90 })
		]
	},
	pdf: { empty_message: null, candidates: [cand(9, { name: 'week03.pdf', size_bytes: 2.4 * MB }, { file_count: 1, bytes: 2.4 * MB, needs_notes_confirmation: true })] },
	deck: {
		empty_message: null,
		message: null,
		candidates: [cand(6, { name: '3주차 슬라이드 (이전 빌드)', slide_count: 28, file_count: 0, size_bytes: 0 }, { blocked: '이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다.' })]
	},
	quizzes: { empty_message: '이 회차에는 퀴즈 결과가 없습니다.', candidates: [] },
	snapshot: 'snap-1'
});

const record = (over: object) => ({
	kind: 'publish',
	at: '2026-12-03T07:42:00+00:00',
	session_id: 1,
	session_title: '3주차 1회차',
	repo: 'kim/web-notes',
	repo_url: 'https://github.com/kim/web-notes',
	previous_repo: null,
	file_count: 3,
	selection: { items: [1, 2], pdf: null, deck: null, quizzes: [] },
	commit_url: COMMIT,
	result: { state: 'succeeded', error_code: null, message: null },
	...over
});
const RECORDS = [
	record({ kind: 'republish' }),
	record({ at: '2026-12-03T07:30:00+00:00', commit_url: null, result: { state: 'failed', error_code: 'rate_limit', message: 'GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요.' } }),
	record({ kind: 'unpublish', at: '2026-11-27T08:05:00+00:00' }),
	record({ kind: 'connect', at: '2026-11-26T00:10:00+00:00', session_id: null, session_title: null, file_count: null, selection: null, commit_url: null })
];

const connected = { repo: 'kim/web-notes', status: 'connected' as const, visibility: 'public', message: null };

async function fakeGitHub(page: Page, world: World, sessionIds: number[]) {
	await page.route(/\/api\/classrooms\/\d+\/publish$/, (route) =>
		route.fulfill({
			json: {
				configured: true,
				message: null,
				connection: world.connection,
				settings_url: 'https://github.com/settings/installations/1',
				sessions: sessionIds.map((id) => {
					const state = world.cards[id] ?? 'none';
					return {
						session_id: id,
						state,
						last_published_at: state === 'published' ? PUBLISHED_AT : null,
						commit_url: null,
						folder_url: state === 'published' ? FOLDER : null
					};
				})
			}
		})
	);
	await page.route(/\/publish\/records$/, (route) => route.fulfill({ json: { records: world.records } }));
	await page.route(/\/publish\/repos$/, (route) => route.fulfill({ json: { repos: world.repos, settings_url: 'https://github.com/settings/installations/1' } }));
	await page.route(/\/publish\/link$/, async (route) => {
		if (route.request().method() === 'POST') {
			const { repo_id } = route.request().postDataJSON() as { repo_id: number };
			const repo = world.repos.find((r) => r.id === repo_id)!;
			world.connection = { repo: repo.name, status: 'connected', visibility: repo.visibility, message: null };
			return route.fulfill({ json: { repo: repo.name, visibility: repo.visibility, readme_created: false, message: null } });
		}
		world.connection = null;
		return route.fulfill({ status: 204, body: '' });
	});
	await page.route(/\/sessions\/(\d+)\/publish\/preview$/, (route) => {
		const id = Number(/sessions\/(\d+)\//.exec(route.request().url())![1]);
		return route.fulfill({ json: preview(id, world.cards[id] === 'published') });
	});
	await page.route(/\/sessions\/\d+\/publish$/, (route) => {
		if (route.request().method() !== 'POST') return route.fallback();
		return route.fulfill({ status: 202, json: { attempt_id: 31 } });
	});
	await page.route(/\/sessions\/\d+\/unpublish$/, (route) => {
		if (route.request().method() === 'POST') {
			return route.fulfill({ status: 202, json: { attempt_id: 31 } });
		}
		return route.fulfill({
			json: { repo: 'kim/web-notes', repo_url: 'https://github.com/kim/web-notes', folder: 'published/c1/s3-week3', folder_url: FOLDER, file_count: 4, last_published_at: PUBLISHED_AT, blocked: null }
		});
	});
	await page.route(/\/publish\/attempts\/31$/, (route) => route.fulfill({ json: world.attempt }));
}

function newWorld(over: Partial<World> = {}): World {
	return { connection: connected, repos: [{ id: 5, name: 'kim/web-notes', visibility: 'public' }, { id: 6, name: 'kim/private-notes', visibility: 'private' }], cards: {}, attempt: { state: 'running' }, records: RECORDS, ...over };
}

async function endedSession(room: { id: number; api: { post: (url: string, o?: object) => Promise<{ status(): number; json(): Promise<{ id: number }> }> } }, title: string, end = true) {
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json();
	if (end) {
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/start`)).status()).toBe(200);
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/end`)).status()).toBe(200);
	}
	return s.id as number;
}

async function login(browser: Browser, viewport = LAPTOP) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

const cardOf = (page: Page) => page.getByRole('region', { name: '수업 후 공개' });

/** 눌리는 칸이 44px 미만인 요소. 체크 상자는 칸이 아니라 글자까지 감싼 줄(label)로 잰다. */
async function smallTargets(scope: Locator) {
	return scope.evaluate((root) =>
		[...root.querySelectorAll<HTMLElement>('button, a.btn, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="hidden"]), select, textarea, label:has(input[type="checkbox"]), label:has(input[type="radio"])')]
			.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40), h: Math.round(el.getBoundingClientRect().height * 10) / 10 }))
			.filter((e) => e.h > 0 && e.h < 44)
	);
}

/** scope 안의 포커스 가능한 요소를 Tab으로 한 바퀴 돌며 점검한다. 지나간 이름을 돌려준다. */
async function tabThrough(page: Page, scope: Locator, issues: FocusIssue[], max = 80) {
	await page.mouse.click(1, 1);
	await scope.evaluate((root) => {
		(root.previousElementSibling as HTMLElement | null)?.focus?.();
		(document.activeElement as HTMLElement | null)?.blur?.();
		const probe = document.createElement('span');
		probe.tabIndex = -1;
		probe.id = '__tab-start';
		root.before(probe);
		probe.focus();
	});
	const names: string[] = [];
	let entered = false;
	for (let i = 0; i < max; i++) {
		await page.keyboard.press('Tab');
		const inside = await scope.evaluate((root) => root.contains(document.activeElement) && document.activeElement !== root);
		if (inside) {
			entered = true;
			issues.push(...(await checkFocused(page)));
			names.push(await page.evaluate(() => ((document.activeElement as HTMLElement).getAttribute('aria-label') || (document.activeElement as HTMLInputElement).labels?.[0]?.textContent || document.activeElement!.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)));
		} else if (entered) break;
	}
	await page.evaluate(() => document.getElementById('__tab-start')?.remove());
	return names;
}

/** 색만으로 구분하지 않는다: 상태 배지와 알림은 아이콘(svg)과 글을 함께 가진다. 아이콘이나 글이 없는 것의 목록을 돌려준다. */
async function missingIconOrText(scope: Locator) {
	return scope.evaluate((root) =>
		[...root.querySelectorAll<HTMLElement>('.badge:not(.badge-secondary):not(.badge-outline), .alert')]
			.filter((el) => el.getBoundingClientRect().height > 0)
			.map((el) => ({ cls: el.className, text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40), svg: !!el.querySelector('svg'), len: (el.textContent || '').trim().length }))
			.filter((e) => e.len === 0 || (!e.svg && e.text !== '새 항목')) // '새 항목'은 글만 있는 이름표(상태가 아니다)
	);
}

/** 낭독 영역(role=status/alert/log, aria-live)의 글이 바뀐 때마다 기록한다. 같은 글이 한 번만 알려지는지 센다. */
async function recordLive(page: Page) {
	await page.evaluate(() => {
		const w = window as unknown as { __live: string[] };
		w.__live = [];
		const SEL = '[role="status"], [role="alert"], [role="log"], [aria-live]:not([aria-live="off"])';
		const last = new WeakMap<Element, string>();
		const touch = (region: Element) => {
			const text = (region.textContent || '').replace(/\s+/g, ' ').trim();
			if (text && last.get(region) !== text) w.__live.push(text);
			last.set(region, text);
		};
		for (const r of document.querySelectorAll(SEL)) last.set(r, (r.textContent || '').replace(/\s+/g, ' ').trim());
		new MutationObserver((muts) => {
			const regions = new Set<Element>();
			for (const m of muts) {
				const base = m.target.nodeType === 1 ? (m.target as Element) : m.target.parentElement;
				const up = base?.closest(SEL);
				if (up) regions.add(up);
				for (const n of m.addedNodes) if (n.nodeType === 1) (n as Element).querySelectorAll(SEL).forEach((r) => regions.add(r));
				for (const n of m.addedNodes) if (n.nodeType === 1 && (n as Element).matches(SEL)) regions.add(n as Element);
			}
			regions.forEach(touch);
		}).observe(document.body, { childList: true, subtree: true, characterData: true });
	});
}
const announced = (page: Page, text: string) => page.evaluate((t) => (window as unknown as { __live: string[] }).__live.filter((x) => x.includes(t)).length, text);
/** 같은 문구가 낭독 영역 두 곳에 동시에 있지 않다. */
const liveCopies = (page: Page, text: string) =>
	page.evaluate(
		(t) => [...document.querySelectorAll('[role="status"], [role="alert"], [role="log"], [aria-live]:not([aria-live="off"])')].filter((r) => (r.textContent || '').includes(t)).length,
		text
	);

test('키보드만으로 저장소 연결 → 공개 → 내리기까지 간다 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 키보드 ${Date.now()}`);
	const sid = await endedSession(room, '3주차 1회차');
	const world = newWorld({ connection: null });
	const page = await login(browser);
	await fakeGitHub(page, world, [sid]);
	const issues: FocusIssue[] = [];

	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	const card = cardOf(page);
	// 연결 전: '저장소 연결' 링크에 Tab으로 닿는다(누르면 GitHub로 나가므로 돌아온 모양으로 이어 간다)
	await expect(card.getByRole('link', { name: '저장소 연결' })).toBeVisible();
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('link', { name: '저장소 연결' }), issues);

	// GitHub에서 돌아와 저장소가 둘이라 목록에서 고른다
	await openCourse(page, room.id, 'publish', '?publish=choose');
	await noTransitions(page);
	await expect(card.getByRole('button', { name: '저장소 연결: kim/web-notes' })).toBeVisible();
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: '저장소 연결: kim/web-notes' }), issues);
	await page.keyboard.press('Enter');
	await expect(card.getByText('연결됨')).toBeVisible();
	await expect(card.getByText('kim/web-notes').first()).toBeVisible();

	// 공개: 회차의 공개 버튼 → 준비 화면(초점은 제목)
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: /^공개: 3주차/ }), issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: '공개 준비 · 3주차 1회차' })).toBeFocused();
	await tabTo(page, page.getByRole('checkbox', { name: /실습 프롬프트/ }), issues);
	await page.keyboard.press('Space'); // 체크를 풀었다 다시 건다
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).not.toBeChecked();
	await page.keyboard.press('Space');
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await tabTo(page, page.getByRole('button', { name: /^미리보기: 실습 프롬프트/ }), issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: /실습 프롬프트/, expanded: true })).toBeVisible();
	await tabTo(page, page.getByRole('checkbox', { name: ACK }), issues);
	await page.keyboard.press('Space');
	await expect(page.getByRole('checkbox', { name: ACK })).toBeChecked();
	await tabTo(page, page.getByRole('button', { name: '공개하기' }), issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('status')).toContainText('공개하는 중…');
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: FOLDER };
	world.cards[sid] = 'published';
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 5000 });
	await tabTo(page, page.getByRole('link', { name: /저장소에서 보기/ }), issues);
	await tabTo(page, page.getByRole('button', { name: '수업 후 공개로' }).last(), issues);
	await page.keyboard.press('Enter');
	await expect(card.getByText(/공개됨 · 2026-12-03/)).toBeVisible();

	// 내리기: 확인 창의 초점은 취소, Tab으로 내리기 → Enter
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: /^내리기: 3주차/ }), issues);
	await page.keyboard.press('Enter');
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await page.keyboard.press('Tab');
	issues.push(...(await checkFocused(page)));
	await expect(dialog.getByRole('button', { name: '내리기' })).toBeFocused();
	world.attempt = { state: 'running' };
	await page.keyboard.press('Enter');
	await expect(card.getByRole('status').filter({ hasText: '내리는 중…' })).toBeVisible();
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: null };
	world.cards[sid] = 'none';
	await expect(card.getByRole('status').filter({ hasText: '내렸습니다.' })).toBeVisible({ timeout: 5000 });
	await expect(card.getByText('공개 안 함')).toBeVisible();

	expect(unique(issues), '키보드로 지나간 요소의 포커스 링과 높이').toEqual([]);
});

test('Esc로 확인 창을 닫고, 다시 공개 화면도 키보드로 쓴다 (006 AC26, T026)', async ({ browser }) => {
	const room = await classroomWith([], `공개 키보드 보조 ${Date.now()}`);
	const sid = await endedSession(room, '3주차 1회차');
	const world = newWorld({ cards: { [sid]: 'published' } });
	const page = await login(browser);
	await fakeGitHub(page, world, [sid]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	const card = cardOf(page);
	const issues: FocusIssue[] = [];
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: /^내리기: 3주차/ }), issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(card.getByRole('button', { name: /^내리기: 3주차/ })).toBeVisible();

	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: /^다시 공개: 3주차/ }), issues);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: '다시 공개 · 3주차 1회차' })).toBeFocused();
	await tabTo(page, page.getByRole('checkbox', { name: /MDN 문서/ }), issues);
	await tabTo(page, page.getByRole('checkbox', { name: ACK }), issues);
	await tabTo(page, page.getByRole('button', { name: '취소' }), issues);
	await page.keyboard.press('Enter');
	await expect(card).toBeVisible();
	expect(unique(issues), '키보드 초점 링과 높이').toEqual([]);
});

test('카드와 회차 행의 모든 상태: axe, 눌리는 크기, 초점 링, 아이콘과 글 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 상태 ${Date.now()}`);
	const none = await endedSession(room, '1회차 공개 안 함');
	const published = await endedSession(room, '2회차 공개됨');
	const publishing = await endedSession(room, '3회차 공개 중');
	const checking = await endedSession(room, '4회차 확인 중');
	const scheduled = await endedSession(room, '5회차 예정', false);
	const world = newWorld({ cards: { [none]: 'none', [published]: 'published', [publishing]: 'publishing', [checking]: 'checking', [scheduled]: 'none' } });
	const page = await login(browser);
	await fakeGitHub(page, world, [none, published, publishing, checking, scheduled]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	const card = cardOf(page);

	// 회차 행 상태 배지와 PDF 줄(회차 행마다 올리기)
	await expect(card.getByText(/공개됨 · \d{4}-\d{2}-\d{2}/)).toBeVisible();
	await expect(card.getByText('공개 중', { exact: true })).toBeVisible();
	await expect(card.getByText('확인 중', { exact: true })).toBeVisible();
	await expect(card.getByText('연결됨')).toBeVisible();
	await expect(card.getByTestId('record-kind').first()).toBeVisible();
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}01-card-states.png`, fullPage: true });
	await expectNoAxeViolations(page, '공개 카드(연결됨, 모든 회차 상태, 기록)');
	expect(await missingIconOrText(card), '아이콘이나 글이 없는 상태 표시').toEqual([]);
	expect(await smallTargets(card), '높이 44px 미만').toEqual([]);
	const issues: FocusIssue[] = [];
	const visited = await tabThrough(page, card, issues);
	expect(visited.length, `Tab으로 닿은 요소: ${visited.join(' | ')}`).toBeGreaterThanOrEqual(8);
	for (const name of ['저장소 바꾸기', '연결 끊기', /^공개: 1회차/, /^다시 공개: 2회차/, /^내리기: 2회차/, '시작 쪽']) {
		expect(visited.some((v) => (typeof name === 'string' ? v === name : name.test(v))), `Tab으로 닿지 않음: ${name}`).toBe(true);
	}
	expect(unique(issues), '포커스 링과 높이').toEqual([]);

	// 접근 불가·설정 없음·연결 전·보관: 같은 점검
	world.connection = { repo: 'kim/web-notes', status: 'unreachable', visibility: 'unknown', message: '저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요.' };
	await page.reload();
	await noTransitions(page);
	await expect(card.getByText('접근 불가')).toBeVisible();
	await expectNoAxeViolations(page, '공개 카드(접근 불가)');
	expect(await missingIconOrText(card), '아이콘이나 글이 없는 상태 표시(접근 불가)').toEqual([]);
	expect(await smallTargets(card), '높이 44px 미만(접근 불가)').toEqual([]);

	world.connection = null;
	await page.reload();
	await noTransitions(page);
	await card.getByRole('button', { name: /^공개: 1회차/ }).click();
	await expect(card.getByText('공개하려면 먼저 저장소를 연결하세요.')).toBeVisible();
	await expectNoAxeViolations(page, '공개 카드(연결 전, 안내)');
	expect(await missingIconOrText(card), '아이콘이나 글이 없는 알림(연결 전)').toEqual([]);
	expect(await smallTargets(card), '높이 44px 미만(연결 전)').toEqual([]);
	const issues2: FocusIssue[] = [];
	await tabThrough(page, card, issues2);
	expect(unique(issues2), '포커스 링과 높이(연결 전)').toEqual([]);

	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBeLessThan(300);
	world.connection = connected;
	await page.reload();
	await noTransitions(page);
	await expect(card.getByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeVisible();
	await expectNoAxeViolations(page, '공개 카드(보관)');
	expect(await missingIconOrText(card), '아이콘이나 글이 없는 알림(보관)').toEqual([]);
});

test('공개 준비 화면과 진행·성공·실패: axe, 크기, 초점 링, 아이콘과 글 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 준비 접근성 ${Date.now()}`);
	const sid = await endedSession(room, '3주차 1회차');
	const world = newWorld();
	const page = await login(browser);
	await fakeGitHub(page, world, [sid]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	await page.getByRole('button', { name: /^공개: / }).click();
	const prep = page.locator('section[aria-labelledby="prep-title"]');
	await expect(page.getByRole('heading', { name: '공개 준비 · 3주차 1회차' })).toBeFocused();
	await page.getByRole('button', { name: /^미리보기: 실습 프롬프트/ }).click(); // 펼친 상태도 점검한다
	await page.getByRole('checkbox', { name: /week03\.pdf/ }).check(); // 발표자 노트 확인 상자와 막힘 문구가 보인다
	await page.getByRole('checkbox', { name: ACK }).check();
	await expect(page.getByText('PDF에 발표자 노트가 없는지 확인해 주세요.')).toBeVisible();

	await page.screenshot({ path: `${SHOTS}02-prepare.png`, fullPage: true });
	await expectNoAxeViolations(page, '공개 준비 화면');
	expect(await smallTargets(prep), '높이 44px 미만').toEqual([]);
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시').toEqual([]);
	await page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' }).check(); // 공개하기가 켜져야 Tab이 닿는다
	const issues: FocusIssue[] = [];
	const visited = await tabThrough(page, prep, issues);
	expect(visited.some((v) => v.includes('week03.pdf')), 'PDF 체크 상자에 Tab으로 닿음').toBe(true);
	expect(visited, '공개하기 버튼에 Tab으로 닿음').toContain('공개하기');
	expect(unique(issues), '포커스 링과 높이').toEqual([]);
	// 390px
	await page.setViewportSize(PHONE);
	await expectNoHorizontalScroll(page, '공개 준비 390px');
	expect(await smallTargets(prep), '높이 44px 미만(390px)').toEqual([]);
	await page.setViewportSize(LAPTOP);

	// 진행 → 확인 → 성공: 각 단계의 axe, 아이콘과 글, 링크 크기
	await page.getByRole('button', { name: '공개하기' }).click();
	const status = page.getByRole('status').filter({ hasText: /공개하는 중…/ });
	await expect(status).toBeVisible();
	await expectNoAxeViolations(page, '공개하는 중');
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시(공개하는 중)').toEqual([]);
	world.attempt = { state: 'checking' };
	await expect(page.getByRole('status')).toContainText('공개 결과를 확인하는 중…', { timeout: 5000 });
	await expectNoAxeViolations(page, '공개 결과를 확인하는 중');
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시(확인 중)').toEqual([]);
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: FOLDER };
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 5000 });
	await expectNoAxeViolations(page, '공개했습니다');
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시(성공)').toEqual([]);
	expect(await smallTargets(prep), '높이 44px 미만(성공)').toEqual([]);
	await page.setViewportSize(PHONE);
	await expectNoHorizontalScroll(page, '공개했습니다 390px');
});

test('공개 실패와 다시 공개: axe, 아이콘과 글, 390px (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 실패 접근성 ${Date.now()}`);
	const sid = await endedSession(room, '3주차 1회차');
	const world = newWorld({ cards: { [sid]: 'published' } });
	const page = await login(browser);
	await fakeGitHub(page, world, [sid]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	await cardOf(page).getByRole('button', { name: /^다시 공개: / }).click();
	const prep = page.locator('section[aria-labelledby="prep-title"]');
	await expect(page.getByText('새 항목')).toBeVisible();
	await expectNoAxeViolations(page, '다시 공개 준비');
	expect(await smallTargets(prep), '높이 44px 미만').toEqual([]);
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시').toEqual([]);

	await page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }).check();
	world.attempt = { state: 'failed', error_code: 'unknown', message: FAILED };
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText(FAILED, { timeout: 5000 });
	await page.screenshot({ path: `${SHOTS}03-failed.png`, fullPage: true });
	await expectNoAxeViolations(page, '공개하지 못했습니다');
	expect(await missingIconOrText(prep), '아이콘이나 글이 없는 표시(실패)').toEqual([]);
	expect(await smallTargets(prep), '높이 44px 미만(실패)').toEqual([]);
	const issues: FocusIssue[] = [];
	await tabThrough(page, prep, issues);
	expect(unique(issues), '포커스 링과 높이(실패)').toEqual([]);
	await page.setViewportSize(PHONE);
	await expectNoHorizontalScroll(page, '공개하지 못했습니다 390px');
	expect(await smallTargets(prep), '높이 44px 미만(390px)').toEqual([]);
});

test('카드와 기록, 내리기 확인과 진행: 390px에서 가로로 넘치지 않고 크기 유지 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 390 ${Date.now()}`);
	const a = await endedSession(room, '3주차 1회차 아주 긴 이름의 회차 제목을 붙여 줄바꿈이 일어나게 합니다');
	const b = await endedSession(room, '4주차 1회차');
	const world = newWorld({ cards: { [a]: 'published', [b]: 'none' } });
	const page = await login(browser, PHONE);
	await fakeGitHub(page, world, [a, b]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	const card = cardOf(page);
	await expect(card.getByText(/공개됨 · \d{4}-\d{2}-\d{2}/)).toBeVisible();
	await expect(card.getByTestId('record-kind').first()).toBeVisible();
	await expectNoHorizontalScroll(page, '공개 카드 390px');
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}04-card-mobile.png`, fullPage: true });
	expect(await smallTargets(card), '높이 44px 미만').toEqual([]);

	await card.getByRole('button', { name: /^내리기: 3주차/ }).click();
	await expect(page.getByRole('alertdialog')).toBeVisible();
	await expectNoAxeViolations(page, '내리기 확인');
	await expectNoHorizontalScroll(page, '내리기 확인 390px');
	expect(await smallTargets(page.getByRole('alertdialog')), '확인 창 높이 44px 미만').toEqual([]);
	await page.getByRole('alertdialog').getByRole('button', { name: '내리기' }).click();
	await expect(card.getByRole('status').filter({ hasText: '내리는 중…' })).toBeVisible();
	await expectNoAxeViolations(page, '내리는 중');
	await expectNoHorizontalScroll(page, '내리는 중 390px');
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: null };
	world.cards[a] = 'none';
	await expect(card.getByRole('status').filter({ hasText: '내렸습니다.' })).toBeVisible({ timeout: 5000 });
	expect(await missingIconOrText(card), '아이콘이나 글이 없는 표시').toEqual([]);
	await expectNoAxeViolations(page, '내렸습니다');
});

test('공개 중·공개했습니다·공개하지 못했습니다를 낭독 영역 한 곳이 한 번씩 알린다 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `공개 낭독 ${Date.now()}`);
	const sid = await endedSession(room, '3주차 1회차');
	const world = newWorld();
	const page = await login(browser);
	await fakeGitHub(page, world, [sid]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);

	// 실패 → 다시 눌러 성공. 각 문구가 한 번씩만 낭독 영역에 나타난다
	await page.getByRole('button', { name: /^공개: / }).click();
	await page.getByRole('checkbox', { name: ACK }).check();
	await recordLive(page);
	world.attempt = { state: 'failed', error_code: 'unknown', message: FAILED };
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText(FAILED, { timeout: 5000 });
	await page.waitForTimeout(2500); // 더 물어도 같은 글을 다시 알리지 않는다
	expect(await announced(page, '공개하는 중…'), '공개하는 중…').toBeLessThanOrEqual(1);
	expect(await announced(page, '공개하지 못했습니다.'), '공개하지 못했습니다.').toBe(1);
	expect(await liveCopies(page, '공개하지 못했습니다.'), '같은 문구가 낭독 영역 두 곳에 있음').toBe(1);
	await expect(page.getByRole('alert').filter({ hasText: '공개하지 못했습니다.' })).toHaveCount(0);

	world.attempt = { state: 'running' };
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText('공개하는 중…');
	await page.waitForTimeout(2200);
	world.attempt = { state: 'checking' };
	await expect(page.getByRole('status')).toContainText('공개 결과를 확인하는 중…', { timeout: 5000 });
	await page.waitForTimeout(2200);
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: FOLDER };
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 5000 });
	await page.waitForTimeout(2500);
	expect(await announced(page, '공개하는 중…'), '공개하는 중… (실패 뒤 다시 눌러 한 번)').toBeGreaterThanOrEqual(1);
	expect(await announced(page, '공개 결과를 확인하는 중…'), '공개 결과를 확인하는 중…').toBe(1);
	expect(await announced(page, '공개했습니다.'), '공개했습니다.').toBe(1);
	expect(await liveCopies(page, '공개했습니다.'), '같은 문구가 낭독 영역 두 곳에 있음').toBe(1);
	await expect(page.getByRole('alert').filter({ hasText: '공개했습니다.' })).toHaveCount(0);
});

test('내리는 중·내렸습니다와 확인 중 행도 한 번만 알린다 (006 AC26, T026)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `내리기 낭독 ${Date.now()}`);
	const a = await endedSession(room, '3주차 1회차');
	const b = await endedSession(room, '4주차 1회차');
	const world = newWorld({ cards: { [a]: 'published', [b]: 'checking' } });
	const page = await login(browser);
	await fakeGitHub(page, world, [a, b]);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);
	const card = cardOf(page);
	// 확인 중인 회차 행: 낭독 영역 한 곳
	await expect(card.getByText('공개 결과를 확인하는 중…')).toBeVisible();
	expect(await liveCopies(page, '공개 결과를 확인하는 중…'), '확인 중 문구').toBe(1);

	await card.getByRole('button', { name: /^내리기: 3주차/ }).click();
	await recordLive(page);
	await page.getByRole('alertdialog').getByRole('button', { name: '내리기' }).click();
	await expect(card.getByRole('status').filter({ hasText: '내리는 중…' })).toBeVisible();
	await page.waitForTimeout(2200);
	world.attempt = { state: 'succeeded', commit_url: COMMIT, folder_url: null };
	world.cards[a] = 'none';
	await expect(card.getByRole('status').filter({ hasText: '내렸습니다.' })).toBeVisible({ timeout: 5000 });
	await page.waitForTimeout(2500);
	expect(await announced(page, '내리는 중…'), '내리는 중…').toBe(1);
	expect(await announced(page, '내렸습니다.'), '내렸습니다.').toBe(1);
	expect(await liveCopies(page, '내렸습니다.'), '같은 문구가 낭독 영역 두 곳에 있음').toBe(1);
});
