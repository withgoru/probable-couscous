// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShownQuiz } from '#lib/quiz.js';

const api = vi.hoisted(() => ({ answerQuiz: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), answerQuiz: api.answerQuiz }));

import { ApiError } from '#lib/api.js';
import StudentQuiz from './StudentQuiz.svelte';

const CHOICE: ShownQuiz = {
	id: 31,
	kind: 'choice',
	prompt: 'HTTP에서 안전한 메서드는?',
	choices: [
		{ id: 101, label: 'GET' },
		{ id: 102, label: 'POST' }
	],
	state: 'open',
	result_shown: false,
	mine: null
};
const SHORT: ShownQuiz = { id: 32, kind: 'short', prompt: '우리나라의 수도는?', choices: [], state: 'open', result_shown: false, mine: null };

const SENT = '답을 냈습니다. 마감 전까지 바꿀 수 있습니다.';
const FAILED = '답을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';
const EMPTY = '답을 고르거나 써 주세요.';
const LONG = '답은 1~100자로 써 주세요.';
const CLOSED = '퀴즈가 마감되어 답을 받지 않았습니다.';

const onAnswered = vi.fn();
const onStale = vi.fn();

/** 부모(StudentClass)처럼 답 응답을 받으면 `mine`을 넣어 다시 그린다. */
function mount(quiz: ShownQuiz = CHOICE, offline = false) {
	const props = { classroomId: 7, sessionId: 5, quiz, offline, offlineNotice: 'class-offline', onAnswered, onStale };
	const view = render(StudentQuiz, props);
	let current = props;
	const update = async (over: Partial<typeof props>) => {
		current = { ...current, ...over };
		await view.rerender(current);
	};
	onAnswered.mockImplementation((_id: number, mine: ShownQuiz['mine']) => void update({ quiz: { ...current.quiz, mine } }));
	return { ...view, update };
}

const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;
const button = () => screen.getByRole('button', { name: /^답 (내기|바꾸기)$/ });
const input = () => screen.getByRole('textbox', { name: SHORT.prompt }) as HTMLInputElement;
const status = (c: HTMLElement) => c.querySelector('[data-quiz-status]')!.textContent!.trim();
const alert = () => screen.getByRole('alert').textContent!.trim();
const key = (call: number) => (api.answerQuiz.mock.calls[call][3] as { client_key: string }).client_key;
const press = () => fireEvent.click(button());
const type = (value: string) => fireEvent.input(input(), { target: { value } });

beforeEach(() => {
	api.answerQuiz.mockReset();
	api.answerQuiz.mockImplementation(async (_c: number, _s: number, _q: number, body: { choice_id?: number; text?: string }) => ({
		choice_id: body.choice_id ?? null,
		text: body.text?.normalize('NFC').trim() ?? null
	}));
	onAnswered.mockReset();
	onStale.mockReset();
});
afterEach(cleanup);

describe('열린 객관식 (AC16, AC30)', () => {
	it('"퀴즈" 제목과 문제를 이름으로 한 라디오 묶음, 답 내기가 있다', () => {
		const { container } = mount();
		expect(screen.getByRole('heading', { name: '퀴즈' })).toBeTruthy();
		const group = screen.getByRole('group', { name: CHOICE.prompt });
		expect(group.tagName).toBe('FIELDSET');
		const radios = screen.getAllByRole('radio') as HTMLInputElement[];
		expect(radios.map((r) => r.closest('label')!.textContent!.trim())).toEqual(['GET', 'POST']);
		expect(new Set(radios.map((r) => r.name)).size).toBe(1);
		expect(radios.some((r) => r.checked)).toBe(false);
		for (const r of radios) expect(r.closest('label')!.className).toContain('min-h-11');
		expect(button().textContent!.trim()).toBe('답 내기');
		expect(button().className).toContain('h-11');
		expect(status(container)).toBe('');
	});

	it('선택지가 모두 짧으면 두 칸, 하나라도 길면 한 칸이다 (T013)', async () => {
		const { container, update } = mount();
		const grid = () => container.querySelector('[data-quiz-choices]')!;
		expect(grid().className).toContain('grid-cols-2');
		await update({ quiz: { ...CHOICE, choices: [{ id: 101, label: 'GET' }, { id: 102, label: '서버의 상태를 바꾼다' }] } });
		expect(grid().className).not.toContain('grid-cols-2');
	});

	it('응답 수나 분포가 없다 (AC20)', () => {
		const { container } = mount();
		expect(container.textContent).not.toMatch(/응답|접속|\d%|\d명/);
	});
});

