import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T018: 실제 서버로 교수 수업 화면의 채팅 탭을 연다(노트북 1280×800, T013 배치).
// 학생 글은 저장되는 순간 나타나고 "N초 뒤 공개"가 줄어들다 사라진다(AC13). 탭 이름의 N, 모드 줄, AC19 안내(AC12, AC19)
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const SHOTS = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T018/', import.meta.url));
const SHOTS_T019 = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T019/', import.meta.url));
const SHOTS_T020 = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T020/', import.meta.url));
const SHOTS_T021 = fileURLToPath(new URL('../../docs/specs/004-chat-identity/notes/T021/', import.meta.url));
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
	const settings = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/chat-settings`, { data: { mode: 'read_only' } });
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

// 004 T019: 교수가 글을 숨기고 복원한다(키보드로). 다른 학생 화면에서 1초 안에 사라지고, 공개 대기 중에 숨긴 글은 한 번도
// 나타나지 않으며, 복원하면 원래 자리(시각 순서)로 돌아온다(AC15, AC16, AC18). 쓴 학생에게는 숨김 안내(AC17)
test('교수가 숨기면 다른 학생 화면에서 바로 사라지고, 대기 중에 숨긴 글은 한 번도 나오지 않으며, 복원하면 제자리로 돌아온다 (004 AC15, AC16, AC18)', async ({ browser }) => {
	test.setTimeout(120_000);
	const han = student('hide-author');
	const lee = student('hide-viewer', '이영희', '20240002');
	const room = await classroomWith([han, lee], `교수 숨김 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '16주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;

	const teacher = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(teacher, room.id);
	const tlog = teacher.getByRole('log', { name: '채팅' });

	const enter = async (who: ReturnType<typeof student>) => {
		const page = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
		await requestCode(page, room.token, who.email);
		await typeCode(page, await lastCode(who.email));
		await page.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(page.getByRole('log', { name: '채팅' })).toBeVisible();
		return page;
	};
	const author = await enter(han);
	const viewer = await enter(lee);
	const vlog = viewer.getByRole('log', { name: '채팅' });
	const alog = author.getByRole('log', { name: '채팅' });
	// 다른 학생 화면에 한 번이라도 나타난 글을 기록한다(공개 대기 중에 숨긴 글이 한 번도 나오지 않는지 본다)
	await viewer.evaluate(() => {
		const seen = new Set<string>();
		(window as unknown as { __seen: Set<string> }).__seen = seen;
		new MutationObserver(() => {
			for (const p of document.querySelectorAll('[role="log"] li')) seen.add(p.textContent ?? '');
		}).observe(document.body, { subtree: true, childList: true, characterData: true });
	});
	const seenOnViewer = (text: string) =>
		viewer.evaluate((t) => [...(window as unknown as { __seen: Set<string> }).__seen].some((s) => s.includes(t)), text);

	// 쓴 학생 화면에서 보낸다(그래야 본인 화면이 제 글로 안다, AC17)
	const post = async (body: string) => {
		const box = author.getByRole('textbox', { name: '채팅 입력' });
		const sent = author.waitForResponse((r) => r.url().endsWith(chatUrl) && r.request().method() === 'POST');
		await box.fill(body);
		await box.press('Enter');
		const r = await sent;
		expect(r.status(), await r.text()).toBe(201);
		return (await r.json()).message as { id: number; nickname: string };
	};

	// 1) 공개된 글을 키보드로 숨긴다: 확인 없이 바로, 초점은 복원으로
	const first = await post('먼저 쓴 글');
	await expect(vlog).toContainText('먼저 쓴 글', { timeout: 8_000 });
	await post('나중 쓴 글');
	await expect(vlog).toContainText('나중 쓴 글', { timeout: 8_000 });
	await teacher.getByRole('button', { name: `숨김: ${first.nickname}, 먼저 쓴 글` }).focus();
	await teacher.keyboard.press('Enter');
	await expect(teacher.getByRole('button', { name: `복원: ${first.nickname}, 먼저 쓴 글` })).toBeFocused();
	await expect(tlog).toContainText(`숨김 처리됨 · ${first.nickname}`);
	await expect(tlog).toContainText('학생에게 보이지 않습니다. 원문은 보존됩니다.');
	await expect(vlog).not.toContainText('먼저 쓴 글', { timeout: 1_000 }); // 1초 안에 사라진다(AC16)
	await expect(alog).toContainText('이 글이 숨겨졌습니다.', { timeout: 1_000 }); // 쓴 학생에게는 안내(AC17)

	// 2) 공개 대기 중에 숨긴 글은 다른 학생에게 한 번도 나타나지 않는다(AC16)
	await post('대기 중 숨길 글');
	const pendingRow = tlog.locator('li', { hasText: '대기 중 숨길 글' });
	await expect(pendingRow).toContainText(/초 뒤 공개/);
	await teacher.getByRole('button', { name: `숨김: ${first.nickname}, 대기 중 숨길 글` }).click();
	await expect(teacher.getByRole('button', { name: `복원: ${first.nickname}, 대기 중 숨길 글` })).toBeVisible();
	await expect(tlog).not.toContainText(/초 뒤 공개/); // 숨긴 글은 남은 초를 세지 않는다
	await viewer.waitForTimeout(6_500); // 공개 시각이 지난다
	expect(await seenOnViewer('대기 중 숨길 글')).toBe(false);

	// 원문 펼치기(AC15), 스크린숏, axe
	const opener = tlog.getByRole('button', { name: '원문 보기' }).first();
	await opener.click();
	await expect(opener).toHaveAttribute('aria-expanded', 'true');
	await expect(tlog).toContainText('먼저 쓴 글');
	await teacher.screenshot({ path: `${SHOTS_T019}professor-1280x800-hidden.png` });
	await expectNoAxeViolations(teacher, '교수 채팅 탭(숨긴 글)');

	// 3) 복원: 공개된 뒤 숨긴 글은 원래 자리(시각 순서)로, 대기 중 숨긴 글은 그때 처음 공개된다(AC18)
	await teacher.getByRole('button', { name: `복원: ${first.nickname}, 먼저 쓴 글` }).click();
	await expect(teacher.getByRole('button', { name: `숨김: ${first.nickname}, 먼저 쓴 글` })).toBeFocused();
	await expect(vlog).toContainText('먼저 쓴 글', { timeout: 1_000 });
	await expect(alog).toContainText('먼저 쓴 글', { timeout: 1_000 });
	const ORDER = ['먼저 쓴 글', '나중 쓴 글', '대기 중 숨길 글', '곧 복원할 글'];
	const order = async () =>
		(await vlog.locator('li').allInnerTexts()).map((t) => ORDER.findIndex((o) => t.includes(o))).filter((i) => i >= 0);
	await expect.poll(order).toEqual([0, 1]); // 원래 자리(시각 순서)
	await teacher.getByRole('button', { name: `복원: ${first.nickname}, 대기 중 숨길 글` }).click();
	await expect(vlog).toContainText('대기 중 숨길 글', { timeout: 1_000 }); // 공개 시각이 지났으니 그때 처음 공개된다
	await expect.poll(order).toEqual([0, 1, 2]);

	// 4) 공개 전에 숨겼다 공개 전에 복원하면, 다시 남은 초를 세고 원래 공개 시각에 처음 나타난다(AC18)
	await post('곧 복원할 글');
	await teacher.getByRole('button', { name: `숨김: ${first.nickname}, 곧 복원할 글` }).click();
	await teacher.getByRole('button', { name: `복원: ${first.nickname}, 곧 복원할 글` }).click();
	await expect(tlog.locator('li', { hasText: '곧 복원할 글' })).toContainText(/초 뒤 공개/);
	await expect(vlog).toContainText('곧 복원할 글', { timeout: 8_000 });
	await expect.poll(order).toEqual([0, 1, 2, 3]);
});

