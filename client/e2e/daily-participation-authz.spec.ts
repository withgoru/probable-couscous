import { expect, request, test, type APIResponse, type Page } from '@playwright/test';
import { addAssistant, enterAsAssistant, taEmail } from './assistant-helpers';
import { expectRow, FAST, makeQuiz, mark, newRoom, newSession, pick, post, setDaily, windows, type Room } from './daily-helpers';
import { openCourse } from './helpers';

// 008 T034: 조교·학생·다른 교수는 참여 기능으로 가는 길이 없고 직접 요청도 거절된다. 조교가 연 오늘의 퀴즈 응답은 똑같이 센다.
const BASE = 'http://127.0.0.1:8799';
const DENIED = '이 강좌에 대한 권한이 없습니다.';

const screens = windows();
test.afterEach(() => screens.close());

/** 이 강좌의 참여 데이터·CSV·면제 설정·지정 요청 넷. */
function attempts(room: Room, sessionId: number, quizId: number) {
	const base = `/api/classrooms/${room.id}`;
	return [
		{ method: 'GET', url: `${base}/participation` },
		{ method: 'GET', url: `${base}/participation.csv` },
		{ method: 'PUT', url: `${base}/participation/settings`, data: { absence_exemption_limit: 9 } },
		{ method: 'PUT', url: `${base}/sessions/${sessionId}/quizzes/${quizId}/daily`, data: { daily: true } }
	];
}

async function expectDenied(res: APIResponse, label: string, room: Room & { students: { name: string; no: string }[] }) {
	const body = await res.text();
	expect(res.status(), `${label}: ${body}`).toBe(403);
	expect(JSON.parse(body).detail, label).toBe(DENIED);
	for (const s of room.students) {
		expect(body, label).not.toContain(s.name);
		expect(body, label).not.toContain(s.no);
	}
}

/** 화면의 쿠키로 직접 요청한다. 변경 요청이 거절되는 이유가 출처 검사가 아니도록 Origin을 붙인다. */
async function denyFrom(page: Page, room: Parameters<typeof expectDenied>[2], list: ReturnType<typeof attempts>, who: string, extra: Record<string, string> = {}) {
	for (const a of list) {
		const res = await page.request.fetch(a.url, { method: a.method, data: a.data, headers: { Origin: BASE, ...extra } });
		await expectDenied(res, `${who} ${a.method} ${a.url}`, room);
	}
}

/** 참여 기능으로 가는 링크·탭·버튼이 없다. */
async function expectNoEntry(page: Page, where: string) {
	await expect(page.locator('h1').first(), where).toBeVisible();
	await expect(page.locator('a[href*="participation"], a[href*="/settings"]'), where).toHaveCount(0);
	await expect(page.getByRole('tab', { name: /^(참여|설정)/ }), where).toHaveCount(0);
	for (const name of [/참여 점수/, /CSV/, /면제/, /지정/]) {
		await expect(page.getByRole('button', { name }), `${where} ${name}`).toHaveCount(0);
		await expect(page.getByRole('link', { name }), `${where} ${name}`).toHaveCount(0);
	}
}

