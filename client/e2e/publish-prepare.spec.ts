import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique } from './a11y-helpers';
import { classroomWith, openCourse } from './helpers';

// 006 T023: 공개 준비 화면. 회차·강좌는 실제 서버이고, GitHub에 닿는 카드·미리보기·공개하기는
// 서버에 GitHub 앱 설정이 없는 E2E 서버라서 page.route 가짜다. 실제 GitHub 확인은 T027이다.
const SHOTS = fileURLToPath(new URL('../../docs/specs/006-publish/notes/T023/', import.meta.url));
const MB = 1024 * 1024;
const cand = (id: number, preview: object, over: object = {}) => ({
	id,
	checked: false,
	is_new: false,
	warning: null,
	blocked: null,
	file_count: 0,
	bytes: 0,
	preview,
	...over
});
const preview = (sessionId: number) => ({
	session: { id: sessionId, title: '3주차 1회차', status: 'ended', version: 1, started_at: null },
	state: 'none',
	republish: false,
	last_published_at: null,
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
			cand(2, { text: 'MDN 문서', url: 'https://developer.mozilla.org/ko/docs/Web/HTTP' }, { checked: true, bytes: 150 }),
			cand(3, { text: '수강생 07님이 물어본 내용을 정리했습니다', url: null }, { warning: '학생 개인 정보로 보이는 내용이 있습니다.', bytes: 90 })
		]
	},
	pdf: { empty_message: null, candidates: [cand(9, { name: 'week03.pdf', size_bytes: 2.4 * MB }, { file_count: 1, bytes: 2.4 * MB, needs_notes_confirmation: true })] },
	deck: {
		empty_message: null,
		message: '저장소에서 GitHub Pages를 켜야 묶음이 열립니다.',
		candidates: [
			cand(5, { name: '3주차 슬라이드', slide_count: 30, file_count: 212, size_bytes: 18.6 * MB }, { file_count: 212, bytes: 18.6 * MB }),
			cand(6, { name: '3주차 슬라이드 (이전 빌드)', slide_count: 28, file_count: 0, size_bytes: 0 }, { blocked: '이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다.' })
		]
	},
	quizzes: {
		empty_message: null,
		candidates: [
			cand(
				21,
				{
					kind: 'choice',
					prompt: 'HTTP 상태 코드 404는?',
					choices: [
						{ text: '서버 오류', correct: false },
						{ text: '찾을 수 없음', correct: true }
					],
					distribution: null,
					other: null,
					correct_percent: null,
					correct_band: '60~80%'
				},
				{ bytes: 300 }
			),
			cand(22, { kind: 'short', prompt: '요청과 응답의 차이를 한 줄로', total: 31 }, { bytes: 120 })
		]
	},
	snapshot: 'snap-1'
});

async function setup(page: Page, sessionId: number) {
	await page.route(/\/api\/classrooms\/\d+\/publish$/, (route) =>
		route.fulfill({
			json: {
				configured: true,
				message: null,
				connection: { repo: 'kim/web-notes', status: 'connected', visibility: 'public', message: null },
				settings_url: null,
				sessions: [{ session_id: sessionId, state: 'none', last_published_at: null, commit_url: null, folder_url: null }]
			}
		})
	);
	await page.route(/\/publish\/preview$/, (route) => route.fulfill({ json: preview(sessionId) }));
}

