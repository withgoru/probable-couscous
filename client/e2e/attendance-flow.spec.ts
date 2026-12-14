import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScroll, noTransitions, tabTo, type FocusIssue } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, openMaterials, requestCode, student, typeCode, type Student } from './helpers';

// 003 T026: 출석 흐름 전체를 실제 서버와 실제 브라우저로 본다. 교수 화면, 프로젝터, 학생들을 서로 다른 컨텍스트로 연다.
// 1) 수업 시작 → 교수·프로젝터 같은 코드 → B 수기 요청 → 마감·다시 받기 → A 코드 출석 → B 승인 → 관리 페이지(직접 바꾸기, CSV)
// 2) 교수 수업 화면 없이 프로젝터 코드로 출석(C12) → 다시 받아도 그대로 → 마감 뒤 수업 화면에서 요청 → 거절
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const PROJECTOR = { width: 1920, height: 1080 };
const SLOT_MS = 15_000;

// 테스트가 연 컨텍스트는 끝날 때 닫는다(같은 브라우저를 다음 테스트 파일도 쓴다)
let contexts: BrowserContext[] = [];
test.afterEach(async () => {
	await Promise.all(contexts.map((c) => c.close()));
	contexts = [];
});

async function open(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
	const context = await browser.newContext({ viewport });
	contexts.push(context);
	return context.newPage();
}

