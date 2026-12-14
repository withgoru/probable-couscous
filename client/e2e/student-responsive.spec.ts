import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectNoAxeViolations, expectNoHorizontalScrollOf, noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';

// 010 T009: 학생 수업 화면의 반응형 배치(AC15~AC21). 넓은 화면(1280×720)은 두 열, 좁은 화면(390, 320)은 한 열.
// 기존 student-class / attendance-flow / quiz-student는 390 폭의 동작을 이미 본다. 여기서는 배치와 경계 넘나들기만 본다.
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const WIDE = { width: 1280, height: 720 };
const PHONE = { width: 390, height: 844 };
test.use({ viewport: WIDE });

async function liveRoom(label: string, opts: { skip: boolean }) {
	const kim = student('resp');
	const room = await classroomWith([kim], `${label} ${Date.now()}`);
	const session = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '6주차 1회차' } })).json();
	const base = `/api/classrooms/${room.id}/sessions/${session.id}`;
	expect(
		(await room.api.put(`${base}/deck?filename=deck.zip`, { headers: { 'Content-Type': 'application/zip' }, data: readFileSync(DECK_ZIP) })).status()
	).toBe(200);
	expect((await room.api.put(`${base}/deck/visibility`, { data: { public: true } })).status()).toBe(200); // 학생이 직접 넘겨 본다
	expect((await room.api.post(`${base}/start`)).status()).toBe(200);
	if (opts.skip) await skipAttendance(room.api, room.id, session.id);
	return { kim, room, session, base };
}

async function enter(page: Page, token: string, email: string) {
	await requestCode(page, token, email);
	await typeCode(page, await lastCode(email));
	await page.getByRole('button', { name: '확인하고 입장' }).click();
}

async function box(l: Locator) {
	const b = await l.boundingBox();
	expect(b, '요소가 그려지지 않았다').not.toBeNull();
	return b!;
}

async function noVerticalScroll(page: Page, screen: string) {
	const over = await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight);
	expect(over, `${screen}: 세로로 ${over}px 넘침`).toBeLessThanOrEqual(0);
}

async function slideHash(page: Page) {
	return page.frameLocator('iframe[title="수업 슬라이드"]').locator('body').evaluate(() => location.hash);
}

const part = (page: Page, name: string) => page.locator(`[data-student-part="${name}"]`);

