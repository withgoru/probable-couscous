// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchQuizzes: vi.fn(), createQuiz: vi.fn(), editQuiz: vi.fn(), deleteQuiz: vi.fn(), setQuizDaily: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchQuizzes: api.fetchQuizzes,
	createQuiz: api.createQuiz,
	editQuiz: api.editQuiz,
	deleteQuiz: api.deleteQuiz,
	setQuizDaily: api.setQuizDaily
}));

import { ApiError, type ClassSession } from '#lib/api.js';
import type { Quiz } from '#lib/quiz.js';
import QuizCard from './QuizCard.svelte';

const EMPTY = '이 회차에는 퀴즈가 없습니다. 퀴즈를 만들어 수업을 준비하세요.';

const session = (status: ClassSession['status']): ClassSession => ({
	id: 5,
	title: '3주차',
	status,
	sort_order: 3,
	created_at: 'x',
	can_delete: false,
	deck: null
});
const quiz = (id: number, state: Quiz['state'], extra: Partial<Quiz> = {}): Quiz => ({
	id,
	kind: 'choice',
	prompt: `문제 ${id}`,
	state,
	daily: false,
	choices: [
		{ id: id * 10, label: 'GET', correct: true },
		{ id: id * 10 + 1, label: 'POST', correct: false }
	],
	result: null,
	...extra
});

function setup(status: ClassSession['status'] = 'scheduled', archived = false) {
	const onChanged = vi.fn(() => Promise.resolve());
	render(QuizCard, { classroomId: 7, session: session(status), archived, onChanged });
	return { onChanged };
}
// 퀴즈 한 줄씩(고치기 폼 안의 선택지 목록은 빼고)
const items = () => [...screen.getByRole('list', { name: '퀴즈 목록' }).querySelectorAll<HTMLElement>(':scope > li')];
// 저장 알림 영역(지정 알림 영역과 따로 있다)
const savedRegion = () => document.querySelector<HTMLElement>('[role="status"]:not([data-daily-notice])')!;

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
});
afterEach(cleanup);

describe('퀴즈 목록(AC1)', () => {
	it('회차의 퀴즈를 받은 순서대로: 문제, 유형, 상태', async () => {
		api.fetchQuizzes.mockResolvedValue([
			quiz(1, 'closed'),
			quiz(2, 'open'),
			quiz(3, 'ready', { kind: 'short', prompt: '수도는?', choices: [] })
		]);
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(3));
		expect(api.fetchQuizzes).toHaveBeenCalledWith(7, 5);
		const text = items().map((li) => li.textContent ?? '');
		expect(text[0]).toContain('문제 1');
		expect(text[0]).toContain('객관식');
		expect(text[0]).toContain('마감됨');
		expect(text[1]).toContain('열림');
		expect(text[2]).toContain('수도는?');
		expect(text[2]).toContain('단답');
		expect(text[2]).toContain('준비됨');
	});

	it('긴 문제도 목록 줄에는 전체 글이 있다(화면은 한 줄로 자르고 읽는 도구는 전체를 읽는다)', async () => {
		const long = '가'.repeat(300);
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready', { prompt: long })]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(items()[0].textContent).toContain(long);
	});

	it('퀴즈가 없으면 빈 문구와 퀴즈 만들기', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		setup();
		expect(await screen.findByText(EMPTY)).toBeTruthy();
		expect(screen.getByRole('button', { name: '퀴즈 만들기' })).toBeTruthy();
	});

	it('진행 중 회차에서도 만들 수 있다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup('live');
		expect(await screen.findByRole('button', { name: '퀴즈 만들기' })).toBeTruthy();
	});

	it('끝난 회차에는 퀴즈 만들기가 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		setup('ended');
		await waitFor(() => expect(api.fetchQuizzes).toHaveBeenCalled());
		await screen.findByText(/퀴즈가 없습니다/);
		expect(screen.queryByRole('button', { name: '퀴즈 만들기' })).toBeNull();
	});

	it('보관된 강좌에서는 볼 수만 있다(만들기·고치기·지우기 없음)', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup('scheduled', true);
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(screen.queryByRole('button', { name: '퀴즈 만들기' })).toBeNull();
		expect(screen.queryByRole('button', { name: /고치기|지우기/ })).toBeNull();
	});

	it('목록을 받지 못하면 알리고 다시 불러올 수 있다', async () => {
		api.fetchQuizzes.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce([quiz(1, 'ready')]);
		setup();
		expect((await screen.findByRole('alert')).textContent).toContain('퀴즈를 불러오지 못했습니다.');
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await waitFor(() => expect(items()).toHaveLength(1));
	});
});

