import { expect, test } from '@playwright/test';
import { classroomWith } from './helpers';

// 009 T021: 옛 관리 페이지 주소(`/courses/N/admin`)는 새 탭으로 보낸다. 이 파일이 옛 주소에 기대는 유일한 E2E다.
// 북마크와 GitHub에서 돌아오는 주소(`?publish=`)가 오류 없이 열려야 한다.
test('옛 관리 주소는 회차 탭으로, ?publish=가 있으면 수업 후 공개 탭으로 간다 (009 오류와 예외: 옛 주소)', async ({ page }) => {
	const room = await classroomWith([], `옛 주소 ${Date.now()}`);
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');

	await page.goto(`/courses/${room.id}/admin`);
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));
	await expect(page.getByRole('tab', { name: '회차', selected: true })).toBeVisible();
	await expect(page.getByRole('heading', { level: 1, name: '회차' })).toBeVisible();

	await page.goto(`/courses/${room.id}/admin?publish=choose`);
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/publish(\\?publish=choose)?$`));
	await expect(page.getByRole('tab', { name: '수업 후 공개', selected: true })).toBeVisible();
	await expect(page.getByText(/찾을 수 없는 화면입니다|화면을 불러오지 못했습니다/)).toHaveCount(0);
});
