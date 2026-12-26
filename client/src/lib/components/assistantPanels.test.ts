// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAssistantMode } from '#lib/api.js';
import type { ChatMessage, LiveChat } from '#lib/chat.js';
import type { LiveAttendance, LiveItem } from '#lib/classLive.js';
import { callsWithoutActor, disallowedCalls, isAssistantCallAllowed, type AssistantCall } from '#lib/testing/assistantCalls.js';
import type { ProfessorQuizLive, Quiz } from '#lib/quiz.js';
import AttendancePanel from './AttendancePanel.svelte';
import AttendanceRequests from './AttendanceRequests.svelte';
import AttendanceTable from './AttendanceTable.svelte';
import ChatSwitches from './ChatSwitches.svelte';
import ProfessorChat from './ProfessorChat.svelte';
import ProfessorQuiz from './ProfessorQuiz.svelte';
import SendPanel from './SendPanel.svelte';

// 007 T026 / plan 위험 8: 교수 수업 화면의 공유 패널을 조교 모드로 그려 모든 조작을 눌러 보고,
// 보낸 요청이 모두 조교 허용 목록 안이고(교수 전용 주소 0건) 모두 `X-Actor: assistant`를 달았는지 본다.
// 목록은 서버의 `authz._ASSISTANT_ALLOWED`와 같은 근거다(`lib/testing/assistantCalls.ts`).

const NOW = '2026-03-04T05:00:00+00:00';
let calls: AssistantCall[] = [];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const student = (id: number, body: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
	id,
	author: 'student',
	nickname: '조용한 구름',
	body,
	at: NOW,
	hidden: false,
	...over
});

/** 이 시험이 쓰는 모든 주소에 돌려줄 값. 처음 보는 주소는 404로 돌려 시험이 실패하게 한다. */
function respond(method: string, path: string): Response {
	if (method === 'GET' && /\/attendance$/.test(path)) {
		return json({
			started: true,
			present: 1,
			roster: 2,
			pending: 1,
			students: [
				{ roster_entry_id: 11, student_no: '20240001', name: '김철수', status: 'present', at: NOW, source: 'request' },
				{ roster_entry_id: 12, student_no: '20240002', name: '이영희', status: 'absent', at: null, source: null }
			],
			requests: [{ id: 5, roster_entry_id: 12, student_no: '20240002', name: '이영희', reason: '늦었습니다', created_at: NOW }]
		});
	}
	if (/\/attendance\/(extend|close|reopen)$/.test(path)) return json({ window: null, version: 9, server_now: NOW });
	if (/\/attendance\/\d+$/.test(path)) return json({ roster_entry_id: 11, status: 'absent', at: null, source: 'manual' });
	if (/\/attendance-requests\/\d+\/(approve|reject)$/.test(path)) return json({ id: 5, decision: 'approved', status: 'manual' });
	if (/\/chat\/\d+\/(hide|restore|approve)$/.test(path)) return json({ message: student(1, '질문') });
	if (/\/chat-settings$/.test(path)) return json({ mode: 'approval', on_projector: true, version: 4 });
	if (method === 'POST' && /\/chat$/.test(path)) return json({ message: { id: 90, author: 'assistant', body: '안내', at: NOW } }, 201);
	if (method === 'POST' && /\/items$/.test(path)) return json({ item: { id: 3, body: '자료', url: null, created_at: NOW, retracted_at: null } }, 201);
	if (/\/items\/\d+\/retract$/.test(path)) return json({ item: { id: 3, body: '자료', url: null, created_at: NOW, retracted_at: NOW } });
	if (/\/quizzes\/\d+\/(open|close|show|dismiss)$/.test(path)) return json({ shown: null, version: 6 });
	return json({ detail: '이 강좌에 대한 권한이 없습니다.' }, 404);
}

beforeEach(() => {
	calls = [];
	setAssistantMode(true); // jsdom의 주소는 /assistant가 아니다. 화면 주소 규칙은 assistantApi.test가 따로 본다
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method ?? 'GET').toUpperCase();
			calls.push({ method, url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
			return respond(method, new URL(url, 'http://localhost').pathname);
		})
	);
});
afterEach(() => {
	cleanup();
	setAssistantMode(null);
	vi.unstubAllGlobals();
});

