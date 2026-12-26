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
	daily: false,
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
// 열린 퀴즈의 줄 안에는 막대·답 목록의 li가 있으므로 바로 아래 줄만 센다
const rows = () => [...screen.getByRole('list', { name: '퀴즈 목록' }).querySelectorAll<HTMLElement>(':scope > li')];
const closeButton = (row: HTMLElement) => within(row).getByRole('button', { name: '마감' });
const showButton = (row: HTMLElement) => within(row).getByRole('button', { name: '결과 보이기' });
const dismissButton = (row: HTMLElement) => within(row).getByRole('button', { name: '내리기' });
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
		expect(within(closed).queryByRole('button', { name: '열기' })).toBeNull();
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

	it('열린 퀴즈가 없거나, 열린 퀴즈뿐이라 막을 버튼이 없으면 AC8 문구가 없다', async () => {
		const view = show({ quiz: live([quiz(1)]) });
		expect(screen.queryByText('열린 퀴즈를 먼저 마감해 주세요.')).toBeNull();
		expect(openButton(rows()[0]).getAttribute('aria-disabled')).toBe('false');
		expect(openButton(rows()[0]).hasAttribute('aria-describedby')).toBe(false);
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1, { state: 'open' })]), offline: false, onChanged });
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

	it('열면 그 퀴즈의 마감으로 초점이 간다(열기가 사라져도 초점이 빠지지 않는다)', async () => {
		api.runQuiz.mockResolvedValue({ shown: { id: 2, result_shown: false }, version: 4 });
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		openButton(rows()[1]).focus();
		await fireEvent.click(openButton(rows()[1]));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(within(rows()[1]).getByRole('button')); // 목록이 바뀌기 전에는 버튼에 그대로
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		await waitFor(() => expect(document.activeElement).toBe(closeButton(rows()[1])));
		// 한 번 옮긴 뒤에는 목록이 바뀌어도(마감 등) 다시 가져오지 않는다
		const elsewhere = document.body.appendChild(document.createElement('button'));
		elsewhere.focus();
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'closed' })]), offline: false, onChanged });
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(elsewhere);
		expect(openButton(rows()[0]).getAttribute('aria-disabled')).toBe('false'); // 마감하면 다른 퀴즈를 열 수 있다
		elsewhere.remove();
	});

	it('목록이 응답보다 먼저 와도 그 마감으로 초점이 간다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		finish({ shown: { id: 2, result_shown: false }, version: 4 });
		await waitFor(() => expect(document.activeElement).toBe(closeButton(rows()[1])));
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

	it('서버는 열었는데 응답만 끊겼으면(목록은 이미 열림) 오류를 보이지 않고 그 마감으로 초점이 간다', async () => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const view = show({ quiz: live([quiz(1), quiz(2)]) });
		await fireEvent.click(openButton(rows()[1]));
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: live([quiz(1), quiz(2, { state: 'open' })]), offline: false, onChanged });
		fail(new TypeError('Failed to fetch'));
		await waitFor(() => expect(document.activeElement).toBe(closeButton(rows()[1])));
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

// --- T018: 열린 퀴즈의 응답 수와 마감(AC9, AC10, AC14) -----------------------------------------------

const answered = (id: number, over: Partial<Quiz> = {}) =>
	quiz(id, {
		state: 'open',
		result: {
			total: 3,
			choices: [
				{ choice_id: id * 10 + 1, count: 2, percent: 67 },
				{ choice_id: id * 10 + 2, count: 1, percent: 33 }
			],
			correct_percent: 67
		},
		...over
	});
const shortOpen = (id: number, groups: { text: string; count: number }[]) =>
	quiz(id, { kind: 'short', choices: [], state: 'open', result: { total: groups.reduce((n, g) => n + g.count, 0), groups } });
