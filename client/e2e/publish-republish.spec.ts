import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique } from './a11y-helpers';
import { classroomWith } from './helpers';

// 006 T025: 다시 공개, 내리기, 공개 기록. 회차·강좌는 실제 서버이고, GitHub에 닿는 카드·미리보기·내리기·기록은 page.route 가짜다.
const SHOTS = fileURLToPath(new URL('../../docs/specs/006-publish/notes/T025/', import.meta.url));
const FOLDER = 'https://github.com/kim/web-notes/tree/' + 'a'.repeat(40) + '/published/c1/s3-week3';
const SPEC_CONFIRM = '저장소에서 이 회차 폴더를 지우는 새 기록을 남깁니다. 이전에 올린 내용은 저장소 기록에 계속 남아 있습니다.';
const ACK_AGAIN =
	'공개하면 저장소 기록에 남아 지우거나 되돌리기 어렵습니다. 이전 내용은 저장소 기록에 남습니다. 학생이 만든 채팅과 응답은 포함되지 않습니다.';
const RATE = 'GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요.';
const PUBLISHED_AT = '2026-12-03T07:42:00+00:00';

const preview = (sessionId: number) => ({
	session: { id: sessionId, title: '3주차 1회차', status: 'ended', version: 1, started_at: null },
	state: 'published',
	republish: true,
	last_published_at: PUBLISHED_AT,
	blocked: null,
	repo: { name: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
	repo_url: 'https://github.com/kim/web-notes',
	pages: { state: 'on' },
	limits: { max_files: 300, max_bytes: 60 * 1024 * 1024 },
	document: { file_count: 1, bytes: 4096 },
	items: {
		empty_message: null,
		candidates: [
			{ id: 1, checked: true, is_new: false, warning: null, blocked: null, file_count: 0, bytes: 1024, preview: { text: '실습 프롬프트', url: null } },
			{ id: 2, checked: false, is_new: true, warning: null, blocked: null, file_count: 0, bytes: 512, preview: { text: '새로 보낸 링크 안내', url: null } }
		]
	},
	pdf: { empty_message: '이 회차에는 슬라이드 PDF가 없습니다.', candidates: [] },
	deck: { empty_message: '이 회차에는 슬라이드 묶음이 없습니다.', message: null, candidates: [] },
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
	commit_url: 'https://github.com/kim/web-notes/commit/' + 'a'.repeat(40),
	result: { state: 'succeeded', error_code: null, message: null },
	...over
});
const RECORDS = [
	record({ kind: 'republish', at: '2026-12-03T07:42:00+00:00' }),
	record({ kind: 'publish', at: '2026-12-03T07:30:00+00:00', commit_url: null, result: { state: 'failed', error_code: 'rate_limit', message: RATE } }),
	record({ kind: 'publish', at: '2026-11-26T08:05:00+00:00' }),
	record({ kind: 'connect', at: '2026-11-26T00:10:00+00:00', session_id: null, session_title: null, file_count: null, selection: null, commit_url: null })
];

/** published: 카드가 돌려주는 회차 상태. 내리기가 끝나면 'none'으로 바뀐다. */
async function fake(page: Page, sessionId: number) {
	const world = { published: true };
	await page.route(/\/api\/classrooms\/\d+\/publish$/, (route) =>
		route.fulfill({
			json: {
				configured: true,
				message: null,
				connection: { repo: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
				settings_url: null,
				sessions: [
					world.published
						? { session_id: sessionId, state: 'published', last_published_at: PUBLISHED_AT, commit_url: null, folder_url: FOLDER }
						: { session_id: sessionId, state: 'none', last_published_at: null, commit_url: null, folder_url: null }
				]
			}
		})
	);
	await page.route(/\/publish\/records$/, (route) => route.fulfill({ json: { records: RECORDS } }));
	await page.route(/\/publish\/preview$/, (route) => route.fulfill({ json: preview(sessionId) }));
	await page.route(/\/sessions\/\d+\/unpublish$/, (route) => {
		if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: { attempt_id: 41 } });
		return route.fulfill({
			json: { repo: 'kim/web-notes', repo_url: 'https://github.com/kim/web-notes', folder: 'published/c1/s3-week3', folder_url: FOLDER, file_count: 4, last_published_at: PUBLISHED_AT, blocked: null }
		});
	});
	return world;
}

