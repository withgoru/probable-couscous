import { expect, test, type Browser, type Page } from '@playwright/test';
import { classroomWith, lastCode, requestCode, student, typeCode } from './helpers';

// 001 T047(AC58~AC63): 강좌 삭제와 삭제된 강좌의 초대 링크 문구.
const NOTICE =
	'이 강좌를 삭제합니다. 수강생 명단(이메일, 학번, 이름), 입장 요청, 올린 슬라이드, 출석, 채팅, 퀴즈, 앱에 있는 공개 기록이 지워지고 되돌릴 수 없습니다. 이전에 저장소에 올린 자료는 지워지지 않고 남습니다.';
const DELETED_LINK = '이 링크는 더 이상 사용할 수 없습니다. 교수님께 문의해 주세요.';
const BLOCKED = '수업을 시작한 강좌는 먼저 보관해야 삭제할 수 있습니다.';

async function login(browser: Browser) {
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

/** 마이페이지 위쪽 숫자 카드의 값 */
async function stat(page: Page, label: string) {
	return Number(await page.locator('[data-stat]').filter({ hasText: label }).locator('p').nth(1).innerText());
}
async function totals(page: Page) {
	await page.goto('/mypage');
	await expect(page.locator('[data-stat]')).toHaveCount(3);
	return { rooms: await stat(page, '진행 중 강좌'), students: await stat(page, '진행 중 수강생') };
}

test('시작하지 않은 강좌는 이름을 입력해 삭제하고, 삭제된 링크는 학생에게 닫힌 화면이다 (AC58, AC59, AC61~AC63)', async ({ browser }) => {
	const kim = student('kim');
	const room = await classroomWith([kim], `삭제 대상 ${Date.now()}`);

	// 학생이 로그인 유지로 입장해 둔다
	const kept = await (await browser.newContext()).newPage();
	await requestCode(kept, room.token, kim.email);
	await typeCode(kept, await lastCode(kim.email));
	await kept.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(kept.getByText('입장했습니다')).toBeVisible();

	const page = await login(browser);
	const before = await totals(page);

	// 설정 탭 맨 아래의 강좌 삭제는 켜져 있다(AC58, AC59)
	await page.goto(`/courses/${room.id}/settings`);
	const open = page.getByRole('button', { name: '강좌 삭제' });
	await expect(open).toBeEnabled();
	await open.click();

	// AC61: 확인 문구 전체, 이름이 다르면 삭제가 꺼지고 글로 안내한다
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByText(NOTICE, { exact: true })).toBeVisible();
	const remove = dialog.getByRole('button', { name: '삭제', exact: true });
	await expect(remove).toBeDisabled();
	await dialog.getByLabel('강좌 이름').fill(`${room.name} 아님`);
	await expect(dialog.getByText(`입력한 이름이 강좌 이름과 다릅니다. 강좌 이름 "${room.name}"를 그대로 입력해 주세요.`)).toBeVisible();
	await expect(remove).toBeDisabled();
	await dialog.getByLabel('강좌 이름').fill(room.name);
	await expect(remove).toBeEnabled();
	await remove.click();

	// AC62: 목록에 안내가 보이고 두 탭 어디에도 없다
	await expect(page.getByRole('status').getByText('강좌를 삭제했습니다.')).toBeVisible();
	const card = page.getByRole('heading', { level: 2, name: room.name });
	await expect(card).toHaveCount(0);
	await page.getByRole('tab', { name: /보관됨/ }).click();
	await expect(page.getByRole('tab', { name: /보관됨/ })).toHaveAttribute('aria-selected', 'true');
	await expect(card).toHaveCount(0);

	// 마이페이지 합계는 이 강좌의 몫(강좌 1, 수강생 1)만큼 줄었다
	const after = await totals(page);
	expect(after.rooms).toBe(before.rooms - 1);
	expect(after.students).toBe(before.students - 1);

	// 삭제한 강좌의 주소
	await page.goto(`/courses/${room.id}/settings`);
	await expect(page.getByText('삭제된 강좌입니다.')).toBeVisible();

	// AC63: 로그인이 유지된 학생과 새 브라우저 모두 같은 문구이고, 이메일 칸이 없고, AC10·AC22 문구가 아니다
	const fresh = await (await browser.newContext()).newPage();
	for (const [who, p] of [['로그인 유지 학생', kept], ['새 브라우저', fresh]] as const) {
		await p.goto(`/join/${room.token}`);
		await expect(p.getByText(DELETED_LINK, { exact: true }), who).toBeVisible();
		await expect(p.getByLabel('이메일'), who).toHaveCount(0);
		await expect(p.getByText('이 강좌는 보관되었습니다.'), who).toHaveCount(0);
		await expect(p.getByText('새 링크를 받으세요'), who).toHaveCount(0);
		await expect(p.getByText('입장했습니다'), who).toHaveCount(0);
	}
});

test('수업을 시작한 강좌는 삭제가 꺼져 있고, 보관하면 삭제할 수 있다 (AC60)', async ({ browser }) => {
	const room = await classroomWith([], `시작한 강좌 ${Date.now()}`);
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차' } });
	const session = (await made.json()) as { id: number };
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);

	const page = await login(browser);
	await page.goto(`/courses/${room.id}/settings`);
	await expect(page.getByRole('button', { name: '강좌 삭제' })).toBeDisabled();
	await expect(page.getByText(BLOCKED, { exact: true })).toBeVisible();

	// 보관하면 바로 삭제할 수 있다
	await page.getByRole('button', { name: '보관', exact: true }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '보관', exact: true }).click();
	await expect(page.getByText('보관된 강좌입니다. 기록만 볼 수 있습니다.')).toBeVisible();
	await expect(page.getByRole('button', { name: '강좌 삭제' })).toBeEnabled();
	await expect(page.getByText(BLOCKED)).toHaveCount(0);

	// 보관됨 탭에 있다가 삭제하면 사라진다
	await page.goto('/courses');
	await page.getByRole('tab', { name: /보관됨/ }).click();
	const card = page.getByRole('heading', { level: 2, name: room.name });
	await expect(card).toBeVisible();
	await page.goto(`/courses/${room.id}/settings`);
	await page.getByRole('button', { name: '강좌 삭제' }).click();
	const dialog = page.getByRole('alertdialog');
	await dialog.getByLabel('강좌 이름').fill(room.name);
	await dialog.getByRole('button', { name: '삭제', exact: true }).click();
	await expect(page.getByRole('status').getByText('강좌를 삭제했습니다.')).toBeVisible();
	await page.getByRole('tab', { name: /보관됨/ }).click();
	await expect(page.getByRole('tab', { name: /보관됨/ })).toHaveAttribute('aria-selected', 'true');
	await expect(card).toHaveCount(0);
});
