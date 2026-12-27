import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { addAssistant, enterAsAssistant, taEmail } from './assistant-helpers';
import {
	FAST, P1080, PHONE, expectRow, makeQuiz, mark, newRoom, newSession, pastSession, pick, post, setDaily, windows
} from './daily-helpers';
import { openCourse } from './helpers';

// 008 T033: 지정 → 수업 → 열기·응답·마감 → 참여 탭 → 수기 보정 → 면제 횟수 → CSV 를 실제 서버와 화면으로 잇는다.
const screens = windows();
test.afterEach(() => screens.close());

const HEADERS = ['학번', '이름', '출석 수', '결석 수', '면제된 결석 수', '시작한 회차 수', '참여 점수', '오늘의 퀴즈 응답 횟수', '열린 오늘의 퀴즈 수', '응답률'];

test('지정한 오늘의 퀴즈가 교수·조교에게만 표시되고 참여 탭과 CSV에 반영된다 (008 AC4~AC7, AC11, AC21)', async ({ browser }) => {
	test.setTimeout(240_000);
	const room = await newRoom('참여 흐름', ['김하나', '이두나', '박세나']);
	const [a, b, c] = room.students;

	// 지난 회차 둘: A는 둘 다, B는 첫째만 출석, C는 모두 결석. 둘째에는 지정만 하고 열지 않은 퀴즈가 있다(AC6)
	const first = await pastSession(room, '1주차', [a.no, b.no]);
	const second = await newSession(room, '2주차');
	const unopened = await makeQuiz(room, second, '열지 않을 퀴즈');
	expect((await setDaily(room, second, unopened, true)).status()).toBe(200);
	await post(room, second, 'start');
	await post(room, second, 'attendance/close');
	await mark(room, second, a.no, 'present');
	await post(room, second, 'end');

	// 3) 오늘 회차: 퀴즈 둘. 회차 화면에서 첫째를 오늘의 퀴즈로 지정한다
	const today = await newSession(room, '3주차', true);
	await makeQuiz(room, today, '안전한 HTTP 메서드는?');
	await makeQuiz(room, today, '보통 퀴즈', ['가', '나']);
	const session = await screens.professor(browser, `/courses/${room.id}/sessions/${today}`);
	const card = session.locator('section', { has: session.getByRole('heading', { name: '퀴즈', exact: true }) });
	const adminItems = card.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await adminItems.nth(0).getByRole('button', { name: '오늘의 퀴즈로 지정' }).click();
	await expect(card.getByText('오늘의 퀴즈로 지정했습니다.')).toBeVisible();
	await expect(adminItems.nth(0).locator('[data-daily-badge]')).toHaveText('오늘의 퀴즈');
	await expect(adminItems.nth(1).getByRole('button', { name: '오늘의 퀴즈로 지정' })).toBeDisabled();
	await expect(card.getByText('오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요.')).toBeVisible();

	// 수업 시작. 출석을 마감해 학생이 바로 수업 화면을 보게 하고, A·B·C 중 A만 출석
	await post(room, today, 'start');
	await post(room, today, 'attendance/close');
	await mark(room, today, a.no, 'present');

	const teacher = await screens.professor(browser, `/courses/${room.id}/live`);
	await teacher.getByRole('tab', { name: '퀴즈' }).click();
	const items = teacher.getByRole('tabpanel', { name: '퀴즈' }).getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(items.nth(0).locator('[data-daily-badge]')).toHaveText('오늘의 퀴즈');

	const email = taEmail('daily-ta');
	const ta = await addAssistant(room, '조교', email);
	const assistant = await screens.open(browser, PHONE);
	await enterAsAssistant(assistant, room.id, ta.token, email);
	await assistant.goto(`/assistant/${room.id}/live`);
	await assistant.getByRole('tab', { name: '퀴즈' }).click();
	const taItems = assistant.getByRole('tabpanel', { name: '퀴즈' }).getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(taItems.nth(0).locator('[data-daily-badge]')).toHaveText('오늘의 퀴즈');
	await expect(assistant.getByRole('button', { name: /지정/ })).toHaveCount(0);

	// 진행 중에 지정을 해제했다 다시 지정하면 교수·조교 화면에 1초 안에 보인다(AC4)
	await adminItems.nth(0).getByRole('button', { name: '지정 해제' }).click();
	await expect(items.locator('[data-daily-badge]')).toHaveCount(0, FAST);
	await expect(taItems.locator('[data-daily-badge]')).toHaveCount(0, FAST);
	await adminItems.nth(0).getByRole('button', { name: '오늘의 퀴즈로 지정' }).click();
	await expect(items.nth(0).locator('[data-daily-badge]')).toBeVisible(FAST);
	await expect(taItems.nth(0).locator('[data-daily-badge]')).toBeVisible(FAST);

	// 학생 셋과 프로젝터
	const pages = [];
	for (const s of room.students) pages.push(await screens.student(browser, room.token, s));
	const projector = await screens.professor(browser, `/courses/${room.id}/projector`, P1080);

	// 열기 → A·B만 응답(A는 바꾼다) → 마감
	await items.nth(0).getByRole('button', { name: '열기' }).click();
	const projectorCard = projector.getByRole('region', { name: '퀴즈' });
	await expect(projectorCard).toBeVisible(FAST);
	for (const page of [...pages, projector]) {
		await expect(page.getByText('안전한 HTTP 메서드는?').first()).toBeVisible(FAST);
		await expect(page.locator('[data-daily-badge]')).toHaveCount(0);
		await expect(page.locator('body')).not.toContainText('오늘의 퀴즈');
	}
	await pick(pages[0], 'GET');
	await pick(pages[0], 'POST');
	await pick(pages[1], 'GET');
	await expect(items.nth(0)).toContainText('응답 2명', FAST);
	await items.nth(0).getByRole('button', { name: '마감' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await expect(items.nth(0).getByRole('button', { name: '마감', exact: true })).toHaveCount(0);

	// 지정하지 않은 퀴즈에 C가 답해도 응답 횟수에 들어가지 않는다(AC6)
	await items.nth(1).getByRole('button', { name: '열기' }).click();
	await expect(pages[2].getByRole('group', { name: '보통 퀴즈' })).toBeVisible(FAST);
	await pick(pages[2], '가');
	await items.nth(1).getByRole('button', { name: '마감' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await expect(items.nth(1).getByRole('button', { name: '마감', exact: true })).toHaveCount(0);
	await post(room, today, 'end'); // 끝난 뒤에는 자동 갱신이 없어 '다시 불러오기'를 확인할 수 있다

	// 4) 참여 탭: S=3, E=2. 출석 A 3, B 1, C 0
	await openCourse(teacher, room.id, 'participation');
	const main = teacher.getByRole('tabpanel').filter({ has: teacher.getByRole('heading', { level: 1, name: '참여' }) });
	await expect(main).toContainText('시작한 회차 3회 · 결석 자동 면제 2회');
	await expect(main).not.toContainText('진행 중인 회차가 포함되어 있습니다');
	await expectRow(teacher, a.no, [a.no, a.name, '3 / 3', '0', '0', '100점', '1 / 1', '100%']);
	await expectRow(teacher, b.no, [b.no, b.name, '1 / 3', '2', '2', '100점', '1 / 1', '100%']);
	await expectRow(teacher, c.no, [c.no, c.name, '0 / 3', '3', '2', '66.7점', '0 / 1', '0%']);

	// 수기 보정(AC11): 다시 불러오기 전에는 그대로, 누르면 바뀐다
	await mark(room, first, c.no, 'present');
	await expectRow(teacher, c.no, [c.no, c.name, '0 / 3', '3', '2', '66.7점', '0 / 1', '0%']);
	await teacher.getByRole('button', { name: '다시 불러오기' }).click();
	await expectRow(teacher, c.no, [c.no, c.name, '1 / 3', '2', '2', '100점', '0 / 1', '0%']);

	// 면제 횟수를 설정 탭에서 0으로 바꾸면 점수가 바뀐다
	await openCourse(teacher, room.id, 'settings');
	const exemption = teacher.getByRole('region', { name: '결석 자동 면제 횟수' });
	await exemption.getByLabel('면제 횟수 (0~100)').fill('0');
	await exemption.getByRole('button', { name: '저장' }).click();
	await expect(exemption.getByRole('status')).toHaveText('저장했습니다.');
	await openCourse(teacher, room.id, 'participation');
	await expect(main).toContainText('결석 자동 면제 0회');
	const rows = [
		[a.no, a.name, '3 / 3', '0', '0', '100점', '1 / 1', '100%'],
		[b.no, b.name, '1 / 3', '2', '0', '33.3점', '1 / 1', '100%'],
		[c.no, c.name, '1 / 3', '2', '0', '33.3점', '0 / 1', '0%']
	];
	for (const row of rows) await expectRow(teacher, row[0], row);

	// CSV: 열과 값이 화면과 같다(AC21)
	const downloading = teacher.waitForEvent('download');
	await teacher.getByRole('button', { name: '참여 점수 CSV 내려받기' }).click();
	const download = await downloading;
	expect(download.suggestedFilename()).toContain('참여 점수.csv');
	const file = await download.path();
	expect(file).not.toBeNull();
	const text = readFileSync(file!, 'utf8');
	expect(text.startsWith('\uFEFF')).toBe(true);
	const lines = text.slice(1).trimEnd().split('\r\n').map((l) => l.split(','));
	expect(lines[0]).toEqual(HEADERS);
	expect(lines.slice(1)).toEqual(
		rows.map(([no, name, attended, absent, exempted, score, answered, rate]) => [
			no, name, attended.split(' / ')[0], absent, exempted, '3', score.replace('점', ''), answered.split(' / ')[0], '1', rate.replace('%', '')
		])
	);
});