async function endedRoom(name: string, live = false) {
	const room = await classroomWith([], `${name} ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차 1회차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/start`)).status()).toBe(200);
	if (!live) expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/end`)).status()).toBe(200);
	return { room, sessionId: s.id as number };
}

async function login(browser: import('@playwright/test').Browser) {
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

test('공개됨 회차: 날짜·링크·다시 공개·내리기, 다시 공개는 같은 준비 화면에 새 항목과 확인 문구 (006 AC20, AC21)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('다시 공개');
	const page = await login(browser);
	await fake(page, sessionId);
	await page.goto(`/courses/${room.id}/admin`);
	await noTransitions(page);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await expect(card.getByText('공개됨 · 2026-12-03')).toBeVisible();
	await expect(card.getByRole('link', { name: /저장소에서 보기/ }).first()).toHaveAttribute('href', FOLDER);
	await expect(card.getByRole('button', { name: /^내리기: / })).toBeVisible();
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}01-published-row.png`, fullPage: true });

	await card.getByRole('button', { name: /^다시 공개: / }).click();
	await expect(page.getByRole('heading', { name: '다시 공개 · 3주차 1회차' })).toBeVisible();
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expect(page.getByRole('checkbox', { name: /새로 보낸 링크 안내/ })).not.toBeChecked();
	await expect(page.getByText('새 항목')).toBeVisible();
	await expect(page.getByRole('checkbox', { name: ACK_AGAIN })).toBeVisible();
	await expectNoAxeViolations(page, '다시 공개 준비');
	await page.screenshot({ path: `${SHOTS}02-republish-prepare.png`, fullPage: true });
	await page.setViewportSize({ width: 390, height: 844 });
	await expectNoHorizontalScroll(page, '다시 공개 준비 390px');
	await page.screenshot({ path: `${SHOTS}03-republish-mobile.png`, fullPage: true });
});

test('내리기: 확인 문구와 서버 값 → 내리는 중 → 내렸습니다. 회차는 공개 안 함 (006 AC22)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('내리기');
	const page = await login(browser);
	const world = await fake(page, sessionId);
	let attempts = 0;
	let state: object = { state: 'running' };
	await page.route(/\/publish\/attempts\/41$/, (route) => {
		attempts += 1;
		return route.fulfill({ json: state });
	});
	await page.goto(`/courses/${room.id}/admin`);
	await noTransitions(page);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await card.getByRole('button', { name: /^내리기: / }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByText(SPEC_CONFIRM)).toBeVisible();
	await expect(dialog).toContainText('kim/web-notes');
	await expect(dialog).toContainText('published/c1/s3-week3');
	await expect(dialog).toContainText('최대 4개');
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await expectNoAxeViolations(page, '내리기 확인');
	await page.screenshot({ path: `${SHOTS}04-unpublish-confirm.png`, fullPage: true });

	await dialog.getByRole('button', { name: '내리기' }).click();
	await expect(page.getByRole('status').filter({ hasText: '내리는 중…' })).toBeVisible();
	await expect(card.getByRole('button', { name: /^내리기: / })).toBeDisabled();
	await page.screenshot({ path: `${SHOTS}05-unpublishing.png`, fullPage: true });

	world.published = false;
	state = { state: 'succeeded', commit_url: 'https://github.com/kim/web-notes/commit/' + 'b'.repeat(40), folder_url: null };
	await expect(page.getByRole('status').filter({ hasText: '내렸습니다.' })).toBeVisible({ timeout: 5000 });
	await expect(card.getByText('공개 안 함')).toBeVisible();
	await expect(card.getByRole('button', { name: /^공개: / })).toBeVisible();
	await expect(card.getByRole('button', { name: /^(다시 공개|내리기)/ })).toHaveCount(0);
	const stopped = attempts;
	await page.waitForTimeout(2200);
	expect(attempts, '끝난 뒤에는 더 묻지 않는다').toBe(stopped);
	await page.screenshot({ path: `${SHOTS}06-unpublished.png`, fullPage: true });
});

