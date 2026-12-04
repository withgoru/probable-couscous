import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T018: 실제 서버로 교수 수업 화면의 채팅 탭을 연다(노트북 1280×800, T013 배치).
// 학생 글은 저장되는 순간 나타나고 "N초 뒤 공개"가 줄어들다 사라진다(AC13). 탭 이름의 N, 모드 줄, AC19 안내(AC12, AC19)
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T018/', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const NOTICE = '학생에게는 닉네임으로만 보입니다. 이 화면에도 실명은 표시되지 않으며, 신원 조회는 관리 페이지에서만 가능합니다.';

test.use({ viewport: LAPTOP });

async function openLive(page: Page, id: number) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(`/courses/${id}/live`);
	await noTransitions(page);
}

test('학생 글이 저장되는 순간 교수 채팅 탭에 나타나고 공개 대기 초가 줄어들다 사라진다 (004 AC12, AC13, AC19)', async ({ browser }) => {
	test.setTimeout(90_000);
	const yoon = student('prof-chat');
	const room = await classroomWith([yoon], `교수 채팅 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '15주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;

	// 교수가 먼저 몇 글을 쓴다(교수 글은 공개 대기가 없고 속도 제한도 없다)
	for (const body of ['오늘은 3장을 봅니다.', '질문은 채팅으로 남겨 주세요.', '실습 파일은 자료 탭에 있습니다.']) {
		const r = await room.api.post(chatUrl, { data: { body, client_key: `${body}-${Date.now()}` } });
		expect(r.status(), await r.text()).toBe(201);
	}

	const teacher = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(teacher, room.id);
	const chatTab = teacher.getByRole('tab', { name: /^채팅/ });
	await expect(chatTab).toHaveAttribute('aria-selected', 'true');
	await expect(chatTab).toHaveText(/채팅\s*3/);
	const log = teacher.getByRole('log', { name: '채팅' });
	await expect(log).toContainText('오늘은 3장을 봅니다.');
	await expect(teacher.locator('[data-chat-mode]')).toContainText('자유 모드');
	await expect(teacher.getByText(NOTICE)).toBeVisible();

	// 학생이 입장해 글을 쓴다(출석 단계에서도 쓸 수 있다: 화면 대신 요청으로 보낸다)
	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, yoon.email);
	await typeCode(pupil, await lastCode(yoon.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(pupil.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible(); // 결석인 채 출석 단계
	const sent = await pupil.request.post(chatUrl, {
		headers: { Origin: new URL(pupil.url()).origin }, // 서버는 다른 출처의 쓰기를 받지 않는다
		data: { body: '3장 예제가 안 돌아가요', client_key: `q-${Date.now()}` }
	});
	expect(sent.status(), await sent.text()).toBe(201);
	const nickname: string = (await sent.json()).message.nickname;
	expect(nickname).toBeTruthy();

	const row = log.locator('li', { hasText: '3장 예제가 안 돌아가요' });
	await expect(row).toBeVisible({ timeout: 1_000 }); // 저장되는 순간(AC13)
	await expect(row).toContainText(/[1-5]초 뒤 공개/);
	await expect(row).toContainText(nickname); // 학생 글에는 닉네임이 보인다
	await expect(chatTab).toHaveText(/채팅\s*4/);
	await teacher.screenshot({ path: `${SHOTS}professor-1280x800-attendance-open-pending.png` });
	await expectNoAxeViolations(teacher, '교수 채팅 탭(출석 받는 중)');
	await expect(row).not.toContainText('초 뒤 공개', { timeout: 7_000 }); // 5초 뒤 사라진다
	// 학번·이름·이메일이 화면 어디에도 없다(AC19)
	const text = await teacher.locator('body').innerText();
	expect(text).not.toContain(yoon.email);
	expect(text).not.toContain(yoon.name);
	expect(text).not.toContain(yoon.no);

	// 출석을 닫으면 오른쪽 카드가 위로 올라가 글이 더 보인다(T013 배치)
	await skipAttendance(room.api, room.id, session.id);
	await expect(teacher.getByText(/^출석 마감 · 출석 \d+ \/ \d+$/)).toBeVisible(); // 출석 상자 대신 한 줄(003)
	await teacher.screenshot({ path: `${SHOTS}professor-1280x800-attendance-closed.png` });

	// 읽기 전용으로 바꾸면 모드 줄이 경고색이 된다
	const settings = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/chat-settings`, { data: { read_only: true } });
	expect(settings.ok()).toBe(true);
	await expect(teacher.locator('[data-chat-mode]')).toContainText('읽기 전용');
	await expectNoAxeViolations(teacher, '교수 채팅 탭(읽기 전용)');
	await teacher.screenshot({ path: `${SHOTS}professor-1280x800-read-only.png` });

	// 마우스로 탭을 누른 뒤에도 발표용 리모컨의 →는 탭을 바꾸지 않고 슬라이드를 넘긴다(리뷰)
	const live = async () => (await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).json();
	const before = (await live()).current;
	await chatTab.click();
	await teacher.keyboard.press('ArrowRight');
	await expect.poll(async () => (await live()).current).not.toEqual(before);
	await expect(chatTab).toHaveAttribute('aria-selected', 'true');
});
