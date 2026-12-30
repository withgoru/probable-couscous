import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { checkFocused, expectNoAxeViolations, expectNoHorizontalScroll, expectNoHorizontalScrollOf, expectTargets44, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';
import { connectRepo, LAPTOP, loginProfessor, makePdf, newSession, PHONE, shown, uploadPdf, linkPdf } from './pdf-helpers';

// 011 T022: PDF 화면의 접근성(AC23, AC24, C14). axe(WCAG 2.2 AA), 390px 가로 넘침 없음, 44px,
// 그리고 올리기부터 공개까지 키보드만으로(포커스 링 포함).
const MARKS = ['PAGE-1', 'PAGE-2', 'PAGE-3', 'PAGE-4', 'PAGE-5'];

/** 한 화면을 좁은 폭과 넓은 폭에서 점검하고 원래 폭으로 되돌린다. */
async function audit(page: Page, screen: string) {
	const before = page.viewportSize()!;
	for (const size of [PHONE, LAPTOP]) {
		await page.setViewportSize(size);
		const where = `${screen} (${size.width}px)`;
		await expectNoHorizontalScroll(page, where);
		await expectTargets44(page, where);
		await expectNoAxeViolations(page, where);
	}
	await page.setViewportSize(before);
}

/** 제목이 없는 뷰어 화면(iframe 안에 쓰는 화면)의 점검. */
async function auditViewer(page: Page, screen: string) {
	for (const size of [PHONE, LAPTOP]) {
		await page.setViewportSize(size);
		const where = `${screen} (${size.width}px)`;
		await expectNoHorizontalScrollOf(page, where);
		await expectTargets44(page, where);
		const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
		expect(result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), where).toEqual([]);
	}
}

async function open(browser: Browser, contexts: BrowserContext[], viewport: { width: number; height: number }) {
	const context = await browser.newContext({ viewport });
	contexts.push(context);
	return context.newPage();
}

/** Tab으로 닿아 누른다. 지나간 요소의 포커스 링과 44px을 `issues`에 모은다. */
async function keyboard(page: Page, target: Locator, issues: FocusIssue[], key = 'Enter') {
	await expect(target).toBeEnabled();
	await tabTo(page, target, issues, 120);
	await page.keyboard.press(key);
}

/**
 * 미리 보기 뷰어(iframe) 안의 버튼까지 Tab으로 간다. 뷰어는 어두운 배경이라 링이 흰색이어서 여기서 따로 본다.
 */
async function tabIntoViewer(page: Page, button: Locator) {
	for (let i = 0; i < 30; i++) {
		await page.keyboard.press('Tab');
		if (await button.evaluate((el) => el === document.activeElement).catch(() => false)) {
			const seen = await button.evaluate((el) => ({ ring: getComputedStyle(el).boxShadow, height: el.getBoundingClientRect().height }));
			expect(seen.ring, '뷰어 버튼의 포커스 링').not.toBe('none');
			expect(seen.height, '뷰어 버튼 높이').toBeGreaterThanOrEqual(43.5);
			return;
		}
	}
	throw new Error('Tab으로 미리 보기 뷰어의 버튼에 닿지 않았습니다');
}

