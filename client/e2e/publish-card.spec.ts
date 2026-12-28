import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique } from './a11y-helpers';
import { classroomWith, openCourse } from './helpers';

// 006 T021·T022 + 011 T013·T014: 실제 서버로 관리 페이지의 수업 후 공개 카드와 강좌 PDF·회차 연결 흐름.
// GitHub에 닿는 연결 API(카드, 저장소 목록, 연결, 끊기)는 서버에 GitHub 앱 설정이 없는 E2E 서버라서 page.route로 가짜를 쓴다.
const SHOTS = fileURLToPath(new URL('../../docs/specs/006-publish/notes/T021/', import.meta.url));
const LAPTOP = { width: 1280, height: 900 };
const MIN_PDF =
	'%PDF-1.3\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<\n/Producer (pypdf)\n>>\nendobj\n2 0 obj\n<<\n/Type /Pages\n/Count 1\n/Kids [ 4 0 R ]\n>>\nendobj\n3 0 obj\n<<\n/Type /Catalog\n/Pages 2 0 R\n>>\nendobj\n4 0 obj\n<<\n/Type /Page\n/Resources <<\n>>\n/MediaBox [ 0.0 0.0 612 792 ]\n/Parent 2 0 R\n>>\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000015 00000 n \n0000000054 00000 n \n0000000113 00000 n \n0000000162 00000 n \ntrailer\n<<\n/Size 5\n/Root 3 0 R\n/Info 1 0 R\n>>\nstartxref\n256\n%%EOF\n';
const pdf = (name: string) => ({
	name,
	mimeType: 'application/pdf',
	buffer: Buffer.from(MIN_PDF, 'latin1')
});

async function adminPage(browser: Browser, id: number, viewport: { width: number; height: number } = LAPTOP) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await openCourse(page, id, 'publish');
	await noTransitions(page);
	return page;
}

type Fake = { connection: null | { repo: string; status: string; visibility: string; message: string | null }; sessionIds: number[] };
/** 서버의 GitHub 연결 API 흉내. 상태는 테스트가 들고 있다. */
async function fakeGitHub(page: Page, fake: Fake, repos: { id: number; name: string; visibility: string }[]) {
	const base = /\/api\/classrooms\/\d+\/publish/;
	await page.route(base, async (route) => {
		if (route.request().method() !== 'GET') return route.fallback();
		await route.fulfill({
			json: {
				configured: true,
				message: null,
				connection: fake.connection,
				settings_url: 'https://github.com/settings/installations/1',
				sessions: fake.sessionIds.map((id) => ({ session_id: id, state: 'none', last_published_at: null, commit_url: null, folder_url: null }))
			}
		});
	});
	await page.route(/\/publish\/records$/, (route) => route.fulfill({ json: { records: [] } }));
	await page.route(/\/publish\/repos$/, (route) => route.fulfill({ json: { repos, settings_url: 'https://github.com/settings/installations/1' } }));
	await page.route(/\/publish\/link$/, async (route) => {
		const method = route.request().method();
		if (method === 'POST') {
			const { repo_id } = route.request().postDataJSON() as { repo_id: number };
			const repo = repos.find((r) => r.id === repo_id)!;
			fake.connection = { repo: repo.name, status: 'connected', visibility: repo.visibility, message: null };
			await route.fulfill({ json: { repo: repo.name, visibility: repo.visibility, readme_created: true, message: '빈 저장소라 published/README.md를 만들었습니다.' } });
		} else {
			fake.connection = null;
			await route.fulfill({ status: 204, body: '' });
		}
	});
}