test('넓은 화면: 두 열, 한눈에 보이고, 채팅 목록은 남은 높이를 채우며 안에서 스크롤한다 (AC15, AC16, AC17)', async ({ page }) => {
	test.setTimeout(90_000);
	const { kim, room, session, base } = await liveRoom('학생 넓은 화면', { skip: true });
	const chatUrl = `/api/class/${room.id}/sessions/${session.id}/chat`;
	for (let i = 1; i <= 40; i += 1) {
		expect((await room.api.post(chatUrl, { data: { body: `교수 안내 ${i}번째 글입니다`, client_key: `resp-${i}` } })).status()).toBe(201);
	}
	await enter(page, room.token, kim.email);
	await noTransitions(page);
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	const log = page.getByRole('log', { name: '채팅' });
	await expect(log).toBeVisible();
	await expect(log.getByText('교수 안내 40번째 글입니다')).toBeVisible();

	// AC15: 왼쪽에 슬라이드와 따라가기 줄, 오른쪽에 수업 정보와 탭. 가로 스크롤 없음
	const slide = await box(part(page, 'slide'));
	const follow = await box(part(page, 'follow'));
	const info = await box(part(page, 'info'));
	const tabs = await box(part(page, 'tabs'));
	expect(info.x, '수업 정보가 슬라이드의 오른쪽 열에 있다').toBeGreaterThanOrEqual(slide.x + slide.width - 1);
	expect(tabs.x).toBeGreaterThanOrEqual(slide.x + slide.width - 1);
	expect(follow.x, '따라가기 줄은 슬라이드와 같은 왼쪽 열').toBeLessThan(info.x);
	expect(follow.y, '따라가기 줄은 슬라이드 아래').toBeGreaterThanOrEqual(slide.y + slide.height - 1);
	expect(slide.width, '슬라이드가 화면 폭 대부분을 쓴다').toBeGreaterThan(WIDE.width * 0.55);
	await expectNoHorizontalScrollOf(page, '학생 넓은 화면');

	// AC16: 슬라이드, 따라가기 줄, 채팅 목록, 입력 줄이 세로 스크롤 없이 창 안에 든다
	await noVerticalScroll(page, '학생 넓은 화면');
	expect(slide.y + slide.height).toBeLessThanOrEqual(WIDE.height);
	expect(follow.y + follow.height).toBeLessThanOrEqual(WIDE.height);
	const input = page.getByRole('textbox', { name: '채팅 입력' });
	await expect(input).toBeInViewport({ ratio: 1 });
	await expect(log).toBeInViewport({ ratio: 1 });
	const logBox = await box(log);
	const inputBox = await box(input);
	expect(logBox.y + logBox.height, '목록은 입력 줄 위에서 끝난다').toBeLessThanOrEqual(inputBox.y + 1);
	expect(logBox.height, '목록이 남은 높이를 채운다(고정 높이가 아니다)').toBeGreaterThan(200);
	expect(await page.evaluate(() => window.scrollY)).toBe(0);

	// 목록 안에서만 스크롤한다: 글이 많아도 페이지는 늘지 않는다
	const scroll = await log.evaluate((el) => ({ over: el.scrollHeight - el.clientHeight, top: el.scrollTop }));
	expect(scroll.over, '글이 넘쳐 목록 안에서 스크롤된다').toBeGreaterThan(0);
	expect(scroll.top, '처음에는 맨 아래(최근 글)에 있다').toBeGreaterThan(0);
	await log.evaluate((el) => (el.scrollTop = 0));
	await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBe(0);
	await expect(log.locator('li').first()).toBeInViewport(); // 위로 스크롤하면 앞 글이 목록 안에서 보인다
	await expect(log.getByText('교수 안내 40번째 글입니다')).not.toBeInViewport();
	await noVerticalScroll(page, '목록을 위로 스크롤한 뒤');
	expect(await page.evaluate(() => window.scrollY)).toBe(0);
	await expectNoAxeViolations(page, '학생 넓은 화면');

	// AC17: 퀴즈가 열리면 오른쪽 열의 탭 위에 카드가 나타나고 입력 줄은 계속 보이며, 닫히면 사라진다
	const quizApi = `${base}/quizzes`;
	const made = await room.api.post(quizApi, { data: { kind: 'choice', prompt: '안전한 HTTP 메서드는?', choices: ['GET', 'POST'], correct: 0 } });
	expect(made.status(), await made.text()).toBe(201);
	const quiz = (await made.json()).quiz;
	expect((await room.api.post(`${quizApi}/${quiz.id}/open`)).status()).toBe(200);
	const card = page.locator('[data-quiz-card]');
	await expect(card.getByRole('group', { name: '안전한 HTTP 메서드는?' })).toBeVisible();
	const cardBox = await box(part(page, 'quiz'));
	const tabsNow = await box(part(page, 'tabs'));
	expect(cardBox.x, '퀴즈 카드는 오른쪽 열').toBeGreaterThanOrEqual(slide.x + slide.width - 1);
	expect(cardBox.y + cardBox.height, '퀴즈 카드는 탭 위').toBeLessThanOrEqual(tabsNow.y + 1);
	await expect(input).toBeInViewport({ ratio: 1 });
	await noVerticalScroll(page, '퀴즈가 열린 학생 넓은 화면');
	await expectNoHorizontalScrollOf(page, '퀴즈가 열린 학생 넓은 화면');
	expect((await room.api.post(`${quizApi}/${quiz.id}/close`)).status()).toBe(200);
	expect((await room.api.post(`${quizApi}/${quiz.id}/dismiss`)).status()).toBe(200); // 내리면 카드가 사라진다
	await expect(card).toHaveCount(0);
	await expect(part(page, 'quiz')).toHaveCount(0);
	await noVerticalScroll(page, '퀴즈를 내린 뒤');
});

