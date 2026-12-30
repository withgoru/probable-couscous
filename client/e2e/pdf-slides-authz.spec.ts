import { expect, request, test, type APIRequestContext, type APIResponse, type BrowserContext } from '@playwright/test';
import { addAssistant, enterAsAssistant, taEmail } from './assistant-helpers';
import { classroomWith, lastCode, requestCode, skipAttendance, student, typeCode } from './helpers';
import { BASE, LAPTOP, loginProfessor, makePdf, newSession, otherProfessor, PHONE, shown, uploadPdf, linkPdf } from './pdf-helpers';

// 011 T022: 조교·학생·다른 교수·익명의 직접 요청은 거절되고, 원본 PDF와 회차 범위 밖 쪽을 받는 길이 없다(AC20, AC21, C5, C8).
const DENIED = '이 강좌에 대한 권한이 없습니다.';
const MARKS = ['PAGE-1', 'PAGE-2', 'PAGE-3', 'PAGE-4', 'PAGE-5'];

async function expectNoPdf(res: APIResponse, label: string, statuses: number[]) {
	expect(statuses, `${label}: ${res.status()}`).toContain(res.status());
	const body = (await res.body()).toString('latin1');
	expect(body, label).not.toContain('%PDF');
	for (const mark of MARKS) expect(body, label).not.toContain(mark);
}