async function studentPage(browser: Browser, token: string, s: Student): Promise<Page> {
	const page = await open(browser, PHONE);
	await requestCode(page, token, s.email);
	await typeCode(page, await lastCode(s.email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByText('입장했습니다')).toBeVisible();
	await noTransitions(page);
	return page;
}

async function professorPage(browser: Browser, path: string, viewport = LAPTOP): Promise<Page> {
	const page = await open(browser, viewport);
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return page;
}

async function classWithDeck(students: Student[], name: string, title: string) {
	const room = await classroomWith(students, name);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	return { ...room, sessionId: session.id as number };
}

/** 서버의 지금·다음 코드와, 이 컴퓨터 시계로 본 다음 경계 시각(요청 왕복의 가운데를 서버 시각으로 본다). */
async function serverCode(api: APIRequestContext, classroomId: number, sessionId: number) {
	const t0 = Date.now();
	const res = await api.get(`/api/classrooms/${classroomId}/sessions/${sessionId}/attendance/code`);
	const t1 = Date.now();
	expect(res.status(), await res.text()).toBe(200);
	const body = (await res.json()) as {
		current: { code: string; ends_at: string };
		next: { code: string };
		server_now: string;
	};
	const boundary = (t0 + t1) / 2 + (Date.parse(body.current.ends_at) - Date.parse(body.server_now));
	return { current: body.current.code, next: body.next.code, boundary };
}

const sleepUntil = (page: Page, at: number) => page.waitForTimeout(Math.max(0, at - Date.now()));

async function closeAttendance(prof: Page) {
	await prof.getByRole('button', { name: '출석 마감' }).click();
	await prof.getByRole('alertdialog').getByRole('button', { name: '출석 마감' }).click();
}

test('수업 시작부터 출석, 수기 요청 승인, 마감과 다시 받기, 관리 페이지까지 (AC2, AC5, AC6, AC8~AC12, AC14, AC17~AC19, AC21, AC24)', async ({
	browser
}) => {
	test.setTimeout(120_000);
	const a = student('att-a', '김철수', '20240001');
	const b = student('att-b', '이영희', '20240002');
	// 파일 이름에 쓰기 까다로운 글자를 넣는다(T025에서 넘김)
	const room = await classWithDeck([a, b], `출석 "흐름"; 100% ${Date.now()}`, '5주차 1회차');
	await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '6주차 1회차' } }); // 시작하지 않는 회차

	// 학생 둘은 수업 전에 들어와 기다린다
	const pa = await studentPage(browser, room.token, a);
	const pb = await studentPage(browser, room.token, b);

	// 수업 시작: 출석이 바로 열린다(AC2)
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/start`)).status()).toBe(200);
	const prof = await professorPage(browser, `/courses/${room.id}/live`);
	await expect(prof.getByRole('heading', { level: 1, name: '5주차 1회차' })).toBeVisible();
	const profCode = prof.getByTestId('attendance-code');
	await expect(profCode).toHaveText(/^\d{6}$/);
	await expect(prof.getByRole('progressbar', { name: '다음 코드까지 남은 시간' })).toBeVisible();
	await expect(prof.getByText(/\d+초 후 바뀜 · 출석 마감 \d+:\d{2}/)).toBeVisible();
	await expect(prof.getByText('출석 0 / 2', { exact: true })).toBeVisible(); // AC6

	// 프로젝터: 같은 코드의 카드가 오른쪽에 있고, 슬라이드는 카드에 가리지 않는다(AC8)
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, PROJECTOR);
	const projCode = projector.getByTestId('projector-code');
	const projCard = projector.getByRole('region', { name: '출석코드' });
	await expect(projector.getByText('15초마다 바뀝니다')).toHaveCount(0); // 010 AC3: 설명 줄이 없다
	await expect(projCode).toHaveText(/^\d{4,8}$/); // 자릿수에 의존하지 않는다
	const sameCode = async () => (await projCode.textContent()) === (await profCode.textContent());
	await expect.poll(sameCode).toBe(true);
	const stage = projector.locator('[data-stage]');
	const stageWidth = async () => (await stage.boundingBox())!.width;
	// 배너는 슬라이드 자리 안 오른쪽 위에 얹힌다(010 AC2, AC4). 사이드바는 열리지 않는다
	const besideCard = async () => {
		const box = (await stage.boundingBox())!;
		const b = (await projCard.boundingBox())!;
		return b.x >= box.x + box.width / 2 && b.x + b.width <= box.x + box.width && b.y >= box.y && b.y < box.y + box.height / 2;
	};
	await expect.poll(besideCard).toBe(true);

	// 코드가 바뀌는 경계: 바로 전에는 두 화면 모두 지금 코드, 경계 뒤 0.5초 안에는 둘 다 서버의 다음 코드(T026).
	// 흐린 코드(받기 실패 뒤 미리 받은 코드)는 정상으로 치지 않는다
	let codes = await serverCode(room.api, room.id, room.sessionId);
	if (codes.boundary - Date.now() < 2_000) {
		await sleepUntil(prof, codes.boundary + 1_000); // 너무 가까우면 그다음 경계를 본다
		codes = await serverCode(room.api, room.id, room.sessionId);
	}
	expect(codes.boundary - Date.now()).toBeLessThanOrEqual(SLOT_MS);
	await sleepUntil(prof, codes.boundary - 300);
	expect(await Promise.all([profCode.textContent(), projCode.textContent()])).toEqual([codes.current, codes.current]);
	await sleepUntil(prof, codes.boundary + 450);
	expect(await Promise.all([profCode.textContent(), projCode.textContent()])).toEqual([codes.next, codes.next]);
	await expect(profCode).toHaveAttribute('data-stale', 'false');
	await expect(projCode).toHaveAttribute('data-stale', 'false');

	// 결석인 학생은 수업 화면 대신 출석코드 단계를 본다(AC10). 390px에서 axe와 가로 넘침(T020에서 넘김)
	await expect(pa.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	await expect(pb.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	await expectNoAxeViolations(pb, '학생 출석코드 단계');
	await expectNoHorizontalScroll(pb, '학생 출석코드 단계');

	// B: 단계의 도움 카드에서 수기 출석 요청을 보낸다(AC17).
	// 보내는 동안에는 Escape로 닫히지 않는다(T022에서 넘김): 서버로 가는 요청을 잠시 붙잡는다
	await pb.getByRole('button', { name: '수기 출석 요청 보내기' }).click();
	const dialog = pb.getByRole('dialog', { name: '수기 출석 요청' });
	await expect(dialog.getByLabel('사유')).toBeFocused();
	await dialog.getByLabel('사유').fill('휴대폰 배터리가 없었습니다');
	await expectNoAxeViolations(pb, '수기 출석 요청 창');
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	await pb.route('**/attendance-requests', async (route) => {
		await held;
		await route.continue();
	});
	await dialog.getByRole('button', { name: '요청 보내기' }).click();
	await expect(dialog.getByRole('button', { name: '보내는 중…' })).toBeVisible();
	await pb.keyboard.press('Escape');
	await expect(dialog).toBeVisible();
	release();
	await expect(pb.getByText('요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.')).toBeVisible();
	await pb.unroute('**/attendance-requests');
	await expect(pb.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(prof.getByRole('button', { name: '수기 출석 요청 1' })).toBeVisible(); // AC18

	// 교수가 출석을 마감한다(확인을 거친다): 상자 대신 "출석 마감 · 출석 0 / 2", 프로젝터 카드가 사라진다(AC5, AC9)
	await closeAttendance(prof);
	await expect(prof.getByText('출석 마감 · 출석 0 / 2')).toBeVisible();
	await expect(profCode).toHaveCount(0);
	await expect(projCode).toHaveCount(0);
	await expect.poll(stageWidth).toBeGreaterThan(PROJECTOR.width * 0.95); // 슬라이드가 화면 가득으로 돌아온다
	// 단계에 있던 A는 수업 화면으로 가고 마감 안내를 본다(AC14)
	await expect(pa.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(pa.getByText('출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.')).toBeVisible();

	// 다시 받기: 새 코드로 다시 열리고 프로젝터 카드가 다시 나온다(AC5, AC9).
	// 수업 화면에 있던 A는 새로 고치지 않아도 단계로 바뀐다(AC11). 요청을 보낸 B는 바뀌지 않는다
	await prof.getByRole('button', { name: '출석 다시 받기' }).click();
	await expect(profCode).toHaveText(/^\d{6}$/);
	await expect(projCode).toHaveText(/^\d{4,8}$/);
	await expect.poll(sameCode).toBe(true);
	await expect.poll(besideCard).toBe(true);
	await expect(pa.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	await expect(pb.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(pb.getByRole('heading', { level: 1, name: '출석코드' })).toHaveCount(0);
	await expect(pb.getByRole('button', { name: '수기 출석 요청' })).toHaveCount(0); // 다시 보낼 수 없다(AC17)

	// 단계에 있는 동안 교수가 자료를 보낸다. 수업 화면으로 돌아오면 보여야 한다(T020에서 넘김)
	const sent = await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/items`, {
		data: { body: '오늘 실습 안내', client_key: 'att-e2e-1' }
	});
	expect(sent.status(), await sent.text()).toBe(201);

	// A: 키보드(Tab)로 코드 칸에 가서 교수 화면의 코드를 넣는다 → 성공 문구 없이 배지(010 AC21),
	// 교수 화면의 N이 바뀐다(AC6, AC12)
	const issues: FocusIssue[] = [];
	await tabTo(pa, pa.getByLabel('출석코드 6자리'), issues);
	expect(issues).toEqual([]);
	await pa.keyboard.type((await profCode.textContent())!);
	const pressed = Date.now();
	await pa.keyboard.press('Enter');
	await expect(prof.getByText('출석 1 / 2', { exact: true })).toBeVisible();
	expect(Date.now() - pressed).toBeLessThan(2_000); // AC6은 1초. CI 여유를 둔다
	await expect(pa.getByText('출석했습니다.', { exact: true })).toHaveCount(0); // 보이는 성공 문구가 없다(010 AC21)
	await expect(pa.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	await expect(pa.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await openMaterials(pa); // 처음 탭은 채팅(004 AC1)
	await expect(pa.getByRole('list', { name: '자료' })).toContainText('오늘 실습 안내');

	// 교수가 B의 요청을 승인하면 B에게 배지가 생기고 대기 요청이 사라진다(AC18, AC19)
	await prof.getByRole('button', { name: '수기 출석 요청 1' }).click();
	await prof.getByRole('button', { name: '승인: 이영희' }).click();
	await expect(pb.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	await expect(pb.getByText('요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.')).toHaveCount(0);
	await expect(prof.getByText('출석 2 / 2', { exact: true })).toBeVisible();
	await expect(prof.getByRole('button', { name: '수기 출석 요청 1' })).toHaveCount(0);
	await expect(pb.getByRole('button', { name: '수기 출석 요청' })).toHaveCount(0);

	// 이미 출석한 학생은 다시 받아도 그대로다(AC5, AC11): 마감 후 다시 받기 → 둘 다 수업 화면에 배지
	await closeAttendance(prof);
	await expect(prof.getByText('출석 마감 · 출석 2 / 2')).toBeVisible();
	await prof.getByRole('button', { name: '출석 다시 받기' }).click();
	await expect(profCode).toHaveText(/^\d{6}$/);
	for (const p of [pa, pb]) {
		await expect(p.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
		await expect(p.getByRole('heading', { level: 1, name: '출석코드' })).toHaveCount(0);
		await expect(p.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	}
	// 관리 페이지에서 결석으로 바꾼 학생이 단계로 가지 않고 수업 화면에 남도록(배지를 보려고) 마감해 둔다
	await closeAttendance(prof);
	await expect(prof.getByText('출석 마감 · 출석 2 / 2')).toBeVisible();

	// 관리 페이지(AC21, AC22): 상태 칸을 정확히 본다(행에는 "출석으로/결석으로 바꾸기" 버튼 글자도 있다)
	const admin = await professorPage(browser, `/courses/${room.id}/sessions/${room.sessionId}`);
	const card = admin.getByRole('region', { name: '출석 현황' });
	const statusOf = (name: string) =>
		card
			.getByRole('row', { name: new RegExp(name) })
			.getByRole('cell')
			.nth(2);
	await expect(card.getByText('출석 2 / 2')).toBeVisible();
	await expect(statusOf('김철수')).toHaveText('출석');
	await expect(statusOf('이영희')).toHaveText('출석 (수기)');

	// 코드로 출석한 A를 결석으로: 확인을 거친다. 교수 수업 화면의 수와 학생의 배지가 따라온다
	await card.getByRole('button', { name: '결석으로 바꾸기: 김철수' }).click();
	const confirm = admin.getByRole('alertdialog');
	await expect(confirm).toContainText('코드로 출석한 학생입니다. 결석으로 바꿀까요?');
	await confirm.getByRole('button', { name: '결석으로 바꾸기' }).click();
	await expect(statusOf('김철수')).toHaveText('결석');
	await expect(card.getByRole('button', { name: '출석으로 바꾸기: 김철수' })).toBeVisible();
	await expect(card.getByText('출석 1 / 2')).toBeVisible();
	await expect(prof.getByText('출석 마감 · 출석 1 / 2')).toBeVisible();
	await expect(pa.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(pa.locator('[data-attendance-badge]')).toHaveCount(0);

	// 다시 출석으로: 확인 없이 "출석 (수기)"가 되고 배지가 돌아온다
	await card.getByRole('button', { name: '출석으로 바꾸기: 김철수' }).click();
	await expect(admin.getByRole('alertdialog')).toHaveCount(0);
	await expect(statusOf('김철수')).toHaveText('출석 (수기)');
	await expect(card.getByText('출석 2 / 2')).toBeVisible();
	await expect(pa.locator('[data-attendance-badge]')).toHaveText('출석 완료');

	// 출석부 CSV(AC24): 한글 파일 이름, BOM, 시작한 회차만 칸(6주차는 없다), 이메일 없음
	await openCourse(admin, room.id, 'sessions'); // 출석부는 강좌 단위라 회차 탭 위쪽에 있다(009)
	const downloading = admin.waitForEvent('download');
	await admin.getByRole('button', { name: '출석부 내려받기(CSV)' }).click();
	const file = await downloading;
	expect(file.suggestedFilename()).toMatch(/^출석 _흐름_; 100% \d+ 출석부\.csv$/);
	const bytes = readFileSync((await file.path())!);
	expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
	const text = bytes.subarray(3).toString('utf8');
	expect(text.split('\r\n')).toEqual([
		'학번,이름,5주차 1회차,출석 횟수',
		'20240001,김철수,출석,1',
		'20240002,이영희,출석,1',
		''
	]);
	expect(text).not.toContain('@');
	await expect(admin.getByText('출석부 파일을 받았습니다.')).toBeVisible();
});

test('교수 수업 화면 없이 프로젝터 코드로 출석하고, 마감 뒤 요청은 거절할 수 있다 (C12, AC5, AC11, AC14, AC17, AC19)', async ({
	browser
}) => {
	test.setTimeout(90_000);
	const c = student('att-c', '박민수', '20240003');
	const d = student('att-d', '최지우', '20240004');
	const room = await classWithDeck([c, d], `출석 거절 ${Date.now()}`, '7주차 1회차');
	const control = (action: 'close' | 'reopen') =>
		room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/attendance/${action}`);
	const pc = await studentPage(browser, room.token, c);
	const pd = await studentPage(browser, room.token, d);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${room.sessionId}/start`)).status()).toBe(200);

	// 교수 수업 화면은 열지 않는다. 프로젝터만 있어도 학생은 출석한다(C12: 교수 연결과 상관없이 서버가 판단)
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, PROJECTOR);
	const projCode = projector.getByTestId('projector-code');
	await expect(projCode).toHaveText(/^\d{4,8}$/);
	await expect(pc.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	await pc.getByLabel('출석코드 6자리').fill((await projCode.textContent())!);
	await pc.getByRole('button', { name: '출석하기' }).click();
	await expect(pc.getByText('출석했습니다.', { exact: true })).toHaveCount(0); // 보이는 성공 문구가 없다(010 AC21)
	await expect(pc.locator('[data-attendance-badge]')).toHaveText('출석 완료');

	// 다시 받아도 이미 출석한 C는 그대로, 결석인 D는 다시 단계로 간다(AC5, AC11)
	expect((await control('close')).status()).toBe(200);
	await expect(projCode).toHaveCount(0);
	await expect(pd.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	expect((await control('reopen')).status()).toBe(200);
	await expect(projCode).toHaveText(/^\d{4,8}$/);
	await expect(pd.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	await expect(pc.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(pc.getByRole('heading', { level: 1, name: '출석코드' })).toHaveCount(0);
	await expect(pc.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	expect((await control('close')).status()).toBe(200);

	// 마감 뒤 D는 수업 화면의 수기 출석 요청을 키보드로 연다(AC14, AC17)
	await expect(pd.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	const openButton = pd.getByRole('button', { name: '수기 출석 요청' });
	await openButton.focus();
	await pd.keyboard.press('Enter');
	const dialog = pd.getByRole('dialog', { name: '수기 출석 요청' });
	await expect(dialog.getByLabel('사유')).toBeFocused();
	// Escape로 닫으면 연 버튼으로 초점이 돌아온다(T022에서 넘김)
	await pd.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(openButton).toBeFocused();
	await pd.keyboard.press('Enter');
	await expect(dialog.getByLabel('사유')).toBeFocused();
	await pd.keyboard.type('지각했습니다');
	await dialog.getByRole('button', { name: '요청 보내기' }).click();
	await expect(pd.getByText('요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.')).toBeVisible();
	await expect(openButton).toHaveCount(0);

	// 교수가 거절한다(AC19): 학생에게 안내, 다시 보낼 수 없고 배지도 없다
	const prof = await professorPage(browser, `/courses/${room.id}/live`);
	await expect(prof.getByText('출석 마감 · 출석 1 / 2')).toBeVisible();
	await prof.getByRole('button', { name: '수기 출석 요청 1' }).click();
	await prof.getByRole('button', { name: '거절: 최지우' }).click();
	await expect(pd.getByText('수기 출석 요청이 받아들여지지 않았습니다. 교수님께 직접 말씀해 주세요.')).toBeVisible();
	await expect(pd.getByRole('button', { name: '수기 출석 요청' })).toHaveCount(0);
	await expect(prof.getByRole('button', { name: '수기 출석 요청 1' })).toHaveCount(0);
	await expect(prof.getByText('출석 마감 · 출석 1 / 2')).toBeVisible(); // 거절은 수를 바꾸지 않는다
	await expect(pd.locator('[data-attendance-badge]')).toHaveCount(0);
	await expectNoAxeViolations(pd, '거절 안내가 있는 학생 수업 화면');
});