describe('답 내기와 바꾸기 (AC17)', () => {
	it('고른 선택지를 보내고, 냈다는 글과 "내 답"이 보인다', async () => {
		const { container } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		expect(api.answerQuiz).toHaveBeenCalledWith(7, 5, 31, { choice_id: 101, client_key: expect.any(String) });
		await waitFor(() => expect(status(container)).toBe(SENT));
		expect(onAnswered).toHaveBeenCalledWith(31, { choice_id: 101, text: null });
		expect(radio(/GET/).checked).toBe(true);
		expect(radio(/GET/).closest('label')!.textContent).toContain('내 답');
		expect(radio(/GET/).closest('label')!.querySelector('[data-icon="check"], svg')).toBeTruthy();
		expect(radio(/POST/).closest('label')!.textContent).not.toContain('내 답');
		expect(button().textContent!.trim()).toBe('답 내기'); // 바꾸기 전에는 그대로(사용자 결정)
	});

	it('다른 선택지를 고르면 "답 바꾸기"가 되고, 되돌리면 "답 내기"다', async () => {
		mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		expect(radio(/GET/).checked).toBe(true);
		await fireEvent.click(radio(/POST/));
		expect(button().textContent!.trim()).toBe('답 바꾸기');
		await fireEvent.click(radio(/GET/));
		expect(button().textContent!.trim()).toBe('답 내기');
		await fireEvent.click(radio(/POST/));
		await press();
		await waitFor(() => expect(radio(/POST/).closest('label')!.textContent).toContain('내 답'));
		expect(button().textContent!.trim()).toBe('답 내기');
	});

	it('답을 바꾸면 같은 안내도 다시 읽히게 비웠다가 쓴다', async () => {
		const { container } = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		const region = container.querySelector('[data-quiz-status]')!;
		expect(region.getAttribute('role')).toBe('status');
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(region.textContent!.trim()));
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		await fireEvent.click(radio(/POST/));
		await press();
		await waitFor(() => expect(seen).toEqual(['', SENT]));
		watch.disconnect();
	});

	it('아무것도 고르지 않고 누르면 보내지 않고 알린다', async () => {
		mount();
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		expect(api.answerQuiz).not.toHaveBeenCalled();
		await fireEvent.click(radio(/GET/));
		expect(alert()).toBe('');
	});

	it('보내는 중에 다시 눌러도 한 번만 보내고 글은 그대로다', async () => {
		let done!: (mine: unknown) => void;
		api.answerQuiz.mockImplementation(() => new Promise((resolve) => (done = resolve)));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await press();
		expect(api.answerQuiz).toHaveBeenCalledTimes(1);
		expect(button().textContent!.trim()).toBe('답 내기');
		done({ choice_id: 101, text: null });
	});

	it('보내는 중에 다른 선택지를 고르면 그 고름이 남고 "답 바꾸기"다', async () => {
		let done!: (mine: unknown) => void;
		api.answerQuiz.mockImplementation(() => new Promise((resolve) => (done = resolve)));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await fireEvent.click(radio(/POST/));
		done({ choice_id: 101, text: null });
		await waitFor(() => expect(button().textContent!.trim()).toBe('답 바꾸기'));
		expect(radio(/POST/).checked).toBe(true);
	});

	it('다시 받은 내 답이 오면 고르지 않은 화면은 그 답을 보이고, 고른 뒤에는 덮지 않는다', async () => {
		const { update } = mount();
		await update({ quiz: { ...CHOICE, mine: { choice_id: 102, text: null } } });
		expect(radio(/POST/).checked).toBe(true);
		await fireEvent.click(radio(/GET/));
		await update({ quiz: { ...CHOICE, mine: { choice_id: 102, text: null } } });
		expect(radio(/GET/).checked).toBe(true);
	});
});

