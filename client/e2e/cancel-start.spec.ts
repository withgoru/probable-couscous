import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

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

// 002 T047: 취소하면 학생은 1초 안에 대기 화면, 프로젝터는 취소 문구가 되고, 다시 시작하면 둘 다 수업 화면으로 돌아온다(AC23, AC56)
test('수업 시작을 취소하면 학생은 대기 화면, 프로젝터는 취소 문구가 되고, 다시 시작하면 둘 다 수업으로 돌아온다 (AC56)', async ({ browser }) => {
	test.setTimeout(120_000);
	const kim = student('cancel-a');
	const room = await classroomWith([kim], `취소 반영 ${Date.now()}`);
	const session = (await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차' } })).json()) as { id: number };
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);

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

		// 수업을 시작하고(출석 기록은 만들지 않는다) 교수 화면과 프로젝터 창을 연다
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
		const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		contexts.push(desk);
		const teacher = await desk.newPage();
		await openLive(teacher, room.id);
		const projector = await desk.newPage();
		await projector.goto(`/courses/${room.id}/projector`);
		await noTransitions(projector);
		await expect(projector.locator('iframe[title="슬라이드"]')).toBeVisible();
		await expect(student1.getByRole('heading', { name: '출석코드', exact: true }).or(student1.locator('iframe[title="수업 슬라이드"]')).first()).toBeVisible();

		// 더보기에서 취소한다. 서버가 응답한 뒤 1초 안에 두 화면이 바뀐다
		await teacher.getByRole('button', { name: '더보기' }).click();
		await teacher.getByRole('menuitem', { name: '수업 시작 취소' }).click();
		const confirmed = teacher.waitForResponse((r) => r.url().includes('/cancel-start') && r.request().method() === 'POST');
		await teacher.getByRole('alertdialog').getByRole('button', { name: '수업 시작 취소' }).click();
		expect((await confirmed).status()).toBe(200);
		await expect(waiting).toBeVisible({ timeout: 1000 });
		await expect(student1.getByText('수업이 끝났습니다.')).toHaveCount(0);
		await expect(projector.getByText('수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.')).toBeVisible({ timeout: 1000 });
		await expect(projector.locator('iframe')).toHaveCount(0);
		await expect(projector.locator('[data-projector-code-banner]')).toHaveCount(0);

		// 같은 회차를 다시 시작하면 새로 고치지 않아도 둘 다 수업 화면으로 돌아온다
		expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
		await skipAttendance(room.api, room.id, session.id);
		await expect(projector.locator('iframe[title="슬라이드"]')).toBeVisible();
		await expect(projector.getByText('수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.')).toHaveCount(0);
		await expect(student1.locator('iframe[title="수업 슬라이드"]')).toBeVisible();
		await expect(waiting).toHaveCount(0);
	} finally {
		for (const c of contexts) await c.close();
	}
});
