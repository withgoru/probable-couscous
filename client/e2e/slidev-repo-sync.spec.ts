import { fileURLToPath } from 'node:url';
import { expect, request, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { addAssistant, enterAsAssistant, taEmail } from './assistant-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';
import { BASE, LAPTOP, loginProfessor, newSession, otherProfessor, PHONE, uploadPdf, linkPdf } from './pdf-helpers';
import { card, connectSource, fakeGithubReturn, publishArtifact, sourceSettings, type Source } from './slidev-helpers';

// 012 T013: Slidev 소스 저장소 전체 흐름 한 줄기(가짜 GitHub, 실제 서버·DB·브라우저).
// 연결·저장소 선택 → 미리 보기(추가·갱신·수업 중 보류·PDF 보류·노트 차단) → 동기화 → 기록 → 직접 zip 대체 → 끊기 (AC1, AC3,
// AC6~AC8, AC10~AC12, AC15). 조교·학생·다른 교수는 어느 경로도 쓰지 못한다(AC4, C8).
const DENIED = '이 강좌에 대한 권한이 없습니다.';
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));

type Deck = { id: number; public: boolean } | null;
type Listed = { id: number; title: string; status: string; deck: Deck; pdf: { as_slides: boolean } | null };
const sessionsOf = async (api: APIRequestContext, roomId: number): Promise<Listed[]> =>
	(await (await api.get(`/api/classrooms/${roomId}/sessions`)).json()).items;

const source = (key: string, title: string, variant: Source['variant'] = 'v1'): Source => ({ key, title, variant });
const FIRST = [source('01-a', '갱신할 회차'), source('02-b', '수업할 회차'), source('03-c', 'PDF 회차'), source('04-d', '그대로인 회차')];
const SECOND = [
	source('01-a', '갱신할 회차', 'v2'),
	source('02-b', '수업할 회차', 'v2'),
	source('03-c', 'PDF 회차', 'v2'),
	source('04-d', '그대로인 회차'),
	source('05-e', '새 회차'),
	source('06-f', '노트 남은 회차', 'notes')
];

/** 보고 영역에서 그 회차 줄에 붙은 상태. */
async function expectReport(page: Page, name: '동기화 미리 보기' | '동기화 결과') {
	const report = card(page).getByLabel(name);
	const row = (title: string) => report.getByRole('listitem').filter({ hasText: title });
	for (const [title, badge] of [
		['갱신할 회차', '갱신'],
		['수업할 회차', '수업 중 보류'],
		['PDF 회차', 'PDF 보류'],
		['그대로인 회차', '변경 없음'],
		['새 회차', '추가'],
		['노트 남은 회차', '노트 검출 차단']
	])
		await expect(row(title), `${name} ${title}`).toContainText(badge);
	await expect(row('수업할 회차')).toContainText('수업 중인 회차라 갱신을 보류했습니다.');
	await expect(row('노트 남은 회차')).toContainText('발표자 노트가 포함된 묶음은 가져올 수 없습니다.');
	await expect(report).toContainText('추가 1 · 갱신 1 · 보류 2 · 차단 1 · 변경 없음 1');
}

