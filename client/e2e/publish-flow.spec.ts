import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, request, test, type Page } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, openCourse, requestCode, skipAttendance, student, typeCode } from './helpers';

// 006 T027: 수업 후 공개 전체 흐름 한 줄기(가짜 GitHub 서버, 실제 서버·DB·브라우저).
// 수업 열기 → 학생 입장·채팅·퀴즈 응답 → 마감·종료 → 저장소 연결 → 공개(확인 상자) → 다시 공개 → 내리기 → 기록.
// 가짜 GitHub는 서버 프로세스 안에서 돌고(client/e2e/server.py), 받은 모든 파일을 /api/test/github로 읽는다.
// 화면 한 장씩의 모양은 publish-*.spec.ts가 본다. 여기서는 화면과 서버와 저장소가 이어졌을 때만 보이는 것을 본다.
const BASE = 'http://127.0.0.1:8799';
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));
const ACK = /^공개하면 저장소 기록에 남아/;
const ACK_AGAIN = /^공개하면 저장소 기록에 남아.*이전 내용은 저장소 기록에 남습니다/;
const PDF_BYTES = Buffer.from(
	'%PDF-1.3\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<<\n/Producer (pypdf)\n>>\nendobj\n2 0 obj\n<<\n/Type /Pages\n/Count 1\n/Kids [ 4 0 R ]\n>>\nendobj\n3 0 obj\n<<\n/Type /Catalog\n/Pages 2 0 R\n>>\nendobj\n4 0 obj\n<<\n/Type /Page\n/Resources <<\n>>\n/MediaBox [ 0.0 0.0 612 792 ]\n/Parent 2 0 R\n>>\nendobj\nxref\n0 5\n0000000000 65535 f \n0000000015 00000 n \n0000000054 00000 n \n0000000113 00000 n \n0000000162 00000 n \ntrailer\n<<\n/Size 5\n/Root 3 0 R\n/Info 1 0 R\n>>\nstartxref\n256\n%%EOF\n',
	'latin1'
);

type Github = { head_files: Record<string, string>; blobs: string[]; paths: string[]; commit_messages: string[]; violations: string[] };
const text = (b64: string) => Buffer.from(b64, 'base64').toString('utf8');

async function github(): Promise<Github> {
	const api = await request.newContext({ baseURL: BASE });
	return (await api.get('/api/test/github')).json();
}
/** 이 회차 폴더 아래에 머리 커밋이 가진 파일 경로. 가짜 저장소는 실행 내내 하나라 폴더로 좁힌다. */
const under = (g: Github, folder: string) => Object.keys(g.head_files).filter((p) => p.startsWith(folder + '/'));

async function professor(browser: import('@playwright/test').Browser) {
	const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
	return page;
}

async function connect(page: Page, roomId: number) {
	await openCourse(page, roomId, 'publish');
	await noTransitions(page);
	const card = page.getByRole('region', { name: '수업 후 공개' });
	// GitHub 설치 화면(가짜 서버에는 화면이 없다)에서 돌아오는 것을 흉내 낸다. 링크가 가리키는 설치 주소는 실제 서버가 받아
	// 상태 값과 쿠키를 만들고, 돌아온 주소의 코드 교환·설치 확인·저장소 조회도 실제 서버 코드가 한다
	const href = await card.getByRole('link', { name: '저장소 연결' }).getAttribute('href');
	expect(href).toBe(`/api/publish/github/install?classroom_id=${roomId}`);
	const started = await page.request.get(href!, { maxRedirects: 0 });
	expect(started.status()).toBe(302);
	const location = new URL(started.headers()['location']);
	expect(['/apps/e2e-publisher/installations/new', '/login/oauth/authorize']).toContain(location.pathname); // 설치 화면 또는 이미 설치한 앱의 인증 화면
	const state = location.searchParams.get('state');
	const { code } = await (await page.request.post('/api/test/github/oauth-code', { headers: { Origin: BASE } })).json();
	await page.goto(`/api/publish/github/setup?state=${state}&code=${code}`);
	await expect(page).toHaveURL(new RegExp(`/courses/${roomId}/publish$`));
	await expect(card.getByText('연결됨')).toBeVisible();
	await expect(card.getByText('owner/repo').first()).toBeVisible();
	return card;
}

