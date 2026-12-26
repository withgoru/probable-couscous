import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { noTransitions } from './a11y-helpers';
import { classroomWith, lastCode, requestCode, student, typeCode, type Student } from './helpers';

// 008 T033~T035가 함께 쓰는 준비: 회차·퀴즈·출석은 API로 만들고, 화면은 각 시험이 연다.
export const LAPTOP = { width: 1280, height: 800 };
export const P1080 = { width: 1920, height: 1080 };
export const PHONE = { width: 390, height: 844 };
export const FAST = { timeout: 1_000 }; // "1초 안에"
const DECK_ZIP = fileURLToPath(new URL('../../server/tests/fixtures/deck-small.zip', import.meta.url));

export type Room = Awaited<ReturnType<typeof classroomWith>>;

/** 화면을 여는 도우미. `close`를 afterEach에서 부른다. */
export function windows() {
	const contexts: BrowserContext[] = [];
	async function open(browser: Browser, viewport: { width: number; height: number }) {
		const context = await browser.newContext({ viewport });
		contexts.push(context);
		return context.newPage();
	}
	return {
		open,
		async professor(browser: Browser, path: string, viewport: { width: number; height: number } = LAPTOP) {
			const page = await open(browser, viewport);
			await page.goto('/api/auth/github/login');
			await page.waitForURL('**/courses');
			await page.goto(path);
			await noTransitions(page);
			return page;
		},
		async student(browser: Browser, token: string, who: Student) {
			const page = await open(browser, PHONE);
			await requestCode(page, token, who.email);
			await typeCode(page, await lastCode(who.email));
			await page.getByRole('button', { name: '확인하고 입장' }).click();
			await expect(page.getByTitle('수업 슬라이드')).toBeVisible();
			await noTransitions(page);
			return page;
		},
		async close() {
			await Promise.all(contexts.splice(0).map((c) => c.close()));
		}
	};
}

export async function newRoom(label: string, names: string[]) {
	const students = names.map((name, i) => student(`daily${i}`, name, `2024000${i + 1}`));
	const room = await classroomWith(students, `${label} ${Date.now()}`);
	return { ...room, students };
}

export async function newSession(room: Room, title: string, deck = false) {
	const made = await room.api.post(`/api/classrooms/${room.id}/sessions`, { data: { title } });
	expect(made.status(), await made.text()).toBe(201);
	const id = ((await made.json()) as { id: number }).id;
	if (deck) {
		const upload = await room.api.put(`/api/classrooms/${room.id}/sessions/${id}/deck?filename=deck.zip`, {
			headers: { 'Content-Type': 'application/zip' },
			data: readFileSync(DECK_ZIP)
		});
		expect(upload.status(), await upload.text()).toBe(200);
	}
	return id;
}

const sessionPath = (room: Room, sessionId: number) => `/api/classrooms/${room.id}/sessions/${sessionId}`;

export async function post(room: Room, sessionId: number, path: string) {
	const res = await room.api.post(`${sessionPath(room, sessionId)}/${path}`);
	expect(res.status(), await res.text()).toBeLessThan(300);
}

/** 교수의 직접 바꾸기(수기 보정, 003 AC21). 학번으로 학생을 고른다. */
export async function mark(room: Room, sessionId: number, studentNo: string, status: 'present' | 'absent') {
	const table = (await (await room.api.get(`${sessionPath(room, sessionId)}/attendance`)).json()) as {
		students: { roster_entry_id: number; student_no: string }[];
	};
	const entry = table.students.find((s) => s.student_no === studentNo)!;
	const res = await room.api.put(`${sessionPath(room, sessionId)}/attendance/${entry.roster_entry_id}`, { data: { status } });
	expect(res.status(), await res.text()).toBe(200);
}

export async function makeQuiz(room: Room, sessionId: number, prompt: string, choices = ['GET', 'POST']) {
	const res = await room.api.post(`${sessionPath(room, sessionId)}/quizzes`, {
		data: { kind: 'choice', prompt, choices, correct: 0 }
	});
	expect(res.status(), await res.text()).toBe(201);
	return ((await res.json()) as { quiz: { id: number } }).quiz.id;
}

export const setDaily = (room: Room, sessionId: number, quizId: number, daily: boolean) =>
	room.api.put(`${sessionPath(room, sessionId)}/quizzes/${quizId}/daily`, { data: { daily } });

/** 시작한(그리고 끝난) 회차 하나. 적힌 학번만 출석으로 남긴다. */
export async function pastSession(room: Room, title: string, present: string[]) {
	const id = await newSession(room, title);
	await post(room, id, 'start');
	await post(room, id, 'attendance/close');
	for (const no of present) await mark(room, id, no, 'present');
	await post(room, id, 'end');
	return id;
}

/** 학생 카드에서 고르고 답 내기(또는 바꾸기). 내 답 표시가 붙으면 서버에 들어간 것이다. */
export async function pick(page: Page, label: string) {
	const card = page.locator('[data-quiz-card]');
	await card.getByText(label, { exact: true }).click();
	await card.getByRole('button', { name: /^답 (내기|바꾸기)$/ }).click();
	await expect(card.getByRole('radio', { name: new RegExp(`^${label}.*내 답`) })).toBeChecked();
}

/** 참여 표의 한 학생 줄에 보이는 글(학번부터 응답률까지 8칸). */
export async function expectRow(page: Page, studentNo: string, cells: string[]) {
	const row = page.getByRole('row').filter({ has: page.getByRole('cell', { name: studentNo, exact: true }) });
	await expect(row.getByRole('cell')).toHaveText(cells);
}
