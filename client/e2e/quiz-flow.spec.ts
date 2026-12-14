import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 005 T023: 퀴즈 흐름 전체를 한 번에. 교수 화면(실제로 누른다), 프로젝터, 학생 둘(A, B)이 함께 돈다.
// 이미 따로 보는 것(T015~T022의 E2E)을 되풀이하지 않고, 여러 화면이 함께 있을 때만 보이는 것을 본다:
// 관리 페이지에서 만든 퀴즈가 수업 중인 교수 화면에 저절로 나타남(AC1), 열기→세 화면의 카드(AC16, AC21), 응답 수(AC9, AC29),
// 마감→입력 막힘(AC10), 결과 보이기→학생 맞음·틀림과 프로젝터 결과가 같은 값(AC19, AC22, AC24), 내리기(AC13, AC23), 단답,
// 끊겼다 붙을 때 닫는 동안 바뀐 상태와 내 답을 되찾음(오류 표, 화면을 새로 열어 서버 값만으로 다시 확인), 교수 연결 끊김, 수업 끝(AC11).
// 단답 묶음의 개수 표시(AC15)와 한 번에 하나만 열림(AC4)은 T016·T017·T019 E2E가 본다. 여기서는 되풀이하지 않는다
// 출석코드 단계에서는 학생 퀴즈 카드가 없다(AC16 차이, T020 노트). 그래서 학생이 들어오기 전에 출석을 닫는다
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../docs/specs/005-quiz-min/notes/T023/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P1080 = { width: 1920, height: 1080 };
const PHONE = { width: 390, height: 844 };
const FAST = { timeout: 1_000 }; // "1초 안에"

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
async function professorPage(browser: Browser, path: string, viewport: { width: number; height: number }, control = false) {
	const page = await open(browser, viewport);
	const sockets = control ? await controlSockets(page) : null;
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return { page, sockets };
}
async function enter(browser: Browser, token: string, who: ReturnType<typeof student>, control = false) {
	const page = await open(browser, PHONE);
	const sockets = control ? await controlSockets(page) : null;
	await requestCode(page, token, who.email);
	await typeCode(page, await lastCode(who.email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await noTransitions(page);
	return { page, sockets };
}
/** 학생 카드에서 고르고 답 내기·답 바꾸기를 누른다. 내 답 표시가 붙으면 서버에 들어간 것이다. */
async function pick(page: Page, label: string) {
	const card = page.locator('[data-quiz-card]');
	await card.getByText(label, { exact: true }).click();
	await card.getByRole('button', { name: /^답 (내기|바꾸기)$/ }).click();
	await expect(card.getByRole('radio', { name: new RegExp(`^${label}.*내 답`) })).toBeChecked();
}
// 정답률 구간("25% 미만", "25~50%", "50~75%", "75% 이상"). 뒤에 다른 글이 붙어 있어도 구간만 뽑는다
const band = (text: string) => /정답률\s*(\d+% (?:미만|이상)|\d+~\d+%)/.exec(text.replace(/\s+/g, ' '))?.[1] ?? null;

test('교수 화면·프로젝터·학생 둘이 함께: 만들기→열기→답→마감→결과→내리기, 단답, 끊겼다 붙음, 수업 끝 (005 T023)', async ({ browser }) => {
	test.setTimeout(240_000);
	const a = student('qflow-a', '한지민', '20241111');
	const b = student('qflow-b', '이서준', '20242222');
	const room = await classroomWith([a, b], `퀴즈 흐름 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '7주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const base = `/api/classrooms/${room.id}/sessions/${session.id}/quizzes`;
	const quizzes = async () => (await (await room.api.get(base)).json()).quizzes as { id: number; state: string; prompt: string }[];

	// 교수 수업 화면과 프로젝터를 먼저 연다. 퀴즈는 아직 없다
	const teacherView = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP, true);
	const teacher = teacherView.page;
	const projector = (await professorPage(browser, `/courses/${room.id}/projector`, P1080)).page;
	await teacher.getByRole('tab', { name: '퀴즈' }).click();
	const panel = teacher.getByRole('tabpanel', { name: '퀴즈' });
	const items = panel.getByRole('list', { name: '퀴즈 목록' }).locator(':scope > li');
	await expect(items).toHaveCount(0);

	// 1) 관리 페이지에서 객관식과 단답을 만들면, 수업 화면을 새로 고치지 않아도 퀴즈 탭에 나타난다(AC1)
	const admin = (await professorPage(browser, `/courses/${room.id}/sessions/${session.id}`, LAPTOP)).page;
	const adminCard = admin.locator('section', { has: admin.getByRole('heading', { name: '퀴즈', exact: true }) });
	await adminCard.getByRole('button', { name: '퀴즈 만들기' }).click();
	const form = adminCard.getByRole('form', { name: '새 퀴즈' });
	await form.getByRole('textbox', { name: '문제' }).fill('안전한 HTTP 메서드는?');
	await form.getByRole('textbox', { name: '선택지 1' }).fill('GET');
	await form.getByRole('textbox', { name: '선택지 2' }).fill('POST');
	await form.getByRole('radio', { name: /^1\. GET$/ }).check();
	await form.getByRole('button', { name: '저장' }).click();
	await expect(items).toHaveCount(1);
	await expect(items.nth(0)).toContainText('안전한 HTTP 메서드는?');
	await expect(items.nth(0)).toContainText('준비됨');
	await adminCard.getByRole('button', { name: '퀴즈 만들기' }).click();
	const shortForm = adminCard.getByRole('form', { name: '새 퀴즈' });
	await shortForm.getByRole('radio', { name: '단답' }).check();
	await shortForm.getByRole('textbox', { name: '문제' }).fill('우리나라의 수도는?');
	await shortForm.getByRole('button', { name: '저장' }).click();
	await expect(items).toHaveCount(2);
	await expect(items.nth(1)).toContainText('단답');

	// 학생 둘이 들어온다. B는 연결을 끊었다 붙일 수 있게 준비해 둔다
	const A = (await enter(browser, room.token, a)).page;
	const bEntry = await enter(browser, room.token, b, true);
	const B = bEntry.page;
	const bSockets = bEntry.sockets!;
	const cardA = A.locator('[data-quiz-card]');
	const cardB = B.locator('[data-quiz-card]');
	const cardP = projector.getByRole('region', { name: '퀴즈' });
	await expect(cardA).toHaveCount(0);
	await expect(cardP).toHaveCount(0);

	// 2) 교수가 열면 세 화면에 1초 안에 카드가 나타난다(AC16, AC21)
	await items.nth(0).getByRole('button', { name: '열기' }).click();
	await expect(cardA.getByRole('group', { name: '안전한 HTTP 메서드는?' })).toBeVisible(FAST);
	await expect(cardB.getByRole('group', { name: '안전한 HTTP 메서드는?' })).toBeVisible(FAST);
	await expect(cardP).toBeVisible(FAST);
	await expect(projector.locator('aside[data-attendance-sidebar]:not([hidden])')).toHaveCount(1); // 사이드바가 생긴다(AC21)
	await expect(cardP).toContainText('응답 0명');
	await expect(cardP).not.toContainText(/정답|%/); // 열린 동안 정답·분포는 학생과 프로젝터에 없다(AC20)
	await expect(cardA).not.toContainText(/정답|%|\d+명/); // 열린 동안 학생 카드에 정답·분포·응답 수가 없다(AC20)
	await expect(items.nth(0)).toContainText('응답 0명 / 접속 2명');
	await projector.screenshot({ path: `${SHOTS}01-open-projector.png` });

	// 3) A가 답하고 바꾸고, B가 답한다. 교수 화면의 응답 수는 2명이다(A의 바꾸기는 한 명으로 센다, AC9, AC29)
	await pick(A, 'GET');
	await expect(items.nth(0)).toContainText('응답 1명 / 접속 2명', FAST);
	await pick(A, 'POST'); // 바꾸기: 정답이 아닌 쪽
	await pick(B, 'GET');
	await expect(items.nth(0)).toContainText('응답 2명 / 접속 2명', FAST);
	await expect(cardP).toContainText('응답 2명', FAST);
	await expect(panel).not.toContainText(/한지민|이서준/); // 누가 냈는지는 없다(AC14)
	await expect(cardB).not.toContainText(/\d+명/); // 학생 화면에는 응답 수가 없다(AC20)
	await teacher.screenshot({ path: `${SHOTS}02-open-professor.png` });

	// 4) 마감하면 학생 입력이 막힌다(AC10). 결과를 보이기 전에는 정답·분포가 없다
	await items.nth(0).getByRole('button', { name: '마감' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	for (const card of [cardA, cardB]) {
		await expect(card.locator('[data-quiz-status]')).toHaveText('퀴즈가 마감되었습니다.', FAST);
		await expect(card.getByRole('button', { name: /^답 (내기|바꾸기)$/ })).toHaveAttribute('aria-disabled', 'true');
		await expect(card).not.toContainText(/정답|맞았습니다|틀렸습니다/);
	}
	await expect(cardP).toContainText('마감되었습니다', FAST);
	await expect(cardP).not.toContainText(/정답|%/);
	await expect(cardA.getByRole('radio', { name: /^POST.*내 답/ })).toBeChecked(); // 마감 카드에 내 최종 답이 남는다(AC18)

	// 5) 결과 보이기: A는 틀렸고 B는 맞았다. 프로젝터는 같은 값(AC19, AC22, AC24)
	await items.nth(0).getByRole('button', { name: '결과 보이기' }).click();
	await expect(cardA.locator('[data-quiz-verdict]')).toHaveText('틀렸습니다', FAST);
	await expect(cardB.locator('[data-quiz-verdict]')).toHaveText('맞았습니다', FAST);
	for (const card of [cardA, cardB, cardP]) {
		await expect(card.locator('[data-quiz-correct]')).toHaveText('정답: GET', FAST);
		await expect(card).toContainText('응답이 10명 미만이라 선택지 분포는 보이지 않습니다.');
		await expect(card.locator('[data-bar]')).toHaveCount(0);
	}
	await expect(cardA).toContainText('내 답: POST');
	await expect(cardB).toContainText('내 답: GET');
	// 같은 값: 정답률 구간이 세 화면에서 같다
	const bands = await Promise.all([cardA, cardB, cardP].map(async (c) => band((await c.textContent()) ?? '')));
	expect(bands[0]).not.toBeNull();
	expect(new Set(bands).size).toBe(1);
	await expect(cardA).not.toContainText(/응답 \d+명/); // 객관식 결과에 학생은 인원을 보지 않는다(AC20)
	await expect(cardP).toContainText('응답 2명'); // 프로젝터는 인원을 보인다(T011)
	await expect(cardP.locator('button, input, a')).toHaveCount(0); // 조작 없음(AC24)
	await A.screenshot({ path: `${SHOTS}03-result-student-wrong.png` });
	await projector.screenshot({ path: `${SHOTS}04-result-projector.png` });

	// 6) 내리면 세 화면의 카드가 1초 안에 사라진다. 프로젝터 사이드바도 사라진다(AC13, AC23)
	await items.nth(0).getByRole('button', { name: '내리기' }).click();
	for (const card of [cardA, cardB, cardP]) await expect(card).toHaveCount(0, FAST);
	await expect(projector.locator('aside[data-attendance-sidebar]:not([hidden])')).toHaveCount(0);
	await items.nth(0).getByRole('button', { name: '결과 보이기' }).click(); // 내린 퀴즈도 다시 보인다
	await expect(cardP.locator('[data-quiz-correct]')).toHaveText('정답: GET', FAST);
	await expect(cardB.locator('[data-quiz-verdict]')).toHaveText('맞았습니다', FAST);

	// 7) 단답을 한 번: 학생은 응답 인원과 내 답만, 프로젝터는 응답 인원만(AC15, AC19, AC22)
	await items.nth(1).getByRole('button', { name: '열기' }).click();
	await expect(cardA.getByRole('textbox', { name: '우리나라의 수도는?' })).toBeVisible(FAST);
	await expect(cardP).toBeVisible(FAST);
	await expect(cardA).not.toContainText('맞았습니다');
	await cardA.getByRole('textbox', { name: '우리나라의 수도는?' }).fill('서울');
	await cardA.getByRole('button', { name: '답 내기' }).click();
	await expect(cardA.locator('[data-quiz-mine]')).toContainText('서울');
	await cardB.getByRole('textbox', { name: '우리나라의 수도는?' }).fill('부산');
	await cardB.getByRole('button', { name: '답 내기' }).click();
	await expect(cardB.locator('[data-quiz-mine]')).toContainText('부산');
	await expect(items.nth(1)).toContainText('응답 2명 / 접속 2명', FAST);
	await expect(items.nth(1).getByRole('group', { name: '들어온 답' })).toContainText('서울'); // 답 글은 교수 화면에만(C4)
	await items.nth(1).getByRole('button', { name: '마감' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await items.nth(1).getByRole('button', { name: '결과 보이기' }).click();
	await expect(cardA).toContainText('응답 2명', FAST);
	await expect(cardA).toContainText('내 답: 서울');
	await expect(cardA).not.toContainText('부산');
	await expect(cardB).toContainText('내 답: 부산');
	await expect(cardB).not.toContainText('서울');
	await expect(cardP).toContainText('응답 2명', FAST);
	expect(((await cardP.textContent()) ?? '').match(/응답 2명/g)).toHaveLength(1);
	await expect(cardP).not.toContainText(/서울|부산/);
	for (const card of [cardA, cardB, cardP]) await expect(card.locator('[data-quiz-correct], [data-quiz-verdict], [data-bar]')).toHaveCount(0);
	await items.nth(1).getByRole('button', { name: '내리기' }).click();
	for (const card of [cardA, cardB, cardP]) await expect(card).toHaveCount(0, FAST);

	// 8) B가 끊겨 있는 동안 퀴즈를 열면, 다시 붙을 때 열린 퀴즈가 보인다(오류 표 "끊긴 동안 열린 퀴즈도 보인다")
	const third = await room.api.post(base, { data: { kind: 'choice', prompt: '멱등하지 않은 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 1 } });
	expect(third.status()).toBe(201);
	await expect(items).toHaveCount(3);
	await bSockets.drop();
	await expect(B.locator('[data-connection]')).toContainText('연결이 끊겼습니다. 다시 연결하는 중…');
	await items.nth(2).getByRole('button', { name: '열기' }).click();
	await expect(cardA.getByRole('group', { name: '멱등하지 않은 메서드는?' })).toBeVisible(FAST);
	await expect(cardB).toHaveCount(0); // 끊긴 B에는 아직 없다
	await bSockets.restore();
	await expect(cardB.getByRole('group', { name: '멱등하지 않은 메서드는?' })).toBeVisible({ timeout: 25_000 });
	await expect(B.locator('[data-connection]')).not.toContainText('연결이 끊겼습니다');

	// 9) B가 답한 뒤 끊기고, 그동안 교수가 마감하고 결과를 보인다. 다시 붙으면 닫힘·결과·내 답이 서버 값으로 돌아온다(오류 표)
	await pick(B, 'POST'); // 정답
	await pick(A, 'GET'); // 오답(A는 끊기지 않는다)
	await expect(items.nth(2)).toContainText('응답 2명 / 접속 2명', FAST);
	await bSockets.drop();
	await expect(B.locator('[data-connection]')).toContainText('연결이 끊겼습니다. 다시 연결하는 중…');
	await expect(cardB.getByRole('button', { name: /^답 (내기|바꾸기)$/ })).toHaveAttribute('aria-disabled', 'true'); // 끊긴 동안 쓸 수 없다
	await items.nth(2).getByRole('button', { name: '마감' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '마감' }).click();
	await items.nth(2).getByRole('button', { name: '결과 보이기' }).click();
	await expect(cardA.locator('[data-quiz-verdict]')).toHaveText('틀렸습니다', FAST);
	await expect(cardB.locator('[data-quiz-verdict]')).toHaveCount(0); // 끊긴 B는 아직 모른다
	await bSockets.restore();
	await expect(cardB.locator('[data-quiz-verdict]')).toHaveText('맞았습니다', { timeout: 25_000 });
	await expect(cardB).toContainText('내 답: POST');
	await expect(cardB.locator('[data-quiz-correct]')).toHaveText('정답: POST');
	await B.screenshot({ path: `${SHOTS}05-b-restored.png` });
	// 서버가 내 답을 돌려주는지 따로 본다: 화면을 새로 열면 서버 값만으로 그려진다(기억해 둔 값이 아니다)
	await B.reload();
	await noTransitions(B);
	await expect(cardB.locator('[data-quiz-verdict]')).toHaveText('맞았습니다', { timeout: 25_000 });
	await expect(cardB).toContainText('내 답: POST');
	await expect(cardB.locator('[data-quiz-correct]')).toHaveText('정답: POST');

	// 10) 교수 연결이 끊기면 퀴즈 버튼을 쓸 수 없고 학생은 계속 답한다. 다시 붙으면 지금 상태가 나타난다(오류 표)
	await items.nth(2).getByRole('button', { name: '내리기' }).click();
	for (const card of [cardA, cardB, cardP]) await expect(card).toHaveCount(0, FAST);
	const fourth = (await (await room.api.post(base, { data: { kind: 'choice', prompt: '가장 알맞은 것은?', choices: ['가', '나'], correct: 0 } })).json()).quiz as { id: number };
	await expect(items).toHaveCount(4);
	await items.nth(3).getByRole('button', { name: '열기' }).click();
	await expect(cardA.getByRole('group', { name: '가장 알맞은 것은?' })).toBeVisible(FAST);
	await expect(items.nth(3)).toContainText('열림'); // 교수 화면이 열림을 받은 뒤에 끊는다
	await teacherView.sockets!.drop();
	await expect(teacher.locator('#offline-notice')).toContainText('연결이 끊겼습니다'); // 안내가 있고, 퀴즈 버튼이 그 안내를 가리킨다(오류 표)
	await expect(items.nth(3).getByRole('button', { name: '마감' })).toHaveAttribute('aria-describedby', /offline-notice/);
	await expect(items.nth(3).getByRole('button', { name: '마감' })).toHaveAttribute('aria-disabled', 'true');
	await pick(A, '가'); // 학생은 계속 답한다
	await teacherView.sockets!.restore();
	await expect(items.nth(3)).toContainText('응답 1명 / 접속 2명', { timeout: 25_000 });
	await expect(items.nth(3).getByRole('button', { name: '마감' })).toHaveAttribute('aria-disabled', 'false');

	// 11) 수업을 끝내면 열려 있던 퀴즈가 마감되고, 결과는 학생과 프로젝터에 나가지 않는다(AC11)
	await teacher.getByRole('button', { name: '수업 종료' }).click();
	await teacher.getByRole('alertdialog').getByRole('button', { name: '수업 종료' }).click();
	await expect(teacher).toHaveURL(new RegExp(`/courses/${room.id}/sessions/[0-9]+$`));
	const list = await quizzes();
	expect(list.find((q) => q.id === fourth.id)!.state).toBe('closed');
	for (const phone of [A, B]) {
		await expect(phone.locator('p:not([data-class-status])', { hasText: '수업이 끝났습니다.' })).toBeVisible();
		await expect(phone.locator('[data-quiz-card]')).toHaveCount(0);
		await expect(phone.locator('body')).not.toContainText(/정답|맞았습니다|틀렸습니다/);
	}
	await expect(projector.getByText('수업이 끝났습니다.')).toBeVisible();
	await expect(cardP).toHaveCount(0);
	await expect(projector.locator('body')).not.toContainText(/정답|%/);
});
