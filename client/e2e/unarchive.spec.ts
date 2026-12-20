import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { expectNoHorizontalScrollOf } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, student, typeCode } from './helpers';

// 001 T038(AC52): 보관된 강좌를 목록의 보관됨 탭에서 다시 열면 학생이 같은 링크에서 이메일 단계부터 다시 시작한다.
// 인증 뒤 닉네임이 그대로인지는 server/tests/test_classroom_unarchive.py의
// test_a_student_with_a_remembered_login_must_verify_by_email_again_and_keeps_the_nickname이 본다(코드 재발송 60초 제한 때문에 여기서는 기다리지 않는다).
// 6개월이 지난 경우는 앱 시계를 옮길 수 없어 단위 시험이 본다.
const axe = (page: Page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();

test('보관한 강좌를 다시 열면 학생은 같은 링크에서 이메일 단계부터 다시 시작한다 (AC52)', async ({ browser }) => {
	const kim = student('kim');
	const room = await classroomWith([kim], `다시 열기 ${Date.now()}`);

	// 학생이 로그인 유지를 켜고 입장한다
	const studentPage = await (await browser.newContext()).newPage();
	await requestCode(studentPage, room.token, kim.email);
	await typeCode(studentPage, await lastCode(kim.email));
	await studentPage.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(studentPage.getByText('입장했습니다')).toBeVisible();

	// 교수가 보관하면 학생의 링크는 닫힌 화면이다
	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBe(200);
	await studentPage.goto(`/join/${room.token}`);
	await expect(studentPage.getByText('이 강좌는 보관되었습니다. 교수님께 문의해 주세요.')).toBeVisible();

	// 교수가 보관됨 탭에서 다시 연다
	for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
		const page = await (await browser.newContext({ viewport })).newPage();
		await page.goto('/api/auth/github/login');
		await page.waitForURL('**/courses');
		await page.getByRole('tab', { name: /보관됨/ }).click();
		const button = page.getByRole('button', { name: `다시 열기: ${room.name}` });
		await expect(button).toBeVisible();
		expect((await button.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		expect((await axe(page)).violations.map((v) => v.id), `보관됨 탭(${viewport.width}px)`).toEqual([]);
		await expectNoHorizontalScrollOf(page, `보관됨 탭(${viewport.width}px)`);

		await button.click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog.getByText('다시 열면 학생이 같은 초대 링크로 다시 입장할 수 있습니다. 로그인 유지는 되살아나지 않아 학생은 이메일 인증부터 다시 합니다.')).toBeVisible();
		expect((await axe(page)).violations.map((v) => v.id), `다시 열기 창(${viewport.width}px)`).toEqual([]);
		await expectNoHorizontalScrollOf(page, `다시 열기 창(${viewport.width}px)`);

		if (viewport.width === 1280) {
			// 넓은 화면에서 확인한다. 좁은 화면은 창 모양만 보고 닫는다
			await dialog.getByRole('button', { name: '다시 열기' }).click();
			await expect(page.getByRole('status')).toContainText(`강좌를 다시 열었습니다: ${room.name}`);
			await expect(page.getByRole('tab', { name: /진행 중/ })).toHaveAttribute('aria-selected', 'true');
			await expect(page.getByRole('heading', { level: 2, name: room.name })).toBeVisible();
		} else {
			await dialog.getByRole('button', { name: '취소' }).click();
			await expect(dialog).toHaveCount(0);

			// 6개월이 지난 강좌: 서버 응답의 can_unarchive만 false로 바꿔 안내 문구의 자리를 본다
			const expire = async (route: Route) => {
				const res = await route.fetch();
				const body = await res.json();
				for (const c of body.classrooms) if (c.id === room.id) c.can_unarchive = false;
				await route.fulfill({ response: res, json: body });
			};
			await page.route('**/api/classrooms', expire);
			await page.reload();
			await page.getByRole('tab', { name: /보관됨/ }).click();
			const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2, name: room.name }) });
			const text = card.getByText('보관 후 6개월이 지나 다시 열 수 없습니다.');
			await expect(text).toBeVisible();
			await expect(card.getByRole('button', { name: /^다시 열기:/ })).toHaveCount(0);
			const [cardBox, textBox] = [await card.boundingBox(), await text.boundingBox()];
			expect(textBox!.x - cardBox!.x).toBeGreaterThanOrEqual(16);
			await page.unroute('**/api/classrooms', expire);
		}
	}

	// 학생은 같은 링크에서 로그인 유지가 끊겨 이메일 단계를 다시 본다
	await studentPage.goto(`/join/${room.token}`);
	await expect(studentPage.getByLabel('이메일')).toBeVisible();
	await expect(studentPage.getByText('입장했습니다')).toHaveCount(0);
	await expect(studentPage.getByText('이 강좌는 보관되었습니다.')).toHaveCount(0);
});