const props = (quizzes: Quiz[], offline = false) => ({ classroomId: 7, sessionId: 5, quiz: live(quizzes), offline, onChanged });
const bars = (row: HTMLElement) => [...within(row).getByRole('list', { name: '선택지별 답' }).querySelectorAll('li')];
const text = (el: Element) => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('열린 퀴즈 (AC9, AC14)', () => {
	it('객관식: 문제, 선택지와 정답 표시, 응답 N명 / 접속 M명, 선택지별 실제 숫자', () => {
		show({ quiz: live([answered(1, { prompt: '안전한 메서드는?' })]) });
		const row = rows()[0];
		expect(row.textContent).toContain('안전한 메서드는?');
		expect(text(row)).toContain('응답 3명 / 접속 30명');
		const [get, post] = bars(row);
		expect(text(get)).toBe('GET 정답 2명 · 67%');
		expect(text(post)).toBe('POST 1명 · 33%');
		expect(get.getAttribute('data-correct')).toBe('true');
		expect(post.getAttribute('data-correct')).toBe('false');
		expect(text(row)).not.toContain('정답률'); // 마감 뒤 결과(T019)의 것이다
	});

	it('아직 답이 없어도 선택지와 정답이 0명으로 보인다(숫자가 아직 없는 상태도)', async () => {
		const empty = { total: 0, choices: [], correct_percent: null };
		const view = show({ quiz: live([quiz(1, { state: 'open', result: empty })]) });
		expect(text(rows()[0])).toContain('응답 0명 / 접속 30명');
		expect(bars(rows()[0]).map(text)).toEqual(['GET 정답 0명 · 0%', 'POST 0명 · 0%']);
		expect(text(rows()[0])).not.toContain('응답이 없습니다');
		await view.rerender(props([quiz(1, { state: 'open', result: null })]));
		expect(bars(rows()[0]).map(text)).toEqual(['GET 정답 0명 · 0%', 'POST 0명 · 0%']);
		expect(text(rows()[0])).toContain('응답 0명 / 접속 30명');
	});

	it('숫자와 접속 수는 새 값(quiz.tally, presence)이 오면 바뀐다', async () => {
		const view = show({ quiz: live([quiz(1, { state: 'open' })]) });
		await view.rerender({ ...props([answered(1)]), quiz: { ...live([answered(1)]), connected: 41 } });
		expect(text(rows()[0])).toContain('응답 3명 / 접속 41명');
		expect(text(bars(rows()[0])[0])).toBe('GET 정답 2명 · 67%');
	});

	it('단답: 묶은 답을 받은 순서대로 개수와 함께 나열하고, 목록은 안에서 스크롤된다', () => {
		show({ quiz: live([shortOpen(2, [{ text: '찾을 수 없음', count: 3 }, { text: '없음', count: 1 }])]) });
		const row = rows()[0];
		expect(text(row)).toContain('응답 4명 / 접속 30명');
		const box = within(row).getByRole('group', { name: '들어온 답' });
		expect(box.getAttribute('tabindex')).toBe('0'); // 키보드로 스크롤한다
		expect(box.className).toContain('overflow-y-auto');
		expect([...box.querySelectorAll('li')].map(text)).toEqual(['찾을 수 없음 3명', '없음 1명']);
	});

	it('단답 답 상자는 높이가 제한되고 초점 링이 있으며, 개수가 같은 답도 모두 보이고 긴 답은 줄을 바꾼다', () => {
		show({ quiz: live([shortOpen(2, [{ text: 'a', count: 1 }, { text: 'b', count: 1 }])]) });
		const box = within(rows()[0]).getByRole('group', { name: '들어온 답' });
		expect(box.className).toContain('max-h-');
		expect(box.className).toContain('focus-visible:ring-2');
		expect(box.querySelectorAll('li')).toHaveLength(2);
		expect(box.querySelector('li span')?.className).toContain('break-words');
	});

	it('단답에 아직 답이 없으면 목록 상자가 없다', () => {
		show({ quiz: live([shortOpen(2, [])]) });
		expect(text(rows()[0])).toContain('응답 0명 / 접속 30명');
		expect(within(rows()[0]).queryByRole('group')).toBeNull();
	});

	it('준비됨·마감됨 줄에는 응답 수와 마감이 없다', () => {
		show({ quiz: live([quiz(1), answered(2, { state: 'closed' })]) });
		for (const row of rows()) {
			expect(text(row)).not.toContain('접속');
			expect(within(row).queryByRole('button', { name: '마감' })).toBeNull();
		}
	});

	it('숫자는 live region이 아니다(자주 바뀌는 수를 읽지 않는다)', () => {
		show({ quiz: live([answered(1)]) });
		expect(rows()[0].querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
	});
});

describe('마감 (AC10)', () => {
	const openDialog = async () => {
		await fireEvent.click(closeButton(rows()[0]));
		return screen.findByRole('alertdialog');
	};
	const confirmButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '마감' });
	const closedResult = { shown: { id: 1, result_shown: false }, version: 5 };

	it('누르면 확인 창이 뜨고 확인하기 전에는 마감하지 않는다', async () => {
		show({ quiz: live([answered(1)]) });
		const dialog = await openDialog();
		expect(dialog.textContent).toContain('퀴즈를 마감할까요?');
		expect(dialog.textContent).toContain('이후에는 답을 받지 않습니다.');
		expect(confirmButton(dialog).className).toContain('btn-default');
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('취소하면 마감하지 않고 마감 버튼으로 초점이 돌아온다', async () => {
		show({ quiz: live([answered(1)]) });
		const dialog = await openDialog();
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(closeButton(rows()[0])));
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('확인하면 이 회차의 그 퀴즈를 마감하고, 목록이 바뀔 때까지 마감하는 중으로 막는다', async () => {
		api.runQuiz.mockResolvedValue(closedResult);
		const view = show({ quiz: live([answered(1), quiz(2)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		expect(api.runQuiz).toHaveBeenCalledWith(7, 5, 1, 'close');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		const busy = within(rows()[0]).getByRole('button', { name: '마감하는 중…' });
		expect(busy.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(busy);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		await view.rerender(props([answered(1, { state: 'closed' }), quiz(2)]));
		// 마감 버튼이 사라지면 그 줄로 초점이 간다
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
		expect(openButton(rows()[1]).getAttribute('aria-disabled')).toBe('false');
	});

	it('목록이 응답보다 먼저 와도 창이 닫히고 그 줄로 초점이 간다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		const view = show({ quiz: live([answered(1)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await view.rerender(props([answered(1, { state: 'closed' })]));
		finish(closedResult);
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('다른 곳에서 마감되면(다른 기기, 수업 종료) 열려 있던 확인 창을 닫는다', async () => {
		const view = show({ quiz: live([answered(1)]) });
		await openDialog();
		await view.rerender(props([answered(1, { state: 'closed' })]));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('네트워크 실패는 창 안에 보이고 창에서 다시 누를 수 있다', async () => {
		api.runQuiz.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		show({ quiz: live([answered(1)]) });
		const dialog = await openDialog();
		await fireEvent.click(confirmButton(dialog));
		const alert = await within(dialog).findByRole('alert');
		expect(alert.textContent).toContain('퀴즈를 마감하지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(onChanged).not.toHaveBeenCalled();
		api.runQuiz.mockResolvedValueOnce(closedResult);
		await fireEvent.click(confirmButton(dialog));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.runQuiz).toHaveBeenCalledTimes(2);
	});

	it('서버 오류(500)는 실패 문구로, 거절(4xx)은 서버 문구로 보이고 다시 받는다', async () => {
		api.runQuiz.mockRejectedValueOnce(new ApiError(500, '서버 오류'));
		show({ quiz: live([answered(1)]) });
		const dialog = await openDialog();
		await fireEvent.click(confirmButton(dialog));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('퀴즈를 마감하지 못했습니다.');
		expect(onChanged).not.toHaveBeenCalled();
		api.runQuiz.mockRejectedValueOnce(new ApiError(409, '보관된 강좌입니다.'));
		await fireEvent.click(confirmButton(dialog));
		await waitFor(() => expect(within(dialog).getByRole('alert').textContent).toContain('보관된 강좌입니다.'));
		expect(onChanged).toHaveBeenCalledTimes(1);
	});

	it('서버는 마감했는데 응답만 끊겼으면(목록이 이미 마감) 오류 없이 닫힌다', async () => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const view = show({ quiz: live([answered(1)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await view.rerender(props([answered(1, { state: 'closed' })]));
		fail(new TypeError('Failed to fetch'));
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('요청 중 Esc로는 창이 닫히지 않아, 실패하면 창 안에 보이고 다시 누를 수 있다(리뷰)', async () => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		show({ quiz: live([answered(1)]) });
		const dialog = await openDialog();
		await new Promise((r) => setTimeout(r, 50)); // Escape 듣기는 창이 뜬 조금 뒤에 걸린다
		await fireEvent.click(confirmButton(dialog));
		await fireEvent.keyDown(dialog, { key: 'Escape' });
		await new Promise((r) => setTimeout(r, 50));
		expect(screen.queryByRole('alertdialog')).not.toBeNull();
		fail(new TypeError('Failed to fetch'));
		expect((await within(screen.getByRole('alertdialog')).findByRole('alert')).textContent).toContain('퀴즈를 마감하지 못했습니다.');
	});

	it('앞 퀴즈의 늦은 마감 응답이 다음 퀴즈의 확인 창을 닫지 않는다(리뷰)', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		const view = show({ quiz: live([answered(1), quiz(2)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await view.rerender(props([answered(1, { state: 'closed' }), answered(2)]));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await fireEvent.click(closeButton(rows()[1]));
		await screen.findByRole('alertdialog');
		finish(closedResult);
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.getByRole('alertdialog')).toBeTruthy();
	});

	it('마감에 초점이 있는데 다른 곳에서 마감되면 그 줄로 초점이 간다(리뷰)', async () => {
		const view = show({ quiz: live([answered(1)]) });
		closeButton(rows()[0]).focus();
		await view.rerender(props([answered(1, { state: 'closed' })]));
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
	});

	it('여러 줄로 쓴 문제는 열린 퀴즈에서 줄바꿈이 보인다', () => {
		show({ quiz: live([answered(1, { prompt: '첫 줄\n둘째 줄' })]) });
		expect(within(rows()[0]).getByText(/첫 줄/).className).toContain('whitespace-pre-wrap');
	});

	it('확인한 뒤 목록이 오기 전에는 초점이 마감하는 중 버튼에 있고, 반영한 뒤에는 다시 가져오지 않는다', async () => {
		api.runQuiz.mockResolvedValue(closedResult);
		const view = show({ quiz: live([answered(1)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await waitFor(() => expect(document.activeElement).toBe(within(rows()[0]).getByRole('button', { name: '마감하는 중…' })));
		await view.rerender(props([answered(1, { state: 'closed' })]));
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
		toggle(rows()[0]).blur();
		await view.rerender(props([answered(1, { state: 'closed' })]));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(document.body);
	});

	it('마감 뒤 목록이 오기 전에 다른 줄로 옮긴 초점은 가져오지 않는다', async () => {
		api.runQuiz.mockResolvedValue(closedResult);
		const view = show({ quiz: live([answered(1), quiz(2)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await new Promise((r) => setTimeout(r, 0));
		openButton(rows()[1]).focus();
		await view.rerender(props([answered(1, { state: 'closed' }), quiz(2)]));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(openButton(rows()[1]));
	});

	it('확인 창을 연 퀴즈가 목록에서 없어지면 창을 닫는다', async () => {
		const view = show({ quiz: live([answered(1)]) });
		await openDialog();
		await view.rerender(props([]));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('목록이 이미 마감이면 늦은 거절(409)도 오류로 보지 않고 다시 받지 않는다', async () => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const view = show({ quiz: live([answered(1)]) });
		await fireEvent.click(confirmButton(await openDialog()));
		await view.rerender(props([answered(1, { state: 'closed' })]));
		fail(new ApiError(409, '열린 퀴즈만 마감할 수 있습니다.'));
		await new Promise((r) => setTimeout(r, 0));
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('연결이 끊기면 마감을 쓸 수 없고 연결 안내를 가리킨다', async () => {
		show({ quiz: live([answered(1)]), offline: true });
		const button = closeButton(rows()[0]);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		expect(button.getAttribute('aria-describedby')).toBe('offline-notice');
		await fireEvent.click(button);
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});
});

// --- T019: 마감한 퀴즈의 결과와 보이기·내리기(AC12, AC13, AC15) -------------------------------------

type Shown = ProfessorQuizLive['shown'];
const screenLive = (quizzes: Quiz[], shown: Shown = null) => ({ ...props(quizzes), quiz: { ...live(quizzes), shown } });
const closedChoice = (id: number) => answered(id, { state: 'closed' });
const closedShort = (id: number, groups = [{ text: '서울', count: 2 }, { text: '부산', count: 1 }]) => quiz(id, { kind: 'short', choices: [], state: 'closed', result: { total: groups.reduce((n, g) => n + g.count, 0), groups } });
const toggle = (row: HTMLElement) => within(row).getByRole('button', { name: /^결과 (펼치기|접기)$/ });
const expanded = (row: HTMLElement) => toggle(row).getAttribute('aria-expanded') === 'true';
function showClosed(quizzes: Quiz[], shown: Shown = null) {
	return render(ProfessorQuiz, screenLive(quizzes, shown));
}
const openPanel = async (row: HTMLElement) => fireEvent.click(toggle(row));

describe('마감한 퀴즈의 결과 (AC12, AC15)', () => {
	it('처음에는 접혀 있고 펼치면 실제 숫자 결과, 접으면 사라진다', async () => {
		showClosed([closedChoice(1)]);
		const row = rows()[0];
		expect(expanded(row)).toBe(false);
		expect(within(row).queryByRole('list', { name: '선택지별 결과' })).toBeNull();
		await openPanel(row);
		expect(expanded(row)).toBe(true);
		expect(text(row)).toContain('응답 3명');
		expect(text(row)).toContain('정답률 67%');
		expect([...within(row).getByRole('list', { name: '선택지별 결과' }).querySelectorAll('li')].map(text)).toEqual(['GET 정답 2명 · 67%', 'POST 1명 · 33%']);
		expect(document.getElementById(toggle(row).getAttribute('aria-controls')!)).toBeTruthy();
		await openPanel(row);
		expect(within(row).queryByRole('list', { name: '선택지별 결과' })).toBeNull();
		expect(toggle(row).hasAttribute('aria-controls')).toBe(false);
	});

	it('응답이 없으면 "응답이 없습니다."', async () => {
		showClosed([quiz(1, { state: 'closed', result: { total: 0, choices: [], correct_percent: null } })]);
		await openPanel(rows()[0]);
		expect(text(rows()[0])).toContain('응답이 없습니다.');
	});

	it('단답은 묶음을 안에서 스크롤하는 상자에 나열한다. 여러 퀴즈를 펼쳐도 landmark가 늘지 않는다', async () => {
		showClosed([closedShort(1), closedShort(2)]);
		await openPanel(rows()[0]);
		await openPanel(rows()[1]);
		const box = within(rows()[0]).getByRole('group', { name: '들어온 답' });
		expect(box.getAttribute('tabindex')).toBe('0');
		expect(box.hasAttribute('data-scroll-region')).toBe(true);
		expect([...box.querySelectorAll('li')].map(text)).toEqual(['서울 2명', '부산 1명']);
		expect(screen.queryAllByRole('region')).toHaveLength(0);
	});

	it('방금 마감한 퀴즈는 펼쳐지고, 그 전에 펼친 것은 접힌다', async () => {
		const view = showClosed([closedChoice(1), answered(2)]);
		await openPanel(rows()[0]);
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)]));
		await waitFor(() => expect(expanded(rows()[1])).toBe(true));
		expect(expanded(rows()[0])).toBe(false);
	});

	it('지금 화면에 보이는 마감 퀴즈는 펼쳐진 채로 시작한다. 내려도 접히지 않는다', async () => {
		const view = showClosed([closedChoice(1), closedChoice(2)], { id: 2, result_shown: false });
		expect(expanded(rows()[0])).toBe(false);
		expect(expanded(rows()[1])).toBe(true);
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)]));
		expect(expanded(rows()[1])).toBe(true);
	});

	it('다른 퀴즈의 결과를 보이면 그 퀴즈도 펼쳐진다', async () => {
		const view = showClosed([closedChoice(1), closedChoice(2)]);
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 1, result_shown: true }));
		await waitFor(() => expect(expanded(rows()[0])).toBe(true));
	});

	it('직접 접은 것은 같은 상태가 다시 와도 접힌 채다', async () => {
		const view = showClosed([closedChoice(1)], { id: 1, result_shown: false });
		await openPanel(rows()[0]);
		await view.rerender(screenLive([closedChoice(1)], { id: 1, result_shown: false }));
		expect(expanded(rows()[0])).toBe(false);
	});
});

describe('보이기와 내리기 (AC13)', () => {
	const shownResult = { shown: null, version: 6 };

	it('지금 화면에 보이는 퀴즈에는 "화면에 표시", 결과까지 보이면 "결과 공개"', async () => {
		const view = showClosed([closedChoice(1), closedChoice(2)], { id: 1, result_shown: false });
		expect(text(rows()[0])).toContain('화면에 표시');
		expect(text(rows()[1])).not.toMatch(/화면에 표시|결과 공개/);
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 1, result_shown: true }));
		expect(text(rows()[0])).toContain('결과 공개');
		expect(text(rows()[0])).not.toContain('화면에 표시');
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)]));
		expect(text(rows()[0])).not.toMatch(/화면에 표시|결과 공개/);
		expect(rows()[0].querySelector('[aria-live], [role="status"]')).toBeNull();
	});

	it('열린 퀴즈가 화면에 있으면 그 줄에 표시되고 마감 퀴즈에서는 사라진다', () => {
		showClosed([closedChoice(1), answered(2)], { id: 2, result_shown: false });
		expect(text(rows()[1])).toContain('화면에 표시');
		expect(text(rows()[0])).not.toContain('화면에 표시');
	});

	it('마감 퀴즈에 두 버튼이 있고, 내리기는 화면에 있는 퀴즈만, 보이기는 결과를 이미 보이는 퀴즈만 막힌다', async () => {
		const view = showClosed([closedChoice(1), closedChoice(2)], { id: 1, result_shown: false });
		const [a, b] = rows();
		expect(showButton(a).getAttribute('aria-disabled')).toBe('false');
		expect(dismissButton(a).getAttribute('aria-disabled')).toBe('false');
		expect(showButton(b).getAttribute('aria-disabled')).toBe('false');
		expect(dismissButton(b).getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(dismissButton(b));
		expect(api.runQuiz).not.toHaveBeenCalled();
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 1, result_shown: true }));
		expect(showButton(rows()[0]).getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(showButton(rows()[0]));
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('누르면 이 회차의 그 퀴즈에 보이기·내리기를 보낸다. 요청 중에는 모든 보이기·내리기가 막힌다', async () => {
		let finish!: (v: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((r) => (finish = r)));
		showClosed([closedChoice(1), closedChoice(2)], { id: 2, result_shown: false });
		await fireEvent.click(showButton(rows()[0]));
		expect(api.runQuiz).toHaveBeenCalledWith(7, 5, 1, 'show');
		expect(showButton(rows()[1]).getAttribute('aria-disabled')).toBe('true');
		expect(dismissButton(rows()[1]).getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(dismissButton(rows()[1]));
		expect(api.runQuiz).toHaveBeenCalledTimes(1);
		finish(shownResult);
		await waitFor(() => expect(dismissButton(rows()[1]).getAttribute('aria-disabled')).toBe('false'));
		api.runQuiz.mockResolvedValue(shownResult);
		await fireEvent.click(dismissButton(rows()[1]));
		expect(api.runQuiz).toHaveBeenLastCalledWith(7, 5, 2, 'dismiss');
	});

	it('다른 퀴즈가 열려 있으면 보이기를 누를 수 없고, 안내 글이 있는 곳을 가리킨다(준비됨이 없어도)', async () => {
		showClosed([closedChoice(1), answered(2)], { id: 2, result_shown: false });
		const button = showButton(rows()[0]);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		const note = document.getElementById(button.getAttribute('aria-describedby')!);
		expect(note?.textContent).toContain('열린 퀴즈를 먼저 마감해 주세요.');
		await fireEvent.click(button);
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('연결이 끊기면 둘 다 막히고 연결 안내를 가리킨다', async () => {
		render(ProfessorQuiz, { ...screenLive([closedChoice(1)], { id: 1, result_shown: false }), offline: true });
		for (const button of [showButton(rows()[0]), dismissButton(rows()[0])]) {
			expect(button.getAttribute('aria-disabled')).toBe('true');
			expect(button.getAttribute('aria-describedby')?.split(' ')).toContain('offline-notice');
			await fireEvent.click(button);
		}
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it.each([
		['show', '결과를 보이지 못했습니다.'],
		['dismiss', '퀴즈를 내리지 못했습니다.']
	])('%s 네트워크 실패는 무엇이 안 됐는지와 할 일을 보인다', async (action, title) => {
		api.runQuiz.mockRejectedValue(new TypeError('Failed to fetch'));
		showClosed([closedChoice(1)], { id: 1, result_shown: false });
		await fireEvent.click((action === 'show' ? showButton : dismissButton)(rows()[0]));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain(title);
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('서버가 거절하면 그 이유를 보이고 다시 받는다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(409, '마감한 퀴즈만 결과를 보일 수 있습니다.'));
		showClosed([closedChoice(1)]);
		await fireEvent.click(showButton(rows()[0]));
		expect((await screen.findByRole('alert')).textContent).toContain('마감한 퀴즈만 결과를 보일 수 있습니다.');
		expect(onChanged).toHaveBeenCalledTimes(1);
	});

	it.each([
		['show', { id: 1, result_shown: true }],
		['dismiss', null]
	])('%s 응답만 끊겼고 화면 상태가 이미 바뀌었으면 실패로 보지 않는다', async (action, after) => {
		let fail!: (e: unknown) => void;
		api.runQuiz.mockReturnValue(new Promise((_, reject) => (fail = reject)));
		const view = showClosed([closedChoice(1)], { id: 1, result_shown: false });
		await fireEvent.click((action === 'show' ? showButton : dismissButton)(rows()[0]));
		await view.rerender(screenLive([closedChoice(1)], after as Shown));
		fail(new TypeError('Failed to fetch'));
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.queryByRole('alert')).toBeNull();
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('내리기를 눌러 막혀도 초점은 그 버튼에 남는다', async () => {
		api.runQuiz.mockResolvedValue(shownResult);
		const view = showClosed([closedChoice(1)], { id: 1, result_shown: true });
		dismissButton(rows()[0]).focus();
		await fireEvent.click(dismissButton(rows()[0]));
		await view.rerender(screenLive([closedChoice(1)]));
		expect(document.activeElement).toBe(dismissButton(rows()[0]));
	});
});

describe('T019 리뷰', () => {
	const shownResult = { shown: null, version: 6 };

	it('마감 뒤 초점은 누르면 공개되는 결과 보이기가 아니라 결과 접기에 있다', async () => {
		const view = showClosed([answered(1)], { id: 1, result_shown: false });
		closeButton(rows()[0]).focus();
		await view.rerender(screenLive([closedChoice(1)], { id: 1, result_shown: false }));
		await waitFor(() => expect(document.activeElement).toBe(within(rows()[0]).getByRole('button', { name: '결과 접기' })));
	});

	it.each([
		['show', '결과를 공개했습니다.'],
		['dismiss', '화면에서 내렸습니다.']
	])('%s 성공은 한 번 읽어 준다(다른 기기의 변경은 읽지 않는다)', async (action, spoken) => {
		api.runQuiz.mockResolvedValue(shownResult);
		const view = showClosed([closedChoice(1)], { id: 1, result_shown: false });
		const status = screen.getByRole('status');
		expect(status.textContent?.trim()).toBe('');
		expect(status.className).toContain('sr-only');
		await view.rerender(screenLive([closedChoice(1)], { id: 1, result_shown: true }));
		expect(status.textContent?.trim()).toBe('');
		await view.rerender(screenLive([closedChoice(1)], { id: 1, result_shown: false }));
		await fireEvent.click((action === 'show' ? showButton : dismissButton)(rows()[0]));
		await waitFor(() => expect(status.textContent?.trim()).toBe(spoken));
	});

	it.each([
		['show', '결과를 보이지 못했습니다.', { id: 1, result_shown: true }],
		['dismiss', '퀴즈를 내리지 못했습니다.', null]
	])('%s: 응답이 먼저 끊기고 화면 상태가 뒤에 와도 실패 안내가 걷힌다', async (action, title, after) => {
		api.runQuiz.mockRejectedValue(new TypeError('Failed to fetch'));
		const view = showClosed([closedChoice(1)], { id: 1, result_shown: false });
		await fireEvent.click((action === 'show' ? showButton : dismissButton)(rows()[0]));
		expect((await screen.findByRole('alert')).textContent).toContain(title);
		await view.rerender(screenLive([closedChoice(1)], after as Shown));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});

	it('열기를 누른 직후(목록 전)에는 결과 보이기도 막힌다', async () => {
		api.runQuiz.mockResolvedValue(shownResult);
		showClosed([closedChoice(1), quiz(2)]);
		await fireEvent.click(openButton(rows()[1]));
		await new Promise((r) => setTimeout(r, 0));
		expect(showButton(rows()[0]).getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(showButton(rows()[0]));
		expect(api.runQuiz).toHaveBeenCalledTimes(1);
	});

	it('열린 퀴즈의 답 상자를 보다가 다른 곳에서 마감되면 초점이 body로 빠지지 않는다', async () => {
		const view = showClosed([shortOpen(1, [{ text: '서울', count: 1 }])], { id: 1, result_shown: false });
		within(rows()[0]).getByRole('group', { name: '들어온 답' }).focus();
		await view.rerender(screenLive([closedShort(1)], { id: 1, result_shown: false }));
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
	});

	it('펼친 답 상자에 있는데 다른 퀴즈가 마감돼 접히면 그 줄의 결과 펼치기로 간다', async () => {
		const view = showClosed([closedShort(1), answered(2)]);
		await openPanel(rows()[0]);
		within(rows()[0]).getByRole('group', { name: '들어온 답' }).focus();
		await view.rerender(screenLive([closedShort(1), closedChoice(2)]));
		await waitFor(() => expect(document.activeElement).toBe(toggle(rows()[0])));
	});

	it('목록이 바뀌어도 답 상자가 그대로면 초점을 옮기지 않는다', async () => {
		const view = showClosed([closedShort(1), quiz(2)]);
		await openPanel(rows()[0]);
		const box = within(rows()[0]).getByRole('group', { name: '들어온 답' });
		box.focus();
		await view.rerender(screenLive([closedShort(1), quiz(2), quiz(3)]));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(box);
	});

	it('열기를 놓친 채 다시 받아 준비됨에서 바로 마감이 된 퀴즈도 펼쳐진다', async () => {
		const view = showClosed([quiz(1)], { id: 1, result_shown: false });
		await view.rerender(screenLive([closedChoice(1)], { id: 1, result_shown: false }));
		await waitFor(() => expect(expanded(rows()[0])).toBe(true));
	});

	it('새로 고침처럼 목록이 뒤에 와도, 화면에 있는 마감 퀴즈만 펼쳐진다', async () => {
		const view = render(ProfessorQuiz, { ...props([]), quiz: undefined });
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 2, result_shown: true }));
		await waitFor(() => expect(expanded(rows()[1])).toBe(true));
		expect(expanded(rows()[0])).toBe(false);
	});

	it('마감과 화면 퀴즈 바뀜이 한 번에 와도 둘 다 펼쳐진다', async () => {
		const view = showClosed([closedChoice(1), answered(2)], { id: 2, result_shown: false });
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 1, result_shown: true }));
		await waitFor(() => expect(expanded(rows()[0])).toBe(true));
		expect(expanded(rows()[1])).toBe(true);
	});
});

describe('T019 변이 검사', () => {
	const shownResult = { shown: null, version: 6 };

	it('한 퀴즈의 결과를 공개해도 다른 퀴즈의 결과 보이기는 쓸 수 있다', () => {
		showClosed([closedChoice(1), closedChoice(2)], { id: 1, result_shown: true });
		expect(showButton(rows()[1]).getAttribute('aria-disabled')).toBe('false');
	});

	it('화면 퀴즈가 바뀌어도 펼쳐 둔 다른 결과는 접히지 않는다', async () => {
		const view = showClosed([closedChoice(1), closedChoice(2)]);
		await openPanel(rows()[1]);
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)], { id: 1, result_shown: false }));
		await waitFor(() => expect(expanded(rows()[0])).toBe(true));
		expect(expanded(rows()[1])).toBe(true);
	});

	it('펼치고 접는 버튼의 글과 문제의 줄 자름이 상태를 따른다', async () => {
		showClosed([closedChoice(1)]);
		const prompt = () => within(rows()[0]).getByText('문제 1');
		expect(toggle(rows()[0]).textContent?.trim()).toBe('결과 펼치기');
		expect(prompt().className).toContain('truncate');
		await openPanel(rows()[0]);
		expect(toggle(rows()[0]).textContent?.trim()).toBe('결과 접기');
		expect(prompt().className).toContain('whitespace-pre-wrap');
	});

	it('다시 눌러 성공하면 지난 실패 안내가 걷힌다', async () => {
		api.runQuiz.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue(shownResult);
		showClosed([closedChoice(1)]);
		await fireEvent.click(showButton(rows()[0]));
		await screen.findByRole('alert');
		await fireEvent.click(showButton(rows()[0]));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});

	it('서버 오류(500)는 실패 문구로 보이고 다시 받지 않는다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(500, '서버 오류'));
		showClosed([closedChoice(1)]);
		await fireEvent.click(showButton(rows()[0]));
		expect((await screen.findByRole('alert')).textContent).toContain('결과를 보이지 못했습니다.');
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('열린 퀴즈 때문에 거절된 보이기의 안내는 그 퀴즈가 마감되면 걷힌다', async () => {
		api.runQuiz.mockRejectedValue(new ApiError(409, '열린 퀴즈를 먼저 마감해 주세요.'));
		const view = showClosed([closedChoice(1)]);
		await fireEvent.click(showButton(rows()[0]));
		await screen.findByRole('alert');
		await view.rerender(screenLive([closedChoice(1), answered(2)]));
		await view.rerender(screenLive([closedChoice(1), closedChoice(2)]));
		await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
	});

	it('단답 스크롤 상자 안의 목록에는 이름을 겹쳐 붙이지 않는다', async () => {
		showClosed([closedShort(1)]);
		await openPanel(rows()[0]);
		expect(within(rows()[0]).getByRole('group', { name: '들어온 답' }).querySelector('ul')!.hasAttribute('aria-label')).toBe(false);
	});
});

// 007 T026: 조교 모드. 열기·마감·결과는 같고, 퀴즈 만들기·고치기는 없다(교수 전용, AC25, AC28)
describe('조교 모드 (007 AC25, AC28)', () => {
	it('퀴즈가 없으면 관리 페이지에서 만들라고 하지 않는다', () => {
		render(ProfessorQuiz, { classroomId: 7, sessionId: 5, quiz: live([]), offline: false, assistant: true, onChanged });
		expect(screen.getByText('이 회차에는 준비된 퀴즈가 없습니다.')).toBeTruthy();
		expect(screen.queryByText(/관리 페이지/)).toBeNull();
	});

	it('교수 모드의 빈 안내는 그대로다(대조)', () => {
		show({ quiz: live([]) });
		expect(screen.getByText('이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.')).toBeTruthy();
	});

	it('준비된 퀴즈를 열 수 있고 만들기·고치기·지우기 단추와 링크는 없다', async () => {
		const { container } = render(ProfessorQuiz, { classroomId: 7, sessionId: 5, quiz: live([quiz(1)]), offline: false, assistant: true, onChanged });
		api.runQuiz.mockResolvedValue(undefined);
		await fireEvent.click(openButton(rows()[0]));
		await waitFor(() => expect(api.runQuiz).toHaveBeenCalledWith(7, 5, 1, 'open'));
		expect(screen.queryByRole('button', { name: /만들기|고치기|수정|삭제|지우기/ })).toBeNull();
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
	});

	it('오늘의 퀴즈 표시(아이콘+글)는 교수·조교 모두 보이고 지정·해제 버튼은 없다 (008 T031, AC4)', async () => {
		const view = show({ quiz: live([quiz(1, { daily: true }), quiz(2, { daily: false })]) });
		expect(rows()[0].querySelector('[data-daily-badge]')?.textContent?.trim()).toBe('오늘의 퀴즈');
		expect(rows()[1].querySelector('[data-daily-badge]')).toBeNull();
		expect(screen.queryByRole('button', { name: /오늘의 퀴즈로 지정|지정 해제/ })).toBeNull();

		await view.rerender({
			classroomId: 7,
			sessionId: 5,
			quiz: live([quiz(1, { daily: false }), quiz(2, { daily: true })]),
			offline: false,
			assistant: true,
			onChanged
		});
		expect(rows()[0].querySelector('[data-daily-badge]')).toBeNull();
		expect(rows()[1].querySelector('[data-daily-badge]')?.textContent?.trim()).toBe('오늘의 퀴즈');
		expect(screen.queryByRole('button', { name: /오늘의 퀴즈로 지정|지정 해제/ })).toBeNull();
	});
});