test('공개 준비 화면: 고르기, 확인, 공개하기 (006 AC9~AC15, T023)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `공개 준비 ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차 1회차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/end`)).status()).toBe(200);

	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await setup(page, s.id);
	await openCourse(page, room.id, 'publish');
	await noTransitions(page);

	// 공개 → 준비 화면
	await page.getByRole('button', { name: /^공개: / }).click();
	const title = page.getByRole('heading', { name: '공개 준비 · 3주차 1회차' });
	await expect(title).toBeFocused();
	await expect(page.getByRole('heading', { level: 3, name: '올라갈 내용' })).toBeVisible();
	for (const name of ['보낸 항목', '슬라이드 PDF', '슬라이드 묶음', '퀴즈 결과']) await expect(page.getByRole('heading', { level: 3, name })).toBeVisible();
	await expect(page.getByRole('region', { name: '수업 후 공개' })).toHaveCount(0);

	// 기본 체크, 경고, 막힌 묶음, Pages 안내
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expect(page.getByRole('checkbox', { name: /수강생 07님/ })).not.toBeChecked();
	await expect(page.getByText('학생 개인 정보로 보이는 내용이 있습니다.')).toBeVisible();
	await expect(page.getByRole('checkbox', { name: /이전 빌드/ })).toBeDisabled();
	await expect(page.getByText('저장소에서 GitHub Pages를 켜야 묶음이 열립니다.')).toBeVisible();
	await expect(page.getByText('항목 2개 · 파일 1개 · 5KB')).toBeVisible();

	// 미리보기
	await page.getByRole('button', { name: /^미리보기: 객관식/ }).click();
	await expect(page.getByText('찾을 수 없음 (정답)')).toBeVisible();
	await page.screenshot({ path: `${SHOTS}01-prepare.png`, fullPage: true });

	// PDF 확인 상자와 막힘 문구
	await page.getByRole('checkbox', { name: /week03\.pdf/ }).check();
	await expect(page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' })).not.toBeChecked();
	await page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }).check();
	await expect(page.getByRole('button', { name: '공개하기' })).toBeDisabled();
	await expect(page.getByText('PDF에 발표자 노트가 없는지 확인해 주세요.')).toBeVisible();
	await page.screenshot({ path: `${SHOTS}02-pdf-confirm.png`, fullPage: true });

	// 접근성: axe(펼친 미리보기 포함), 키보드 초점 링, 눌리는 크기
	await expectNoAxeViolations(page, '공개 준비 화면');
	const issues: Parameters<typeof unique>[0] = [];
	await page.mouse.click(1, 1);
	await tabTo(page, page.getByRole('button', { name: '수업 후 공개로' }), issues);
	await tabTo(page, page.getByRole('checkbox', { name: /실습 프롬프트/ }), issues);
	await tabTo(page, page.getByRole('button', { name: /^미리보기: 실습 프롬프트/ }), issues);
	await tabTo(page, page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' }), issues);
	await tabTo(page, page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }), issues);
	await tabTo(page, page.getByRole('button', { name: '취소' }), issues);
	expect(unique(issues), '키보드 초점 링과 크기').toEqual([]);
	// 체크 상자는 칸 자체가 20px이라도 글자까지 감싼 줄(label)이 44px 이상이어야 누를 수 있다(AC26)
	const small = await page
		.locator('button, label:has(input[type="checkbox"])')
		.evaluateAll((els) =>
			els.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 30), h: el.getBoundingClientRect().height })).filter((e) => e.h > 0 && e.h < 44)
		);
	expect(small, '높이 44px 미만').toEqual([]);

	// 확인하고 공개: 서버에 가는 선택을 가짜가 받는다
	await page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' }).check();
	await page.getByRole('checkbox', { name: /수강생 07님/ }).check();
	await page.getByRole('checkbox', { name: /HTTP 상태 코드 404는/ }).check();
	let posted: unknown = null;
	await page.route(/\/publish\/attempts\/11$/, (route) => route.fulfill({ json: { state: 'running' } }));
	await page.route(/\/publish\/attempts\/11$/, (route) => route.fulfill({ json: { state: 'running' } }));
	await page.route(/\/sessions\/\d+\/publish$/, async (route) => {
		posted = route.request().postDataJSON();
		await route.fulfill({ status: 202, json: { attempt_id: 11 } });
	});
	await expect(page.getByRole('button', { name: '공개하기' })).toBeEnabled();
	await page.getByRole('button', { name: '공개하기' }).dblclick();
	await expect(page.getByText('공개하는 중…')).toBeVisible();
	expect(posted).toEqual({
		selection: { items: [1, 2, 3], pdf: 9, deck: null, quizzes: [21] },
		snapshot: 'snap-1',
		confirmed: true,
		pdf_notes_confirmed: true
	});
	await page.screenshot({ path: `${SHOTS}03-started.png`, fullPage: true });

	// 390px: 가로로 넘치지 않는다
	await page.setViewportSize({ width: 390, height: 844 });
	await expectNoHorizontalScroll(page, '공개 준비 화면 390px');
	await page.screenshot({ path: `${SHOTS}04-mobile.png`, fullPage: true });

	// 돌아가기: 수업 후 공개 탭과 카드가 다시 보인다
	await page.getByRole('button', { name: '수업 후 공개로' }).click();
	await expect(page.getByRole('region', { name: '수업 후 공개' })).toBeVisible();
});

test('목록이 바뀌었으면 서버 문구를 보이고 고른 것은 남는다 (006 오류 동작)', async ({ browser }) => {
	const room = await classroomWith([], `공개 준비 오류 ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차 1회차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${s.id}/end`)).status()).toBe(200);
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await setup(page, s.id);
	await page.route(/\/sessions\/\d+\/publish$/, (route) =>
		route.fulfill({ status: 409, json: { detail: { code: 'stale', message: '내용이 바뀌었습니다. 목록을 다시 확인해 주세요.' } } })
	);
	await openCourse(page, room.id, 'publish');
	await page.getByRole('button', { name: /^공개: / }).click();
	await page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }).check();
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('alert')).toContainText('내용이 바뀌었습니다. 목록을 다시 확인해 주세요.');
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expect(page.getByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ })).toBeChecked();
	await expect(page.getByRole('button', { name: '공개하기' })).toBeEnabled();
	await expectNoAxeViolations(page, '공개 준비 화면(오류)');
});