describe('만들기(AC2, AC4)', () => {
	it('퀴즈 만들기를 누르면 폼이 열리고 저장하면 목록 맨 아래에 준비됨으로 붙는다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.createQuiz.mockResolvedValue(quiz(2, 'ready', { prompt: '새 문제' }));
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '퀴즈 만들기' }));
		const form = screen.getByRole('form', { name: '새 퀴즈' });
		await fireEvent.input(within(form).getByRole('textbox', { name: '문제' }), { target: { value: '새 문제' } });
		await fireEvent.click(within(form).getByRole('button', { name: '저장' }));
		await waitFor(() => expect(items()).toHaveLength(2));
		expect(api.createQuiz.mock.calls[0].slice(0, 2)).toEqual([7, 5]);
		expect(items()[1].textContent).toContain('새 문제');
		expect(items()[1].textContent).toContain('준비됨');
		expect(screen.queryByRole('form')).toBeNull();
	});

	it('만들기를 거절당하면 폼이 그대로 남는다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		api.createQuiz.mockRejectedValue(new ApiError(422, '문제는 1~300자로 써 주세요.', 'prompt', {}));
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '퀴즈 만들기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		const box = screen.getByRole('textbox', { name: '문제' });
		await waitFor(() => expect(box.getAttribute('aria-invalid')).toBe('true'));
		expect(screen.getByRole('form', { name: '새 퀴즈' })).toBeTruthy();
	});
});

describe('고치기·지우기(AC4, AC5)', () => {
	it('준비됨에만 고치기·지우기가 있고 연 퀴즈(열림·마감됨)에는 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'closed'), quiz(2, 'open'), quiz(3, 'ready')]);
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(3));
		// 마감됨은 결과 펼치기만(T016), 열림은 버튼이 없다
		expect(within(items()[0]).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['결과 펼치기']);
		expect(within(items()[1]).queryAllByRole('button')).toHaveLength(0);
		expect(within(items()[2]).getByRole('button', { name: '고치기' })).toBeTruthy();
		expect(within(items()[2]).getByRole('button', { name: '지우기' })).toBeTruthy();
	});

	it('끝난 회차의 준비됨 퀴즈는 지우기만 있다(AC25)', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup('ended');
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(within(items()[0]).queryByRole('button', { name: '고치기' })).toBeNull();
		expect(within(items()[0]).getByRole('button', { name: '지우기' })).toBeTruthy();
	});

	it('고치기는 그 자리에서 폼을 열고 저장하면 그 퀴즈를 바꾼다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.editQuiz.mockResolvedValue(quiz(1, 'ready', { prompt: '고친 문제' }));
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		const form = screen.getByRole('form', { name: '퀴즈 고치기' });
		expect((within(form).getByRole('textbox', { name: '문제' }) as HTMLTextAreaElement).value).toBe('문제 1');
		await fireEvent.click(within(form).getByRole('button', { name: '저장' }));
		await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
		expect(api.editQuiz.mock.calls[0].slice(0, 3)).toEqual([7, 5, 1]);
		expect(items().map((li) => li.textContent)).toEqual([expect.stringContaining('고친 문제'), expect.stringContaining('문제 2')]);
	});

	it('지우기는 "이 퀴즈를 지울까요?"를 확인한 뒤 지운다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.deleteQuiz.mockResolvedValue(undefined);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('이 퀴즈를 지울까요?');
		expect(api.deleteQuiz).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(api.deleteQuiz).toHaveBeenCalledWith(7, 5, 1);
		expect(items()[0].textContent).toContain('문제 2');
	});

	it('두 번째 퀴즈를 지우면 그 퀴즈만 지운다. 확인 창에는 되돌릴 수 없다는 설명이 있다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.deleteQuiz.mockResolvedValue(undefined);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[1]).getByRole('button', { name: '지우기' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('지운 퀴즈는 되돌릴 수 없습니다.');
		await fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(api.deleteQuiz).toHaveBeenCalledWith(7, 5, 2);
		expect(items()[0].textContent).toContain('문제 1');
	});

	it('지우기가 네트워크로 실패하면 창 안에 알린다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.deleteQuiz.mockRejectedValue(new TypeError('fetch failed'));
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('퀴즈를 지우지 못했습니다.');
		expect(items()).toHaveLength(1);
	});

	it('취소한 뒤 다른 퀴즈의 지우기를 누르면 창이 다시 열린다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await fireEvent.click(within(items()[1]).getByRole('button', { name: '지우기' }));
		expect(await screen.findByRole('alertdialog')).toBeTruthy();
	});

	it('지우기 확인 창에서 취소하면 지우지 않는다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.deleteQuiz).not.toHaveBeenCalled();
		expect(items()).toHaveLength(1);
	});

	it('그 사이 열린 퀴즈(409)를 고치거나 지우려 하면 서버 안내를 보이고 목록을 다시 받는다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready')]).mockResolvedValueOnce([quiz(1, 'open')]);
		api.deleteQuiz.mockRejectedValue(new ApiError(409, '이미 연 퀴즈는 고치거나 지울 수 없습니다.', null));
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('이미 연 퀴즈는 고치거나 지울 수 없습니다.');
		await waitFor(() => expect(api.fetchQuizzes).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(within(items()[0]).queryAllByRole('button')).toHaveLength(0)); // 다시 받은 목록: 열림
	});

	it('이미 지워진 퀴즈(404)를 지우면 지운 것으로 보고 창을 닫는다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready'), quiz(2, 'ready')]).mockResolvedValueOnce([quiz(2, 'ready')]);
		api.deleteQuiz.mockRejectedValue(new ApiError(404, '찾을 수 없는 퀴즈입니다.'));
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(items()).toHaveLength(1);
	});

	it('고치는 동안 다른 고치기·지우기·퀴즈 만들기는 누를 수 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		for (const b of within(items()[1]).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: '퀴즈 만들기' }) as HTMLButtonElement).disabled).toBe(true);
	});
});