describe('단답 (AC16, AC17)', () => {
	it('문제를 이름으로 한 입력 줄과 남은 글자 수(코드 포인트)가 있다', async () => {
		const { container } = mount(SHORT);
		const count = () => container.querySelector('[data-quiz-count]')!.textContent!.trim();
		expect(count()).toBe('100자 남음');
		expect(input().getAttribute('maxlength')).toBeNull(); // 붙여 넣은 글을 말없이 자르지 않는다
		expect(input().getAttribute('aria-describedby')).toContain(container.querySelector('[data-quiz-count]')!.id);
		await type('  😀가 ');
		expect(count()).toBe('98자 남음');
		await type('가'.normalize('NFD')); // 자모로 풀린 글도 한 글자
		expect(count()).toBe('99자 남음');
		await type('a'.repeat(105));
		expect(count()).toBe('5자 넘음');
		expect(input().getAttribute('aria-invalid')).toBe('true');
	});

	it('비었거나 길면 보내지 않고 알린다. 100자는 보낸다', async () => {
		mount(SHORT);
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		await type('   ');
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		await type('a'.repeat(101));
		await press();
		await waitFor(() => expect(alert()).toBe(LONG));
		expect(api.answerQuiz).not.toHaveBeenCalled();
		await type('a'.repeat(100));
		await press();
		expect(api.answerQuiz).toHaveBeenCalledTimes(1);
	});

	it('낸 답이 "내 답"으로 보이고, 앞뒤 공백만 다르면 바꾼 것이 아니다', async () => {
		const { container } = mount(SHORT);
		await type('  서울 ');
		await press();
		expect(api.answerQuiz).toHaveBeenCalledWith(7, 5, 32, { text: '  서울 ', client_key: expect.any(String) });
		await waitFor(() => expect(status(container)).toBe(SENT));
		expect(container.querySelector('[data-quiz-mine]')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('내 답: 서울');
		expect(button().textContent!.trim()).toBe('답 내기');
		await type('부산');
		expect(button().textContent!.trim()).toBe('답 바꾸기');
		await type('서울 ');
		expect(button().textContent!.trim()).toBe('답 내기');
	});

	it('새로 고친 화면은 낸 답을 입력 줄에 둔다', () => {
		mount({ ...SHORT, mine: { choice_id: null, text: '서울' } });
		expect(input().value).toBe('서울');
	});

	it('한글 조합을 마치는 Enter로 보내지 않는다', async () => {
		mount(SHORT);
		await type('서울');
		expect(await fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })).toBe(false);
		expect(await fireEvent.keyDown(input(), { key: 'Enter' })).toBe(true);
	});
});

describe('보내기 실패와 마감 (오류 표)', () => {
	it('연결 문제면 알리고 고른 답을 남기며, 같은 누름은 같은 client_key로 다시 보낸다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new TypeError('network')).mockRejectedValueOnce(new ApiError(502, 'x'));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		expect(radio(/GET/).checked).toBe(true);
		await press();
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(alert()).toBe(FAILED));
		await press();
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(3));
		expect(key(1)).toBe(key(0));
		expect(key(2)).toBe(key(0));
		expect(key(0)).toMatch(/^[0-9a-f]{32}$/);
	});

	it('실패한 뒤 답을 고치면 새 client_key다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new TypeError('network'));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		await fireEvent.click(radio(/POST/));
		await press();
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(2));
		expect(key(1)).not.toBe(key(0));
	});

	it('보낸 뒤에 다시 누르면 새 client_key다', async () => {
		const { container } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(status(container)).toBe(SENT));
		await press();
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(2));
		expect(key(1)).not.toBe(key(0));
	});

	it('마감 뒤 도착한 답은 서버 문구를 보이고 앞의 답이 남으며 상태를 다시 받는다', async () => {
		api.answerQuiz.mockRejectedValue(new ApiError(409, CLOSED));
		const { update } = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		await fireEvent.click(radio(/POST/));
		await press();
		await waitFor(() => expect(alert()).toBe(CLOSED));
		expect(onStale).toHaveBeenCalled();
		expect(onAnswered).not.toHaveBeenCalled();
		await update({ quiz: { ...CHOICE, state: 'closed', mine: { choice_id: 101, text: null } } });
		expect(alert()).toBe(CLOSED);
		expect(radio(/GET/).closest('label')!.textContent).toContain('내 답');
	});

	it('서버가 거절하면 그 문구를 보이고 상태를 다시 받는다', async () => {
		api.answerQuiz.mockRejectedValue(new ApiError(422, '요청이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 눌러 주세요.'));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toContain('요청이 올바르지 않습니다.'));
		expect(onStale).toHaveBeenCalled();
	});

	it('마감된 퀴즈는 고를 수 없고 보내지 않으며 마감 문구가 보인다 (AC10)', async () => {
		const { container, update } = mount();
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		expect(status(container)).toBe('퀴즈가 마감되었습니다.');
		expect((screen.getByRole('group', { name: CHOICE.prompt }) as HTMLFieldSetElement).disabled).toBe(true);
		expect(button().getAttribute('aria-disabled')).toBe('true');
		await press();
		expect(api.answerQuiz).not.toHaveBeenCalled();
	});

	it('마감된 단답은 입력을 고칠 수 없다', () => {
		mount({ ...SHORT, state: 'closed' });
		expect(input().readOnly).toBe(true);
	});
});