test('저장소 연결부터 끊기까지, 회차 행의 PDF 올리기·바꾸기·지우기 (006 AC1~AC8, T021·T022)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `공개 카드 ${Date.now()}`);
	const ended = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '3주차 1회차' } })).json();
	const planned = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '4주차 1회차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${ended.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${ended.id}/end`)).status()).toBe(200);

	const fake: Fake = { connection: null, sessionIds: [ended.id, planned.id] };
	const page = await adminPage(browser, room.id);
	await fakeGitHub(page, fake, [{ id: 5, name: 'kim/web-notes', visibility: 'public' }]);
	await openCourse(page, room.id, 'publish'); // 가짜 응답을 건 뒤 다시 연다
	const card = page.getByRole('region', { name: '수업 후 공개' });

	// 연결 전(AC1)과 회차 행(AC8)
	await expect(card.getByText('공개할 GitHub 저장소를 연결하세요. 연결하면 저장소의 published 폴더에만 올라갑니다.')).toBeVisible();
	const row3 = card.getByRole('listitem').filter({ hasText: '3주차 1회차' });
	const row4 = card.getByRole('listitem').filter({ hasText: '4주차 1회차' });
	await expect(row3.getByText('공개 안 함')).toBeVisible();
	await expect(row4.getByText('수업이 끝난 뒤 공개할 수 있습니다.')).toBeVisible();
	await row3.getByRole('button', { name: /^공개: / }).click();
	await expect(card.getByText('공개하려면 먼저 저장소를 연결하세요.')).toBeVisible();
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS}01-not-connected.png` });

	// 강좌 PDF(011 T013): sessions 탭에서 형식 오류·올리기·교체 확인
	await openCourse(page, room.id, 'sessions');
	const pdfsSection = page.getByRole('region', { name: '강좌 PDF 자료' });
	const uploadInput = pdfsSection.locator('input[type="file"]').first();
	await uploadInput.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
	await expect(pdfsSection.getByRole('alert')).toContainText('PDF 파일만 올릴 수 있습니다');
	await uploadInput.setInputFiles(pdf('3주차 슬라이드.pdf'));
	await expect(pdfsSection.getByText('3주차 슬라이드.pdf')).toBeVisible();

	// publish 탭으로 돌아와 회차 행에서 강좌 PDF 연결·새로 고쳐도 남음·해제 (011 T014)
	await openCourse(page, room.id, 'publish');
	await expect(row3.getByText('연결된 PDF 없음')).toBeVisible();
	await row3.getByLabel('강좌 PDF').selectOption({ label: '3주차 슬라이드.pdf (1쪽)' });
	await row3.getByRole('button', { name: 'PDF 연결' }).click();
	await expect(row3.getByText(/3주차 슬라이드\.pdf · 1~1쪽/)).toBeVisible();
	await page.reload();
	await expect(row3.getByText(/3주차 슬라이드\.pdf · 1~1쪽/)).toBeVisible(); // 서버가 기억한다
	await expect(row4.getByText('연결된 PDF 없음')).toBeVisible();
	await card.screenshot({ path: `${SHOTS}02-pdf.png` });

	// 연결: GitHub에서 돌아온 모양(?publish=choose). 저장소 하나라 바로 연결된다(AC2)
	await openCourse(page, room.id, 'publish', '?publish=choose');
	await expect(card.getByText('연결됨')).toBeVisible();
	await expect(card.getByText('kim/web-notes')).toBeVisible();
	await expect(card.getByText('누구나 볼 수 있는 저장소입니다.')).toBeVisible();
	await expect(card.getByText('빈 저장소라 published/README.md를 만들었습니다.')).toBeVisible();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/publish$`)); // 새로 고쳐도 같은 흐름이 돌지 않는다
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS}03-connected.png` });

	// 접근성: axe, 키보드, 눌리는 크기, 390px
	await expectNoAxeViolations(page, '관리 페이지(연결됨)');
	await noTransitions(page); // 이동 뒤에는 전환 끄기가 사라져 있다
	const issues: Parameters<typeof unique>[0] = [];
	await page.mouse.click(1, 1);
	await tabTo(page, card.getByRole('button', { name: '저장소 바꾸기' }), issues);
	await tabTo(page, card.getByRole('button', { name: '연결 끊기' }), issues);
	await tabTo(page, row3.getByRole('button', { name: /^공개: / }), issues);
	await tabTo(page, row3.getByRole('button', { name: 'PDF 범위 저장' }), issues);
	await tabTo(page, row3.getByRole('button', { name: /^미리 보기: 3주차/ }), issues);
	await tabTo(page, row3.getByRole('button', { name: /^PDF 연결 해제: 3주차/ }), issues);
	expect(unique(issues), '키보드 초점 링과 크기').toEqual([]);
	const small = await card.locator('button, a.btn').evaluateAll((els) =>
		els.map((el) => ({ name: (el.getAttribute('aria-label') || el.textContent || '').trim(), h: el.getBoundingClientRect().height })).filter((e) => e.h > 0 && e.h < 44)
	);
	expect(small, '높이 44px 미만').toEqual([]);

	// PDF 연결 해제
	await row3.getByRole('button', { name: /^PDF 연결 해제: 3주차/ }).click();
	await expect(row3.getByText('연결된 PDF 없음')).toBeVisible();

	// 저장소 바꾸기 확인(AC3)은 취소, 연결 끊기는 확인 뒤 연결 전으로
	await card.getByRole('button', { name: '저장소 바꾸기' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByText("연결을 끊거나 바꾸면 이 강좌의 모든 회차가 '공개 안 함'으로 표시됩니다. 이전 저장소에 올린 자료는 지워지지 않습니다.")).toBeVisible();
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await page.screenshot({ path: `${SHOTS}04-confirm.png` });
	await dialog.getByRole('button', { name: '취소' }).click();
	await card.getByRole('button', { name: '연결 끊기' }).click();
	await dialog.getByRole('button', { name: '연결 끊기' }).click();
	await expect(card.getByText('공개할 GitHub 저장소를 연결하세요. 연결하면 저장소의 published 폴더에만 올라갑니다.')).toBeVisible();
	await expect(card.getByRole('link', { name: '저장소 연결' })).toHaveAttribute('href', `/api/publish/github/install?classroom_id=${room.id}`);

	// 390px: 가로로 넘치지 않는다
	await page.setViewportSize({ width: 390, height: 844 });
	await expectNoHorizontalScroll(page, '관리 페이지 390px');
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS}05-mobile.png` });
});

test('연결 상태: 접근 불가, 보관된 강좌 (006 AC4, AC5)', async ({ browser }) => {
	const room = await classroomWith([], `공개 카드 상태 ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1회차' } })).json();
	const fake: Fake = {
		sessionIds: [s.id],
		connection: { repo: 'kim/web-notes', status: 'unreachable', visibility: 'unknown', message: '저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요.' }
	};
	const page = await adminPage(browser, room.id);
	await fakeGitHub(page, fake, []);
	await page.reload();
	const card = page.getByRole('region', { name: '수업 후 공개' });
	await expect(card.getByText('접근 불가')).toBeVisible();
	await expect(card.getByRole('alert')).toContainText('저장소에 접근할 수 없습니다.');
	await card.scrollIntoViewIfNeeded();
	await card.screenshot({ path: `${SHOTS}06-unreachable.png` });
	await expectNoAxeViolations(page, '관리 페이지(접근 불가)');

	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBe(200);
	fake.connection = { repo: 'kim/web-notes', status: 'connected', visibility: 'private', message: null };
	await page.reload();
	await expect(card.getByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeVisible();
	await expect(card.getByRole('button', { name: /저장소 바꾸기|연결 끊기|^공개|PDF 올리기/ })).toHaveCount(0);
	await card.screenshot({ path: `${SHOTS}07-archived.png` });
});
