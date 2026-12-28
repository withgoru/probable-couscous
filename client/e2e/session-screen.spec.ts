import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { classroomWith } from './helpers';

// 009 T012(AC24, AC25, AC28): 회차 화면의 틀, 주 버튼, 구역 순서와 접근성.
async function login(browser: Browser, viewport = { width: 1280, height: 900 }) {
	const page = await (await browser.newContext({ viewport })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

test('회차 화면: 이름·배지·주 버튼·구역 순서, 이동 경로, 없는 회차 안내, axe (009 AC24, AC25, AC28)', async ({ browser }) => {
	const room = await classroomWith([], `회차 화면 ${Date.now()}`);
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '1주차 개요' } });
	expect(made.ok(), await made.text()).toBeTruthy();
	const session = await made.json();
	const page = await login(browser);
	await page.goto(`/courses/${room.id}/sessions/${session.id}`);
	await noTransitions(page);

	await expect(page.getByRole('heading', { level: 1 })).toHaveText('1주차 개요');
	await expect(page.getByText('수업 전', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: '수업 시작' })).toBeVisible();
	await expect(page.getByRole('tab', { name: '회차' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByRole('navigation', { name: '이동 경로' }).locator('[aria-current="page"]')).toHaveText('1주차 개요');

	const names = ['자료', '출석 현황', '퀴즈', '채팅 기록과 작성자 확인', '수업 후 공개'];
	const headings = (await page.getByRole('heading', { level: 2 }).allTextContents()).map((t) => t.trim());
	const at = names.map((n) => headings.indexOf(n));
	expect(at.every((i) => i >= 0), headings.join(' | ')).toBe(true);
	expect([...at].sort((a, b) => a - b)).toEqual(at);

	// 준비 요약(002 AC51): 줄을 누르면 그 자료 자리로 초점이 간다
	const summary = page.getByRole('list', { name: '준비 요약' });
	await summary.getByRole('link', { name: /슬라이드 PDF/ }).click();
	await expect(page.locator('#zone-pdf')).toBeFocused();
	await summary.getByRole('link', { name: /퀴즈/ }).click();
	await expect(page.locator('#quiz-heading')).toBeFocused();
	// 강좌 PDF를 먼저 올린 뒤 회차에서 연결하면 새로 고치지 않아도 요약이 바뀐다 (011 T013/T014)
	await expect(summary.getByRole('link', { name: /슬라이드 PDF/ })).toContainText('비어 있음');
	const coursePdfRes = await room.api.post(`/api/classrooms/${room.id}/pdfs?filename=a.pdf`, {
		headers: { 'Content-Type': 'application/pdf' },
		data: Buffer.from(
			'%PDF-1.3\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<\n/Producer (pypdf)\n>>\nendobj\n2 0 obj\n<<\n/Type /Pages\n/Count 1\n/Kids [ 4 0 R ]\n>>\nendobj\n3 0 obj\n<<\n/Type /Catalog\n/Pages 2 0 R\n>>\nendobj\n4 0 obj\n<<\n/Type /Page\n/Resources <<\n>>\n/MediaBox [ 0.0 0.0 612 792 ]\n/Parent 2 0 R\n>>\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000015 00000 n \n0000000054 00000 n \n0000000113 00000 n \n0000000162 00000 n \ntrailer\n<<\n/Size 5\n/Root 3 0 R\n/Info 1 0 R\n>>\nstartxref\n256\n%%EOF\n',
			'latin1'
		)
	});
	expect(coursePdfRes.status(), await coursePdfRes.text()).toBe(201);
	const coursePdfId = ((await coursePdfRes.json()) as { pdf: { id: number } }).pdf.id;
	await page.reload();
	await page.locator('#zone-pdf select').selectOption(String(coursePdfId));
	await page.locator('#zone-pdf').getByRole('button', { name: 'PDF 연결' }).click();
	await expect(summary.getByRole('link', { name: /슬라이드 PDF/ })).toContainText('있음');
	await expect(summary.getByRole('link', { name: /슬라이드 PDF/ })).not.toContainText('비어');

	const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
	expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);

	await page.goto(`/courses/${room.id}/sessions/999999`);
	await expect(page.getByText('찾을 수 없습니다. 주소를 확인하거나 회차 목록에서 다시 열어 주세요.')).toBeVisible();
	await page.getByRole('link', { name: '회차 목록으로' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));
});

test('회차 화면: 수업 후 공개 구역, 이름 바꾸기, 삭제 후 목록으로 (009 AC26, AC27)', async ({ browser }) => {
	const room = await classroomWith([], `회차 동작 ${Date.now()}`);
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '지울 회차' } });
	const session = await made.json();
	const page = await login(browser);
	await page.goto(`/courses/${room.id}/sessions/${session.id}`);
	await noTransitions(page);

	// 공개 구역: 연결이 없으면 수업 후 공개 탭으로 가는 링크, 연결·끊기 버튼은 없다
	const zone = page.getByRole('region', { name: '수업 후 공개' });
	await expect(zone.getByRole('button', { name: /저장소 바꾸기|연결 끊기/ })).toHaveCount(0);
	await expect(zone.getByText('지울 회차')).toBeVisible();

	await page.getByRole('button', { name: '이름 바꾸기' }).click();
	await page.getByRole('textbox', { name: '회차 이름' }).fill('바꾼 회차');
	await page.getByRole('button', { name: '저장' }).click();
	await expect(page.getByRole('heading', { level: 1 })).toHaveText('바꾼 회차');

	await page.getByRole('button', { name: '삭제', exact: true }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).click();
	await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/sessions$`));
	await expect(page.getByText('바꾼 회차')).toHaveCount(0);
});
