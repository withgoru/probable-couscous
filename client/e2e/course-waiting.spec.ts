import { expect, test, type Browser } from '@playwright/test';
import { classroomWith, student } from './helpers';

// 009 T009(AC12): 수강생 탭 이름 옆 대기 건수. 교수가 다른 탭(회차)에 있어도 학생의 입장 요청이 오면 숫자가 바뀐다.
async function login(browser: Browser) {
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

test('다른 탭에 있어도 입장 요청이 오면 수강생 탭의 숫자가 바뀌고, 처리하면 사라진다 (009 AC12)', async ({ browser, page: studentPage }) => {
	const room = await classroomWith([], `대기 건수 ${Date.now()}`);
	const prof = await login(browser);
	await prof.goto(`/courses/${room.id}/sessions`);
	await expect(prof.getByRole('tab', { name: '수강생', exact: true })).toBeVisible(); // 요청이 없으면 숫자가 없다

	const park = student('park', '박민수', '20249999');
	await studentPage.goto(`/join/${room.token}`);
	await studentPage.getByLabel('이메일').fill(park.email);
	await studentPage.getByLabel('이메일').press('Enter');
	await studentPage.getByRole('button', { name: '입장 요청 보내기' }).click();
	await studentPage.getByLabel('이름').fill(park.name);
	await studentPage.getByLabel('학번').fill(park.no);
	await studentPage.getByRole('button', { name: '요청 보내기' }).click();
	await expect(studentPage.getByText(/요청을 보냈습니다/)).toBeVisible();

	// 회차 탭을 떠나지 않은 채로 숫자가 바뀐다
	await expect(prof.getByRole('tab', { name: '수강생 1, 처리할 요청 1건' })).toBeVisible();
	await expect(prof).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));

	// 처리(승인)하면 숫자가 없어진다
	const requests = (await (await room.api.get(`/api/classrooms/${room.id}/join-requests`)).json()).requests;
	expect((await room.api.post(`/api/classrooms/${room.id}/join-requests/${requests[0].id}/approve`)).ok()).toBeTruthy();
	await expect(prof.getByRole('tab', { name: '수강생', exact: true })).toBeVisible();

	// 새로고침해도 처음 불러올 때 현재 건수를 받는다(여기서는 0)
	await prof.reload();
	await expect(prof.getByRole('tab', { name: '수강생', exact: true })).toBeVisible();
});