test('연결 → 저장소 선택 → 미리 보기 → 동기화 → 기록 → 직접 zip 대체 → 연결 끊기', async ({ browser }) => {
	test.setTimeout(180_000);
	const room = await classroomWith([], `소스 동기화 ${Date.now()}`);
	const context = await browser.newContext({ viewport: LAPTOP });
	const page = await context.newPage();
	try {
		await loginProfessor(page);
		await fakeGithubReturn(page);
		await openCourse(page, room.id, 'settings');

		// 저장소가 둘이면 고른다(AC1). 고른 뒤에는 돌아온 표시를 주소에서 지운다
		await sourceSettings(room.api, { second_repo: true });
		try {
			await card(page).getByRole('link', { name: '소스 저장소 연결' }).click();
			const choices = card(page).getByRole('list', { name: '연결 가능한 저장소' });
			await expect(choices.getByRole('listitem')).toHaveCount(2);
			await expect(page).toHaveURL(new RegExp(`/courses/${room.id}/settings$`));
			await choices.getByRole('listitem').filter({ hasText: 'owner/repo' }).getByRole('button', { name: '연결' }).click();
			await expect(card(page).getByText('연결됨', { exact: true })).toBeVisible();
		} finally {
			await sourceSettings(room.api, { second_repo: false });
		}

		// 첫 동기화: 모두 새 회차, 비공개 묶음(AC3, AC7)
		await publishArtifact(room.api, FIRST);
		await card(page).getByRole('button', { name: '동기화하기' }).click();
		await expect(card(page).getByLabel('동기화 결과')).toContainText('추가 4 · 갱신 0');
		const made = await sessionsOf(room.api, room.id);
		expect(made.map((s) => [s.title, s.status, s.deck?.public])).toEqual(FIRST.map((s) => [s.title, 'scheduled', false]));
		const [updated, live, pdf, same] = made;

		// 준비: 갱신할 회차는 공개해 두고 수업을 마쳤고, 그대로인 회차도 공개. 한 회차는 수업 중, 한 회차는 PDF가 수업 슬라이드
		const base = `/api/classrooms/${room.id}/sessions`;
		for (const id of [updated.id, same.id])
			expect((await room.api.put(`${base}/${id}/deck/visibility`, { data: { public: true } })).status()).toBe(200);
		expect((await room.api.post(`${base}/${updated.id}/start`)).status()).toBe(200);
		await skipAttendance(room.api, room.id, updated.id);
		expect((await room.api.post(`${base}/${updated.id}/end`)).status()).toBe(200);
		expect((await room.api.delete(`${base}/${pdf.id}/deck`)).status()).toBe(204);
		await linkPdf(room, pdf.id, { pdf_id: await uploadPdf(room, 'week3.pdf', ['PAGE-1']), as_slides: true });
		expect((await room.api.post(`${base}/${live.id}/start`)).status()).toBe(200);
		await publishArtifact(room.api, SECOND);
		const before = await sessionsOf(room.api, room.id);

		// 미리 보기는 아무것도 바꾸지 않는다(AC6)
		await openCourse(page, room.id, 'settings');
		await card(page).getByRole('button', { name: '동기화 미리 보기' }).click();
		await expect(card(page).getByRole('status').filter({ hasText: '아직 변경된 내용은 없습니다.' })).toBeVisible();
		await expectReport(page, '동기화 미리 보기');
		expect(await sessionsOf(room.api, room.id)).toEqual(before);
		const runs = card(page).getByRole('list', { name: '동기화 기록' }).getByRole('listitem');
		await expect(runs).toHaveCount(1);

		// 동기화(AC7, AC8, AC10, AC11): 수업 중·PDF 회차는 그대로, 갱신은 비공개, 같은 내용은 공개 유지
		await card(page).getByRole('button', { name: '동기화하기' }).click();
		await expectReport(page, '동기화 결과');
		await expect(runs).toHaveCount(2);
		await expect(runs.first()).toContainText('일부 반영');
		await expect(runs.first()).toContainText('추가 1 · 갱신 1 · 보류 2 · 차단 1');
		const after = await sessionsOf(room.api, room.id);
		expect(after.map((s) => s.title)).toEqual([...before.map((s) => s.title), '새 회차']);
		const byId = (list: Listed[], id: number) => list.find((s) => s.id === id)!;
		expect(byId(after, updated.id).status).toBe('ended');
		expect(byId(after, updated.id).deck!.id).not.toBe(byId(before, updated.id).deck!.id);
		expect(byId(after, updated.id).deck!.public).toBe(false);
		expect(byId(after, same.id)).toEqual(byId(before, same.id));
		expect(byId(after, live.id).deck).toEqual(byId(before, live.id).deck);
		expect(byId(after, pdf.id)).toEqual(byId(before, pdf.id));
		expect(after.at(-1)!.deck!.public).toBe(false);

		// 새로 열어도 연결과 기록이 남는다(AC15)
		await page.reload();
		await expect(card(page).getByText('owner/repo', { exact: true })).toBeVisible();
		await expect(runs).toHaveCount(2);

		// Actions 권한이 빠지면 알리고, 기존 회차는 그대로이며 직접 zip으로 올릴 수 있다(AC12, AC15, C12)
		await sourceSettings(room.api, { actions: false });
		try {
			await page.reload();
			await expect(card(page).getByText('권한 필요', { exact: true })).toBeVisible();
			await expect(card(page)).toContainText('GitHub 앱에서 Actions 읽기 권한을 승인해 주세요.');
			await card(page).getByRole('button', { name: '동기화하기' }).click();
			await expect(card(page).getByRole('alert').filter({ hasText: 'Actions 읽기 권한' }).first()).toBeVisible();
			await expect(runs.first()).toContainText('실패');
			await expect(runs.first()).toContainText('오류 Actions 읽기 권한 필요'); // 내부 코드가 아니라 글로
			await expect(card(page).getByRole('link', { name: 'GitHub 설치 설정' })).toBeVisible();
			expect(await sessionsOf(room.api, room.id)).toEqual(after);

			const manual = await newSession(room, '직접 올릴 회차');
			await page.goto(`/courses/${room.id}/sessions/${manual}`);
			await page.getByLabel('슬라이드 묶음(zip) 올리기').setInputFiles(DECK_ZIP);
			await expect(page.getByLabel('슬라이드 묶음(zip) 바꾸기')).toBeVisible();
			expect(byId(await sessionsOf(room.api, room.id), manual).deck).not.toBeNull();
		} finally {
			await sourceSettings(room.api, { actions: true });
		}

		// 끊어도 회차와 묶음은 남는다(AC1)
		const kept = await sessionsOf(room.api, room.id);
		await openCourse(page, room.id, 'settings');
		await card(page).getByRole('button', { name: '연결 끊기' }).click();
		await page.getByRole('alertdialog').getByRole('button', { name: '연결 끊기' }).click();
		await expect(card(page).getByRole('link', { name: '소스 저장소 연결' })).toBeVisible();
		await expect(card(page).getByRole('button', { name: '동기화하기' })).toHaveCount(0);
		expect(await sessionsOf(room.api, room.id)).toEqual(kept);
	} finally {
		await context.close();
	}
});