describe('연결 끊김 (오류 표, C12)', () => {
	it('답 내기를 쓸 수 없고 맨 위 안내를 설명으로 가리킨다. 고르기는 남는다', async () => {
		const { update } = mount(CHOICE, true);
		await fireEvent.click(radio(/GET/));
		expect(button().getAttribute('aria-disabled')).toBe('true');
		expect(button().getAttribute('aria-describedby')).toContain('class-offline');
		await press();
		expect(api.answerQuiz).not.toHaveBeenCalled();
		await update({ offline: false });
		expect(button().getAttribute('aria-disabled')).toBe('false');
		expect(button().getAttribute('aria-describedby') ?? '').not.toContain('class-offline');
		expect(radio(/GET/).checked).toBe(true);
	});
});

describe('마감될 때의 안내', () => {
	it('"다시 눌러 주세요"는 마감되면 지운다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new TypeError('network'));
		const { update } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		await waitFor(() => expect(alert()).toBe(''));
	});
});

describe('마감·재전송과 겹친 경우 (T020 리뷰)', () => {
	it('마감 뒤에 연결 실패가 오면 "다시 눌러 주세요"를 남기지 않고 상태를 다시 받는다', async () => {
		let fail!: (e: unknown) => void;
		api.answerQuiz.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)));
		const { update } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		fail(new TypeError('network'));
		await waitFor(() => expect(onStale).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 0));
		expect(alert()).toBe('');
	});

	it('결과를 모르는 실패 뒤에 마감되면 서버의 최종 답을 다시 받는다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new ApiError(502, 'x'));
		const { update } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		expect(onStale).not.toHaveBeenCalled();
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
	});

	it('같은 번호로 다시 보내 받은 답은 다른 기기의 답보다 옛것일 수 있어 상태를 다시 받는다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new TypeError('network'));
		const { container } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		await press();
		await waitFor(() => expect(status(container)).toBe(SENT));
		expect(onStale).toHaveBeenCalledTimes(1);
		await press(); // 처음 보낸 것은 다시 받지 않는다
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(3));
		expect(onStale).toHaveBeenCalledTimes(1);
	});

	it('마감되면 내지 않은 고름을 거두고 낸 답만 고른 모습으로 남는다', async () => {
		const { update } = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		await fireEvent.click(radio(/POST/));
		await update({ quiz: { ...CHOICE, state: 'closed', mine: { choice_id: 101, text: null } } });
		expect(radio(/GET/).checked).toBe(true);
		expect(radio(/POST/).checked).toBe(false);
	});

	it('고르던 중에 마감되면 초점을 카드 제목으로 옮긴다(본문으로 빠지지 않게)', async () => {
		const { update } = mount();
		radio(/GET/).focus();
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '퀴즈' })));
	});

	it('마감된 뒤 도착한 성공 응답은 마감 안내를 두 번 읽게 하지 않는다', async () => {
		let done!: (mine: unknown) => void;
		api.answerQuiz.mockImplementation(() => new Promise((resolve) => (done = resolve)));
		const { container, update } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		const region = container.querySelector('[data-quiz-status]')!;
		const changed = vi.fn();
		const watch = new MutationObserver(changed);
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		done({ choice_id: 101, text: null });
		await waitFor(() => expect(onAnswered).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 0));
		expect(changed).not.toHaveBeenCalled();
		watch.disconnect();
	});
});