// 004 T020: 교수가 채팅 탭 입력 줄로 쓴다(키보드로). 교수 글은 "교수"로 공개 대기 없이 학생 화면에 1초 안에 나타나고,
// 이어 보내도 막히지 않으며(속도 제한 없음), 길이 규칙은 학생과 같고, 읽기 전용에서도 쓸 수 있다(AC14)
test('교수가 입력 줄로 쓴 글은 "교수"로 공개 대기 없이 학생 화면에 바로 나타나고, 읽기 전용에서도 쓸 수 있다 (004 AC14)', async ({ browser }) => {
	test.setTimeout(90_000);
	const kim = student('prof-input');
	const room = await classroomWith([kim], `교수 입력 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '17주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, session.id);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;

	const teacher = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(teacher, room.id);
	const tlog = teacher.getByRole('log', { name: '채팅' });
	const box = teacher.getByRole('textbox', { name: '채팅 입력' });
	await expect(box).toBeVisible();

	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, kim.email);
	await typeCode(pupil, await lastCode(kim.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	const plog = pupil.getByRole('log', { name: '채팅' });
	await expect(plog).toBeVisible();

	let posts = 0;
	teacher.on('request', (r) => {
		if (r.method() === 'POST' && r.url().endsWith(chatUrl)) posts += 1;
	});
	const write = async (body: string) => {
		const sent = teacher.waitForResponse((r) => r.url().endsWith(chatUrl) && r.request().method() === 'POST');
		await box.fill(body);
		await box.press('Enter');
		const r = await sent;
		expect(r.status(), await r.text()).toBe(201);
	};

	// 1) 키보드로 쓰고 Enter. 교수 화면에 "교수"로 바로, 공개 대기 표시 없이. 학생 화면에 1초 안에
	await box.focus();
	await write('5분 뒤에 다시 시작합니다');
	await expect(box).toHaveValue('');
	const trow = tlog.locator('li', { hasText: '5분 뒤에 다시 시작합니다' });
	await expect(trow).toHaveAttribute('data-kind', 'professor');
	await expect(trow).toContainText('교수');
	await expect(trow).not.toContainText(/초 뒤 공개|공개 대기/);
	const prow = plog.locator('li', { hasText: '5분 뒤에 다시 시작합니다' });
	await expect(prow).toBeVisible({ timeout: 1_000 });
	await expect(prow).toHaveAttribute('data-kind', 'professor');
	await expect(prow).toContainText('교수');

	// 2) 바로 이어 써도 막히지 않는다(속도 제한 없음). 교수 화면에 한 번씩만 있다
	await write('질문은 채팅으로 남겨 주세요');
	await expect(plog.locator('li', { hasText: '질문은 채팅으로 남겨 주세요' })).toBeVisible({ timeout: 1_000 });
	await expect(tlog.locator('li', { hasText: '질문은 채팅으로 남겨 주세요' })).toHaveCount(1);
	await expect(tlog.locator('li', { hasText: '5분 뒤에 다시 시작합니다' })).toHaveCount(1);
	await expect(teacher.getByRole('alert').filter({ hasText: /./ })).toHaveCount(0);

	// 3) 길이 규칙은 학생과 같다: 201자는 보내지 않고 안내한다. 글은 남는다
	const before = posts;
	await box.fill('가'.repeat(201));
	await box.press('Enter');
	await expect(teacher.getByRole('alert').filter({ hasText: '글은 1~200자로 써 주세요.' })).toBeVisible();
	await expect(box).toHaveAttribute('aria-invalid', 'true');
	await expect(box).toHaveValue('가'.repeat(201));
	expect(posts).toBe(before);

	// 4) 읽기 전용에서도 교수는 쓸 수 있다. 학생 입력 줄은 막힌다
	const settings = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/chat-settings`, { data: { mode: 'read_only' } });
	expect(settings.ok()).toBe(true);
	await expect(teacher.locator('[data-chat-mode]')).toContainText('읽기 전용');
	await expect(pupil.getByRole('textbox', { name: '채팅 입력' })).toHaveAttribute('readonly', '');
	await expect(box).not.toHaveAttribute('readonly');
	await write('읽기 전용 중에도 공지합니다');
	await expect(plog.locator('li', { hasText: '읽기 전용 중에도 공지합니다' })).toBeVisible({ timeout: 1_000 });

	await teacher.screenshot({ path: `${SHOTS_T020}professor-1280x800-input.png` });
	await expectNoAxeViolations(teacher, '교수 채팅 탭(입력 줄)');
	await pupil.screenshot({ path: `${SHOTS_T020}student-390-professor-post.png` });
});

