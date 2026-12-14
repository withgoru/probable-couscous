import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions } from './a11y-helpers';
import { classroomWith, openCourse } from './helpers';

// 006 T024: 공개 진행·결과·실패. 회차·강좌는 실제 서버이고, GitHub에 닿는 카드·미리보기·공개하기·시도 조회는 page.route 가짜다.
const SHOTS = fileURLToPath(new URL('../../docs/specs/006-publish/notes/T024/', import.meta.url));
const OK_URL = 'https://github.com/kim/web-notes/tree/abc123/published/week3';
const FAILED = '공개하지 못했습니다. 저장소에는 아무것도 올라가지 않았습니다. 잠시 뒤 다시 눌러 주세요.';

const preview = (sessionId: number) => ({
	session: { id: sessionId, title: '3주차 1회차', status: 'ended', version: 1, started_at: null },
	state: 'none',
	republish: false,
	last_published_at: null,
	blocked: null,
	repo: { name: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
	repo_url: 'https://github.com/kim/web-notes',
	pages: { state: 'on' },
	limits: { max_files: 300, max_bytes: 60 * 1024 * 1024 },
	document: { file_count: 1, bytes: 4096 },
	items: {
		empty_message: null,
		candidates: [{ id: 1, checked: true, is_new: false, warning: null, blocked: null, file_count: 0, bytes: 1024, preview: { text: '실습 프롬프트', url: null } }]
	},
	pdf: { empty_message: '이 회차에는 슬라이드 PDF가 없습니다.', candidates: [] },
	deck: { empty_message: '이 회차에는 슬라이드 묶음이 없습니다.', message: null, candidates: [] },
	quizzes: { empty_message: '이 회차에는 퀴즈 결과가 없습니다.', candidates: [] },
	snapshot: 'snap-1'
});

async function setup(page: Page, sessionId: number) {
	// 카드는 시도가 끝나면 "공개됨 · 날짜"로 바뀐다
	let published = false;
	await page.route(/\/api\/classrooms\/\d+\/publish$/, (route) =>
		route.fulfill({
			json: {
				configured: true,
				message: null,
				connection: { repo: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
				settings_url: null,
				sessions: [
					published
						? { session_id: sessionId, state: 'published', last_published_at: '2026-12-12T03:00:00+00:00', commit_url: null, folder_url: OK_URL }
						: { session_id: sessionId, state: 'none', last_published_at: null, commit_url: null, folder_url: null }
				]
			}
		})
	);
	await page.route(/\/publish\/preview$/, (route) => route.fulfill({ json: preview(sessionId) }));
	return { markPublished: () => (published = true) };
}

async function ended(name: string) {
	const room = await classroomWith([], `${name} ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차 1회차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/end`)).status()).toBe(200);
	return { room, sessionId: s.id as number };
}

async function login(browser: import('@playwright/test').Browser) {
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

async function open(page: Page, roomId: number) {
	await openCourse(page, roomId, 'publish');
	await noTransitions(page);
	await page.getByRole('button', { name: /^공개: / }).click();
	await page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }).check();
}

