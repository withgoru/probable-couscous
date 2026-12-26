import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, student, typeCode } from './helpers';

const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));

// 002 T046: 교수 수업 화면의 더보기 메뉴와 수업 시작 취소(AC12, AC55, AC57). 교수 쪽만 본다. 전체 흐름은 T051이 본다.
test.use({ viewport: { width: 1280, height: 800 } });

async function openLive(page: Page, id: number) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${id}/live`);
	await noTransitions(page);
}

test('더보기 메뉴에서 수업 시작을 취소하면 회차 화면이 수업 전으로 열리고, 기록이 있으면 항목이 흐려지고 이유가 보인다 (AC55, AC57)', async ({ browser }) => {
	test.setTimeout(90_000);
	const room = await classroomWith([], `시작 취소 ${Date.now()}`);
	const make = async (title: string) => (await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json()) as { id: number };
	const first = await make('1주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${first.id}/start`)).status()).toBe(200);

	const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
	await openLive(page, room.id);
	const more = page.getByRole('button', { name: '더보기' });
	await expect(more).toBeVisible();

	// 키보드로 연다: 항목은 44px 이상이고 axe 위반이 없으며 Esc로 닫으면 초점이 더보기로 돌아온다
	await more.focus();
	await page.keyboard.press('Enter');
	const item = page.getByRole('menuitem', { name: '수업 시작 취소' });
	await expect(item).toBeVisible();
	await expect(item).not.toHaveAttribute('aria-disabled', 'true'); // 조회가 끝나 쓸 수 있다
	expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	await expectNoAxeViolations(page, '더보기 메뉴');
	await page.keyboard.press('Escape');
	await expect(item).toBeHidden();
	await expect(more).toBeFocused();

	// 다시 열어 고르면 확인 창이 뜨고, 초점은 창의 취소에 있다
	await page.keyboard.press('Enter');
	await item.click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog.getByRole('heading', { name: '수업 시작을 취소할까요?' })).toBeVisible();
	await expect(dialog).toContainText("회차가 '수업 전'으로 돌아갑니다.");
	await expect(dialog).toContainText('올린 자료는 그대로 남습니다.');
	await expect(dialog.getByRole('button', { name: '취소', exact: true })).toBeFocused();
	await dialog.getByRole('button', { name: '수업 시작 취소' }).click();

	// 회차 화면: 알림이 한 번 보이고, 수업 전 배지와 삭제 버튼이 쓸 수 있다
	await page.waitForURL(`**/courses/${room.id}/sessions/${first.id}`);
	await expect(page.getByRole('status').filter({ hasText: '수업 시작을 취소했습니다.' })).toBeVisible();
	await expect(page.getByText('수업 전', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: '삭제', exact: true })).toBeEnabled();
	await page.reload();
	await expect(page.getByText('수업 시작을 취소했습니다.')).toHaveCount(0);

	// 보낸 항목이 있는 회차는 취소할 수 없고 이유가 보인다
	const second = await make('2주차');
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/start`)).status()).toBe(200);
	const sent = await room.api.post(`/api/classrooms/${room.id}/sessions/${second.id}/items`, { data: { body: '오늘 자료입니다.', url: null, client_key: `cancel-${Date.now()}` } });
	expect(sent.status(), await sent.text()).toBe(201);
	await page.goto(`/courses/${room.id}/live`);
	await noTransitions(page);
	await page.getByRole('button', { name: '더보기' }).click();
	const blocked = page.getByRole('menuitem', { name: '수업 시작 취소' });
	await expect(blocked).toHaveAttribute('aria-disabled', 'true');
	await expect(page.getByRole('menu').getByText('출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요.')).toBeVisible();
	await expectNoAxeViolations(page, '더보기 메뉴(취소 불가)');
	// 키보드 초점은 받는다(사유가 읽히도록). 골라도 아무 일도 없고 메뉴는 그대로다
	await blocked.focus();
	await expect(blocked).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByRole('menu')).toBeVisible();
	await blocked.click({ force: true });
	await expect(page.getByRole('alertdialog')).toHaveCount(0);
	await expect(page.getByRole('menu')).toBeVisible();
});

// 002 T047, T051: 준비 → 시작 → 넘기기 → 취소 → 다시 시작 → 출석 뒤 취소 막힘까지 교수가 화면으로 한 흐름(AC9, AC51, AC53, AC55~AC58).
// 초대 링크 복사(AC58)는 invite-copy.spec.ts가 모두 덮으므로 여기서 되풀이하지 않는다.
test('준비 요약을 보고 시작해 넘기다 취소하면 학생은 대기, 프로젝터는 취소 문구가 되고, 다시 시작하면 처음 위치로 돌아와 출석 뒤에는 취소가 막힌다 (AC9, AC51, AC53, AC55~AC57)', async ({ browser }) => {
	test.setTimeout(150_000);
	const kim = student('cancel-a');
	const room = await classroomWith([kim], `취소 반영 ${Date.now()}`);
	const session = (await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차' } })).json()) as { id: number };
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);

	const hashOf = (page: Page, title: string) => page.frameLocator(`iframe[title="${title}"]`).locator('body').evaluate(() => location.hash);
	const AT_START = /^#\/1(\?clicks=0)?$/; // 첫 슬라이드, 첫 단계
	// 슬라이드가 위치를 그려 넘길 수 있게 된 뒤에 누른다
	const press = async (page: Page, name: string) => {
		const button = page.getByRole('button', { name, exact: true });
		await expect(button).toHaveAttribute('aria-disabled', 'false');
		await button.click();
	};
	// 수업 시작 확인을 거쳐 수업 화면으로 간다
	const startFromSessionScreen = async (page: Page) => {
		await page.getByRole('button', { name: '수업 시작' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }).click();
		await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(page);
	};

	const contexts: { close: () => Promise<void> }[] = [];
	try {
		// 학생: 자기 컨텍스트에서 입장해 기다린다
		const phone = await browser.newContext({ viewport: { width: 390, height: 844 } });
		contexts.push(phone);
		const student1 = await phone.newPage();
		await requestCode(student1, room.token, kim.email);
		await typeCode(student1, await lastCode(kim.email));
		await student1.getByRole('button', { name: '확인하고 입장' }).click();
		const waiting = student1.getByText('지금 진행 중인 수업이 없습니다. 수업이 시작되면 이 화면이 바뀝니다.');
		await expect(waiting).toBeVisible();
		await noTransitions(student1);

		// 교수: 수업 전 회차 화면의 준비 요약 → 시작 확인 창의 요약 → 시작(AC51, AC53)
		const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		contexts.push(desk);
		const teacher = await desk.newPage();
		await teacher.goto('/api/auth/github/login');
		await teacher.waitForURL('**/courses');
		await teacher.goto(`/courses/${room.id}/sessions/${session.id}`);
		await noTransitions(teacher);
		const rowOf = (scope: Page | ReturnType<Page['getByRole']>, name: string) => scope.getByRole('list', { name: '준비 요약' }).getByRole('listitem').filter({ hasText: name });
		await expect(rowOf(teacher, '슬라이드 묶음')).toContainText('올라가 있음 · deck.zip');
		await expect(rowOf(teacher, '슬라이드 PDF')).toContainText('비어 있음');
		await expect(rowOf(teacher, '퀴즈')).toContainText('없음');
		await teacher.getByRole('button', { name: '수업 시작' }).click();
		const startDialog = teacher.getByRole('alertdialog');
		await expect(startDialog).toContainText('학생이 입장하는 수업이 시작됩니다.');
		await expect(rowOf(startDialog, '슬라이드 묶음')).toContainText('올라가 있음 · deck.zip');
		await expect(rowOf(startDialog, '슬라이드 PDF')).toContainText('비어 있음');
		await startDialog.getByRole('button', { name: '수업 시작' }).click();
		await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(teacher);

		// 프로젝터와 학생이 새로 고치지 않고 수업으로 들어온다
		const projector = await desk.newPage();
		await projector.goto(`/courses/${room.id}/projector`);
		await noTransitions(projector);
		await expect(projector.locator('iframe[title="슬라이드"]')).toBeVisible();
		await expect(student1.getByRole('heading', { name: '출석코드', exact: true }).or(student1.locator('iframe[title="수업 슬라이드"]')).first()).toBeVisible();

		// 교수가 두 번 넘기면 프로젝터가 따라온다
		await expect.poll(() => hashOf(projector, '슬라이드')).toMatch(AT_START);
		await press(teacher, '다음');
		await press(teacher, '다음');
		await expect.poll(() => hashOf(projector, '슬라이드')).not.toMatch(AT_START);
		const moved = await hashOf(projector, '슬라이드');

		// 더보기에서 취소한다. 서버가 응답한 뒤 1초 안에 두 화면이 바뀐다
		await teacher.getByRole('button', { name: '더보기' }).click();
		const cancel = teacher.getByRole('menuitem', { name: '수업 시작 취소' });
		await expect(cancel).not.toHaveAttribute('aria-disabled', 'true'); // 취소할 수 있는지 서버에 묻는 동안은 꺼져 있다
		await cancel.click();
		const confirmed = teacher.waitForResponse((r) => r.url().includes('/cancel-start') && r.request().method() === 'POST');
		await teacher.getByRole('alertdialog').getByRole('button', { name: '수업 시작 취소' }).click();
		expect((await confirmed).status()).toBe(200);
		await expect(waiting).toBeVisible({ timeout: 1000 });
		await expect(student1.getByText('수업이 끝났습니다.')).toHaveCount(0);
		await expect(projector.getByText('수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.')).toBeVisible({ timeout: 1000 });
		await expect(projector.locator('iframe')).toHaveCount(0);
		await expect(projector.locator('[data-projector-code-banner]')).toHaveCount(0);
		// 교수는 수업 전 회차 화면에서 삭제를 쓸 수 있다
		await teacher.waitForURL(`**/courses/${room.id}/sessions/${session.id}`);
		await expect(teacher.getByText('수업 전', { exact: true })).toBeVisible();
		await expect(teacher.getByRole('button', { name: '삭제', exact: true })).toBeEnabled();

		// 같은 화면에서 다시 시작하면 새로 고치지 않아도 셋 다 수업으로 돌아오고, 위치는 처음이다(AC56)
		await startFromSessionScreen(teacher);
		await expect(projector.locator('iframe[title="슬라이드"]')).toBeVisible();
		await expect(projector.getByText('수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.')).toHaveCount(0);
		await expect(waiting).toHaveCount(0);
		await expect(student1.getByRole('heading', { name: '출석코드', exact: true }).or(student1.locator('iframe[title="수업 슬라이드"]')).first()).toBeVisible();
		await expect.poll(() => hashOf(projector, '슬라이드')).toMatch(AT_START);
		await expect.poll(() => hashOf(teacher, '현재 슬라이드')).toMatch(AT_START);
		expect(moved).not.toMatch(AT_START);

		// 학생이 프로젝터의 코드로 출석하면 취소는 막히고 이유가 보인다(AC57). 코드는 바뀔 수 있어 입력 직전에 읽는다
		const projCode = projector.getByTestId('projector-code');
		await expect(projCode).toHaveText(/^\d{4,8}$/);
		await expect(student1.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
		await student1.getByLabel('출석코드 6자리').fill((await projCode.textContent())!);
		await student1.getByRole('button', { name: '출석하기' }).click();
		await expect(student1.locator('[data-attendance-badge]')).toHaveText('출석 완료');
		await expect(student1.locator('iframe[title="수업 슬라이드"]')).toBeVisible();
		await expect.poll(() => hashOf(student1, '수업 슬라이드')).toMatch(AT_START);
		await expect(teacher.getByText('출석 1 / 1', { exact: true })).toBeVisible();
		await teacher.getByRole('button', { name: '더보기' }).click();
		const blocked = teacher.getByRole('menuitem', { name: '수업 시작 취소' });
		await expect(blocked).toHaveAttribute('aria-disabled', 'true');
		await expect(teacher.getByRole('menu').getByText('출석, 보낸 항목, 퀴즈, 채팅이 생겨 취소할 수 없습니다. 수업을 끝내 주세요.')).toBeVisible();
	} finally {
		for (const c of contexts) await c.close();
	}
});
