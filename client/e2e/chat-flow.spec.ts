import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { expectNoAxeViolations, noTransitions } from './a11y-helpers';
import { controlSockets } from './class-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 004 T026: 채팅 흐름 전체를 실제 서버에서 여러 화면으로 함께 돌린다.
// 교수 수업 화면(1280×800), 프로젝터(1280×720), 학생 A·B(390px)를 서로 다른 컨텍스트로 연다.
// - 학생 A의 글: 교수에게 바로("N초 뒤 공개"), B와 프로젝터에는 5초 뒤(AC2, AC5, AC13). 교수 글은 바로(AC14)
// - 대기 중 숨긴 글: B와 프로젝터에 끝까지 없고 A에게는 숨김 안내, 복원하면 나타남(AC16, AC17, AC18)
// - 읽기 전용(AC9), 프로젝터 표시 켜고 끄기(사이드바가 나타나고 사라짐)(AC20, AC22)
// - B가 끊긴 동안 공개·숨김·교수 글이 생긴 뒤 다시 붙으면 목록이 같다(plan 위험 1, 000 5번, C12)
// - 회차 화면에서 작성자를 확인하고 조회 기록에 한 줄(AC26, AC28)
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const LAPTOP = { width: 1280, height: 800 };
const P720 = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };
const HIDDEN_NOTICE = '이 글이 숨겨졌습니다.';
const READ_ONLY = '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.';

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
async function professorPage(browser: Browser, path: string, viewport: { width: number; height: number }) {
	const page = await open(browser, viewport);
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	await page.goto(path);
	await noTransitions(page);
	return page;
}
async function enter(page: Page, token: string, email: string) {
	await requestCode(page, token, email);
	await typeCode(page, await lastCode(email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(page.getByRole('log', { name: '채팅' })).toBeVisible();
	await noTransitions(page);
}

/** 페이지에 한 번이라도 나타난 채팅 글을 모은다(공개 대기 중에 숨긴 글이 한 번도 나오지 않는지 본다). */
async function watchSeen(page: Page, selector: string) {
	await page.evaluate((sel) => {
		const seen = new Set<string>();
		(window as unknown as { __seen: Set<string> }).__seen = seen;
		const take = () => {
			for (const el of document.querySelectorAll(sel)) seen.add(el.textContent ?? '');
		};
		take();
		new MutationObserver(take).observe(document.body, { subtree: true, childList: true, characterData: true });
	}, selector);
	return (text: string) =>
		page.evaluate((t) => [...(window as unknown as { __seen: Set<string> }).__seen].some((s) => s.includes(t)), text);
}

test('교수·프로젝터·학생 둘이 함께: 공개 대기, 교수 글, 대기 중 숨김과 복원, 읽기 전용, 다시 연결, 작성자 확인 (004 T026)', async ({ browser }) => {
	test.setTimeout(240_000);
	const han = student('flow-a', '한지민', '20241111');
	const lee = student('flow-b', '이서준', '20242222');
	const room = await classroomWith([han, lee], `채팅 흐름 ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '9주차' } })).json();
	const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${session.id}/deck?filename=deck.zip`, {
		headers: { 'Content-Type': 'application/zip' },
		data: readFileSync(DECK_ZIP)
	});
	expect(upload.status(), await upload.text()).toBe(200);
	expect((await room.api.post(`/api/classrooms/${room.id}/sessions/${session.id}/start`)).status()).toBe(200);
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;

	const teacher = await professorPage(browser, `/courses/${room.id}/live`, LAPTOP);
	const projector = await professorPage(browser, `/courses/${room.id}/projector`, P720);
	const tlog = teacher.getByRole('log', { name: '채팅' });
	const header = teacher.getByRole('banner');
	const onProjector = header.getByRole('switch', { name: '프로젝터에 채팅 표시' });
	const readOnly = header.getByRole('radio', { name: '읽기 전용' });
	const freeMode = header.getByRole('radio', { name: '자유' });
	const card = projector.getByRole('region', { name: '출석코드' });
	const pchat = projector.getByRole('region', { name: '채팅' });
	const pbodies = pchat.locator('[data-body]');

	// 1) 출석을 받는 동안 프로젝터 표시를 켜고 끈다: 사이드바가 열려 채팅이 나타나고(출석코드는 슬라이드 위 배너), 끄면 배너만 남는다(AC20, AC22)
	await expect(card).toBeVisible();
	await expect(pchat).toHaveCount(0);
	await onProjector.click();
	await expect(pchat).toBeVisible({ timeout: 1_000 });
	const cardBox = (await card.boundingBox())!;
	expect(cardBox.x + cardBox.width).toBeLessThanOrEqual((await pchat.boundingBox())!.x); // 배너는 사이드바 위에 얹히지 않는다(리뷰)
	await expect(projector.getByRole('switch')).toHaveCount(0); // 프로젝터에는 조작이 없다
	await expect(projector.getByRole('checkbox')).toHaveCount(0);
	await onProjector.click();
	await expect(pchat).toHaveCount(0, { timeout: 1_000 });
	await expect(card).toBeVisible();
	await onProjector.click();
	await expect(pchat).toBeVisible({ timeout: 1_000 });

	// 학생 둘이 입장한다(출석은 건너뛴다). B는 연결을 끊었다 붙일 수 있게 준비한다
	await skipAttendance(room.api, room.id, session.id);
	await expect(card).toHaveCount(0);
	// 출석도 안 받을 때 끄면 채팅도 사라지고, 다시 켜면 나타난다(AC22, 리뷰)
	await onProjector.click();
	await expect(pchat).toHaveCount(0, { timeout: 1_000 });
	await onProjector.click();
	await expect(pchat).toBeVisible({ timeout: 1_000 });
	const a = await open(browser, PHONE);
	await enter(a, room.token, han.email);
	const b = await open(browser, PHONE);
	const bSockets = await controlSockets(b);
	await enter(b, room.token, lee.email);
	const alog = a.getByRole('log', { name: '채팅' });
	const blog = b.getByRole('log', { name: '채팅' });
	const seenOnB = await watchSeen(b, '[role="log"] li');
	const seenOnProjector = await watchSeen(projector, '[data-body]');

	const aPost = async (body: string) => {
		const box = a.getByRole('textbox', { name: '채팅 입력' });
		const sent = a.waitForResponse((r) => r.url().endsWith(chatUrl) && r.request().method() === 'POST');
		await box.fill(body);
		// 보내기 직전의 시계로 잰다. 서버의 공개 시각은 이보다 늦으므로 "N초 뒤까지 없음" 확인이 느린 응답에 흔들리지 않는다(리뷰).
		// 서버 글의 at(ISO)과 섞이지 않게 이름을 달리한다
		const sentAt = Date.now();
		await box.press('Enter');
		const r = await sent;
		expect(r.status(), await r.text()).toBe(201);
		const message = (await r.json()).message as { id: number; nickname: string };
		return { ...message, sentAt };
	};
	const teacherPost = async (body: string) => {
		const box = teacher.getByRole('textbox', { name: '채팅 입력' });
		await box.fill(body);
		await box.press('Enter');
		await expect(box).toHaveValue('');
	};

	// 2) 학생 A의 글: 교수에게는 바로 "N초 뒤 공개", B와 프로젝터에는 5초 뒤(AC2, AC5, AC13)
	const first = await aPost('A의 첫 질문입니다');
	const trow = tlog.locator('li', { hasText: 'A의 첫 질문입니다' });
	await expect(trow).toBeVisible({ timeout: 1_000 });
	await expect(trow).toContainText(/[1-5]초 뒤 공개/);
	await expect(alog).toContainText('A의 첫 질문입니다', { timeout: 1_000 }); // 쓴 학생은 바로 본다
	const soon = alog.locator('li', { hasText: 'A의 첫 질문입니다' }).getByText('곧 모두에게 보입니다');
	await expect(soon).toBeVisible(); // AC2(리뷰)
	while (Date.now() < first.sentAt + 4_500) {
		expect(await blog.getByText('A의 첫 질문입니다').count()).toBe(0);
		expect(await pbodies.getByText('A의 첫 질문입니다').count()).toBe(0);
		await b.waitForTimeout(100);
	}
	await expect(blog).toContainText('A의 첫 질문입니다', { timeout: 3_000 });
	await expect(pbodies.last()).toHaveText('A의 첫 질문입니다', { timeout: 3_000 });
	await expect(trow).not.toContainText('초 뒤 공개');
	await expect(soon).toHaveCount(0, { timeout: 1_000 }); // 공개되면 A의 안내도 사라진다(AC2)
	await expect(blog).toContainText(first.nickname);
	// 관찰자가 실제로 글을 모은다(아래 "한 번도 나오지 않음" 확인이 헛돌지 않게, 리뷰)
	expect(await seenOnB('A의 첫 질문입니다')).toBe(true);
	expect(await seenOnProjector('A의 첫 질문입니다')).toBe(true);

	// 3) 교수 글: 공개 대기 없이 A·B·프로젝터에 1초 안에 "교수"로(AC14)
	await teacherPost('3번 문제는 다음 시간에 풉니다');
	await expect(blog).toContainText('3번 문제는 다음 시간에 풉니다', { timeout: 1_000 });
	await expect(alog).toContainText('3번 문제는 다음 시간에 풉니다', { timeout: 1_000 });
	await expect(pbodies.last()).toHaveText('3번 문제는 다음 시간에 풉니다', { timeout: 1_000 });
	await expect(pchat.getByRole('listitem').last()).toContainText('교수');

	// 4) 대기 중에 숨긴 글: B와 프로젝터에는 끝까지 없고, A에게는 숨김 안내. 복원하면 나타난다(AC16, AC17, AC18)
	expect(Date.now()).toBeGreaterThan(first.sentAt + 3_100); // 같은 학생은 3초에 한 번. 첫 글 공개를 기다리며 이미 지났다
	const pending = await aPost('대기 중에 숨길 글');
	await expect(tlog.locator('li', { hasText: '대기 중에 숨길 글' })).toContainText(/초 뒤 공개/);
	expect(Date.now()).toBeLessThan(pending.sentAt + 4_000); // 공개 전에 숨긴다(대기 중 숨김을 보는 것이다, 리뷰)
	await teacher.getByRole('button', { name: `숨김: ${pending.nickname}, 대기 중에 숨길 글` }).click();
	await expect(teacher.getByRole('button', { name: `복원: ${pending.nickname}, 대기 중에 숨길 글` })).toBeVisible();
	await expect(alog).toContainText(HIDDEN_NOTICE, { timeout: 1_000 });
	await expect(alog).not.toContainText('대기 중에 숨길 글'); // 쓴 학생에게도 내용은 안 보인다(AC17, 리뷰)
	await b.waitForTimeout(Math.max(0, pending.sentAt + 6_500 - Date.now())); // 공개 시각이 지난다
	expect(await seenOnB('대기 중에 숨길 글')).toBe(false);
	expect(await seenOnProjector('대기 중에 숨길 글')).toBe(false);
	await teacher.getByRole('button', { name: `복원: ${pending.nickname}, 대기 중에 숨길 글` }).click();
	await expect(blog).toContainText('대기 중에 숨길 글', { timeout: 1_000 });
	await expect(pbodies.getByText('대기 중에 숨길 글')).toBeVisible({ timeout: 1_000 });
	await expect(alog).not.toContainText(HIDDEN_NOTICE, { timeout: 1_000 });

	// 5) 읽기 전용: B의 입력이 막히고, 끄면 풀린다(AC9). 교수는 읽기 전용에서도 쓴다(AC10)
	const bInput = b.getByRole('textbox', { name: '채팅 입력' });
	await readOnly.click();
	await expect(b.getByText(READ_ONLY)).toBeVisible({ timeout: 1_000 });
	await expect(bInput).toHaveAttribute('readonly', '');
	const bSend = b.getByRole('button', { name: '보내기' });
	await expect(bSend).toHaveAttribute('aria-disabled', 'true'); // 보내기도 막힌다(AC9, 리뷰)
	await teacherPost('읽기 전용 동안의 교수 안내');
	await expect(blog).toContainText('읽기 전용 동안의 교수 안내', { timeout: 1_000 });
	await expectNoAxeViolations(b, '학생 B(읽기 전용)');
	await freeMode.click();
	await expect(b.getByText(READ_ONLY)).toBeHidden({ timeout: 1_000 });
	await expect(bInput).not.toHaveAttribute('readonly');
	await bInput.fill('다시 쓸 수 있음');
	await expect(bSend).toHaveAttribute('aria-disabled', 'false');
	await bInput.fill('');

	// 6) B의 연결을 끊은 채 공개·숨김·교수 글이 생긴 뒤 다시 붙인다(plan 위험 1, 000 5번)
	await bSockets.drop();
	await expect(b.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeVisible();
	const offline = await aPost('끊긴 동안 쓴 학생 글'); // 끊긴 동안 공개된다
	await teacherPost('끊긴 동안 쓴 교수 글');
	await teacher.getByRole('button', { name: `숨김: ${first.nickname}, A의 첫 질문입니다` }).click(); // 공개된 글을 숨긴다
	await expect(pbodies.getByText('A의 첫 질문입니다')).toHaveCount(0, { timeout: 1_000 });
	await expect(pbodies.getByText('끊긴 동안 쓴 학생 글')).toBeVisible({ timeout: Math.max(1_000, offline.sentAt + 7_000 - Date.now()) });
	expect(await blog.getByText('끊긴 동안 쓴 학생 글').count()).toBe(0); // 끊긴 동안에는 받지 못했다
	expect(await blog.getByText('끊긴 동안 쓴 교수 글').count()).toBe(0);
	expect(await blog.getByText('A의 첫 질문입니다').count()).toBe(1); // 숨김도 받지 못했다. 다시 붙어서 반영되는지 본다(리뷰)
	const restoredAt = Date.now();
	await bSockets.restore();
	await expect(b.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeHidden({ timeout: 20_000 });
	const reconnectMs = Date.now() - restoredAt;

	// 다시 붙은 B의 목록 = 교수 화면의 공개 목록(숨기지 않고 공개된 글) = 프로젝터 목록
	const expected = ['3번 문제는 다음 시간에 풉니다', '대기 중에 숨길 글', '읽기 전용 동안의 교수 안내', '끊긴 동안 쓴 학생 글', '끊긴 동안 쓴 교수 글'];
	const bodiesOnB = async () =>
		(await blog.locator('li').allInnerTexts()).map((t) => expected.find((e) => t.includes(e)) ?? (t.includes('A의 첫 질문입니다') ? 'A의 첫 질문입니다' : null)).filter((x) => x !== null);
	await expect.poll(bodiesOnB, { timeout: 5_000 }).toEqual(expected);
	const syncedMs = Date.now() - restoredAt; // 목록이 맞춰지기까지(리뷰: 안내가 사라진 때와 따로 잰다)
	await expect(blog.locator('li')).toHaveCount(expected.length); // 예상 밖의 줄(숨김 자리표시 등)이 없다(리뷰)
	expect(await pbodies.allInnerTexts()).toEqual(expected);
	const teacherPublished = async () => {
		const out: string[] = [];
		for (const row of await tlog.locator('li').all()) {
			const text = await row.innerText();
			if (text.includes('숨김 처리됨') || /초 뒤 공개/.test(text)) continue;
			const body = expected.find((e) => text.includes(e)) ?? (text.includes('A의 첫 질문입니다') ? 'A의 첫 질문입니다' : null);
			if (body) out.push(body);
		}
		return out;
	};
	expect(await teacherPublished()).toEqual(expected);
	// 000 5번 기록. 놓친 글 0건은 위의 목록 비교가 보장한다(하나라도 다르면 여기까지 오지 못한다)
	test.info().annotations.push({ type: '000-5', description: `안내 사라짐 ${reconnectMs}ms, 목록 일치 ${syncedMs}ms, 놓친 글 0건` });
	console.log('000-5', test.info().annotations.at(-1)?.description);
	await expect(alog).toContainText(HIDDEN_NOTICE); // 쓴 학생에게는 숨김 안내로 남는다
	await expectNoAxeViolations(b, '학생 B(다시 연결된 뒤)');

	// 7) 회차 화면에서 작성자를 확인하고 조회 기록에 한 줄이 생긴다(AC26, AC28)
	const aBefore = await alog.innerText();
	const aNotices = () => a.locator('[role="alert"], [role="status"], [aria-live]').allInnerTexts();
	const aNoticesBefore = await aNotices();
	const admin = await professorPage(browser, `/courses/${room.id}/sessions/${session.id}`, LAPTOP);
	const lookup = admin.getByRole('region', { name: '작성자 확인' });
	const target = lookup.getByRole('radiogroup', { name: '1. 대상 글 (9주차)' }).locator('label', { hasText: 'A의 첫 질문입니다' });
	await expect(target).toContainText('숨김');
	await target.click();
	await lookup.getByRole('combobox', { name: /사유/ }).selectOption({ label: '협박·위해 예고' });
	await lookup.getByRole('button', { name: '작성자 확인 (기록됩니다)' }).click();
	await admin.getByRole('alertdialog').getByRole('button', { name: '작성자 확인' }).click();
	const result = lookup.locator('[data-lookup-result]');
	await expect(result).toContainText('20241111');
	await expect(result).toContainText('한지민');
	await expect(result).toContainText(first.nickname);
	await expect(result).not.toContainText(han.email); // 이메일은 보이지 않는다(리뷰)
	const history = admin.getByRole('region', { name: '조회 기록' });
	await expect(history.getByRole('listitem')).toHaveCount(1);
	await expect(history.getByRole('listitem').first()).toContainText(`대상 글: 9주차 · ${first.nickname}`);
	await expect(history).not.toContainText('20241111');
	await expect(history).not.toContainText('한지민'); // 조회 기록에 이름도 없다(리뷰)
	// 학생 화면에는 아무것도 바뀌지 않는다(AC29)
	await a.waitForTimeout(1_000);
	expect(await alog.innerText()).toBe(aBefore);
	expect(await aNotices()).toEqual(aNoticesBefore); // 알림·토스트로도 알리지 않는다(리뷰)
});
