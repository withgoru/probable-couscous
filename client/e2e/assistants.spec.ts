import { expect, request, test, type Browser, type BrowserContext } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, unique, type FocusIssue } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';

// 007 T023·T024·T025: 조교 관리(설정 탭 카드), 조교 입장(/assistant/join/{토큰}), 학생 채팅의 "조교" 배지를 실제 서버에서 돌린다.
// 접근성: axe 위반 0, 390px 가로 넘침 0px, 키보드 순서.
const PHONE = { width: 390, height: 844 };
const LAPTOP = { width: 1280, height: 800 };
const BASE = 'http://127.0.0.1:8799';
const NOT_REGISTERED = '이 강좌의 조교로 등록되지 않은 이메일입니다.';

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
let seq = 0;
const taEmail = (prefix: string) => `${prefix}${++seq}-${Date.now()}@e2e-ta.kr`;

test('설정 탭 조교 카드: 등록(중복·형식 안내)·링크·해제 확인 창, 390px·axe (007 T024)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `조교 관리 ${Date.now()}`);
	const phone = await open(browser, PHONE);
	await phone.goto('/api/auth/github/login');
	await phone.waitForURL('**/courses');
	await openCourse(phone, room.id, 'settings');
	await noTransitions(phone);
	const card = phone.getByRole('region', { name: '조교' });
	await expect(card).toContainText('0/5');
	await expect(card).toContainText('등록된 조교가 없습니다.');

	// 1) 규칙 안내와 서버 안내(중복)
	await card.getByRole('button', { name: '조교 등록' }).click();
	await expect(card).toContainText('조교 이름을 입력해 주세요.');
	await expect(card).toContainText('이메일을 입력해 주세요.');
	const email = taEmail('ta');
	await card.getByLabel('조교 이름').fill('김조교');
	await card.getByLabel('이메일').fill('형식이 아님');
	await card.getByRole('button', { name: '조교 등록' }).click();
	await expect(card).toContainText('이메일 형식을 확인해 주세요.');
	await card.getByLabel('이메일').fill(` ${email.toUpperCase()} `);
	await card.getByRole('button', { name: '조교 등록' }).click();
	const list = card.getByRole('list', { name: '등록된 조교' });
	await expect(list).toContainText('김조교');
	await expect(list).toContainText(email); // 소문자로 저장된다
	await expect(card).toContainText('1/5');
	await card.getByLabel('조교 이름').fill('다른 사람');
	await card.getByLabel('이메일').fill(email);
	await card.getByRole('button', { name: '조교 등록' }).click();
	await expect(card).toContainText('이미 등록된 조교 이메일입니다.');
	await expect(card.getByLabel('이메일')).toHaveValue(email); // 입력은 남는다

	// 2) 입장 링크: 처음에는 없고 만들면 보인다. 학생 초대 링크와 다르고 다시 만들면 바뀐다
	await expect(card.getByLabel('조교 입장 링크 주소')).toHaveCount(0);
	await card.getByRole('button', { name: '링크 만들기' }).click();
	await expect(card.getByLabel('조교 입장 링크 주소')).toHaveValue(/\/assistant\/join\//);
	const first = await card.getByLabel('조교 입장 링크 주소').inputValue();
	expect(first).not.toContain(room.token);
	await card.getByRole('button', { name: /링크 다시 만들기/ }).click();
	await expect(card.getByLabel('조교 입장 링크 주소')).not.toHaveValue(first);
	await expect(card).toContainText('이전 링크는 더 이상 사용할 수 없습니다.');

	// 3) 접근성: 키보드 순서와 포커스 링(불투명 2px 이상, 44px 이상), 390px 넘침 0, axe 0
	const issues: FocusIssue[] = [];
	await card.getByLabel('조교 이름').focus();
	await tabTo(phone, card.getByLabel('이메일'), issues);
	await tabTo(phone, card.getByRole('button', { name: '조교 등록' }), issues);
	await tabTo(phone, card.getByRole('button', { name: '해제: 김조교' }), issues);
	await tabTo(phone, card.getByRole('textbox', { name: '조교 입장 링크 주소' }), issues);
	await tabTo(phone, card.getByRole('button', { name: '복사' }), issues);
	await tabTo(phone, card.getByRole('button', { name: /링크 다시 만들기/ }), issues);
	expect(unique(issues), '조교 카드의 포커스 링').toEqual([]);
	await expectNoAxeViolations(phone, '조교 카드가 있는 설정 탭(390px)');
	await expectNoHorizontalScroll(phone, '조교 카드가 있는 설정 탭(390px)');
	for (const control of [card.getByLabel('조교 이름'), card.getByLabel('이메일'), card.getByRole('button', { name: '조교 등록' }), card.getByRole('button', { name: '해제: 김조교' })]) {
		expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
	}

	// 4) 해제: 확인 창(초점은 취소), 취소하면 그대로, 확인하면 목록에서 빠진다
	await card.getByRole('button', { name: '해제: 김조교' }).click();
	const dialog = phone.getByRole('alertdialog');
	await expect(dialog).toContainText('조교를 해제할까요?');
	await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused();
	await expectNoAxeViolations(phone, '조교 해제 확인 창(390px)');
	await dialog.getByRole('button', { name: '취소' }).click();
	await expect(list).toContainText('김조교');
	await expect(card.getByRole('button', { name: '해제: 김조교' })).toBeFocused();
	await card.getByRole('button', { name: '해제: 김조교' }).click();
	await phone.getByRole('alertdialog').getByRole('button', { name: '해제' }).click();
	await expect(card).toContainText('조교를 해제했습니다: 김조교');
	await expect(card).toContainText('0/5');
	await expectNoHorizontalScroll(phone, '해제 뒤 설정 탭(390px)');
});