describe('그 사이 바뀐 퀴즈(T015 리뷰)', () => {
	it('고치던 퀴즈가 다른 탭에서 지워졌으면(404) 폼을 닫고 안내를 남기며 다른 버튼이 다시 살아난다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready'), quiz(2, 'ready')]).mockResolvedValueOnce([quiz(2, 'ready')]);
		api.editQuiz.mockRejectedValue(new ApiError(404, '찾을 수 없는 퀴즈입니다.'));
		const { onChanged } = setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('찾을 수 없는 퀴즈입니다.');
		expect(screen.queryByRole('form')).toBeNull();
		expect(items()).toHaveLength(1);
		expect((within(items()[0]).getByRole('button', { name: '고치기' }) as HTMLButtonElement).disabled).toBe(false);
		expect((screen.getByRole('button', { name: '퀴즈 만들기' }) as HTMLButtonElement).disabled).toBe(false);
		expect(onChanged).toHaveBeenCalled(); // 다른 곳에서 지워져 퀴즈 수가 달라졌다(002 AC51)
	});

	it('고치던 퀴즈가 그 사이 열렸으면(409) 폼을 닫고 회차도 다시 받는다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready')]).mockResolvedValueOnce([quiz(1, 'open')]);
		api.editQuiz.mockRejectedValue(new ApiError(409, '이미 연 퀴즈는 고치거나 지울 수 없습니다.', null));
		const { onChanged } = setup('live');
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('이미 연 퀴즈는 고치거나 지울 수 없습니다.');
		expect(screen.queryByRole('form')).toBeNull();
		expect(items()[0].textContent).toContain('열림');
		expect(onChanged).toHaveBeenCalled();
	});

	it('만들기를 그 사이 끝난 회차라 거절하면(409) 회차를 다시 받는다', async () => {
		const ENDED = '이 회차는 수업이 끝났습니다. 퀴즈는 예정·진행 중 회차에서만 만들거나 고칠 수 있습니다.';
		api.fetchQuizzes.mockResolvedValue([]);
		api.createQuiz.mockRejectedValue(new ApiError(409, ENDED, null));
		const { onChanged } = setup('live');
		await fireEvent.click(await screen.findByRole('button', { name: '퀴즈 만들기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect((await screen.findByRole('alert')).textContent).toContain(ENDED);
	});
});

describe('포커스(C14)', () => {
	it('고치기를 닫으면 그 퀴즈의 고치기 버튼으로, 만들기를 저장하면 퀴즈 만들기로 돌아간다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.createQuiz.mockResolvedValue(quiz(3, 'ready'));
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[1]).getByRole('button', { name: '고치기' }));
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement).toBe(within(items()[1]).getByRole('button', { name: '고치기' })));
		await fireEvent.click(screen.getByRole('button', { name: '퀴즈 만들기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '퀴즈 만들기' })));
	});

	it('지우기 확인 창에서 취소하면 그 지우기 버튼으로, 지우면 카드 제목으로 간다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.deleteQuiz.mockResolvedValue(undefined);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		await fireEvent.click(within(items()[1]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement).toBe(within(items()[1]).getByRole('button', { name: '지우기' })));
		await fireEvent.click(within(items()[1]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '퀴즈' })));
	});
});

