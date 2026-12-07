// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfessorQuizLive, Quiz } from '#lib/quiz.js';

const api = vi.hoisted(() => ({ runQuiz: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), runQuiz: api.runQuiz }));

import { ApiError } from '#lib/api.js';
import ProfessorQuiz from './ProfessorQuiz.svelte';

// 005 T017: 교수 수업 화면의 퀴즈 탭. 이 회차의 퀴즈 목록과 상태, 준비됨 퀴즈의 열기(AC7, AC8)

const quiz = (id: number, over: Partial<Quiz> = {}): Quiz => ({
	id,
	kind: 'choice',
	prompt: `문제 ${id}`,
	state: 'ready',
	choices: [
		{ id: id * 10 + 1, label: 'GET', correct: true },
		{ id: id * 10 + 2, label: 'POST', correct: false }
	],
	result: null,
	...over
});
const live = (quizzes: Quiz[]): ProfessorQuizLive => ({ quizzes, shown: null, connected: 30 });

const onChanged = vi.fn();
function show(props: { quiz?: ProfessorQuizLive; offline?: boolean } = {}) {
	return render(ProfessorQuiz, { classroomId: 7, sessionId: 5, quiz: props.quiz, offline: props.offline ?? false, onChanged });
}
const rows = () => within(screen.getByRole('list', { name: '퀴즈 목록' })).getAllByRole('listitem');
const openButton = (row: HTMLElement) => within(row).getByRole('button', { name: '열기' });

beforeEach(() => {
	api.runQuiz.mockReset();
	onChanged.mockReset();
});
afterEach(cleanup);

describe('퀴즈 목록 (AC7)', () => {
	it('퀴즈가 없으면 빈 문구가 보이고 목록이 없다', () => {
		show({ quiz: live([]) });
		expect(screen.getByText('이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.')).toBeTruthy();
		expect(screen.queryByRole('list', { name: '퀴즈 목록' })).toBeNull();
	});

	it('퀴즈 정보가 없는 상태(이전 서버, 받는 중)도 빈 문구로 보인다', () => {
		show({ quiz: undefined });
		expect(screen.getByText('이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.')).toBeTruthy();
	});

	it('받은 순서대로 문제, 유형, 상태를 보인다', () => {
		show({ quiz: live([quiz(1, { state: 'closed' }), quiz(2, { kind: 'short', choices: [], state: 'open' }), quiz(3)]) });
		const [first, second, third] = rows();
		expect(first.textContent).toContain('문제 1');
		expect(first.textContent).toContain('객관식');
		expect(first.textContent).toContain('마감됨');
		expect(second.textContent).toContain('문제 2');
		expect(second.textContent).toContain('단답');
		expect(second.textContent).toContain('열림');
		expect(third.textContent).toContain('준비됨');
	});

	it('목록이 바뀌면(관리 페이지에서 만든 퀴즈, quiz.list) 새로 고치지 않아도 나타난다', async () => {
		const view = show({ quiz: live([quiz(1)]) });
		expect(rows()).toHaveLength(1);
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { prompt: '새로 만든 문제' })]), offline: false, onChanged });
		expect(rows()).toHaveLength(2);
		expect(rows()[1].textContent).toContain('새로 만든 문제');
	});
});