test('내리기를 취소하면 아무것도 보내지 않는다 (006 AC22)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('내리기 취소');
	const page = await login(browser);
	await fake(page, sessionId);
	let posted = 0;
	await page.route(/\/sessions\/\d+\/unpublish$/, (route) => {
		if (route.request().method() === 'POST') posted += 1;
		return route.fallback();
	});
	await page.goto(`/courses/${room.id}/admin`);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await card.getByRole('button', { name: /^내리기: / }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	expect(posted).toBe(0);
	await expect(card.getByText('공개됨 · 2026-12-03')).toBeVisible();
});

test('이어서 수업 중인 공개됨 회차: 다시 공개 대신 안내, 내리기는 쓸 수 있고 공개됨은 그대로 (006 AC23)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('진행 중으로 되돌림', true);
	const page = await login(browser);
	await fake(page, sessionId);
	await page.goto(`/courses/${room.id}/admin`);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await expect(card.getByText('공개됨 · 2026-12-03')).toBeVisible();
	await expect(card.getByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeVisible();
	await expect(card.getByRole('button', { name: /^다시 공개/ })).toHaveCount(0);
	await expect(card.getByRole('button', { name: /^내리기: / })).toBeEnabled();
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}07-live-published.png`, fullPage: true });
});

test('공개 기록: 최신이 위, 실패 항목, 링크, 고치는 버튼 없음. 접근성 (006 AC24, AC25)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('공개 기록');
	const page = await login(browser);
	await fake(page, sessionId);
	await page.goto(`/courses/${room.id}/admin`);
	await noTransitions(page);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	const rows = card.getByTestId('record-kind');
	await expect(rows).toHaveText(['다시 공개', '공개', '공개', '연결']);
	const firstRecord = rows.first().locator('xpath=ancestor::li');
	const failed = card.getByRole('listitem').filter({ hasText: '실패 · ' }).filter({ has: page.getByTestId('record-kind') });
	await expect(failed).toContainText(RATE);
	await expect(failed.getByRole('link')).toHaveCount(0);
	await expect(firstRecord.getByRole('link', { name: /저장소에서 보기/ })).toHaveAttribute('href', /\/commit\/a{40}$/);
	await card.locator('h3', { hasText: '공개 기록' }).scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}08-records.png`, fullPage: true });

	await expectNoAxeViolations(page, '공개 기록');
	const issues: Parameters<typeof unique>[0] = [];
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: /^다시 공개: / }), issues);
	await tabTo(page, card.getByRole('button', { name: /^내리기: / }), issues);
	await tabTo(page, firstRecord.getByRole('link', { name: /저장소에서 보기/ }), issues);
	expect(unique(issues), '키보드 초점 링과 크기').toEqual([]);
	const small = await card.locator('button, a.btn').evaluateAll((els) =>
		els.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || '').trim(), h: el.getBoundingClientRect().height })).filter((e) => e.h > 0 && e.h < 44)
	);
	expect(small, '높이 44px 미만').toEqual([]);
	await page.setViewportSize({ width: 390, height: 844 });
	await expectNoHorizontalScroll(page, '공개 기록 390px');
	await card.locator('h3', { hasText: '공개 기록' }).scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}09-records-mobile.png`, fullPage: true });
});

test('보관된 강좌: 공개 기록만 보이고 동작 버튼이 없다 (006 AC5, AC25)', async ({ browser }) => {
	const { room, sessionId } = await endedRoom('보관된 공개 기록');
	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBeLessThan(300);
	const page = await login(browser);
	await fake(page, sessionId);
	await page.goto(`/courses/${room.id}/admin`);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await expect(card.getByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeVisible();
	await expect(card.getByTestId('record-kind')).toHaveCount(4);
	await expect(card.getByRole('button', { name: /^(공개|다시 공개|내리기)/ })).toHaveCount(0);
	await expect(card.getByRole('link', { name: '저장소 연결' })).toHaveCount(0);
	await expectNoAxeViolations(page, '보관된 강좌 공개 기록');
	await card.scrollIntoViewIfNeeded();
	await page.screenshot({ path: `${SHOTS}10-archived.png`, fullPage: true });
});