describe('마감한 퀴즈 결과 펼치기(AC25, T016)', () => {
	const RESULT = { total: 2, choices: [{ choice_id: 10, count: 2, percent: 100 }], correct_percent: 100 };

	it('마감한 퀴즈에만 펼치기가 있고, 펼치면 문제 전체와 실제 숫자 결과가 보인다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'closed', { result: RESULT }), quiz(2, 'open'), quiz(3, 'ready')]);
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(3));
		expect(within(items()[1]).queryByRole('button', { name: '결과 펼치기' })).toBeNull();
		expect(within(items()[2]).queryByRole('button', { name: '결과 펼치기' })).toBeNull();
		const toggle = within(items()[0]).getByRole('button', { name: '결과 펼치기' });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(within(items()[0]).queryByRole('list', { name: '선택지별 결과' })).toBeNull();
		expect(toggle.hasAttribute('aria-controls')).toBe(false); // 접혀 있으면 가리킬 칸이 없다
		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(toggle.textContent?.trim()).toBe('결과 접기');
		const panel = document.getElementById(toggle.getAttribute('aria-controls')!)!;
		expect(within(panel).getByRole('list', { name: '선택지별 결과' }).textContent).toContain('2명 · 100%');
		expect(items()[0].textContent?.match(/문제 1/g)).toHaveLength(1); // 문제 글은 한 번만(머리 줄이 전체를 보인다)
		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(toggle.textContent?.trim()).toBe('결과 펼치기');
		expect(within(items()[0]).queryByRole('list', { name: '선택지별 결과' })).toBeNull();
	});

	it('끝난 회차와 보관된 강좌에서도 펼칠 수 있다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'closed', { result: RESULT })]);
		setup('ended', true);
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '결과 펼치기' }));
		expect(within(items()[0]).getByRole('list', { name: '선택지별 결과' })).toBeTruthy();
	});

	it('끝난 회차의 준비됨 퀴즈에는 고치기·열기가 없고 지우기만 있다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup('ended');
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(within(items()[0]).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['지우기']);
	});

	it('퀴즈마다 따로 펼치고 접는다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'closed', { result: RESULT }), quiz(2, 'closed', { result: RESULT })]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(2));
		const [a, b] = items().map((li) => within(li).getByRole('button', { name: '결과 펼치기' }));
		await fireEvent.click(a);
		await fireEvent.click(b);
		await fireEvent.click(a);
		expect([a, b].map((x) => x.getAttribute('aria-expanded'))).toEqual(['false', 'true']);
		expect(within(items()[1]).getByRole('list', { name: '선택지별 결과' })).toBeTruthy();
	});
});

describe('퀴즈 수 갱신 (002 AC51)', () => {
	it('만들거나 지우면 회차 목록을 다시 받게 한다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.createQuiz.mockResolvedValue(quiz(2, 'ready'));
		api.deleteQuiz.mockResolvedValue(undefined);
		const { onChanged } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: '퀴즈 만들기' }));
		const form = screen.getByRole('form', { name: '새 퀴즈' });
		await fireEvent.input(within(form).getByRole('textbox', { name: '문제' }), { target: { value: '새 문제' } });
		await fireEvent.submit(form);
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
		await fireEvent.click((await screen.findAllByRole('button', { name: '지우기' }))[0]);
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
	});
});

describe('이미 지운 퀴즈 지우기 (002 AC51)', () => {
	it('404여도 회차 목록을 다시 받게 한다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready')]).mockResolvedValue([]);
		api.deleteQuiz.mockRejectedValue(new ApiError(404, '찾을 수 없는 퀴즈입니다.'));
		const { onChanged } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
	});
});