test('조교 입장: 미등록 이메일 안내 → 코드 → 교수님께 알리기(코드·설정 탭 배지) → 입장, 접근성 (007 T025·T024)', async ({ browser }) => {
	test.setTimeout(150_000);
	const room = await classroomWith([], `조교 입장 ${Date.now()}`);
	const email = taEmail('join');
	expect((await room.api.post(`/api/classrooms/${room.id}/assistants`, { data: { name: '이조교', email } })).status()).toBe(201);
	const link = (await (await room.api.post(`/api/classrooms/${room.id}/assistants/invite/regenerate`)).json()) as { token: string };

	const teacher = await open(browser, LAPTOP);
	await teacher.goto('/api/auth/github/login');
	await teacher.waitForURL('**/courses');
	await openCourse(teacher, room.id, 'settings');
	const card = teacher.getByRole('region', { name: '조교' });
	await expect(card).toContainText('1/5');
	await expect(card.getByRole('list', { name: '등록된 조교' })).toContainText('로그인 안 함');

	const ta = await open(browser, PHONE);
	await noTransitions(ta);
	await ta.goto(`/assistant/join/${link.token}`);
	await expect(ta.getByRole('heading', { level: 1 })).toContainText('조교로 입장');
	await noTransitions(ta);
	await expectNoAxeViolations(ta, '조교 입장 이메일 단계(390px)');
	await expectNoHorizontalScroll(ta, '조교 입장 이메일 단계(390px)');

	// 등록되지 않은 이메일: 서버 문구, 메일 없음
	await ta.getByLabel('이메일').fill(taEmail('nobody'));
	await ta.getByLabel('이메일').press('Enter');
	await expect(ta.getByText(NOT_REGISTERED)).toBeVisible();
	await expectNoAxeViolations(ta, '조교 입장 미등록 이메일 안내');

	// 등록된 이메일: 코드 단계
	const joinFocus: FocusIssue[] = [];
	await tabTo(ta, ta.getByLabel('이메일'), joinFocus);
	await ta.getByLabel('이메일').fill(email);
	await tabTo(ta, ta.getByRole('button', { name: /인증 코드 받기/ }), joinFocus);
	await ta.getByLabel('이메일').press('Enter');
	await expect(ta.getByRole('heading', { level: 1, name: '메일로 받은 코드' })).toBeVisible();
	await tabTo(ta, ta.getByLabel('인증 코드 6자리'), joinFocus);
	await tabTo(ta, ta.getByLabel('이 기기에서 로그인 유지'), joinFocus);
	await tabTo(ta, ta.getByRole('button', { name: '확인하고 계속' }), joinFocus);
	await tabTo(ta, ta.getByRole('button', { name: '교수님께 알리기' }), joinFocus);
	expect(unique(joinFocus), '조교 입장 화면의 포커스 링').toEqual([]);
	await expect(ta.getByLabel('이 기기에서 로그인 유지')).toBeChecked();
	await expect(ta.getByText('공용 기기라면 끄세요.')).toBeVisible();
	await expectNoAxeViolations(ta, '조교 입장 코드 단계(390px)');
	await expectNoHorizontalScroll(ta, '조교 입장 코드 단계(390px)');
	const mailed = await lastCode(email);

	// 교수님께 알리기: 설정 탭 옆 배지와 코드가 실시간으로 보이고, 메일의 코드와 같다
	await ta.getByRole('button', { name: '교수님께 알리기' }).click();
	await expect(ta.getByText('교수님께 알렸습니다. 교수님이 알려 주는 코드를 입력하세요.')).toBeVisible();
	await expect(teacher.getByRole('tab', { name: /설정 1, 확인할 조교 인증 코드 1건/ })).toBeVisible();
	await expect(card.getByRole('list', { name: '대기 중인 인증 코드' })).toContainText(mailed);
	await expect(card.getByRole('list', { name: '대기 중인 인증 코드' })).toContainText('이조교');
	await expectNoAxeViolations(teacher, '대기 중인 인증 코드가 있는 조교 카드');

	// 틀린 코드 → 남은 횟수 문구, 맞는 코드 → 조교 화면으로 이동
	const wrong = mailed === '000000' ? '111111' : '000000';
	await typeCode(ta, wrong);
	await expect(ta.getByText(/코드가 맞지 않습니다\. 4번 더 입력할 수 있습니다\./)).toBeVisible();
	await typeCode(ta, mailed);
	await expect(ta).toHaveURL(new RegExp(`/assistant/${room.id}$`));
	// 코드가 쓰이면 교수 화면의 코드 줄이 "사용됨"으로 바뀌고 배지가 사라진다
	await expect(card.getByRole('list', { name: '대기 중인 인증 코드' })).toContainText('사용됨');
	await expect(teacher.getByRole('tab', { name: '설정', exact: true })).toBeVisible(); // 배지가 사라져 이름이 그냥 "설정"이다
	await expect(teacher.getByRole('tab', { name: /확인할 조교 인증 코드/ })).toHaveCount(0);
	await teacher.reload(); // 조교 목록의 로그인 여부는 화면을 다시 열 때 새로 받는다
	await expect(card.getByRole('list', { name: '등록된 조교' })).toContainText('로그인 중');

	// 로그인 끊기: 그 기기의 다음 입장 화면은 이메일부터 다시
	await card.getByRole('button', { name: '로그인 끊기: 이조교' }).click();
	await expect(card).toContainText('이조교 조교의 로그인을 끊었습니다.');
	await ta.goto(`/assistant/join/${link.token}`);
	await expect(ta.getByRole('heading', { level: 1 })).toContainText('조교로 입장');
});