test('조교·학생·다른 교수·익명은 소스 저장소를 보지도 쓰지도 못한다 (AC4, C8)', async ({ browser }) => {
	test.setTimeout(120_000);
	const kim = student('srcauthz', '최비밀', '20249999');
	const room = await classroomWith([kim], `소스 권한 ${Date.now()}`);
	const contexts: BrowserContext[] = [];
	const open = async (viewport: { width: number; height: number }) => {
		const context = await browser.newContext({ viewport });
		contexts.push(context);
		return context.newPage();
	};
	const anonymous = await request.newContext({ baseURL: BASE });
	const lee = await otherProfessor();
	try {
		const teacher = await open(LAPTOP);
		await loginProfessor(teacher);
		await connectSource(teacher, room.id);
		await publishArtifact(room.api, [source('01-a', '비밀 회차')]);

		const email = taEmail('srcauthz-ta');
		const ta = await addAssistant(room, '조교', email);
		const assistant = await open(PHONE);
		await enterAsAssistant(assistant, room.id, ta.token, email);
		const pupil = await open(PHONE);
		await requestCode(pupil, room.token, kim.email);
		await typeCode(pupil, await lastCode(kim.email));
		await pupil.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(pupil.getByText('지금 진행 중인 수업이 없습니다.', { exact: false })).toBeVisible();

		const url = `/api/classrooms/${room.id}/slidev-source`;
		const routes = [
			['GET', ''],
			['GET', '/github/install'],
			['GET', '/repos'],
			['POST', '/link'],
			['DELETE', '/link'],
			['POST', '/preview'],
			['POST', '/sync']
		];
		const state = async () => ({
			source: await (await room.api.get(url)).json(),
			sessions: await sessionsOf(room.api, room.id)
		});
		const before = await state();
		const who: [string, APIRequestContext, number, Record<string, string>][] = [
			['조교', assistant.request, 403, { 'X-Actor': 'assistant' }],
			['조교(헤더 없음)', assistant.request, 403, {}],
			['학생', pupil.request, 401, {}],
			['다른 교수', lee, 403, {}],
			['익명', anonymous, 401, {}]
		];
		for (const [name, api, status, headers] of who) {
			for (const [method, path] of routes) {
				const res = await api.fetch(url + path, { method, data: { repo_id: 4242 }, headers: { Origin: BASE, ...headers }, maxRedirects: 0 });
				const label = `${name} ${method} ${path}`;
				expect(res.status(), label).toBe(status);
				const body = await res.text();
				if (status === 403) expect(JSON.parse(body).detail, label).toBe(DENIED);
				expect(body, label).not.toContain('owner/repo');
			}
		}
		expect(await state()).toEqual(before);

		// 화면에도 길이 없다
		for (const [page, name] of [
			[assistant, '조교'],
			[pupil, '학생']
		] as const) {
			await page.goto(`/courses/${room.id}/settings`);
			await expect(page, name).toHaveURL(/\/login/);
			await expect(page.locator('body'), name).not.toContainText('Slidev 소스 저장소');
		}
		const other = await open(LAPTOP);
		const started = await other.request.get('/api/auth/github/login', { maxRedirects: 0 });
		const leeState = new URL(started.headers()['location']).searchParams.get('state')!;
		await other.goto(`/api/auth/github/callback?code=lee&state=${leeState}`);
		await other.goto(`/courses/${room.id}/settings`);
		await expect(other.getByRole('alert').first()).toContainText('찾을 수 없습니다.');
		await expect(other.locator('body')).not.toContainText('owner/repo');
	} finally {
		await anonymous.dispose();
		await lee.dispose();
		await Promise.all(contexts.map((c) => c.close()));
	}
});