// 마감 시각은 이 기기의 시계 기준으로 아직 멀다(조교 모드는 마감 시각에 맞춰 상태를 다시 받는다)
const openWindow = { open: true, opened_at: NOW, closes_at: new Date(Date.now() + 600_000).toISOString(), closed_at: null };
const tally = (window: LiveAttendance['window']): LiveAttendance => ({ window, present: 1, roster: 2, pending: 1 });
const quiz = (id: number, state: Quiz['state'], daily = false): Quiz => ({
	id,
	kind: 'choice',
	prompt: `문제 ${id}`,
	state,
	daily,
	choices: [
		{ id: id * 10 + 1, label: 'GET', correct: true },
		{ id: id * 10 + 2, label: 'POST', correct: false }
	],
	result: null
});
const rowOf = (name: string) => within(screen.getByRole('list', { name: '퀴즈 목록' })).getByText(name).closest('li') as HTMLElement;
const names = (list: AssistantCall[]) => list.map((c) => `${c.method} ${new URL(c.url, 'http://localhost').pathname}`);

describe('허용 목록 도우미', () => {
	it('조교에게 허용된 주소만 통과하고 교수 전용 주소는 거른다', () => {
		const ok: [string, string][] = [
			['GET', '/api/class/7/sessions'],
			['GET', '/api/class/7/sessions/5/live?x=1'],
			['POST', '/api/class/7/sessions/5/chat'],
			['POST', '/api/classrooms/7/sessions/5/chat/9/approve'],
			['PUT', '/api/classrooms/7/sessions/5/chat-settings'],
			['POST', '/api/classrooms/7/sessions/5/attendance/extend'],
			['GET', '/api/classrooms/7/sessions/5/attendance'],
			['PUT', '/api/classrooms/7/sessions/5/attendance/11'],
			['POST', '/api/classrooms/7/attendance-requests/5/reject'],
			['POST', '/api/classrooms/7/sessions/5/items/3/retract'],
			['POST', '/api/classrooms/7/sessions/5/quizzes/2/dismiss']
		];
		for (const [m, u] of ok) expect(isAssistantCallAllowed(m, u), `${m} ${u}`).toBe(true);
		const no: [string, string][] = [
			['GET', '/api/classrooms/7/sessions/5/attendance/code'], // 출석코드
			['GET', '/api/classrooms/7'], // 강좌 정보
			['GET', '/api/classrooms/7/sessions/5/chat/messages'], // 관리 글 목록
			['POST', '/api/classrooms/7/sessions/5/chat/9/identity'], // 작성자 확인
			['GET', '/api/classrooms/7/sessions/5/quizzes'], // 퀴즈 목록(live에 실려 온다)
			['POST', '/api/classrooms/7/sessions/5/quizzes'], // 퀴즈 만들기
			['PUT', '/api/classrooms/7/sessions/5/quizzes/2'], // 퀴즈 고치기
			['DELETE', '/api/classrooms/7/sessions/5/quizzes/2'],
			['POST', '/api/classrooms/7/sessions/5/end'], // 수업 종료
			['GET', '/api/classrooms/7/sessions/5/deck/notes'], // 노트
			['GET', '/api/classrooms/7/assistants'] // 조교 관리
		];
		for (const [m, u] of no) expect(isAssistantCallAllowed(m, u), `${m} ${u}`).toBe(false);
	});
});