test('강좌 PDF 관리·연결·공개 전환은 그 강좌의 교수만, 원본과 범위 밖 쪽은 누구에게도 학생 경로로 나가지 않는다', async ({ browser }) => {
	test.setTimeout(180_000);
	const kim = student('pdfauthz', '최비밀', '20249999');
	const room = await classroomWith([kim], `PDF 권한 ${Date.now()}`);
	const sid = await newSession(room, '1주차');
	const publicOnly = await newSession(room, '2주차');
	const pdfId = await uploadPdf(room, 'week1.pdf', MARKS);
	const linkId = await linkPdf(room, sid, { pdf_id: pdfId, first_page: 2, last_page: 4, as_slides: true });
	const publicOnlyLink = await linkPdf(room, publicOnly, { pdf_id: pdfId, as_slides: false });

	const base = `/api/classrooms/${room.id}`;
	const slides = `/api/class/${room.id}/sessions/${sid}/slides/${linkId}.pdf`;
	const pdfBody = makePdf(['NEW']);
	const binary = { 'Content-Type': 'application/pdf' };
	/** 교수 전용 요청 전부(011 AC20). */
	const professorOnly = [
		{ method: 'GET', url: `${base}/pdfs` },
		{ method: 'POST', url: `${base}/pdfs?filename=x.pdf`, data: pdfBody, headers: binary },
		{ method: 'PUT', url: `${base}/pdfs/${pdfId}?filename=x.pdf&confirmed=true`, data: pdfBody, headers: binary },
		{ method: 'DELETE', url: `${base}/pdfs/${pdfId}?confirmed=true` },
		{ method: 'PUT', url: `${base}/sessions/${sid}/pdf`, data: { pdf_id: pdfId, as_slides: false } },
		{ method: 'DELETE', url: `${base}/sessions/${sid}/pdf` },
		{ method: 'GET', url: `${base}/sessions/${sid}/pdf` },
		{ method: 'PUT', url: `${base}/sessions/${sid}/deck/visibility`, data: { public: true } }
	];
	/** 원본을 흉내 낸 주소. SPA 화면(HTML)이나 404만 나온다. */
	const originals = [`${base}/pdfs/${pdfId}`, `/pdfs/${room.id}/${pdfId}.pdf`, `/decks/${linkId}/index.html`];

	async function denyAll(api: APIRequestContext, who: string, status: number, headers: Record<string, string> = {}) {
		for (const a of professorOnly) {
			const res = await api.fetch(a.url, { method: a.method, data: a.data, headers: { Origin: BASE, ...a.headers, ...headers } });
			const label = `${who} ${a.method} ${a.url}`;
			await expectNoPdf(res, label, [status]);
			if (status === 403) expect(((await res.json()) as { detail: string }).detail, label).toBe(DENIED);
		}
		for (const url of originals) await expectNoPdf(await api.fetch(url, { headers }), `${who} GET ${url}`, [200, 401, 403, 404, 405]);
	}
	const snapshot = async () => ({
		pdfs: await (await room.api.get(`${base}/pdfs`)).json(),
		sessions: await (await room.api.get(`${base}/sessions`)).json()
	});
	const before = await snapshot();

	const contexts: BrowserContext[] = [];
	const open = async (viewport: { width: number; height: number }) => {
		const context = await browser.newContext({ viewport });
		contexts.push(context);
		return context.newPage();
	};
	const anonymous = await request.newContext({ baseURL: BASE });
	const lee = await otherProfessor();
	try {
		// 조교와 학생 입장
		const email = taEmail('pdfauthz-ta');
		const ta = await addAssistant(room, '조교', email);
		const assistant = await open(PHONE);
		await enterAsAssistant(assistant, room.id, ta.token, email);
		const pupil = await open(PHONE);
		await requestCode(pupil, room.token, kim.email);
		await typeCode(pupil, await lastCode(kim.email));
		await pupil.getByRole('button', { name: '확인하고 입장' }).click();
		await expect(pupil.getByText('지금 진행 중인 수업이 없습니다.', { exact: false })).toBeVisible();

		await denyAll(assistant.request, '조교', 403, { 'X-Actor': 'assistant' });
		await denyAll(assistant.request, '조교(헤더 없음)', 403);
		// 교수 전용 경로(`guard`)는 학생 로그인을 보지 않아 학생은 로그인 안 한 요청과 같은 401이다(002부터의 규칙)
		await denyAll(pupil.request, '학생', 401);
		await denyAll(lee, '다른 교수', 403);
		await denyAll(anonymous, '익명', 401);
		expect(await snapshot()).toEqual(before); // 아무것도 바뀌지 않았다

		// 수업용 경로: 비공개·수업 밖이면 학생에게 없고, 조교·다른 교수·익명은 늘 거절
		await expectNoPdf(await pupil.request.get(slides), '학생 비공개 수업 밖', [404]);
		const assistantSlides = () => assistant.request.get(slides, { headers: { 'X-Actor': 'assistant' } });
		await expectNoPdf(await assistantSlides(), '조교', [403]);
		await expectNoPdf(await lee.get(slides), '다른 교수', [403]);
		await expectNoPdf(await anonymous.get(slides), '익명', [401]);

		// 화면에도 길이 없다
		for (const [page, who] of [[assistant, '조교'], [pupil, '학생']] as const) {
			await page.goto(`/courses/${room.id}/sessions/${sid}`);
			await expect(page, who).toHaveURL(/\/login/);
			await expect(page.locator('body'), who).not.toContainText('week1.pdf');
		}
		const other = await open(LAPTOP);
		const started = await other.request.get('/api/auth/github/login', { maxRedirects: 0 });
		const state = new URL(started.headers()['location']).searchParams.get('state')!;
		await other.goto(`/api/auth/github/callback?code=lee&state=${state}`);
		await other.goto(`/courses/${room.id}/sessions/${sid}`);
		await expect(other.getByRole('alert')).toContainText('찾을 수 없습니다.');
		await expect(other.locator('body')).not.toContainText('week1.pdf');
		await other.goto(`/viewer/pdf?c=${room.id}&s=${sid}&l=${linkId}&preview=1`);
		await expect(other.getByRole('alert')).toContainText('PDF를 불러오지 못했습니다.');

		// 수업 중: 학생은 회차 범위(2~4쪽)만 담은 파일을 받는다. 공개용 연결은 수업 경로에 없다(AC21)
		expect((await room.api.post(`${base}/sessions/${sid}/start`)).status()).toBe(200);
		await skipAttendance(room.api, room.id, sid);
		await pupil.goto(`/join/${room.token}`);
		await expect(shown(pupil, '수업 슬라이드')).toHaveText('PAGE-2');
		const received = await pupil.request.get(slides);
		expect(received.status()).toBe(200);
		expect(received.headers()['cache-control']).toBe('private, no-store');
		const bytes = (await received.body()).toString('latin1');
		for (const outside of ['PAGE-1', 'PAGE-5']) expect(bytes).not.toContain(outside);
		await expectNoPdf(await assistantSlides(), '수업 중 조교', [403]);
		await expectNoPdf(await lee.get(slides), '수업 중 다른 교수', [403]);
		await expectNoPdf(
			await pupil.request.get(`/api/class/${room.id}/sessions/${publicOnly}/slides/${publicOnlyLink}.pdf`),
			'공개용 연결',
			[404]
		);

		// 다른 강좌의 번호로는 섞이지 않는다(C5)
		const otherRoom = await classroomWith([], `다른 강좌 ${Date.now()}`);
		await expectNoPdf(
			await room.api.get(`/api/class/${otherRoom.id}/sessions/${sid}/slides/${linkId}.pdf`),
			'다른 강좌 주소',
			[404]
		);

		// 수업이 끝나면 비공개 PDF는 다시 학생에게 없다
		expect((await room.api.post(`${base}/sessions/${sid}/end`)).status()).toBe(200);
		await expectNoPdf(await pupil.request.get(slides), '학생 비공개 종료', [404]);

		// 교수 화면에서는 볼 수 있다(대조)
		const teacher = await open(LAPTOP);
		await loginProfessor(teacher);
		expect((await teacher.request.get(slides)).status()).toBe(200);
	} finally {
		await anonymous.dispose();
		await lee.dispose();
		await Promise.all(contexts.map((c) => c.close()));
	}
});
