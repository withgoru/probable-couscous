import { expect, request, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

const BASE = 'http://127.0.0.1:8799';
let seq = 0;

/** 교수 쪽 준비는 API로 한다(이 E2E는 학생 입장을 본다). 가짜 GitHub라 로그인 시작만 하면 kim으로 로그인된다. */
export async function professor() {
	const api = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { Origin: BASE } });
	const done = await api.get('/api/auth/github/login'); // 리디렉트를 따라가 콜백까지 간다
	expect(done.ok()).toBeTruthy();
	return api;
}

export type Student = { no: string; name: string; email: string };

let people = 0;
/** 이 실행에서 처음 쓰는 이메일의 학생. 메일함을 테스트끼리 같이 쓰므로 이메일이 겹치지 않게 한다. */
export function student(prefix: string, name = '김철수', no = '20240001'): Student {
	people += 1;
	return { no, name, email: `${prefix}${people}-${Date.now()}@e2e.kr` };
}

/** 강좌를 만들고 명단을 넣은 뒤 초대 링크 토큰을 돌려준다. 테스트마다 이름이 다른 새 강좌다. */
export async function classroomWith(students: Student[], name = `E2E 강좌 ${++seq}`) {
	const api = await professor();
	const classroom = await (await api.post('/api/classrooms', { data: { name } })).json();
	for (const s of students) {
		const r = await api.post(`/api/classrooms/${classroom.id}/roster`, { data: { student_no: s.no, name: s.name, email: s.email } });
		expect(r.status(), await r.text()).toBe(201);
	}
	const invite = await (await api.get(`/api/classrooms/${classroom.id}/invite`)).json();
	return { id: classroom.id as number, name, token: invite.token as string, api };
}

/** 그 주소로 마지막에 보낸 인증 코드(메일 작업이 보낼 때까지 기다린다). */
export async function lastCode(email: string): Promise<string> {
	const api = await request.newContext({ baseURL: BASE });
	let code = '';
	await expect
		.poll(async () => {
			const r = await api.get(`/api/test/last-code?to=${encodeURIComponent(email)}`);
			code = r.ok() ? (await r.json()).code : '';
			return code;
		}, { timeout: 10_000 })
		.toMatch(/^\d{6}$/);
	return code;
}

/** 지금까지 받은 코드와 다른 새 코드가 올 때까지 기다린다. */
export async function newCode(email: string, previous: string): Promise<string> {
	let code = previous;
	await expect.poll(async () => (code = await lastCode(email)), { timeout: 10_000 }).not.toBe(previous);
	return code;
}

/**
 * 브라우저를 닫았다 다시 연 것처럼 새 컨텍스트를 만든다. 만료 시각이 없는 쿠키(브라우저를 닫으면 사라지는 쿠키)는 버리고
 * 만료 시각이 있는 쿠키(기기 쿠키, '로그인 유지'를 켠 로그인 쿠키)만 남긴다.
 */
export async function reopen(browser: Browser, context: BrowserContext): Promise<BrowserContext> {
	const state = await context.storageState();
	await context.close();
	return browser.newContext({ storageState: { ...state, cookies: state.cookies.filter((c) => c.expires > 0) } });
}

/** 이메일 단계: 링크를 열고 이메일을 넣어 코드를 받는다(키보드로 제출). */
export async function requestCode(page: Page, token: string, email: string) {
	await page.goto(`/join/${token}`);
	await page.getByLabel('이메일').fill(email);
	await page.getByLabel('이메일').press('Enter');
	await expect(page.getByRole('heading', { level: 1, name: '메일로 받은 코드' })).toBeVisible();
}

export async function typeCode(page: Page, code: string) {
	await page.getByLabel('인증 코드 6자리').fill(code);
	await page.getByRole('button', { name: '확인하고 계속' }).click();
}

/**
 * 002 수업 화면 테스트용: 수업을 시작하면 출석이 저절로 열리고(003 AC2) 결석인 학생은 출석코드 단계를 본다(003 AC10).
 * 출석과 상관없는 테스트는 시작 직후 출석을 마감해 학생이 바로 수업 화면을 보게 한다. 출석 단계는 003 E2E가 본다.
 */
export async function skipAttendance(api: APIRequestContext, classroomId: number, sessionId: number) {
	const res = await api.post(`/api/classrooms/${classroomId}/sessions/${sessionId}/attendance/close`);
	expect(res.status(), await res.text()).toBe(200);
}

/** 교수 수업 화면 오른쪽 카드는 '채팅 N / 퀴즈 / 메시지·자료 보내기' 탭이고 처음은 채팅이다(004 AC12). 보내기 칸을 쓰기 전에 연다. */
export async function openSendTab(page: Page) {
	await page.getByRole('tab', { name: '메시지·자료 보내기' }).click();
	await expect(page.getByRole('tab', { name: '메시지·자료 보내기' })).toHaveAttribute('aria-selected', 'true');
}

/** 학생 수업 화면에서 자료 탭을 연다(004 T015부터 처음 탭은 채팅이다). */
export async function openMaterials(page: Page) {
	await page.getByRole('tab', { name: /^자료/ }).click();
	await expect(page.getByRole('tab', { name: /^자료/ })).toHaveAttribute('aria-selected', 'true');
}

export type CourseTab = 'sessions' | 'roster' | 'invite' | 'participation' | 'publish' | 'settings';
const TAB_NAMES: Record<CourseTab, string> = {
	sessions: '회차',
	roster: '수강생',
	invite: '초대 링크',
	participation: '참여',
	publish: '수업 후 공개',
	settings: '설정'
};

/**
 * 009 T021. 강좌의 탭(또는 회차 화면 `sessions/<번호>`)을 새 주소로 연다. 옛 `/admin` 주소 대신 쓴다.
 * 쿼리가 필요하면 `query`로 준다(예: GitHub에서 돌아온 `?publish=choose`). 탭이면 그 탭이 선택될 때까지 기다린다.
 */
export async function openCourse(page: Page, id: number, tab: CourseTab | `sessions/${number}`, query = '') {
	await page.goto(`/courses/${id}/${tab}${query}`);
	if (!tab.includes('/')) await expect(page.getByRole('tab', { name: TAB_NAMES[tab as CourseTab] })).toHaveAttribute('aria-selected', 'true');
}