// 004 T021: 위쪽 줄의 채팅 읽기 전용·프로젝터에 채팅 표시 스위치(키보드로). 읽기 전용을 켜면 학생 화면에 1초 안에 안내가 보이고
// 입력 줄이 막히며, 끄면 풀린다(AC9). 프로젝터 표시는 처음 꺼져 있고 켜면 서버에 기록되며 다른 교수 화면이 따라온다(AC20 교수 쪽)
test('교수가 위쪽 줄 스위치로 채팅을 읽기 전용으로 바꾸고 프로젝터 표시를 켠다 (004 AC9, AC20)', async ({ browser }) => {
	test.setTimeout(90_000);
	const park = student('prof-switch');
	const room = await classroomWith([park], `교수 스위치 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '18주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const live = async () => (await (await room.api.get(`/api/class/${room.id}/sessions/${session.id}/live`)).json()).chat;

	const teacher = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(teacher, room.id);
	const header = teacher.getByRole('banner');
	const readOnly = header.getByRole('radio', { name: '읽기 전용' });
	const freeMode = header.getByRole('radio', { name: '자유' });
	const projector = header.getByRole('switch', { name: '프로젝터에 채팅 표시' });
	await expect(freeMode).toHaveAttribute('aria-checked', 'true'); // 처음은 자유
	await expect(readOnly).toHaveAttribute('aria-checked', 'false');
	await expect(projector).toHaveAttribute('aria-checked', 'false'); // 처음에는 꺼져 있다

	// 같은 교수의 다른 화면(태블릿 등)
	const other = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(other, room.id);
	const otherProjector = other.getByRole('banner').getByRole('switch', { name: '프로젝터에 채팅 표시' });

	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, park.email);
	await typeCode(pupil, await lastCode(park.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	await skipAttendance(room.api, room.id, session.id);
	const pupilInput = pupil.getByRole('textbox', { name: '채팅 입력' });
	await expect(pupilInput).toBeVisible();
	const READ_ONLY = '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.';

	// 1) 키보드로 읽기 전용을 켠다: 학생 화면에 1초 안에 안내, 입력 줄이 막힌다. 모드 줄도 바뀐다
	await readOnly.focus(); // 화살표는 초점만 옮기고 Space로 고른다
	await teacher.keyboard.press('Space');
	await expect(readOnly).toHaveAttribute('aria-checked', 'true');
	await expect(readOnly).toBeFocused();
	await expect(pupil.getByText(READ_ONLY)).toBeVisible({ timeout: 1_000 });
	await expect(pupilInput).toHaveAttribute('readonly', '');
	await expect(teacher.locator('[data-chat-mode]')).toContainText('읽기 전용');
	expect((await live()).mode).toBe('read_only');

	// 2) 프로젝터 표시를 켠다: 서버에 기록되고 다른 교수 화면이 따라온다
	await teacher.keyboard.press('Tab');
	await expect(projector).toBeFocused();
	await teacher.keyboard.press('Enter');
	await expect(projector).toHaveAttribute('aria-checked', 'true');
	await expect(otherProjector).toHaveAttribute('aria-checked', 'true', { timeout: 1_000 });
	await expect.poll(async () => (await live()).on_projector).toBe(true);
	await teacher.screenshot({ path: `${SHOTS_T021}professor-1280x800-switches-on.png` });
	await expectNoAxeViolations(teacher, '교수 수업 화면(채팅 스위치 켬)');

	// 3) 글자를 눌러 읽기 전용을 끈다: 학생 화면의 안내가 사라지고 다시 쓸 수 있다
	await header.getByText('자유', { exact: true }).click();
	await expect(readOnly).toHaveAttribute('aria-checked', 'false');
	await expect(freeMode).toHaveAttribute('aria-checked', 'true');
	await expect(pupil.getByText(READ_ONLY)).toBeHidden({ timeout: 1_000 });
	await expect(pupilInput).not.toHaveAttribute('readonly');
	await expect(teacher.locator('[data-chat-mode]')).toContainText('자유 모드');
	expect(await live()).toMatchObject({ mode: 'free', on_projector: true });
});

// 출석을 받는 동안(위쪽 줄이 가장 붐빌 때) 스위치가 들어간 위쪽 줄
test('출석을 받는 동안에도 위쪽 줄에 채팅 스위치가 보인다 (004 AC9, AC20)', async ({ browser }) => {
	const room = await classroomWith([student('prof-switch-open')], `교수 스위치 출석 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '19주차' } })).json();
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const teacher = await (await browser.newContext({ viewport: LAPTOP })).newPage();
	await openLive(teacher, room.id);
	const header = teacher.getByRole('banner');
	await expect(header.getByRole('radiogroup', { name: '채팅 모드' })).toBeVisible();
	await expect(header.getByRole('switch', { name: '프로젝터에 채팅 표시' })).toBeVisible();
	await teacher.screenshot({ path: `${SHOTS_T021}professor-1280x800-attendance-open.png` });
	await expectNoAxeViolations(teacher, '교수 수업 화면(출석 받는 중, 채팅 스위치)');
});
