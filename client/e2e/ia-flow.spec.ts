import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T023(AC5, AC21, AC22, AC24, AC29, AC30): 로그인부터 수업 후 공개 탭까지 한 흐름으로 따라간다.
// 조각별 시험(탭, 목록, 회차 화면, 수업 중 나가기)은 이미 각자 파일에 있다. 여기서는 그 조각을 이어 붙였을 때 길이 끊기지 않는지,
// 그리고 로그인 끊김·새로고침·뒤로 가기·옛 주소가 같은 자리로 돌아오는지만 본다.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 900 };

test.use({ viewport: LAPTOP });

async function login(page: Page) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
}

test('로그인 → 강좌 → 회차 → 자료·퀴즈 → 수업 → 나갔다 오기 → 종료 → 수업 후 공개 탭 (009 AC5, AC21, AC22, AC24, AC29, AC30)', async ({ page }) => {
	test.setTimeout(90_000);
	const courseName = `흐름 ${Date.now()}`;
	await login(page);

	// 마이페이지: 강좌를 만들고 열면 회차 탭이 열린다
	await page.goto('/mypage');
	await noTransitions(page);
	await page.getByRole('button', { name: '새 강좌 만들기' }).click();
	await page.getByRole('textbox', { name: /강좌 이름/ }).fill(courseName);
	await page.getByRole('button', { name: '만들기', exact: true }).click();
	await expect(page.getByText(`강좌를 만들었습니다: ${courseName}`)).toBeVisible();
	await page.getByRole('link', { name: new RegExp(`^열기: ${courseName}`) }).click();
	await expect(page).toHaveURL(/\/courses\/\d+\/sessions$/);
	const courseId = Number(page.url().match(/\/courses\/(\d+)\//)![1]);
	await expect(page.getByRole('tab', { name: '회차', selected: true })).toBeVisible();

	// 회차 만들기(AC22): 이동 없이 안내, 줄을 누르면 회차 화면(AC21). 줄에는 수업 시작이 없다
	await page.getByRole('button', { name: '첫 회차 만들기' }).click();
	await page.getByRole('textbox', { name: '회차 이름' }).fill('1주차');
	await page.getByRole('button', { name: '만들기', exact: true }).click();
	await expect(page.getByRole('status').filter({ hasText: '회차를 만들었습니다' })).toContainText('회차를 만들었습니다: 1주차');
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/sessions$`));
	const row = page.getByRole('list', { name: '회차 목록' }).getByRole('listitem').filter({ hasText: '1주차' });
	await expect(row.getByRole('button', { name: '수업 시작' })).toHaveCount(0);
	await row.getByRole('link', { name: '1주차' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/sessions/\\d+$`));
	const sessionUrl = page.url();
	await expect(page.getByRole('heading', { level: 1, name: '1주차' })).toBeVisible();
	await expect(page.getByText('수업 전', { exact: true })).toBeVisible();

	// 회차 화면에서 자료 올리기와 퀴즈 만들기(AC24)
	await page.getByLabel('슬라이드 묶음(zip) 올리기').setInputFiles(DECK_ZIP);
	await expect(page.getByRole('region', { name: '이 회차의 자료' }).getByText('슬라이드 4장', { exact: true })).toBeVisible();
	const quiz = page.locator('section', { has: page.getByRole('heading', { name: '퀴즈', exact: true }) });
	await quiz.getByRole('button', { name: '퀴즈 만들기' }).click();
	const form = quiz.getByRole('form', { name: '새 퀴즈' });
	await form.getByRole('textbox', { name: '문제' }).fill('HTTP에서 안전한 메서드는?');
	await form.getByRole('textbox', { name: '선택지 1' }).fill('GET');
	await form.getByRole('textbox', { name: '선택지 2' }).fill('POST');
	await form.getByRole('radio', { name: /^1\. GET$/ }).check();
	await form.getByRole('button', { name: '저장' }).click();
	await expect(quiz.getByText('HTTP에서 안전한 메서드는?')).toBeVisible();

	// 새로고침해도 같은 회차 화면이고, 올린 자료와 퀴즈가 남아 있다(AC5)
	await page.reload();
	await expect(page).toHaveURL(sessionUrl);
	await expect(page.getByRole('heading', { level: 1, name: '1주차' })).toBeVisible();
	await expect(page.getByText('슬라이드 4장', { exact: true })).toBeVisible();
	await expect(page.getByText('HTTP에서 안전한 메서드는?')).toBeVisible();

	// 수업 시작 → 수업 화면(메뉴바와 이동 경로가 없다, AC29)
	await page.getByRole('button', { name: '수업 시작' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/live$`));
	await expect(page.getByRole('heading', { level: 1, name: '1주차' })).toBeVisible();
	await expect(page.getByRole('navigation', { name: '이동 경로' })).toHaveCount(0);

	// 관리 화면으로(수업은 이어진다) → 수업 중 줄과 주 버튼 → 수업 화면으로(AC21, AC24, AC29, AC30)
	await page.getByRole('link', { name: '관리 화면으로' }).click();
	await expect(page).toHaveURL(sessionUrl);
	await expect(page.getByText('수업 중', { exact: true })).toBeVisible();
	// 회차 화면에서 이미 선택된 회차 탭을 다시 눌러도 목록으로 가지 않으므로, 다른 탭을 거쳐 회차 목록으로 간다(notes/T023.md 관찰)
	await page.getByRole('tab', { name: '수강생' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/roster$`));
	await page.getByRole('tab', { name: '회차' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/sessions$`));
	await expect(page.getByRole('link', { name: '수업 화면으로' })).toHaveCount(1);
	await page.getByRole('link', { name: '1주차' }).click();
	await page.getByRole('link', { name: '수업 화면으로' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/live$`));

	// 새로고침해도 수업 화면이 그대로 열린다(AC5)
	await page.reload();
	await expect(page.getByRole('heading', { level: 1, name: '1주차' })).toBeVisible();
	await expect(page.getByRole('button', { name: '수업 종료' })).toBeVisible();

	// 종료 → 회차 화면(수업 종료, 이어서 수업하기) → 수업 후 공개 탭
	await page.getByRole('button', { name: '수업 종료' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '수업 종료' }).click();
	await expect(page).toHaveURL(sessionUrl);
	await expect(page.getByText('수업 종료', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: '이어서 수업하기' })).toBeVisible();
	await page.getByRole('region', { name: '수업 후 공개' }).getByRole('link', { name: '수업 후 공개 탭' }).first().click();
	await expect(page).toHaveURL(new RegExp(`/courses/${courseId}/publish$`));
	await expect(page.getByRole('tab', { name: '수업 후 공개', selected: true })).toBeVisible();

	// 뒤로 가기는 직전 화면(회차 화면)으로 간다(AC5)
	await page.goBack();
	await expect(page).toHaveURL(sessionUrl);
	await expect(page.getByRole('heading', { level: 1, name: '1주차' })).toBeVisible();
});