describe('열기 (AC8)', () => {
	it('준비됨 퀴즈에만 열기가 있다', () => {
		show({ quiz: live([quiz(1, { state: 'closed' }), quiz(2)]) });
		const [closed, ready] = rows();
		expect(within(closed).queryByRole('button')).toBeNull();
		expect(openButton(ready)).toBeTruthy();
	});

	it('열린 퀴즈의 줄에는 열기가 없다', () => {
		show({ quiz: live([quiz(1, { state: 'open' })]) });
		expect(within(rows()[0]).queryByRole('button', { name: '열기' })).toBeNull();
	});

	it('누르면 확인 없이 이 회차의 그 퀴즈를 연다', async () => {
		api.runQuiz.mockResolvedValue({ shown: { id: 2, result_shown: false }, version: 4 });
		show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		expect(api.runQuiz).toHaveBeenCalledWith(7, 5, 2, 'open');
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('여는 동안에는 열기를 다시 누를 수 없고(두 번 누름) 글이 바뀐다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[0]));
		const busy = within(rows()[0]).getByRole('button', { name: '여는 중…' });
		expect(busy.getAttribute('aria-disabled')).toBe('true');
		expect(openButton(rows()[1]).getAttribute('aria-disabled')).toBe('true'); // 다른 퀴즈도 동시에 열지 않는다
		await fireEvent.click(busy);
		await fireEvent.click(openButton(rows()[1]));
		expect(api.runQuiz).toHaveBeenCalledTimes(1);
		finish({ shown: { id: 1, result_shown: false }, version: 4 });
		await new Promise((r) => setTimeout(r, 0));
		expect(openButton(rows()[1]).getAttribute('aria-disabled')).toBe('true'); // 목록이 열림으로 바뀔 때까지(아래 '응답과 목록 사이')
	});

	it('다른 퀴즈가 열려 있으면 열기를 누를 수 없고 AC8 문구가 보인다', async () => {
		show({ quiz: live([quiz(1, { state: 'open' }), quiz(2)]) });
		const note = screen.getByText('열린 퀴즈를 먼저 마감해 주세요.');
		const button = openButton(rows()[1]);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		expect(button.getAttribute('aria-describedby')?.split(' ')).toContain(note.id);
		await fireEvent.click(button);
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('열린 퀴즈가 없거나 열 수 있는 퀴즈가 없으면 AC8 문구가 없다', async () => {
		const view = show({ quiz: live([quiz(1)]) });
		expect(screen.queryByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeNull();
		expect(openButton(rows()[0]).getAttribute('aria-disabled')).toBe('false');
		expect(openButton(rows()[0]).hasAttribute('aria-describedby')).toBe(false);
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1, { state: 'open' }), quiz(2, { state: 'closed' })]), offline: false, onChanged });
		expect(screen.queryByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeNull();
	});

	it('열린 퀴즈를 마감하면 다시 열 수 있다', async () => {
		const view = show({ quiz: live([quiz(1, { state: 'open' }), quiz(2)]) });
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1, { state: 'closed' }), quiz(2)]), offline: false, onChanged });
		expect(openButton(rows()[1]).getAttribute('aria-disabled')).toBe('false');
		expect(screen.queryByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeNull();
	});

	it('연결이 끊기면 열기를 쓸 수 없고 연결 안내를 가리킨다(004와 같음)', async () => {
		show({ quiz: live([quiz(1)]), offline: true });
		const button = openButton(rows()[0]);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		expect(button.getAttribute('aria-describedby')?.split(' ')).toContain('offline-notice');
		await fireEvent.click(button);
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('열면 그 퀴즈의 줄로 초점이 간다(열기가 사라져도 초점이 빠지지 않는다)', async () => {
		api.runQuiz.mockResolvedValue({ shown: { id: 2, result_shown: false }, version: 4 });
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		openButton(rows()[1]).focus();
		await fireEvent.click(openButton(rows()[1]));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(within(rows()[1]).getByRole('button')); // 목록이 바뀌기 전에는 버튼에 그대로
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
		// 한 번 옮긴 뒤에는 목록이 바뀌어도(마감 등) 다시 가져오지 않는다
		const elsewhere = document.body.appendChild(document.createElement('button'));
		elsewhere.focus();
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'closed' })]), offline: false, onChanged });
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(elsewhere);
		expect(openButton(rows()[0]).getAttribute('aria-disabled')).toBe('false'); // 마감하면 다른 퀴즈를 열 수 있다
		elsewhere.remove();
	});

	it('목록이 응답보다 먼저 와도 그 줄로 초점이 간다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		finish({ shown: { id: 2, result_shown: false }, version: 4 });
		await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
	});
});