describe('저장 알림 (002 AC52)', () => {
	const SAVED = '저장되었습니다.';
	const open = async (button: string) => {
		await fireEvent.click(await screen.findByRole('button', { name: button }));
		return screen.getByRole('form');
	};

	it('처음에는 빈 role=status 영역이 있고 글이 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		setup();
		await screen.findByText(/퀴즈가 없습니다/);
		expect(savedRegion().textContent?.trim()).toBe('');
	});

	it('만들기에 성공하면 알린다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		api.createQuiz.mockResolvedValue(quiz(2, 'ready', { prompt: '새 문제' }));
		setup();
		const form = await open('퀴즈 만들기');
		await fireEvent.input(within(form).getByRole('textbox', { name: '문제' }), { target: { value: '새 문제' } });
		await fireEvent.click(within(form).getByRole('button', { name: '저장' }));
		expect(await screen.findByText(SAVED)).toBeTruthy();
		expect(savedRegion().textContent).toContain(SAVED);
	});

	it('고치기에 성공하면 알린다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.editQuiz.mockResolvedValue(quiz(1, 'ready', { prompt: '고친 문제' }));
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		await fireEvent.click(within(screen.getByRole('form')).getByRole('button', { name: '저장' }));
		expect(await screen.findByText(SAVED)).toBeTruthy();
	});

	it('만들기를 거절당하면 알림이 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		api.createQuiz.mockRejectedValue(new ApiError(422, '문제는 1~300자로 써 주세요.', 'prompt', {}));
		setup();
		await open('퀴즈 만들기');
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(screen.getByRole('textbox', { name: '문제' }).getAttribute('aria-invalid')).toBe('true'));
		expect(screen.queryByText(SAVED)).toBeNull();
	});

	it('충돌로 거절당하면 알림이 없다', async () => {
		api.fetchQuizzes.mockResolvedValueOnce([quiz(1, 'ready')]).mockResolvedValue([quiz(1, 'open')]);
		api.editQuiz.mockRejectedValue(new ApiError(409, '이미 열린 퀴즈는 고칠 수 없습니다.'));
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		await fireEvent.click(within(screen.getByRole('form')).getByRole('button', { name: '저장' }));
		await screen.findByRole('alert');
		expect(screen.queryByText(SAVED)).toBeNull();
	});

	it('새로 저장을 시작하면 앞의 알림은 지워진다', async () => {
		api.fetchQuizzes.mockResolvedValue([]);
		api.createQuiz.mockResolvedValueOnce(quiz(2, 'ready')).mockReturnValueOnce(new Promise(() => {}));
		setup();
		await open('퀴즈 만들기');
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await screen.findByText(SAVED);
		await fireEvent.click(await screen.findByRole('button', { name: '퀴즈 만들기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(api.createQuiz).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(screen.queryByText(SAVED)).toBeNull());
	});

	it('퀴즈를 지워도 알림은 없다(AC52 목록에 없다)', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.deleteQuiz.mockResolvedValue(undefined);
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(api.deleteQuiz).toHaveBeenCalled());
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(screen.queryByText(SAVED)).toBeNull();
	});

	it('알림 영역은 목록과 버튼 뒤에 있어 나타나고 사라져도 줄이 움직이지 않는다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		setup();
		await waitFor(() => expect(items()).toHaveLength(1));
		const region = savedRegion();
		for (const el of [items()[0], screen.getByRole('button', { name: '퀴즈 만들기' })])
			expect(el.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});
});