test('좁은 화면(390)은 한 열이고, 수기 출석 요청 버튼은 따라가기 줄 아래다. 320 폭에서도 가로로 넘치지 않는다 (AC18, AC20)', async ({ page }) => {
	const { kim, room, base } = await liveRoom('학생 좁은 화면', { skip: true }); // 결석인 채 창이 닫힘: 요청 버튼이 있다
	await page.setViewportSize(PHONE);
	await enter(page, room.token, kim.email);
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await noTransitions(page);

	const order = ['slide', 'info', 'follow', 'request', 'tabs'] as const;
	const ys: number[] = [];
	for (const name of order) ys.push((await box(part(page, name))).y);
	expect(ys, '보이는 순서: 슬라이드, 수업 정보, 따라가기 줄, 수기 출석 요청, 탭').toEqual([...ys].sort((a, b) => a - b));
	const slide = await box(part(page, 'slide'));
	for (const name of ['info', 'follow', 'request', 'tabs'] as const) {
		const b = await box(part(page, name));
		expect(b.x + b.width, `${name}이 화면 폭 안에 든다`).toBeLessThanOrEqual(PHONE.width);
		expect(b.y, `${name}은 슬라이드 아래(한 열)`).toBeGreaterThanOrEqual(slide.y + slide.height - 1);
	}
	await expectNoHorizontalScrollOf(page, '학생 좁은 화면(390)');
	await expectNoAxeViolations(page, '학생 좁은 화면(390)');

	// 퀴즈가 열린 채로 320px(400% 확대 상당): 가로 스크롤 없이 읽을 수 있다
	const made = await room.api.post(`${base}/quizzes`, { data: { kind: 'choice', prompt: '가장 알맞은 설명은?', choices: ['가'.repeat(60), '나'.repeat(60)], correct: 0 } });
	expect(made.status(), await made.text()).toBe(201);
	expect((await room.api.post(`${base}/quizzes/${(await made.json()).quiz.id}/open`)).status()).toBe(200);
	await expect(page.locator('[data-quiz-card]')).toBeVisible();
	await page.setViewportSize({ width: 320, height: 568 });
	await expectNoHorizontalScrollOf(page, '학생 320px');
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await expect(page.getByRole('tab', { name: '채팅' })).toBeVisible();
	await expectNoAxeViolations(page, '학생 320px');
});