test('수업 → 학생 데이터 → 종료 → 연결 → 공개 → 다시 공개 → 내리기 → 기록. 올라간 파일에 학생 데이터가 없다 (006 AC16, AC18, AC19, AC22, C2)', async ({ browser }) => {
	test.setTimeout(180_000);
	const kim = student('pubflow', '비밀이름가나', '20249876');
	const token = `비밀토큰${Date.now()}`; // 학생이 쓴 글에만 넣는 표식
	const room = await classroomWith([kim], `공개 흐름 ${Date.now()}`);
	const s = await (await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title: '9주차 1회차' } })).json();
	const sbase = `/api/classrooms/${room.id}/sessions/${s.id}`;

	// 교수 쪽 준비: 슬라이드 묶음, 퀴즈(객관식·단답), 시작
	const upload = await room.api.put(`${sbase}/deck?filename=deck.zip`, { headers: { 'Content-Type': 'application/zip' }, data: readFileSync(DECK_ZIP) });
	expect(upload.status(), await upload.text()).toBe(200);
	const choice = (await (await room.api.post(`${sbase}/quizzes`, { data: { kind: 'choice', prompt: '안전한 HTTP 메서드는?', choices: ['GET', 'POST'], correct: 0 } })).json()).quiz;
	const short = (await (await room.api.post(`${sbase}/quizzes`, { data: { kind: 'short', prompt: '우리나라의 수도는?' } })).json()).quiz;
	expect((await room.api.post(`${sbase}/start`)).status()).toBe(200);
	await skipAttendance(room.api, room.id, s.id); // 출석 기록은 남는다(학생이 들어오면 명단에 있다)

	// 보낸 항목 둘
	for (const [i, body] of ['실습 프롬프트: 오늘 배운 메서드를 정리하세요', '참고 링크 안내: MDN HTTP 문서'].entries()) {
		const sent = await room.api.post(`${sbase}/items`, { data: { body, client_key: `flow-${i}` } });
		expect(sent.status(), await sent.text()).toBe(201);
	}

	// 학생이 들어와 채팅을 쓰고 두 퀴즈에 답한다. 학생이 만든 데이터이므로 어느 것도 올라가면 안 된다
	const pupil = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
	await requestCode(pupil, room.token, kim.email);
	await typeCode(pupil, await lastCode(kim.email));
	await pupil.getByRole('button', { name: '확인하고 입장' }).click();
	await expect(pupil.getByTitle('수업 슬라이드')).toBeVisible();
	const post = async (path: string, data: Record<string, unknown>) => {
		const status = await pupil.evaluate(
			async ([u, b]) => (await fetch(u as string, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status,
			[path, data] as const
		);
		expect(status, path).toBe(201);
	};
	await post(`/api/class/${room.id}/sessions/${s.id}/chat`, { body: `질문입니다 ${token}`, client_key: 'flow-chat' });
	await room.api.post(`${sbase}/quizzes/${choice.id}/open`);
	await post(`/api/class/${room.id}/sessions/${s.id}/quizzes/${choice.id}/answers`, { choice_id: choice.choices[1].id, client_key: 'flow-a1' });
	expect((await room.api.post(`${sbase}/quizzes/${choice.id}/close`)).status()).toBe(200);
	await room.api.post(`${sbase}/quizzes/${short.id}/open`);
	await post(`/api/class/${room.id}/sessions/${s.id}/quizzes/${short.id}/answers`, { text: `단답 ${token}`, client_key: 'flow-a2' });
	expect((await room.api.post(`${sbase}/quizzes/${short.id}/close`)).status()).toBe(200);
	const nickname = ((await (await room.api.get(`${sbase}/chat/messages`)).json()).messages as { nickname: string; body: string }[]).find((m) => m.body.includes(token))!.nickname;
	expect(nickname.length).toBeGreaterThan(0);

	// 수업을 끝낸 뒤 강좌 PDF를 올려 회차에 연결한다 (011 T009/T010: 수업 중 연결 변경 409)
	expect((await room.api.post(`${sbase}/end`)).status()).toBe(200);
	const uploadedPdf = await room.api.post(`/api/classrooms/${room.id}/pdfs?filename=week9.pdf`, {
		headers: { 'Content-Type': 'application/pdf' },
		data: PDF_BYTES
	});
	expect(uploadedPdf.status(), await uploadedPdf.text()).toBe(201);
	const pdfId = ((await uploadedPdf.json()) as { pdf: { id: number } }).pdf.id;
	const pdf = await room.api.put(`${sbase}/pdf`, {
		data: { pdf_id: pdfId, first_page: 1, as_slides: false }
	});
	expect(pdf.status(), await pdf.text()).toBe(200);

	// 연결: 처음에는 연결 전, 연결하면 저장소 이름이 보이고 회차는 "공개 안 함"
	const page = await professor(browser);
	const card = await connect(page, room.id);
	const row = card.getByRole('listitem').filter({ hasText: '9주차 1회차' });
	await expect(row.getByText('공개 안 함')).toBeVisible();

	// 공개 준비: 확인 상자를 누르기 전에는 공개할 수 없다
	await row.getByRole('button', { name: /^공개: / }).click();
	await expect(page.getByRole('heading', { name: '공개 준비 · 9주차 1회차' })).toBeVisible();
	await expect(page.getByText('실습 프롬프트: 오늘 배운 메서드를 정리하세요')).toBeVisible();
	await expect(page.getByRole('checkbox', { name: /실습 프롬프트/ })).toBeChecked();
	await expect(page.getByRole('checkbox', { name: /참고 링크 안내/ })).toBeChecked();
	await expect(page.getByRole('button', { name: '공개하기' })).toBeDisabled();
	await page.getByRole('checkbox', { name: /week9\.pdf/ }).check();
	await page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' }).check();
	await page.getByRole('checkbox', { name: /deck\.zip|슬라이드 묶음 ·|deck-small/ }).first().check();
	for (const prompt of ['안전한 HTTP 메서드는?', '우리나라의 수도는?']) await page.getByRole('checkbox', { name: new RegExp(prompt.replace('?', '\\?')) }).check();
	const beforeFolders = new Set(Object.keys((await github()).head_files).filter((p) => p.startsWith('published/') && p !== 'published/README.md').map((p) => p.split('/').slice(0, 3).join('/')));
	await page.getByRole('checkbox', { name: ACK }).check();
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 60_000 });
	await expect(page.getByRole('link', { name: /저장소에서 보기/ })).toBeVisible();

	// 저장소에는 이 회차 폴더 하나만 새로 생겼고, 학생 데이터는 어디에도 없다(다른 spec이 같은 가짜 저장소를 쓴다)
	let g = await github();
	expect(g.violations, '가짜 GitHub 규칙 위반(published/ 밖, force, 한정 없는 토큰)').toEqual([]);
	const folder = [...new Set(Object.keys(g.head_files).filter((p) => p.startsWith('published/') && p !== 'published/README.md').map((p) => p.split('/').slice(0, 3).join('/')))].filter((f) => !beforeFolders.has(f));
	expect(folder, '올라간 곳은 회차 폴더 하나').toHaveLength(1);
	const first = under(g, folder[0]);
	expect(first.some((p) => p.endsWith('.pdf'))).toBe(true);
	expect(first.some((p) => p.includes('/deck/'))).toBe(true);
	expect(first.some((p) => p.endsWith('.md'))).toBe(true);
	const document = first.find((p) => p.endsWith('.md'))!;
	expect(text(g.head_files[document])).toContain('실습 프롬프트: 오늘 배운 메서드를 정리하세요');
	expect(text(g.head_files[document])).toContain('안전한 HTTP 메서드는?');

	const student_data = [token, nickname, kim.email, kim.no, kim.name];
	function noStudentData(where: Github) {
		const haystacks = [...where.blobs.map(text), ...where.paths, ...where.commit_messages];
		for (const secret of student_data) for (const h of haystacks) expect(h.includes(secret), `학생 데이터 "${secret.slice(0, 6)}…"가 올라갔다`).toBe(false);
	}
	noStudentData(g);

	// 회차 상태와 두 번 누름: 카드는 "공개됨 · 날짜"
	await page.getByRole('button', { name: '수업 후 공개로' }).first().click();
	await expect(card.getByText(/공개됨 · \d{4}-\d{2}-\d{2}/)).toBeVisible();

	// 다시 공개: 같은 준비 화면, 보낸 항목 하나를 뺀다 → 그 파일이 저장소에서 사라지고 확인 상자는 다시 눌러야 한다
	await row.getByRole('button', { name: /^다시 공개: / }).click();
	await expect(page.getByRole('heading', { name: '다시 공개 · 9주차 1회차' })).toBeVisible();
	await page.getByRole('checkbox', { name: /참고 링크 안내/ }).uncheck();
	await expect(page.getByRole('button', { name: '공개하기' })).toBeDisabled(); // 확인 상자는 다시 눌러야 한다
	await expect(page.getByRole('checkbox', { name: ACK_AGAIN })).not.toBeChecked();
	const pdfNotes = page.getByRole('checkbox', { name: '이 PDF에 발표자 노트가 없음을 확인했습니다' });
	if (await pdfNotes.isVisible()) await pdfNotes.check(); // 고른 PDF는 다시 확인한다
	await page.getByRole('checkbox', { name: ACK_AGAIN }).check();
	await page.getByRole('button', { name: '공개하기' }).click();
	await expect(page.getByRole('status')).toContainText('공개했습니다.', { timeout: 60_000 });
	g = await github();
	expect(g.violations).toEqual([]);
	expect(text(g.head_files[document])).not.toContain('참고 링크 안내');
	expect(text(g.head_files[document])).toContain('실습 프롬프트');
	noStudentData(g);

	// 내리기: 확인 문구 → 이 회차 폴더의 파일이 모두 사라지고 회차는 "공개 안 함"
	await page.getByRole('button', { name: '수업 후 공개로' }).first().click();
	await row.getByRole('button', { name: /^내리기: / }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toContainText('저장소에서 이 회차 폴더를 지우는 새 기록을 남깁니다. 이전에 올린 내용은 저장소 기록에 계속 남아 있습니다.');
	await dialog.getByRole('button', { name: '내리기' }).click();
	await expect(page.getByRole('status').filter({ hasText: '내렸습니다.' })).toBeVisible({ timeout: 60_000 });
	await expect(row.getByText('공개 안 함')).toBeVisible();
	g = await github();
	expect(g.violations).toEqual([]);
	expect(under(g, folder[0]), '내린 뒤 회차 폴더에 남은 파일').toEqual([]);
	expect(g.head_files['README.md'], '이 도구가 올리지 않은 파일은 그대로').toBeTruthy();
	noStudentData(g);

	// 기록: 최신이 위 — 내리기, 다시 공개, 공개, 연결
	await expect(card.getByTestId('record-kind')).toHaveText(['내리기', '다시 공개', '공개', '연결']);
});