test('로그인이 끊긴 뒤 다시 로그인하면 같은 회차 화면으로 돌아온다 (009 오류와 예외: 로그인이 끊김)', async ({ browser }) => {
	const room = await classroomWith([], `끊김 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '끊긴 회차' } })).json();
	const context = await browser.newContext({ viewport: LAPTOP });
	const page = await context.newPage();
	await login(page);
	const url = `/courses/${room.id}/sessions/${session.id}`;
	await page.goto(url);
	await expect(page.getByRole('heading', { level: 1, name: '끊긴 회차' })).toBeVisible();

	await context.clearCookies(); // 로그인이 끊긴 것처럼
	await page.reload();
	await expect(page).toHaveURL(/\/login$/);
	await page.getByRole('link', { name: 'GitHub로 로그인' }).click();
	await expect(page).toHaveURL(new RegExp(`${url}$`));
	await expect(page.getByRole('heading', { level: 1, name: '끊긴 회차' })).toBeVisible();
	await context.close();
});

test('탭을 옮긴 뒤 뒤로 가기·새로고침은 같은 강좌와 탭을 연다 (009 AC5)', async ({ page }) => {
	const room = await classroomWith([], `뒤로 ${Date.now()}`);
	await login(page);
	await page.goto(`/courses/${room.id}/sessions`);
	await page.getByRole('tab', { name: '수강생' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/roster$`));
	await page.getByRole('tab', { name: '설정' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/settings$`));

	await page.goBack();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/roster$`));
	await expect(page.getByRole('tab', { name: '수강생', selected: true })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('tab', { name: '수강생', selected: true })).toBeVisible();
	await page.goForward();
	await expect(page.getByRole('tab', { name: '설정', selected: true })).toBeVisible();
});