test('1024px 경계를 넘나들어도 새로 고침 없이 배치만 바뀌고 슬라이드 위치, 쓰던 글, 탭, 퀴즈 선택이 유지된다 (AC19)', async ({ page }) => {
	test.setTimeout(90_000);
	const { kim, room, base } = await liveRoom('학생 경계', { skip: true });
	const made = await room.api.post(`${base}/quizzes`, { data: { kind: 'choice', prompt: '안전한 HTTP 메서드는?', choices: ['GET', 'POST', 'PUT'], correct: 0 } });
	expect(made.status(), await made.text()).toBe(201);
	expect((await room.api.post(`${base}/quizzes/${(await made.json()).quiz.id}/open`)).status()).toBe(200);
	await page.setViewportSize({ width: 1024, height: 768 });
	await enter(page, room.token, kim.email);
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await noTransitions(page);

	// 1024px는 넓은 화면(두 열)이다. 슬라이드를 직접 넘기고, 글을 쓰다 말고, 퀴즈 보기를 고른다(제출 전)
	const frame = page.locator('iframe[title="수업 슬라이드"]');
	await frame.evaluate((el) => ((el as HTMLIFrameElement & { __mark?: string }).__mark = 'same-iframe'));
	await page.getByRole('button', { name: '다음' }).click();
	await expect.poll(() => slideHash(page)).toMatch(/^#\/2/);
	const input = page.getByRole('textbox', { name: '채팅 입력' });
	await input.fill('쓰다 만 글');
	const mine = page.locator('[data-quiz-card]').getByRole('radio', { name: 'PUT' });
	await mine.check();
	await expect(mine).toBeChecked();
	const tabsWide = await box(part(page, 'tabs'));
	const slideWide = await box(part(page, 'slide'));
	expect(tabsWide.x, '1024px는 두 열').toBeGreaterThanOrEqual(slideWide.x + slideWide.width - 1);

	const loads: string[] = [];
	page.on('framenavigated', (f) => f === page.mainFrame() && loads.push(f.url()));
	const same = async () => {
		expect(loads, '새로 고치거나 이동하지 않았다').toEqual([]);
		expect(await frame.evaluate((el) => (el as HTMLIFrameElement & { __mark?: string }).__mark), '슬라이드 iframe이 다시 만들어지지 않았다').toBe('same-iframe');
		expect(await slideHash(page)).toMatch(/^#\/2/);
		await expect(input).toHaveValue('쓰다 만 글');
		await expect(page.locator('[data-quiz-card]').getByRole('radio', { name: 'PUT' })).toBeChecked();
	};

	// 1023px: 한 열. 탭이 슬라이드 아래로 내려간다
	await page.setViewportSize({ width: 1023, height: 768 });
	await expect.poll(async () => (await box(part(page, 'tabs'))).x).toBeLessThan(slideWide.x + slideWide.width - 1);
	const narrowSlide = await box(part(page, 'slide'));
	expect((await box(part(page, 'tabs'))).y).toBeGreaterThanOrEqual(narrowSlide.y + narrowSlide.height - 1);
	await expectNoHorizontalScrollOf(page, '학생 1023px');
	await same();

	// 휴대폰 폭까지 줄였다가, 자료 탭으로 바꾸고 다시 넓힌다: 탭 선택이 따라온다
	await page.setViewportSize(PHONE);
	await expectNoHorizontalScrollOf(page, '학생 390px');
	await same();
	await page.getByRole('tab', { name: /^자료/ }).click();
	await expect(page.getByRole('tab', { name: /^자료/ })).toHaveAttribute('aria-selected', 'true');
	await page.setViewportSize({ width: 1280, height: 720 });
	await expect.poll(async () => (await box(part(page, 'tabs'))).x).toBeGreaterThan(400);
	await expect(page.getByRole('tab', { name: /^자료/ })).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('tab', { name: '채팅' }).click();
	await same();
	await expectNoHorizontalScrollOf(page, '학생 1280px');
});

test('출석코드를 넣으면 성공 문구 없이 수업 화면과 "출석 완료" 배지가 나오고, 화면 낭독기에는 알린다 (AC21)', async ({ page }) => {
	const { kim, room, session } = await liveRoom('학생 출석 성공', { skip: false });
	await enter(page, room.token, kim.email);
	await expect(page.getByRole('heading', { level: 1, name: '출석코드' })).toBeVisible();
	const res = await room.api.get(`/api/classrooms/${room.id}/sessions/${session.id}/attendance/code`);
	expect(res.status(), await res.text()).toBe(200);
	const code = ((await res.json()) as { current: { code: string } }).current.code;
	await page.getByLabel('출석코드 6자리').fill(code);
	await page.getByLabel('출석코드 6자리').press('Enter');

	// 곧바로 수업 화면(두 열)과 배지. 보이는 성공 문구도, 알림 상자도 없다
	await expect(page.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
	await expect(page.getByRole('heading', { level: 1, name: room.name })).toBeVisible();
	await expect(page.getByText('출석했습니다.', { exact: true })).toHaveCount(0);
	await expect(page.locator('[data-attendance-notice] .alert')).toHaveCount(0);
	await expect(page.locator('[data-attendance-notice]')).toHaveClass(/sr-only/);
	// 낭독 알림 자리에는 "출석했습니다"가 있고 화면에는 보이지 않는다(sr-only)
	const spoken = page.locator('[data-class-status]');
	await expect(spoken).toHaveText('출석했습니다');
	expect((await box(spoken)).width, '낭독 전용이라 눈에 보이는 크기가 아니다').toBeLessThanOrEqual(1);
	const badge = await box(part(page, 'info'));
	expect(badge.x, '배지는 오른쪽 열의 수업 정보 줄에 있다').toBeGreaterThan(400);
	await expectNoAxeViolations(page, '출석 직후 학생 넓은 화면');

	// 새로 고쳐도 배지가 보인다
	await page.reload();
	await expect(page.locator('[data-attendance-badge]')).toHaveText('출석 완료');
	await expect(page.getByText('출석했습니다.', { exact: true })).toHaveCount(0);
});