test('폐기된 조교 링크와 키보드 입장, 로그인 유지 기기는 바로 이동 (007 T025)', async ({ browser }) => {
	test.setTimeout(120_000);
	const room = await classroomWith([], `조교 링크 ${Date.now()}`);
	const email = taEmail('kb');
	await room.api.post(`/api/classrooms/${room.id}/assistants`, { data: { name: '박조교', email } });
	const old = (await (await room.api.post(`/api/classrooms/${room.id}/assistants/invite/regenerate`)).json()) as { token: string };
	const fresh = (await (await room.api.post(`/api/classrooms/${room.id}/assistants/invite/regenerate`)).json()) as { token: string };

	const gone = await open(browser, PHONE);
	await gone.goto(`/assistant/join/${old.token}`);
	await expect(gone.getByRole('heading', { level: 1, name: '입장할 수 없습니다' })).toBeVisible();
	await expect(gone.getByText('이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.')).toBeVisible();
	await noTransitions(gone);
	await expectNoAxeViolations(gone, '폐기된 조교 링크');

	// 키보드만으로: 이메일 → Enter → 코드(6자리) → Enter
	const ta = await open(browser, PHONE);
	await ta.goto(`/assistant/join/${fresh.token}`);
	await expect(ta.getByRole('heading', { level: 1 })).toContainText('조교로 입장');
	await noTransitions(ta);
	await ta.keyboard.press('Tab');
	await expect(ta.getByLabel('이메일')).toBeFocused();
	await ta.keyboard.type(email);
	await ta.keyboard.press('Enter');
	await expect(ta.getByRole('heading', { level: 1, name: '메일로 받은 코드' })).toBeVisible();
	const code = await lastCode(email);
	await ta.getByLabel('인증 코드 6자리').fill(code);
	await ta.getByLabel('인증 코드 6자리').press('Enter');
	await expect(ta).toHaveURL(new RegExp(`/assistant/${room.id}$`));

	// 로그인 유지(기본 켜짐): 같은 기기로 링크를 다시 열면 이메일 없이 바로 간다
	await ta.goto(`/assistant/join/${fresh.token}`);
	await expect(ta).toHaveURL(new RegExp(`/assistant/${room.id}$`));
});

