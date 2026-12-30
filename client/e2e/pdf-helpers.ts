import { inflateSync } from 'node:zlib';
import { expect, request, type BrowserContext, type Page } from '@playwright/test';
import { openCourse, professor as apiProfessor } from './helpers';

// 011 T021~T022가 함께 쓰는 준비: 쪽마다 표식 글자가 있는 PDF, 올리기·연결, 외부 요청 감시.
export const BASE = 'http://127.0.0.1:8799';
export const LAPTOP = { width: 1280, height: 900 };
export const PHONE = { width: 390, height: 844 };

export type Room = { id: number; api: Awaited<ReturnType<typeof apiProfessor>> };

/** 쪽마다 `marks[i]` 글자 하나가 있는 16:9 PDF. 글꼴은 표준 Helvetica라 뷰어가 같은 출처의 표준 글꼴을 쓴다. */
export function makePdf(marks: string[]): Buffer {
	const objects: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	const kids: string[] = [];
	for (const mark of marks) {
		const page = objects.length + 1;
		kids.push(`${page} 0 R`);
		const content = `BT /F1 72 Tf 80 240 Td (${mark}) Tj ET`;
		objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Resources << /Font << /F1 3 0 R >> >> /Contents ${page + 1} 0 R >>`);
		objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
	}
	objects[1] = `<< /Type /Pages /Count ${marks.length} /Kids [${kids.join(' ')}] >>`;
	let out = '%PDF-1.7\n';
	const offsets = objects.map((body, i) => {
		const at = out.length;
		out += `${i + 1} 0 obj\n${body}\nendobj\n`;
		return at;
	});
	const xref = out.length;
	out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	out += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
	out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
}

/** PDF 바이트 전체와, 압축된 스트림은 풀어서 이어 붙인 글. 범위 밖 표식이 어디에도 없는지 본다. */
export function pdfText(bytes: Buffer): string {
	const raw = bytes.toString('latin1');
	const parts = [raw];
	for (const m of raw.matchAll(/stream\r?\n/g)) {
		const start = m.index + m[0].length;
		const end = raw.indexOf('endstream', start);
		try {
			parts.push(inflateSync(bytes.subarray(start, end)).toString('latin1'));
		} catch {
			/* 압축하지 않은 스트림은 원문에 있다 */
		}
	}
	return parts.join('\n');
}

export async function uploadPdf(room: Room, name: string, marks: string[]): Promise<number> {
	const res = await room.api.post(`/api/classrooms/${room.id}/pdfs?filename=${name}`, {
		headers: { 'Content-Type': 'application/pdf' },
		data: makePdf(marks)
	});
	expect(res.status(), await res.text()).toBe(201);
	return ((await res.json()) as { pdf: { id: number } }).pdf.id;
}

export async function newSession(room: Room, title: string): Promise<number> {
	const res = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } });
	expect(res.status(), await res.text()).toBe(201);
	return ((await res.json()) as { id: number }).id;
}

export async function linkPdf(room: Room, sessionId: number, data: Record<string, unknown>): Promise<number> {
	const res = await room.api.put(`/api/classrooms/${room.id}/sessions/${sessionId}/pdf`, { data });
	expect(res.status(), await res.text()).toBe(200);
	return ((await res.json()) as { pdf: { link_id: number } }).pdf.link_id;
}

/** iframe 뷰어가 지금 그린 쪽의 글. 텍스트 계층이라 글자 선택·낭독이 되는지도 함께 본다(AC23). */
export const shown = (page: Page, title: string | RegExp) => page.getByTitle(title).contentFrame().locator('.textLayer');

/**
 * 이 브라우저의 요청 중 우리 서버가 아닌 곳은 막고 모은다(AC12, 외부망 차단 강의실).
 * 새 창(프로젝터)과 iframe 요청도 컨텍스트에 걸린다.
 */
export async function blockExternal(context: BrowserContext, external: string[]) {
	const ours = (url: string) => /^(data|blob|about):/.test(url) || new URL(url).host === new URL(BASE).host;
	await context.route(
		(url) => !ours(url.href),
		(route) => {
			external.push(route.request().url());
			return route.abort();
		}
	);
	context.on('page', (page) => page.on('websocket', (ws) => ours(ws.url()) || external.push(ws.url())));
}

export async function loginProfessor(page: Page) {
	await page.goto('/api/auth/github/login');
	await page.waitForURL('**/courses');
}

/** 콜백에 code=lee를 직접 줘 다른 교수로 로그인한다(e2e/server.py). */
export async function otherProfessor() {
	const api = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE } });
	const started = await api.get('/api/auth/github/login', { maxRedirects: 0 });
	const state = new URL(started.headers()['location']).searchParams.get('state')!;
	await api.get(`/api/auth/github/callback?code=lee&state=${state}`);
	expect(((await (await api.get('/api/me')).json()) as { login: string }).login).toBe('lee');
	return api;
}

/** 가짜 GitHub 저장소 연결(설치 화면에서 돌아오는 것을 흉내 낸다, publish-flow.spec.ts와 같다). */
export async function connectRepo(page: Page, roomId: number) {
	await openCourse(page, roomId, 'publish');
	const card = page.getByRole('region', { name: '수업 후 공개' });
	const href = await card.getByRole('link', { name: '저장소 연결' }).getAttribute('href');
	const started = await page.request.get(href!, { maxRedirects: 0 });
	const state = new URL(started.headers()['location']).searchParams.get('state');
	const { code } = await (await page.request.post('/api/test/github/oauth-code', { headers: { Origin: BASE } })).json();
	await page.goto(`/api/publish/github/setup?state=${state}&code=${code}`);
	await expect(card.getByText('연결됨')).toBeVisible();
	return card;
}