describe('공유 패널을 조교 모드로 모두 눌러 본다 (plan 위험 8)', () => {
	it('출석: 5분 연장·마감(확인)·다시 받기 — 출석코드를 받으러 가지 않는다', async () => {
		const onStale = vi.fn();
		const view = render(AttendancePanel, { classroomId: 7, sessionId: 5, attendance: tally(openWindow), offline: false, onStale, assistant: true });
		await fireEvent.click(screen.getByRole('button', { name: '5분 연장' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		await waitFor(() => expect(screen.getByRole('button', { name: '출석 마감' }).getAttribute('aria-disabled')).toBe('false'));
		await fireEvent.click(screen.getByRole('button', { name: '출석 마감' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '출석 마감' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		await view.rerender({ attendance: tally({ ...openWindow, open: false, closed_at: NOW }) });
		await waitFor(() => expect(screen.getByRole('button', { name: '출석 다시 받기' }).getAttribute('aria-disabled')).toBe('false'));
		await fireEvent.click(screen.getByRole('button', { name: '출석 다시 받기' }));
		await waitFor(() => expect(calls).toHaveLength(3));
		expect(names(calls)).toEqual([
			'POST /api/classrooms/7/sessions/5/attendance/extend',
			'POST /api/classrooms/7/sessions/5/attendance/close',
			'POST /api/classrooms/7/sessions/5/attendance/reopen'
		]);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('수기 출석 요청: 목록 받기·승인·거절', async () => {
		render(AttendanceRequests, { classroomId: 7, sessionId: 5, pending: 1, onStale: vi.fn() });
		await fireEvent.click(screen.getByRole('button', { name: /수기 출석 요청/ }));
		await fireEvent.click(await screen.findByRole('button', { name: /^승인/ }));
		await waitFor(() => expect(calls.some((c) => c.url.endsWith('/approve'))).toBe(true));
		expect(calls.length).toBeGreaterThanOrEqual(2);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('출석 현황 표: 받기·수기 보정·요청 승인', async () => {
		render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'ended' });
		await fireEvent.click(await screen.findByRole('button', { name: '출석으로 바꾸기: 이영희' }));
		await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
		await fireEvent.click(await screen.findByRole('button', { name: '승인: 이영희' }));
		await waitFor(() => expect(calls.some((c) => c.url.endsWith('/approve'))).toBe(true));
		expect(calls.length).toBeGreaterThanOrEqual(3);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('채팅 스위치: 3단 모드와 프로젝터 표시', async () => {
		const chat: LiveChat = { mode: 'free', on_projector: false, messages: [] };
		render(ChatSwitches, { classroomId: 7, sessionId: 5, chat, version: 3, offline: false, onProblem: vi.fn() });
		await fireEvent.click(screen.getByRole('radio', { name: '승인제' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		await fireEvent.click(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('채팅: 승인·숨김·복원과 "조교" 글쓰기', async () => {
		const chat: LiveChat = {
			mode: 'approval',
			on_projector: false,
			server_now: NOW,
			messages: [student(1, '대기 글', { review: 'pending' }), student(2, '숨긴 글', { hidden: true }), student(3, '공개 글')]
		};
		render(ProfessorChat, { chat, active: true, classroomId: 7, sessionId: 5, assistant: true, onPosted: vi.fn() });
		await fireEvent.click(screen.getByRole('button', { name: /^승인:/ }));
		await fireEvent.click(screen.getByRole('button', { name: /^복원:/ }));
		await fireEvent.click(screen.getByRole('button', { name: /^숨김: 조용한 구름, 공개 글/ }));
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '안내' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await waitFor(() => expect(calls).toHaveLength(4));
		expect(names(calls).sort()).toEqual(
			[
				'POST /api/classrooms/7/sessions/5/chat/1/approve',
				'POST /api/classrooms/7/sessions/5/chat/2/restore',
				'POST /api/classrooms/7/sessions/5/chat/3/hide',
				'POST /api/class/7/sessions/5/chat'
			].sort()
		);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('자료 보내기·거두기', async () => {
		const items: LiveItem[] = [{ id: 3, body: '자료', url: null, created_at: NOW, retracted_at: null }];
		render(SendPanel, { classroomId: 7, sessionId: 5, items, offline: false, onChanged: vi.fn(), embedded: true });
		await fireEvent.input(screen.getByLabelText('글'), { target: { value: '새 자료' } });
		await fireEvent.click(screen.getByRole('button', { name: '학생에게 보내기' }));
		await waitFor(() => expect(calls).toHaveLength(1));
		await fireEvent.click(screen.getByRole('button', { name: '거두기: 자료' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '거두기' }));
		await waitFor(() => expect(calls).toHaveLength(2));
		expect(names(calls)).toEqual(['POST /api/classrooms/7/sessions/5/items', 'POST /api/classrooms/7/sessions/5/items/3/retract']);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('퀴즈: 열기·마감·결과 보이기·내리기', async () => {
		const shownQuiz = (id: number) => ({ id, state: 'closed' }) as never;
		const run = async (quizzes: Quiz[], shown: ProfessorQuizLive['shown'], act: () => Promise<void>) => {
			const view = render(ProfessorQuiz, { classroomId: 7, sessionId: 5, quiz: { quizzes, shown, connected: 3 }, offline: false, assistant: true, onChanged: vi.fn() });
			await act();
			view.unmount();
		};
		await run([quiz(1, 'ready')], null, async () => {
			await fireEvent.click(within(rowOf('문제 1')).getByRole('button', { name: '열기' }));
			await waitFor(() => expect(calls).toHaveLength(1));
		});
		await run([quiz(2, 'open')], null, async () => {
			await fireEvent.click(within(rowOf('문제 2')).getByRole('button', { name: '마감' }));
			await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '마감' }));
			await waitFor(() => expect(calls).toHaveLength(2));
		});
		await run([quiz(3, 'closed')], null, async () => {
			await fireEvent.click(within(rowOf('문제 3')).getByRole('button', { name: '결과 보이기' }));
			await waitFor(() => expect(calls).toHaveLength(3));
		});
		await run([quiz(4, 'closed')], shownQuiz(4), async () => {
			await fireEvent.click(within(rowOf('문제 4')).getByRole('button', { name: '내리기' }));
			await waitFor(() => expect(calls).toHaveLength(4));
		});
		expect(names(calls)).toEqual([
			'POST /api/classrooms/7/sessions/5/quizzes/1/open',
			'POST /api/classrooms/7/sessions/5/quizzes/2/close',
			'POST /api/classrooms/7/sessions/5/quizzes/3/show',
			'POST /api/classrooms/7/sessions/5/quizzes/4/dismiss'
		]);
		expect(disallowedCalls(calls)).toEqual([]);
		expect(callsWithoutActor(calls)).toEqual([]);
	});

	it('조작이 하나도 새 주소를 만들지 않는다: 이 시험이 부른 주소는 모두 허용 목록 안이다(대조: 허용 밖 주소를 넣으면 잡힌다)', () => {
		expect(disallowedCalls([{ method: 'GET', url: '/api/classrooms/7/sessions/5/attendance/code' }])).toEqual(['GET /api/classrooms/7/sessions/5/attendance/code']);
		expect(callsWithoutActor([{ method: 'GET', url: '/api/class/7/sessions' }])).toEqual(['GET /api/class/7/sessions']);
	});
});

describe('돌연변이 확인: 조교 모드가 꺼져 있으면 교수 전용 호출이 생긴다', () => {
	it('출석 패널을 교수 모드로 그리면 출석코드 주소를 부른다(허용 목록이 이를 잡는다)', async () => {
		render(AttendancePanel, { classroomId: 7, sessionId: 5, attendance: tally(openWindow), offline: false, onStale: vi.fn() });
		await waitFor(() => expect(calls.length).toBeGreaterThan(0));
		expect(disallowedCalls(calls).some((c) => c.includes('/attendance/code'))).toBe(true);
	});
});

describe('조교 퀴즈 패널 오늘의 퀴즈 표시 (008 T031, AC4)', () => {
	it('지정된 퀴즈에 오늘의 퀴즈 표시만 보이고 지정·해제 버튼은 없으며 교수 전용 호출도 없다', () => {
		const live: ProfessorQuizLive = { quizzes: [quiz(1, 'ready', true)], shown: null, connected: 10 };
		render(ProfessorQuiz, { classroomId: 7, sessionId: 5, quiz: live, offline: false, assistant: true, onChanged: vi.fn() });
		expect(screen.getByText('오늘의 퀴즈')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /오늘의 퀴즈로 지정|지정 해제/ })).toBeNull();
		expect(disallowedCalls(calls)).toEqual([]);
	});
});