test('공개하는 중 → 확인하는 중 → 공개했습니다. 두 번 눌러도 한 번, 회차는 공개됨 (006 AC16, AC17, T024)', async ({ browser }) => {
	test.setTimeout(90_000);
	const { room, sessionId } = await ended('공개 진행');
	const page = await login(browser);
	const fake = await setup(page, sessionId);
	let posts = 0;
	let state: object = { state: 'running' };
	await page.route(/\/sessions\/\d+\/publish$/, async (route) => {
		posts += 1;
		await route.fulfill({ status: 202, json: { attempt_id: 11 } });
	});
	await page.route(/\/publish\/attempts\/11$/, (route) => route.fulfill({ json: state }));
	await open(page, room.id);
	await page.getByRole('button', { name: '공개하기' }).dblclick();
	const status = page.getByRole('status');
	await expect(status).toContainText('공개하는 중…');
	await expect(page.getByRole('status')).toHaveCount(1);
	await page.screenshot({ path: `${SHOTS}01-running.png`, fullPage: true });

	state = { state: 'checking' };
	await expect(status).toContainText('공개 결과를 확인하는 중…', { timeout: 5000 });
	await expect(page.getByRole('button', { name: '공개하기' })).toBeDisabled();
	await page.screenshot({ path: `${SHOTS}02-checking.png`, fullPage: true });

	state = { state: 'succeeded', commit_url: 'https://github.com/kim/web-notes/commit/abc123', folder_url: OK_URL };
	await expect(status).toContainText('공개했습니다.', { timeout: 5000 });
	const link = status.getByRole('link', { name: /저장소에서 보기/ });
	await expect(link).toHaveAttribute('href', OK_URL);
	expect(posts).toBe(1);
	await expectNoAxeViolations(page, '공개 성공');
	await page.screenshot({ path: `${SHOTS}03-done.png`, fullPage: true });

	// 링크 높이와 초점 링
	const box = await link.boundingBox();
	expect(box!.height, '링크 높이').toBeGreaterThanOrEqual(44);
	await page.setViewportSize({ width: 390, height: 844 });
	await expectNoHorizontalScroll(page, '공개 성공 390px');
	await page.screenshot({ path: `${SHOTS}04-mobile.png`, fullPage: true });

	// 돌아가면 회차는 "공개됨 · 날짜"
	fake.markPublished();
	await page.getByRole('button', { name: '수업 후 공개로' }).first().click();
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await expect(card.getByText(/공개됨 · \d{4}-\d{2}-\d{2}/)).toBeVisible();
});

test('실패하면 스펙 문구를 보이고 고른 항목과 확인 상자가 남는다 (006 AC16, T024)', async ({ browser }) => {
	const { room, sessionId } = await ended('공개 실패');
	const page = await login(browser);
	await setup(page, sessionId);
	await page.route(/\/sessions\/\d+\/publish$/, (route) => route.fulfill({ status: 202, json: { attempt_id: 12 } }));
	await page.route(/\/publish\/attempts\/12$/, (route) => route.fulfill({ json: { state: 'failed', error_code: 'unknown', message: FAILED } }));
	await open(page, room.id);
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText(FAILED, { timeout: 5000 });
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expect(page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ })).toBeChecked();
	await expect(page.getByRole('button', { name: '공개하기' })).toBeEnabled();
	await expectNoAxeViolations(page, '공개 실패');
	await page.screenshot({ path: `${SHOTS}05-failed.png`, fullPage: true });
});

test('다른 화면에서 공개 중이면 경고를 보인다 (006 AC17, T024)', async ({ browser }) => {
	const { room, sessionId } = await ended('공개 중복');
	const page = await login(browser);
	await setup(page, sessionId);
	await page.route(/\/sessions\/\d+\/publish$/, (route) =>
		route.fulfill({ status: 409, json: { detail: { code: 'publishing', message: '다른 화면에서 공개하는 중입니다.' } } })
	);
	await open(page, room.id);
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('alert')).toContainText('다른 화면에서 공개하는 중입니다.');
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expectNoAxeViolations(page, '다른 화면에서 공개 중');
	await page.screenshot({ path: `${SHOTS}06-other-screen.png`, fullPage: true });
});

test('새로고침해도 진행 중인 시도를 이어서 보인다 (006 T024)', async ({ browser }) => {
	const { room, sessionId } = await ended('공개 이어보기');
	const page = await login(browser);
	await setup(page, sessionId);
	let state: object = { state: 'running' };
	await page.route(/\/sessions\/\d+\/publish$/, (route) => route.fulfill({ status: 202, json: { attempt_id: 13 } }));
	await page.route(/\/publish\/attempts\/13$/, (route) => route.fulfill({ json: state }));
	await open(page, room.id);
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText('공개하는 중…');
	// 시도 번호가 적힌 뒤에(202를 받은 뒤) 새로고침한다
	await page.waitForFunction(() => Object.keys(sessionStorage).some((k) => k.startsWith('publish-attempt:')));
	await page.reload();
	await expect(page.getByRole('heading', { name: '공개 준비 · 3주차 1회차' })).toBeVisible();
	await expect(page.getByRole('status')).toContainText('공개하는 중…');
	await page.screenshot({ path: `${SHOTS}07-resumed.png`, fullPage: true });
	state = { state: 'succeeded', commit_url: null, folder_url: OK_URL };
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 5000 });
	await expect(page.getByRole('link', { name: /저장소에서 보기/ })).toHaveAttribute('href', OK_URL);
});