test('키보드만으로 올리기 → 연결 → 미리 보기 → 수업 → 공개, 각 화면의 axe·390px·44px (011 AC23, AC24)', async ({ browser }) => {
	test.setTimeout(300_000);
	const kim = student('pdfa11y', '김철수', '20240001');
	const room = await classroomWith([kim], `PDF 접근성 ${Date.now()}`);
	const sid = await newSession(room, '1주차');
	const contexts: BrowserContext[] = [];
	const issues: FocusIssue[] = [];
	try {
		const teacher = await open(browser, contexts, LAPTOP);
		await loginProfessor(teacher);

		// 올리기
		await openCourse(teacher, room.id, 'sessions');
		await noTransitions(teacher);
		const materials = teacher.getByRole('region', { name: '강좌 PDF 자료' });
		const chooser = teacher.waitForEvent('filechooser');
		await keyboard(teacher, materials.getByRole('button', { name: 'PDF 올리기' }), issues);
		await (await chooser).setFiles({ name: 'week1.pdf', mimeType: 'application/pdf', buffer: makePdf(MARKS) });
		await expect(materials.getByRole('listitem').filter({ hasText: 'week1.pdf' })).toContainText('준비됨');
		await audit(teacher, '강좌 PDF 자료');

		// 연결: 고르기, 범위, 사용 방식, 저장
		await teacher.goto(`/courses/${room.id}/sessions/${sid}`);
		await noTransitions(teacher);
		const select = teacher.getByLabel('강좌 PDF');
		await expect(select).toBeEnabled();
		await tabTo(teacher, select, issues, 120);
		await teacher.keyboard.type('week1');
		await expect(select.locator('option:checked')).toHaveText('week1.pdf (5쪽)');
		for (const [label, value] of [[/^시작 쪽/, '2'], [/^끝 쪽/, '4']] as const) {
			await tabTo(teacher, teacher.getByLabel(label), issues);
			await teacher.keyboard.press('ControlOrMeta+a');
			await teacher.keyboard.type(value);
		}
		// 오류는 칸 옆에 글로 보인다(AC7)
		await keyboard(teacher, teacher.getByRole('button', { name: 'PDF 연결', exact: true }), issues);
		await expect(teacher.getByRole('status').filter({ hasText: 'PDF 연결을 저장했습니다.' })).toBeVisible();
		await teacher.getByLabel(/^끝 쪽/).fill('9');
		await teacher.getByRole('button', { name: 'PDF 범위 저장' }).click();
		await expect(teacher.getByRole('alert').filter({ hasText: '5쪽' })).toBeVisible();
		await expect(teacher.getByLabel(/^끝 쪽/)).toHaveAttribute('aria-invalid', 'true');
		await audit(teacher, '회차 자료 구역(범위 오류)');
		await teacher.getByLabel(/^끝 쪽/).fill('4');
		await teacher.getByRole('radio', { name: '공개용으로만 연결' }).focus();
		await teacher.keyboard.press('ArrowDown'); // 라디오 묶음은 화살표로 고른다
		await expect(teacher.getByRole('radio', { name: '수업 슬라이드로 사용' })).toBeChecked();
		issues.push(...(await checkFocused(teacher)));
		await keyboard(teacher, teacher.getByRole('button', { name: 'PDF 범위 저장' }), issues);
		await expect(teacher.getByRole('switch', { name: '학생에게 공개' })).toBeVisible();

		// 미리 보기: 키보드로 열고 뷰어 안에서 넘긴다. 쪽 안내는 한 곳에서 읽힌다(AC23)
		await keyboard(teacher, teacher.getByRole('button', { name: '미리 보기: 1주차' }), issues);
		const preview = teacher.getByTitle('PDF 미리 보기: week1.pdf').contentFrame();
		await expect(preview.locator('.textLayer')).toHaveText('PAGE-2');
		await tabIntoViewer(teacher, preview.getByRole('button', { name: '다음' }));
		await teacher.keyboard.press('Enter');
		await expect(preview.locator('.textLayer')).toHaveText('PAGE-3');
		await expect(preview.getByRole('status')).toHaveText('2 / 3쪽');
		await expect(preview.locator('[data-pdf-stage] canvas')).toHaveAttribute('aria-hidden', 'true');
		await audit(teacher, '회차 자료 구역(연결·미리 보기)');

		const linkId = (await (await room.api.get(`/api/classrooms/${room.id}/sessions`)).json()).items[0].pdf.link_id as number;
		const viewer = await open(browser, contexts, LAPTOP);
		await loginProfessor(viewer);
		await viewer.goto(`/viewer/pdf?c=${room.id}&s=${sid}&l=${linkId}&preview=1`);
		await expect(viewer.locator('.textLayer')).toHaveText('PAGE-2');
		await auditViewer(viewer, '뷰어(미리 보기)');

		// 학생이 기다리는 동안 키보드로 수업 시작
		const phone = await open(browser, contexts, PHONE);
		await requestCode(phone, room.token, kim.email);
		await typeCode(phone, await lastCode(kim.email));
		await phone.getByRole('button', { name: '확인하고 입장' }).click();
		await teacher.goto(`/courses/${room.id}/sessions/${sid}`);
		await noTransitions(teacher);
		await keyboard(teacher, teacher.getByRole('button', { name: '수업 시작' }), issues);
		await keyboard(teacher, teacher.getByRole('alertdialog').getByRole('button', { name: '수업 시작' }), issues);
		await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/live$`));
		await noTransitions(teacher);
		await noTransitions(phone);
		await skipAttendance(room.api, room.id, sid);
		await expect(shown(teacher, '현재 슬라이드')).toHaveText('PAGE-2');
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-2');
		await keyboard(teacher, teacher.getByRole('button', { name: '다음', exact: true }), issues);
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-3');
		await audit(teacher, '교수 수업 화면');

		const projector = await open(browser, contexts, LAPTOP);
		await loginProfessor(projector);
		await projector.goto(`/courses/${room.id}/projector`);
		await expect(shown(projector, '슬라이드')).toHaveText('PAGE-3');
		await audit(projector, '프로젝터 화면');
		await audit(phone, '학생 화면(따라가기)');

		// 공개 스위치(키보드) → 학생이 키보드로 직접 넘기고 돌아온다
		const settings = await open(browser, contexts, LAPTOP);
		await loginProfessor(settings);
		await settings.goto(`/courses/${room.id}/sessions/${sid}`);
		await noTransitions(settings);
		await keyboard(settings, settings.getByRole('switch', { name: '학생에게 공개' }), issues, 'Space');
		await expect(settings.getByRole('switch', { name: '학생에게 공개' })).toHaveAttribute('aria-checked', 'true');
		await audit(settings, '회차 자료 구역(수업 중·공개)');
		await keyboard(phone, phone.getByRole('button', { name: '이전', exact: true }), issues);
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-2');
		await audit(phone, '학생 화면(직접 넘겨 보기)');
		await keyboard(phone, phone.getByRole('button', { name: '교수 화면으로' }), issues);
		await expect(shown(phone, '수업 슬라이드')).toHaveText('PAGE-3');

		await keyboard(teacher, teacher.getByRole('button', { name: '수업 종료' }), issues);
		await keyboard(teacher, teacher.getByRole('alertdialog').getByRole('button', { name: '수업 종료' }), issues);
		await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/sessions/${sid}$`));
		await audit(phone, '학생 다시 보기');

		// 공개 준비: 키보드로 고르고 확인하고 공개한다
		await connectRepo(teacher, room.id);
		await noTransitions(teacher);
		const row = teacher.getByRole('region', { name: '수업 후 공개' }).getByRole('listitem').filter({ hasText: '1주차' });
		await keyboard(teacher, row.getByRole('button', { name: /^공개: / }), issues);
		await expect(teacher.getByRole('checkbox', { name: /week1\.pdf/ })).toBeVisible();
		for (const name of [/week1\.pdf/, /^이 PDF에 발표자 노트가 없음/, /^공개하면 저장소 기록에 남아/]) {
			await keyboard(teacher, teacher.getByRole('checkbox', { name }), issues, 'Space');
			await expect(teacher.getByRole('checkbox', { name })).toBeChecked();
		}
		await audit(teacher, '공개 준비');
		await keyboard(teacher, teacher.getByRole('button', { name: '공개하기' }), issues);
		await expect(teacher.getByRole('status')).toContainText('공개했습니다.', { timeout: 60_000 });

		expect(unique(issues), '포커스 링·44px').toEqual([]);
	} finally {
		await Promise.all(contexts.map((c) => c.close()));
	}
});