describe('응답과 목록 사이 (리뷰)', () => {
	it('응답은 왔는데 목록이 아직 준비됨이면 그 버튼은 여는 중이고 다른 열기도 막힌다(늦은 quiz.list)', async () => {
		api.runQuiz.mockResolvedValue({ shown: { id: 1, result_shown: false }, version: 4 });
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[0]));
		await waitFor(() => expect(api.runQuiz).toHaveBeenCalledTimes(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(within(rows()[0]).getByRole('button', { name: '여는 중…' })).toBeTruthy();
		expect(openButton(rows()[1]).getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(openButton(rows()[1]));
		expect(api.runQuiz).toHaveBeenCalledTimes(1);
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1, { state: 'open' }), quiz(2)]), offline: false, onChanged });
		expect(screen.getByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeTruthy();
	});

	it('서버는 열었는데 응답만 끊겼으면(목록은 이미 열림) 오류를 보이지 않고 그 줄로 초점이 간다', async () => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		fail(new TypeError('Failed to fetch'));
		await waitFor(() => expect(document.activeElement).toBe(rows()[1]));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('열기를 누른 뒤 교수가 초점을 다른 곳으로 옮겼으면 가져오지 않는다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		const elsewhere = document.body.appendChild(document.createElement('button'));
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		elsewhere.focus();
		finish({ shown: { id: 2, result_shown: false }, version: 4 });
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(elsewhere);
		elsewhere.remove();
	});
});

describe('열지 못했을 때 (C12)', () => {
	it('서버가 거절하면 그 이유를 보이고 수업 상태를 다시 받는다(그 사이 다른 퀴즈가 열림)', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(409, '열린 퀴즈를 먼저 마감해 주세요.'));
		show({ quiz: live([quiz(1)]) });
		await fireEvent.click(openButton(rows()[0]));
		expect((await screen.findByRole('alert')).textContent).toContain('열린 퀴즈를 먼저 마감해 주세요.');
		expect(onChanged).toHaveBeenCalledTimes(1);
	});

	it('열린 퀴즈 때문에 거절된 안내는 그 퀴즈가 마감되면 걷힌다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(409, '열린 퀴즈를 먼저 마감해 주세요.'));
		const view = show({ quiz: live([quiz(1)]) });
		await fireEvent.click(openButton(rows()[0]));
		await screen.findByRole('alert');
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		expect(screen.getByRole('alert')).toBeTruthy(); // 아직 열려 있다
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'closed' })]), offline: false, onChanged });
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});

	it('지워진 퀴즈(404)도 이유를 보이고 다시 받는다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(404, '찾을 수 없는 퀴즈입니다.'));
		show({ quiz: live([quiz(1)]) });
		await fireEvent.click(openButton(rows()[0]));
		expect((await screen.findByRole('alert')).textContent).toContain('찾을 수 없는 퀴즈입니다.');
		expect(onChanged).toHaveBeenCalledTimes(1);
	});

	it('서버 오류(500)는 거절이 아니라 실패로 보고 다시 받지 않는다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(500, '서버 오류'));
		show({ quiz: live([quiz(1)]) });
		await fireEvent.click(openButton(rows()[0]));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('퀴즈를 열지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('네트워크가 끊겨 실패하면 무엇이 안 됐는지와 할 일을 보이고, 다시 누를 수 있다', async () => {
		api.runQuiz.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		show({ quiz: live([quiz(1)]) });
		await fireEvent.click(openButton(rows()[0]));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('퀴즈를 열지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(onChanged).not.toHaveBeenCalled();
		api.runQuiz.mockResolvedValueOnce({ shown: { id: 1, result_shown: false }, version: 4 });
		await fireEvent.click(openButton(rows()[0]));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull()); // 다시 누르면 지난 오류는 걷힌다
		expect(api.runQuiz).toHaveBeenCalledTimes(2);
	});
});
