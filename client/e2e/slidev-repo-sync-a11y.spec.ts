import { expect, test, type Page } from '@playwright/test';
import {
	checkFocused,
	expectNoAxeViolations,
	expectNoHorizontalScroll,
	expectTargets44,
	noTransitions,
	tabTo,
	unique,
	type FocusIssue
} from './a11y-helpers';
import { classroomWith, openCourse } from './helpers';
import { loginProfessor, newSession, PHONE } from './pdf-helpers';
import { card, fakeGithubReturn, publishArtifact, sourceSettings } from './slidev-helpers';

// 012 T013: 소스 저장소 카드와 수업용 묶음 안내의 접근성(AC16, C14). 390px 폭에서 키보드만으로 전 과정을 지나며
// axe(WCAG 2.2 AA), 포커스 링, 44px, 가로 넘침을 본다.
async function audit(page: Page, screen: string) {
	await expectNoAxeViolations(page, screen);
	await expectNoHorizontalScroll(page, screen);
	await expectTargets44(page, screen);
}

/** 처음부터 Tab만 눌러 target에 간다. 긴 설정 탭이라 넉넉히 센다. */
async function press(page: Page, target: ReturnType<Page['getByRole']>, issues: FocusIssue[], key = 'Enter') {
	await expect(target).toBeEnabled();
	if (!(await target.evaluate((el) => el === document.activeElement))) await tabTo(page, target, issues, 150);
	await page.keyboard.press(key);
}

test('연결·선택·미리 보기·동기화·끊기를 390px에서 키보드만으로', async ({ browser }) => {
	test.setTimeout(180_000);
	const room = await classroomWith([], `소스 접근성 ${Date.now()}`);
	const context = await browser.newContext({ viewport: PHONE });
	const page = await context.newPage();
	const issues: FocusIssue[] = [];
	const button = (name: string) => card(page).getByRole('button', { name, exact: true });
	/** 새 문서를 연 뒤에는 전환 효과를 다시 끈다. */
	const reopen = async () => {
		await openCourse(page, room.id, 'settings');
		await noTransitions(page);
	};
	try {
		await loginProfessor(page);
		await fakeGithubReturn(page);
		await reopen();
		await expect(card(page).getByRole('link', { name: '소스 저장소 연결' })).toBeVisible();
		await audit(page, '연결 전');

		await sourceSettings(room.api, { second_repo: true });
		try {
			await press(page, card(page).getByRole('link', { name: '소스 저장소 연결' }), issues);
			const choices = card(page).getByRole('list', { name: '연결 가능한 저장소' });
			await expect(choices.getByRole('listitem')).toHaveCount(2);
			await noTransitions(page);
			await audit(page, '저장소 선택');
			await press(page, choices.getByRole('listitem').filter({ hasText: 'owner/repo' }).getByRole('button', { name: '연결' }), issues);
			await expect(card(page).getByText('연결됨', { exact: true })).toBeVisible();
		} finally {
			await sourceSettings(room.api, { second_repo: false });
		}
		await audit(page, '연결됨');

		// 긴 이름과 상태 여러 가지가 한꺼번에 보이는 화면
		await publishArtifact(room.api, [
			{ key: '01-very-long-session-key-without-any-break-point-abcdefghij', title: '아주긴회차이름아주긴회차이름아주긴회차이름아주긴회차이름' },
			{ key: '02-b', title: '둘째' },
			{ key: '03-c', title: '노트', variant: 'notes' }
		]);
		await press(page, button('동기화 미리 보기'), issues);
		await expect(card(page).getByLabel('동기화 미리 보기').getByRole('listitem')).toHaveCount(3);
		await audit(page, '미리 보기');
		await press(page, button('동기화하기'), issues);
		await expect(card(page).getByLabel('동기화 결과').getByRole('listitem')).toHaveCount(3);
		await expect(card(page).getByRole('list', { name: '동기화 기록' }).getByRole('listitem')).toHaveCount(1);
		await audit(page, '동기화 결과와 기록');

		for (const [trigger, title] of [
			['저장소 바꾸기', '소스 저장소를 바꿀까요?'],
			['연결 끊기', '소스 저장소 연결을 끊을까요?']
		]) {
			await press(page, button(trigger), issues);
			const dialog = page.getByRole('alertdialog');
			await expect(dialog).toContainText(title);
			await audit(page, `${trigger} 확인 창`);
			await page.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
			await expect(button(trigger), `${trigger}: 닫으면 누른 버튼으로`).toBeFocused();
		}

		// 권한이 빠진 상태와 실패 알림
		await sourceSettings(room.api, { actions: false });
		try {
			await reopen();
			await expect(card(page).getByText('권한 필요', { exact: true })).toBeVisible();
			await press(page, button('동기화하기'), issues);
			await expect(card(page).getByRole('list', { name: '동기화 기록' }).getByRole('listitem')).toHaveCount(2);
			await audit(page, '권한 필요와 실패');
		} finally {
			await sourceSettings(room.api, { actions: true });
		}

		await reopen();
		await press(page, button('연결 끊기'), issues);
		const dialog = page.getByRole('alertdialog');
		await press(page, dialog.getByRole('button', { name: '연결 끊기' }), issues);
		await expect(dialog).toHaveCount(0);
		await expect(card(page).getByRole('link', { name: '소스 저장소 연결' })).toBeVisible();
		await audit(page, '끊은 뒤');

		// 회차 화면의 수업용 묶음 안내: 키보드로 펼친다(AC13, AC14)
		const sid = await newSession(room, '안내 회차');
		await page.goto(`/courses/${room.id}/sessions/${sid}`);
		await noTransitions(page);
		const guide = page.locator('summary').filter({ hasText: '수업용 묶음(classroom) 빌드' });
		await expect(guide).toBeVisible();
		await press(page, guide, issues);
		await expect(page.getByText('저장소 연동 여부와 관계없이', { exact: false })).toBeVisible();
		issues.push(...(await checkFocused(page)));
		await audit(page, '회차 화면의 빌드 안내');

		expect(unique(issues), '포커스 링·44px').toEqual([]);
	} finally {
		await context.close();
	}
});