test('교체·지우기 확인 창과 복제의 자료 선택은 키보드로 쓰고 axe·390px·44px을 지킨다 (011 AC4, AC24, AC25)', async ({ browser }) => {
	test.setTimeout(180_000);
	const room = await classroomWith([], `PDF 확인 창 ${Date.now()}`);
	const sid = await newSession(room, '1주차');
	const pdfId = await uploadPdf(room, 'week1.pdf', MARKS);
	await linkPdf(room, sid, { pdf_id: pdfId, as_slides: true });
	const contexts: BrowserContext[] = [];
	const issues: FocusIssue[] = [];
	try {
		const teacher = await open(browser, contexts, LAPTOP);
		await loginProfessor(teacher);
		await openCourse(teacher, room.id, 'sessions');
		await noTransitions(teacher);
		const materials = teacher.getByRole('region', { name: '강좌 PDF 자료' });
		const dialog = teacher.getByRole('alertdialog');

		for (const action of ['교체', '지우기'] as const) {
			const trigger = materials.getByRole('button', { name: `${action}: week1.pdf` });
			const chooser = action === '교체' ? teacher.waitForEvent('filechooser') : null;
			await keyboard(teacher, trigger, issues);
			if (chooser) await (await chooser).setFiles({ name: 'new.pdf', mimeType: 'application/pdf', buffer: makePdf(MARKS) });
			await expect(dialog).toContainText('1주차');
			await audit(teacher, `PDF ${action} 확인 창`);
			await teacher.keyboard.press('Escape');
			await expect(dialog).toHaveCount(0);
		}

		await openCourse(teacher, room.id, 'settings');
		await noTransitions(teacher);
		await keyboard(teacher, teacher.getByRole('button', { name: '분반 만들기' }), issues);
		await expect(teacher.getByRole('button', { name: '만들기', exact: true })).toBeDisabled();
		await audit(teacher, '복제 폼(고르기 전)');
		await tabTo(teacher, teacher.getByRole('radio', { name: /^자료 제외/ }), issues);
		await teacher.keyboard.press('Space');
		await expect(teacher.getByRole('button', { name: '만들기', exact: true })).toBeEnabled();
		await teacher.keyboard.press('ArrowDown');
		await expect(teacher.getByRole('radio', { name: /^자료 포함/ })).toBeChecked();
		issues.push(...(await checkFocused(teacher)));

		expect(unique(issues), '포커스 링·44px').toEqual([]);
	} finally {
		await Promise.all(contexts.map((c) => c.close()));
	}
});