describe('변형 검사가 찾은 빈틈 (T020)', () => {
	const pend = () => {
		const h: { done: (m: unknown) => void; fail: (e: unknown) => void } = {} as never;
		api.answerQuiz.mockImplementation(() => new Promise((res, rej) => { h.done = res; h.fail = rej; }));
		return h;
	};
	const err = () => screen.getByRole('alert');
	const count = (c: HTMLElement) => c.querySelector('[data-quiz-count]')!.textContent!.trim();
	const describedBy = (el: Element) => el.getAttribute('aria-describedby') ?? '';

	it('끊겨도 선택지는 고를 수 있다', () => {
		mount(CHOICE, true);
		expect((screen.getByRole('group', { name: CHOICE.prompt }) as HTMLFieldSetElement).disabled).toBe(false);
	});
	it('끊겨도 단답은 쓸 수 있다', () => { mount(SHORT, true); expect(input().readOnly).toBe(false); });
	it('답을 낸 퀴즈도 마감되면 마감 문구다', () => {
		const { container } = mount({ ...CHOICE, state: 'closed', mine: { choice_id: 101, text: null } });
		expect(status(container)).toBe('퀴즈가 마감되었습니다.');
	});
	it('빈 답 안내는 마감되면 지운다', async () => {
		const { update } = mount();
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		await update({ quiz: { ...CHOICE, state: 'closed' } });
		await waitFor(() => expect(alert()).toBe(''));
	});
	it('길이 안내는 마감되면 지운다', async () => {
		const { update } = mount(SHORT);
		await type('a'.repeat(101));
		await press();
		await waitFor(() => expect(alert()).toBe(LONG));
		await update({ quiz: { ...SHORT, state: 'closed' } });
		await waitFor(() => expect(alert()).toBe(''));
	});
	it('다시 받은 단답이 입력 줄에 들어온다', async () => {
		const { update } = mount(SHORT);
		await update({ quiz: { ...SHORT, mine: { choice_id: null, text: '서울' } } });
		expect(input().value).toBe('서울');
	});
	it('보낸 뒤에는 다시 받은 답을 따른다', async () => {
		const { container, update } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(status(container)).toBe(SENT));
		await update({ quiz: { ...CHOICE, mine: { choice_id: 102, text: null } } });
		expect(radio(/POST/).checked).toBe(true);
	});
	it('보내는 중에 고친 단답은 덮지 않는다', async () => {
		const h = pend();
		mount(SHORT);
		await type('서울');
		await press();
		await type('부산');
		h.done({ choice_id: null, text: '서울' });
		await waitFor(() => expect(button().textContent!.trim()).toBe('답 바꾸기'));
		expect(input().value).toBe('부산');
	});
	it('자모로 풀린 같은 글은 바꾼 것이 아니다', async () => {
		mount({ ...SHORT, mine: { choice_id: null, text: '서울' } });
		await type('서울'.normalize('NFD'));
		expect(button().textContent!.trim()).toBe('답 내기');
	});
	it('서버가 거절한 누름의 번호는 다시 쓰지 않는다', async () => {
		api.answerQuiz.mockRejectedValue(new ApiError(422, 'no'));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe('no'));
		await press();
		await waitFor(() => expect(api.answerQuiz).toHaveBeenCalledTimes(2));
		expect(key(1)).not.toBe(key(0));
	});
	it('500도 연결 실패로 보고 상태를 다시 받지 않는다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new ApiError(500, 'x'));
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		expect(onStale).not.toHaveBeenCalled();
	});
	it('같은 안내가 다시 나면 비웠다가 쓴다', async () => {
		mount();
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(err().textContent!.trim()));
		watch.observe(err(), { subtree: true, childList: true, characterData: true });
		await press();
		await waitFor(() => expect(seen).toEqual(['', EMPTY]));
		watch.disconnect();
	});
	it('다시 보내 성공하면 실패 안내를 지운다', async () => {
		api.answerQuiz.mockRejectedValueOnce(new TypeError('network'));
		const { container } = mount();
		await fireEvent.click(radio(/GET/));
		await press();
		await waitFor(() => expect(alert()).toBe(FAILED));
		await press();
		await waitFor(() => expect(status(container)).toBe(SENT));
		expect(alert()).toBe('');
	});
	it('100자는 넘은 것이 아니다', async () => {
		const { container } = mount(SHORT);
		expect(input().getAttribute('aria-invalid')).toBeNull();
		await type('a'.repeat(100));
		expect(count(container)).toBe('0자 남음');
		expect(input().getAttribute('aria-invalid')).toBeNull();
	});
	it('keyCode 229의 Enter도 막는다', async () => {
		mount(SHORT);
		expect(await fireEvent.keyDown(input(), { key: 'Enter', keyCode: 229 })).toBe(false);
	});
	it('조합 중의 다른 키는 막지 않는다', async () => {
		mount(SHORT);
		expect(await fireEvent.keyDown(input(), { key: 'a', isComposing: true })).toBe(true);
	});
	it('카드는 "퀴즈" 영역이다', () => { mount(); expect(screen.getByRole('region', { name: '퀴즈' })).toBeTruthy(); });
	it('선택지 묶음이 오류 안내를 가리킨다', () => { mount(); expect(describedBy(screen.getByRole('group', { name: CHOICE.prompt }))).toContain(err().id); });
	it('단답 입력이 오류 안내를 가리킨다', () => { mount(SHORT); expect(describedBy(input())).toContain(err().id); });
	it('마감만 됐으면 끊김 안내를 가리키지 않는다', () => { mount({ ...CHOICE, state: 'closed' }); expect(describedBy(button())).not.toContain('class-offline'); });
	it('상태 줄은 눈에 보인다', async () => {
		const { container } = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		expect(container.querySelector('[data-quiz-status]')!.className).not.toContain('sr-only');
	});
	it('오류 안내는 눈에 보인다', async () => {
		mount();
		await press();
		await waitFor(() => expect(alert()).toBe(EMPTY));
		expect(err().className).not.toContain('sr-only');
	});
});


