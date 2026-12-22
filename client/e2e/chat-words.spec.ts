import { expect, test, type Browser, type BrowserContext } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';

// 007 T013·T014: 채팅 금칙어 전체 흐름을 실제 서버에서 돌린다.
// 교수가 설정 탭의 카드에서 낱말을 추가하면(2~50자·중복 안내) 진행 중인 수업의 학생 글이 거절되고(쓴 글은 입력 줄에 남음),
// 삭제하면 바로 통과한다. 새 강좌로 복제하면 목록이 따라온다(AC15). 접근성: 카드 axe, 390px 가로 넘침.
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const refused = (word: string) => `보낼 수 없는 표현('${word}')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요.`;

let contexts: BrowserContext[] = [];
test.afterEach(async () => {
	await Promise.all(contexts.map((c) => c.close()));
	contexts = [];
});
async function open(browser: Browser, viewport: { width: number; height: number }) {
	const context = await browser.newContext({ viewport });
	contexts.push(context);
	return context.newPage();
}

test('금칙어 추가 → 학생 글 거절(입력 유지) → 삭제 후 통과, 복제 복사, 접근성 (007 T013·T014)', async ({ browser }) => {
	test.setTimeout(120_000);
	const han = student('word-a', '한지민', '20241111');
	const room = await classroomWith([han], `금칙어 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '11주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);

	const teacher = await open(browser, LAPTOP);
	await teacher.goto('/api/auth/github/login');
	await teacher.waitForURL('**/courses');
	await openCourse(teacher, room.id, 'settings');
	await noTransitions(teacher);
	const card = teacher.getByRole('region', { name: '채팅 금칙어' });
	await expect(card).toContainText('0/100');
	await expect(card).toContainText('등록된 금칙어가 없습니다.');
	const word = card.getByRole('textbox', { name: '금칙어' });

	// 1) 규칙 안내: 1자, 중복
	await word.fill('가');
	await card.getByRole('button', { name: '추가' }).click();
	await expect(card).toContainText('금칙어는 2~50자로 입력해 주세요.');
	await word.fill('Stupid');
	await card.getByRole('button', { name: '추가' }).click();
	await expect(card.getByRole('list', { name: '등록된 금칙어' })).toContainText('Stupid');
	await expect(card).toContainText('1/100');
	await word.fill(' STUPID ');
	await card.getByRole('button', { name: '추가' }).click();
	await expect(card).toContainText('이미 등록된 금칙어입니다.');
	await expect(word).toHaveValue(' STUPID '); // 낱말은 남는다
	await word.fill('바보');
	await word.press('Enter');
	await expect(card.getByRole('list', { name: '등록된 금칙어' })).toContainText('바보');
	await expectNoAxeViolations(teacher, '채팅 금칙어 카드가 있는 설정 탭');

	// 2) 학생 글: 진행 중인 수업에도 바로 적용된다. 거절되면 쓴 글이 입력 줄에 남고 3초를 쓰지 않는다
	const pupil = await open(browser, PHONE);
	await requestCode(pupil, room.token, han.email);
	await typeCode(pupil, await lastCode(han.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	const box = pupil.getByRole('textbox', { name: '채팅 입력' });
	await expect(box).toBeVisible();
	await box.fill('이건 정말 바보 같아요');
	await box.press('Enter');
	await expect(pupil.getByText(refused('바보'))).toBeVisible({ timeout: 2_000 });
	await expect(box).toHaveValue('이건 정말 바보 같아요');
	await expectNoAxeViolations(pupil, '금칙어 거절 안내');
	await expectNoHorizontalScroll(pupil, '금칙어 거절 안내(390px)');
	await box.fill('what a STUPID idea'); // 대소문자 구분 없이, 바로 이어서 다시 시도해도 3초 제한이 아니다
	await box.press('Enter');
	await expect(pupil.getByText(refused('Stupid'))).toBeVisible({ timeout: 2_000 });

	// 3) 삭제하면 바로 통과한다(AC17)
	await card.getByRole('button', { name: '삭제: 바보' }).click();
	await expect(card.getByRole('list', { name: '등록된 금칙어' })).not.toContainText('바보');
	await expect(card.getByRole('textbox', { name: '금칙어' })).toBeFocused();
	await box.fill('이건 정말 바보 같아요');
	await box.press('Enter');
	await expect(pupil.getByRole('log', { name: '채팅' })).toContainText('이건 정말 바보 같아요', { timeout: 2_000 });

	// 4) 새 강좌로 복제하면 살아 있는 낱말만 따라온다(AC15)
	const cloned = await room.api.post(`/api/classrooms/${room.id}/clone`, { data: { section_name: '화목반' } });
	expect(cloned.status(), await cloned.text()).toBe(201);
	const copy = (await cloned.json()) as { id: number };
	await openCourse(teacher, copy.id, 'settings');
	const copied = teacher.getByRole('region', { name: '채팅 금칙어' });
	await expect(copied.getByRole('list', { name: '등록된 금칙어' })).toContainText('Stupid');
	await expect(copied.getByRole('list', { name: '등록된 금칙어' })).not.toContainText('바보');
	await expectNoHorizontalScroll(teacher, '설정 탭(1280px)');

	// 5) 390px에서 카드가 넘치지 않고 보관된 강좌는 읽기만 된다
	const small = await open(browser, PHONE);
	await small.goto('/api/auth/github/login');
	await small.waitForURL('**/courses');
	await openCourse(small, room.id, 'settings');
	await noTransitions(small);
	await expectNoHorizontalScroll(small, '채팅 금칙어 카드(390px)');
	await expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/end`)).status()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/archive`)).status()).toBe(200);
	await openCourse(small, room.id, 'settings');
	const archived = small.getByRole('region', { name: '채팅 금칙어' });
	await expect(archived).toContainText('보관된 강좌라 목록만 볼 수 있습니다.');
	await expect(archived.getByRole('textbox', { name: '금칙어' })).toHaveCount(0);
	await expect(archived.getByRole('button', { name: /^삭제/ })).toHaveCount(0);
});