describe('오늘의 퀴즈 지정·해제 (008 T030, AC1~AC3·AC34)', () => {
	it('준비됨 퀴즈를 즉시 지정하고 다른 퀴즈는 비활성+안내, 해제·삭제 시 사라진다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready'), quiz(2, 'ready')]);
		api.setQuizDaily
			.mockResolvedValueOnce(quiz(1, 'ready', { daily: true }))
			.mockResolvedValueOnce(quiz(1, 'ready', { daily: false }));
		setup('scheduled');
		await waitFor(() => expect(items()).toHaveLength(2));

		const [first, second] = items();
		const btn1 = within(first).getByRole('button', { name: '오늘의 퀴즈로 지정' });
		expect(btn1.className).toContain('min-h-11');
		await fireEvent.click(btn1);
		await waitFor(() => expect(api.setQuizDaily).toHaveBeenCalledWith(7, 5, 1, true));
		expect(await screen.findByText('오늘의 퀴즈로 지정했습니다.')).toBeTruthy();
		expect(first.querySelector('[data-daily-badge]')?.textContent).toContain('오늘의 퀴즈');
		expect((within(second).getByRole('button', { name: '오늘의 퀴즈로 지정' }) as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByText('오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요.')).toBeTruthy();

		await fireEvent.click(within(first).getByRole('button', { name: '지정 해제' }));
		await waitFor(() => expect(api.setQuizDaily).toHaveBeenCalledWith(7, 5, 1, false));
		expect(first.querySelector('[data-daily-badge]')).toBeNull();
		expect((within(second).getByRole('button', { name: '오늘의 퀴즈로 지정' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('끝난 회차·보관 강좌·열림/마감 퀴즈에는 지정 버튼이 없다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'open', { daily: true }), quiz(2, 'closed'), quiz(3, 'ready')]);
		setup('ended');
		await waitFor(() => expect(items()).toHaveLength(3));
		expect(screen.queryByRole('button', { name: /오늘의 퀴즈로 지정|지정 해제/ })).toBeNull();
		expect(items()[0].querySelector('[data-daily-badge]')?.textContent).toContain('오늘의 퀴즈');

		cleanup();
		setup('scheduled', true);
		await waitFor(() => expect(items()).toHaveLength(3));
		expect(screen.queryByRole('button', { name: /오늘의 퀴즈로 지정|지정 해제/ })).toBeNull();
	});

	it('지정된 준비됨 퀴즈를 삭제하면 표시가 사라진다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready', { daily: true })]);
		api.deleteQuiz.mockResolvedValue(undefined);
		setup('scheduled');
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(items()[0].querySelector('[data-daily-badge]')).toBeTruthy();
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '지우기' }));
		await waitFor(() => expect(screen.queryByText('오늘의 퀴즈')).toBeNull());
	});

	it('지정 알림 영역은 처음부터 있고, 고치기·만들기·지우기를 시작하면 글이 비워진다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready')]);
		api.setQuizDaily.mockImplementation((_c: number, _s: number, _q: number, daily: boolean) => Promise.resolve(quiz(1, 'ready', { daily })));
		setup('scheduled');
		const region = document.querySelector('[data-daily-notice]')!;
		expect(region.getAttribute('role')).toBe('status');
		expect(region.textContent?.trim()).toBe('');
		await waitFor(() => expect(items()).toHaveLength(1));

		const toggle = async () => {
			await fireEvent.click(items()[0].querySelector('[data-action="daily"]')!);
			await waitFor(() => expect(region.textContent).toContain('오늘의 퀴즈'));
			expect(document.querySelector('[data-daily-notice]')).toBe(region);
		};
		await toggle();
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '고치기' }));
		expect(region.textContent?.trim()).toBe('');
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));

		await toggle();
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지우기' }));
		expect(region.textContent?.trim()).toBe('');
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));

		await toggle();
		await fireEvent.click(screen.getByRole('button', { name: '퀴즈 만들기' }));
		expect(region.textContent?.trim()).toBe('');
	});

	it('해제에 실패하면 해제 실패 안내를 보이고 지정은 그대로다', async () => {
		api.fetchQuizzes.mockResolvedValue([quiz(1, 'ready', { daily: true })]);
		api.setQuizDaily.mockRejectedValue(new TypeError('offline'));
		setup('scheduled');
		await waitFor(() => expect(items()).toHaveLength(1));
		await fireEvent.click(within(items()[0]).getByRole('button', { name: '지정 해제' }));
		expect(await screen.findByText('해제하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
		expect(items()[0].querySelector('[data-daily-badge]')).toBeTruthy();
	});

	it('네트워크 실패와 409(이미 연 퀴즈) 시 안내를 보이고 409면 목록을 다시 받는다', async () => {
		api.fetchQuizzes
			.mockResolvedValueOnce([quiz(1, 'ready')])
			.mockResolvedValueOnce([quiz(1, 'open')]);
		api.setQuizDaily
			.mockRejectedValueOnce(new TypeError('offline'))
			.mockRejectedValueOnce(new ApiError(409, '이미 연 퀴즈는 지정을 바꿀 수 없습니다.'));
		setup('live');
		await waitFor(() => expect(items()).toHaveLength(1));

		await fireEvent.click(within(items()[0]).getByRole('button', { name: '오늘의 퀴즈로 지정' }));
		expect(await screen.findByText('지정하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();

		await fireEvent.click(within(items()[0]).getByRole('button', { name: '오늘의 퀴즈로 지정' }));
		expect(await screen.findByText('이미 연 퀴즈는 지정을 바꿀 수 없습니다.')).toBeTruthy();
		await waitFor(() => expect(api.fetchQuizzes).toHaveBeenCalledTimes(2));
	});
});