describe('누름 번호의 모양', () => {
	it('0인 바이트도 두 자리로 적어 늘 32자다', async () => {
		const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation(((a: Uint8Array) => a.fill(0)) as never);
		mount();
		await fireEvent.click(radio(/GET/));
		await press();
		expect(key(0)).toBe('0'.repeat(32));
		spy.mockRestore();
	});
});

describe('마감과 결과 (T021, AC18~AC20)', () => {
	const CLOSED_QUIZ: ShownQuiz = { ...CHOICE, state: 'closed' };
	const UNDER10 = '응답이 10명 미만이라 선택지 분포는 보이지 않습니다.';
	const withResult = (mineChoice: number | null | undefined, over: Partial<ShownQuiz> = {}): ShownQuiz => ({
		...CLOSED_QUIZ,
		result_shown: true,
		result: { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 },
		mine: mineChoice === undefined ? undefined : mineChoice === null ? null : { choice_id: mineChoice, text: null },
		...over
	});
	const flat = (c: HTMLElement) => c.textContent!.replace(/\s+/g, ' ');

	it('마감되면 내 최종 답이 "내 답"으로 보이고, 고르기와 버튼은 쓸 수 없다 (AC18)', () => {
		const { container } = mount({ ...CLOSED_QUIZ, mine: { choice_id: 102, text: null } });
		expect(radio(/POST/).closest('label')!.textContent).toContain('내 답');
		expect(status(container)).toBe('퀴즈가 마감되었습니다.');
		expect(button().getAttribute('aria-disabled')).toBe('true'); // 흐리게 남김(사용자 결정)
		expect((screen.getByRole('group', { name: CHOICE.prompt }) as HTMLFieldSetElement).disabled).toBe(true);
		expect(flat(container)).not.toContain('답을 내지 않았습니다.');
	});

	it('답을 내지 않았으면 그렇게 알린다 (AC18)', () => {
		const { container } = mount({ ...CLOSED_QUIZ, mine: null });
		expect(flat(container)).toContain('답을 내지 않았습니다.');
	});

	it('단답도 답을 내지 않았으면 그렇게 알리고, 냈으면 내 답이 보인다', () => {
		const none = mount({ ...SHORT, state: 'closed', mine: null });
		expect(flat(none.container)).toContain('답을 내지 않았습니다.');
		cleanup();
		const some = mount({ ...SHORT, state: 'closed', mine: { choice_id: null, text: '서울' } });
		expect(flat(some.container)).toContain('내 답: 서울');
		expect(flat(some.container)).not.toContain('답을 내지 않았습니다.');
	});

	it('내 답을 아직 모르면(확인 중) 답을 내지 않았다고 하지 않는다', () => {
		const { container } = mount({ ...CLOSED_QUIZ, mine: undefined });
		expect(flat(container)).not.toContain('답을 내지 않았습니다.');
		expect(flat(container)).not.toMatch(/맞았습니다|틀렸습니다/);
	});

	it('열려 있는 동안에는 "답을 내지 않았습니다."가 없다', () => {
		const { container } = mount(CHOICE);
		expect(flat(container)).not.toContain('답을 내지 않았습니다.');
	});

	it('결과 보이기 전의 마감 카드에는 분포·응답 수·정답이 없다 (AC20)', () => {
		const { container } = mount({ ...CLOSED_QUIZ, mine: { choice_id: 102, text: null } });
		expect(flat(container)).not.toMatch(/\d+%|\d+명|정답|맞았습니다|틀렸습니다/);
		expect(screen.queryByRole('list', { name: '선택지별 결과' })).toBeNull();
	});

	it('결과를 보이면 정답과 "맞았습니다"가 아이콘과 함께 보인다 (AC19)', () => {
		const { container } = mount(withResult(101));
		expect(flat(container)).toContain('정답: GET');
		const verdict = container.querySelector('[data-quiz-verdict]')!;
		expect(verdict.textContent!.trim()).toBe('맞았습니다');
		expect(verdict.querySelector('svg')).toBeTruthy();
		expect(flat(container)).toContain('내 답: GET');
		expect(flat(container)).toContain(UNDER10);
		expect(flat(container)).toContain('정답률 25~50%');
	});

	it('틀렸으면 "틀렸습니다"와 내 답이 보인다', () => {
		const { container } = mount(withResult(102));
		expect(container.querySelector('[data-quiz-verdict]')!.textContent!.trim()).toBe('틀렸습니다');
		expect(flat(container)).toContain('내 답: POST');
		expect(flat(container)).toContain('정답: GET');
	});

	it('답을 내지 않았으면 맞음·틀림 없이 "답을 내지 않았습니다."만 보인다 (사용자 결정)', () => {
		const { container } = mount(withResult(null));
		expect(container.querySelector('[data-quiz-verdict]')).toBeNull();
		expect(flat(container)).toContain('답을 내지 않았습니다.');
		expect(flat(container)).toContain('정답: GET');
	});

	it('내 답을 모르면(확인 중) 맞음·틀림도 "답을 내지 않았습니다."도 그리지 않고, 결과는 보인다', () => {
		const { container } = mount(withResult(undefined));
		expect(container.querySelector('[data-quiz-verdict]')).toBeNull();
		expect(flat(container)).not.toContain('답을 내지 않았습니다.');
		expect(flat(container)).toContain('정답: GET');
	});

	it('나중에 내 답을 알게 되면 맞음·틀림이 나타난다', async () => {
		const { container, update } = mount(withResult(undefined));
		await update({ quiz: withResult(101) });
		expect(container.querySelector('[data-quiz-verdict]')!.textContent!.trim()).toBe('맞았습니다');
	});

	it('내 답 줄은 정답 표시처럼 보이는 체크 아이콘을 쓰지 않는다', () => {
		const { container } = mount(withResult(102));
		const mark = container.querySelector('[data-quiz-mine] svg')!;
		expect(mark.outerHTML).not.toBe(container.querySelector('[data-quiz-correct] svg')!.outerHTML);
	});

	it('마감 문구는 색과 함께 아이콘과 글로 보인다(AC30): 마감 카드와 결과 카드 모두', () => {
		const closed = mount({ ...CLOSED_QUIZ, mine: null });
		expect(closed.container.querySelector('[data-quiz-status] svg')).not.toBeNull();
		closed.unmount();
		const result = mount(withResult(101));
		expect(result.container.querySelector('[data-quiz-status] svg')).not.toBeNull();
	});

	it('답을 낸 열린 카드의 상태 줄도 아이콘과 글이다(AC30), 답이 없으면 줄이 비어 아이콘도 없다', () => {
		const sent = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		expect(status(sent.container)).toBe('답을 냈습니다. 마감 전까지 바꿀 수 있습니다.');
		expect(sent.container.querySelector('[data-quiz-status] svg')).not.toBeNull();
		sent.unmount();
		const none = mount({ ...CHOICE, mine: null });
		expect(status(none.container)).toBe('');
		expect(none.container.querySelector('[data-quiz-status] svg')).toBeNull();
	});

	it('아이콘은 낭독에서 빠진다(상태 줄은 글만 읽힌다)', () => {
		const { container } = mount({ ...CHOICE, mine: { choice_id: 101, text: null } });
		const icon = container.querySelector('[data-quiz-status] svg')!;
		expect(icon.closest('[aria-hidden="true"]')).not.toBeNull();
	});

	it('결과 보기의 마감 문구는 알림 자리가 아니다(낭독이 겹치지 않게)', () => {
		const { container } = mount(withResult(101));
		expect(container.querySelector('[data-quiz-status]')!.getAttribute('role')).toBeNull();
	});

	it('결과 보기에는 고르기와 답 내기가 없고, 마감 문구는 남는다', () => {
		const { container } = mount(withResult(101));
		expect(screen.queryAllByRole('radio')).toHaveLength(0);
		expect(screen.queryByRole('button', { name: /^답 (내기|바꾸기)$/ })).toBeNull();
		expect(status(container)).toBe('퀴즈가 마감되었습니다.');
		expect(flat(container)).toContain(CHOICE.prompt);
	});

	it('10명 이상이면 비율 막대가 보이고 응답 수는 없다', () => {
		const { container } = mount(
			withResult(101, {
				result: {
					correct_choice_id: 101,
					distribution: [
						{ choice_id: 101, percent: 60 },
						{ choice_id: 102, percent: 40 }
					],
					other: null,
					correct_percent: 60,
					correct_band: null
				}
			})
		);
		const rows = screen.getAllByRole('listitem').map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
		expect(rows).toEqual(['GET 정답 60%', 'POST 40%']);
		expect(flat(container)).toContain('정답률 60%');
		expect(flat(container)).not.toMatch(/\d+명/);
	});

	it('단답 결과는 응답 인원과 내 답만 보인다 (AC19)', () => {
		const { container } = mount({
			...SHORT,
			state: 'closed',
			result_shown: true,
			result: { total: 12 },
			mine: { choice_id: null, text: '서울' }
		});
		expect(flat(container)).toContain('응답 12명');
		expect(flat(container)).toContain('내 답: 서울');
		expect(container.querySelector('[data-quiz-verdict]')).toBeNull();
		expect(flat(container)).not.toContain('정답');
	});

	it('결과가 나타날 때 초점이 사라지는 버튼에 있었으면 카드 제목으로 옮긴다', async () => {
		const { update } = mount({ ...CLOSED_QUIZ, mine: { choice_id: 101, text: null } });
		button().focus();
		await update({ quiz: withResult(101) });
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: '퀴즈' })));
	});

	it('결과를 내리면(다시 마감 카드) 고르기 없이 마감 모습으로 돌아온다', async () => {
		const { container, update } = mount(withResult(101));
		await update({ quiz: { ...CLOSED_QUIZ, mine: { choice_id: 101, text: null } } });
		expect(radio(/GET/).closest('label')!.textContent).toContain('내 답');
		expect(flat(container)).not.toContain('정답:');
	});
});

describe('오늘의 퀴즈 미노출 회귀 (008 T032, AC5)', () => {
	it('지정된 퀴즈가 열려도 제목은 "퀴즈" 그대로이고 오늘의 퀴즈 글·배지가 없다', () => {
		const { container } = mount(CHOICE);
		expect(screen.getByRole('heading', { name: '퀴즈' })).toBeTruthy();
		expect(container.textContent).not.toContain('오늘의 퀴즈');
		expect(container.querySelector('[data-daily-badge]')).toBeNull();
		expect('daily' in CHOICE).toBe(false);
	});
});
