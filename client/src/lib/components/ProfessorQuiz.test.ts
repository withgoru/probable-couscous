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
// 열린 퀴즈의 줄 안에는 막대·답 목록의 li가 있으므로 바로 아래 줄만 센다
const rows = () => [...screen.getByRole('list', { name: '퀴즈 목록' }).querySelectorAll<HTMLElement>(':scope > li')];
const closeButton = (row: HTMLElement) => within(row).getByRole('button', { name: '마감' });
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
		const box = within(row).getByRole('region', { name: '들어온 답' });
		expect(box.getAttribute('tabindex')).toBe('0'); // 키보드로 스크롤한다
		expect(box.className).toContain('overflow-y-auto');
		expect([...box.querySelectorAll('li')].map(text)).toEqual(['찾을 수 없음 3명', '없음 1명']);
	});

	it('단답 답 상자는 높이가 제한되고 초점 링이 있으며, 개수가 같은 답도 모두 보이고 긴 답은 줄을 바꾼다', () => {
		show({ quiz: live([shortOpen(2, [{ text: 'a', count: 1 }, { text: 'b', count: 1 }])]) });
		const box = within(rows()[0]).getByRole('region', { name: '들어온 답' });
		expect(box.className).toContain('max-h-');
		expect(box.className).toContain('focus-visible:ring-2');
		expect(box.querySelectorAll('li')).toHaveLength(2);
		expect(box.querySelector('li span')?.className).toContain('break-words');
	});

	it('단답에 아직 답이 없으면 목록 상자가 없다', () => {
		show({ quiz: live([shortOpen(2, [])]) });
		expect(text(rows()[0])).toContain('응답 0명 / 접속 30명');
		expect(within(rows()[0]).queryByRole('region')).toBeNull();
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
		await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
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
		await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('다른 곳에서 마감되면(다른 기기, 수업 종료) 열려 있던 확인 창을 닫는다', async () => {
		const view = show({ quiz: live([answered(1)]) });
		await openDialog();
		await view.rerender(props([answered(1, { state: 'closed' })]));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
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
		await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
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
		await waitFor(() => expect(document.activeElement).toBe(rows()[0]));
		rows()[0].blur();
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