test('조교·학생·다른 교수는 참여 기능에 닿지 못하고, 조교가 연 오늘의 퀴즈 응답도 센다 (008 AC28~AC30)', async ({ browser }) => {
	test.setTimeout(240_000);
	const room = await newRoom('참여 권한', ['최비밀', '정비밀']);
	const [a, b] = room.students;
	const today = await newSession(room, '1주차', true);
	const daily = await makeQuiz(room, today, '조교가 여는 퀴즈');
	const spare = await makeQuiz(room, today, '지정 시도용 퀴즈');
	expect((await setDaily(room, today, daily, true)).status()).toBe(200);
	await post(room, today, 'start');
	await post(room, today, 'attendance/close');
	await mark(room, today, a.no, 'present');
	const snapshot = async () => {
		const data = await (await room.api.get(`/api/classrooms/${room.id}/participation`)).json();
		delete data.server_now;
		const quizzes = (await (await room.api.get(`/api/classrooms/${room.id}/sessions/${today}/quizzes`)).json()).quizzes as { id: number; daily: boolean }[];
		return { data, daily: quizzes.map((q) => [q.id, q.daily]) };
	};

	// 조교 입장
	const email = taEmail('authz-ta');
	const ta = await addAssistant(room, '조교', email);
	const assistant = await screens.open(browser, { width: 390, height: 844 });
	await enterAsAssistant(assistant, room.id, ta.token, email);

	// 학생 입장: 닉네임을 받아 둔다
	const pupil = await screens.student(browser, room.token, a);
	const nickname = (await pupil.locator('p', { hasText: '내 닉네임' }).locator('span.font-medium').innerText()).trim();
	expect(nickname.length).toBeGreaterThan(0);
	await expectNoEntry(pupil, '학생 수업 화면');

	// 조교가 열고, 학생이 답하고, 조교가 마감한다(AC29)
	await assistant.goto(`/assistant/${room.id}/live`);
	await expectNoEntry(assistant, '조교 수업 화면');
	await assistant.getByRole('tab', { name: '퀴즈' }).click();
	const items = assistant.getByRole('tabpanel', { name: '퀴즈' }).getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(items.nth(0).locator('[data-daily-badge]')).toHaveText('오늘의 퀴즈');
	await expect(assistant.getByRole('button', { name: /지정/ })).toHaveCount(0);
	await items.nth(0).getByRole('button', { name: '열기' }).click();
	await expect(pupil.getByRole('group', { name: '조교가 여는 퀴즈' })).toBeVisible(FAST);
	await pick(pupil, 'GET');
	await items.nth(0).getByRole('button', { name: '마감' }).click();
	await assistant.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await expect(items.nth(0).getByRole('button', { name: '마감', exact: true })).toHaveCount(0);
	await expectNoEntry(assistant, '조교 수업 화면(퀴즈 탭)');
	await assistant.goto(`/assistant/${room.id}/sessions/${today}`);
	await expectNoEntry(assistant, '조교 출석 화면');

	const before = await snapshot();
	expect(before.data.exemption_limit).toBe(2);

	// 조교: 직접 요청(조교 화면이 붙이는 X-Actor가 있든 없든)
	const list = attempts(room, today, spare);
	await denyFrom(assistant, room, list, '조교', { 'X-Actor': 'assistant' });
	await denyFrom(assistant, room, list, '조교(헤더 없음)');
	// 학생
	await denyFrom(pupil, room, list, '학생');

	// 주소를 직접 열어도 교수 화면이 아니고 점수·이름이 없다
	for (const [page, who] of [[assistant, '조교'], [pupil, '학생']] as const) {
		for (const tab of ['participation', 'settings']) {
			await page.goto(`/courses/${room.id}/${tab}`);
			await expect(page, who).toHaveURL(/\/login/);
			await expect(page.locator('body'), who).not.toContainText(/참여 점수 CSV|면제 횟수|최비밀|정비밀/);
		}
	}

	// 다른 교수(lee): 콜백에 code=lee를 직접 준다(e2e/server.py)
	const other = await screens.open(browser, { width: 1280, height: 800 });
	const started = await other.request.get('/api/auth/github/login', { maxRedirects: 0 });
	const state = new URL(started.headers()['location']).searchParams.get('state')!;
	await other.goto(`/api/auth/github/callback?code=lee&state=${state}`);
	await other.waitForURL('**/courses');
	expect((await (await other.request.get('/api/me')).json()).login).toBe('lee');
	await expectNoEntry(other, '다른 교수 강좌 목록');
	await expect(other.locator('body')).not.toContainText(room.name);
	await denyFrom(other, room, list, '다른 교수');
	for (const tab of ['participation', 'settings', `sessions/${today}`]) {
		await other.goto(`/courses/${room.id}/${tab}`);
		await expect(other.getByRole('alert')).toContainText('찾을 수 없습니다.');
		await expect(other.getByRole('button', { name: /CSV|면제|지정|저장/ })).toHaveCount(0);
		await expect(other.locator('body')).not.toContainText(/최비밀|정비밀|조교가 여는 퀴즈/);
	}

	// 로그인하지 않은 요청은 401이고 내용이 없다
	const anonymous = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE } });
	try {
		for (const a of list) expect((await anonymous.fetch(a.url, { method: a.method, data: a.data })).status()).toBe(401);
	} finally {
		await anonymous.dispose();
	}

	// 아무것도 바뀌지 않았다
	expect(await snapshot()).toEqual(before);

	// 조교가 연 퀴즈의 응답이 참여 탭에 센다. 닉네임은 없다(AC29, AC30)
	const teacher = await screens.professor(browser, '/courses');
	await openCourse(teacher, room.id, 'participation');
	await expectRow(teacher, a.no, [a.no, a.name, '1 / 1', '0', '0', '100점', '1 / 1', '100%']);
	await expectRow(teacher, b.no, [b.no, b.name, '0 / 1', '1', '1', '100점', '0 / 1', '0%']);
	await expect(teacher.locator('body')).not.toContainText(nickname);
	await expect(teacher.locator('body')).not.toContainText('닉네임');
});