test('조교가 쓴 글은 학생 화면에 "조교" 배지로 보인다 (007 T023, AC27)', async ({ browser }) => {
	test.setTimeout(120_000);
	const kid = student('ta-chat', '한지민', '20241212');
	const room = await classroomWith([kid], `조교 배지 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '12주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const email = taEmail('badge');
	await room.api.post(`/api/classrooms/${room.id}/assistants`, { data: { name: '최조교', email } });
	const link = (await (await room.api.post(`/api/classrooms/${room.id}/assistants/invite/regenerate`)).json()) as { token: string };

	// 조교는 실제 입장 경로로 들어와 X-Actor 헤더로 글을 쓴다(화면 쿠키·헤더 규칙 그대로)
	const taApi = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE, 'X-Actor': 'assistant' } });
	expect((await taApi.get(`/api/assistant/${link.token}`)).ok()).toBe(true);
	expect((await taApi.post(`/api/assistant/${link.token}/email`, { data: { email } })).ok()).toBe(true);
	const done = await taApi.post(`/api/assistant/${link.token}/code`, { data: { email, code: await lastCode(email) } });
	expect(done.ok(), await done.text()).toBe(true);

	const pupil = await open(browser, PHONE);
	await requestCode(pupil, room.token, kid.email);
	await typeCode(pupil, await lastCode(kid.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(pupil.getByRole('textbox', { name: '채팅 입력' })).toBeVisible();
	const posted = await taApi.post(`/api/class/${room.id}/sessions/${session.id}/chat`, { data: { body: '조교가 보내는 안내입니다', client_key: 'ta-1' } });
	expect(posted.status(), await posted.text()).toBe(201);
	const row = pupil.locator('li[data-kind="assistant"]');
	await expect(row).toContainText('조교가 보내는 안내입니다');
	await expect(row.locator('[data-assistant-badge]')).toHaveText('조교');
	await noTransitions(pupil);
	await expectNoAxeViolations(pupil, '조교 글이 있는 학생 채팅');
	await expectNoHorizontalScroll(pupil, '조교 글이 있는 학생 채팅(390px)');
});
