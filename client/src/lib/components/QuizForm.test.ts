// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { ApiError, type QuizInput } from '#lib/api.js';
import type { Quiz } from '#lib/quiz.js';
import QuizForm from './QuizForm.svelte';

afterEach(cleanup);

const SHORT_NOTE = '단답은 채점하지 않습니다. 답은 교수 화면에만 나열됩니다.';

type Save = Mock<(input: QuizInput) => Promise<void>>;

function setup(props: { quiz?: Quiz; onSave?: Save } = {}) {
	const onSave: Save = props.onSave ?? vi.fn(() => Promise.resolve());
	const onCancel = vi.fn();
	render(QuizForm, { quiz: props.quiz, onSave, onCancel });
	return { onSave, onCancel };
}
const choiceInputs = () => screen.queryAllByRole('textbox', { name: /^선택지 \d$/ });
const prompt = () => screen.getByRole('textbox', { name: '문제' });

describe('퀴즈 폼(AC2)', () => {
	it('처음에는 객관식, 문제, 선택지 2칸, 정답 고르기가 있다', () => {
		setup();
		const kind = screen.getByRole('group', { name: '유형' });
		expect((within(kind).getByRole('radio', { name: '객관식' }) as HTMLInputElement).checked).toBe(true);
		expect(prompt()).toBeTruthy();
		expect(choiceInputs()).toHaveLength(2);
		expect(within(screen.getByRole('group', { name: '정답' })).getAllByRole('radio')).toHaveLength(2);
		expect(screen.queryByText(SHORT_NOTE)).toBeNull();
	});

	it('선택지 추가는 5칸까지, 빼기는 2칸까지', async () => {
		setup();
		const add = screen.getByRole('button', { name: '선택지 추가' });
		for (let i = 0; i < 3; i++) await fireEvent.click(add);
		expect(choiceInputs()).toHaveLength(5);
		expect(screen.queryByRole('button', { name: '선택지 추가' })).toBeNull();
		const removes = () => screen.queryAllByRole('button', { name: /^선택지 \d 빼기$/ });
		expect(removes()).toHaveLength(5);
		for (let i = 0; i < 3; i++) await fireEvent.click(removes()[0]);
		expect(choiceInputs()).toHaveLength(2);
		expect(removes()).toHaveLength(0);
	});

	it('칸을 빼면 남은 칸의 글과 고른 정답이 따라간다', async () => {
		const { onSave } = setup();
		await fireEvent.click(screen.getByRole('button', { name: '선택지 추가' }));
		const [a, b, c] = choiceInputs();
		await fireEvent.input(a, { target: { value: 'GET' } });
		await fireEvent.input(b, { target: { value: 'POST' } });
		await fireEvent.input(c, { target: { value: 'PUT' } });
		await fireEvent.click(within(screen.getByRole('group', { name: '정답' })).getAllByRole('radio')[2]);
		await fireEvent.click(screen.getByRole('button', { name: '선택지 1 빼기' }));
		expect(choiceInputs().map((i) => (i as HTMLInputElement).value)).toEqual(['POST', 'PUT']);
		await fireEvent.input(prompt(), { target: { value: '바꾸는 메서드는?' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(onSave).toHaveBeenCalledWith({ kind: 'choice', prompt: '바꾸는 메서드는?', choices: ['POST', 'PUT'], correct: 1 });
	});

	it('정답 칸을 빼면 정답이 비워진다', async () => {
		const { onSave } = setup();
		await fireEvent.click(screen.getByRole('button', { name: '선택지 추가' }));
		await fireEvent.click(within(screen.getByRole('group', { name: '정답' })).getAllByRole('radio')[0]);
		await fireEvent.click(screen.getByRole('button', { name: '선택지 1 빼기' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(onSave.mock.calls[0][0].correct).toBeNull();
	});

	it('단답이면 선택지와 정답이 사라지고 안내가 보이며, 선택지 없이 저장한다', async () => {
		const { onSave } = setup();
		await fireEvent.click(screen.getByRole('radio', { name: '단답' }));
		expect(choiceInputs()).toHaveLength(0);
		expect(screen.queryByRole('group', { name: '정답' })).toBeNull();
		expect(screen.getByText(SHORT_NOTE)).toBeTruthy();
		await fireEvent.input(prompt(), { target: { value: '수도는?' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(onSave).toHaveBeenCalledWith({ kind: 'short', prompt: '수도는?' });
	});

	it('단답으로 갔다가 객관식으로 돌아오면 쓰던 선택지가 남아 있다', async () => {
		setup();
		await fireEvent.input(choiceInputs()[0], { target: { value: 'GET' } });
		await fireEvent.click(screen.getByRole('radio', { name: '단답' }));
		await fireEvent.click(screen.getByRole('radio', { name: '객관식' }));
		expect((choiceInputs()[0] as HTMLInputElement).value).toBe('GET');
	});

	it('고치기: 퀴즈의 유형·문제·선택지·정답으로 채워진다', () => {
		setup({
			quiz: {
				id: 3,
				kind: 'choice',
				prompt: '안전한 메서드는?',
				state: 'ready',
				daily: false,
				choices: [
					{ id: 1, label: 'GET', correct: false },
					{ id: 2, label: 'POST', correct: false },
					{ id: 3, label: 'HEAD', correct: true }
				],
				result: null
			}
		});
		expect((prompt() as HTMLTextAreaElement).value).toBe('안전한 메서드는?');
		expect(choiceInputs().map((i) => (i as HTMLInputElement).value)).toEqual(['GET', 'POST', 'HEAD']);
		const radios = within(screen.getByRole('group', { name: '정답' })).getAllByRole('radio') as HTMLInputElement[];
		expect(radios.map((r) => r.checked)).toEqual([false, false, true]);
	});

	it('단답 퀴즈를 고치면 선택지 2칸이 비어 있다(객관식으로 바꿀 때)', async () => {
		setup({ quiz: { id: 4, kind: 'short', prompt: '수도는?', state: 'ready', daily: false, choices: [], result: null } });
		expect((screen.getByRole('radio', { name: '단답' }) as HTMLInputElement).checked).toBe(true);
		await fireEvent.click(screen.getByRole('radio', { name: '객관식' }));
		expect(choiceInputs().map((i) => (i as HTMLInputElement).value)).toEqual(['', '']);
	});

	it('처음 열면 문제 칸에 포커스가 있다', () => {
		setup();
		expect(document.activeElement).toBe(prompt());
	});

	it('첫 선택지를 정답으로 고르면 correct: 0, 라디오 이름은 "1. GET"', async () => {
		const { onSave } = setup();
		await fireEvent.input(choiceInputs()[0], { target: { value: 'GET' } });
		await fireEvent.click(screen.getByRole('radio', { name: '1. GET' }));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(onSave.mock.calls[0][0]).toMatchObject({ correct: 0 });
	});

	it('저장하는 동안 버튼은 "저장하는 중…"이고 막혀 있으며 두 번 보내지 않는다', async () => {
		const onSave: Save = vi.fn(() => new Promise<void>(() => {}));
		setup({ onSave });
		const form = screen.getByRole('form');
		await fireEvent.submit(form);
		await fireEvent.submit(form);
		const button = screen.getByRole('button', { name: '저장하는 중…' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(onSave).toHaveBeenCalledTimes(1);
	});

	it('선택지 2개짜리 퀴즈를 고치면 두 칸과 정답이 채워진다', () => {
		setup({
			quiz: {
				id: 5,
				kind: 'choice',
				prompt: '참인가?',
				state: 'ready',
				daily: false,
				choices: [
					{ id: 1, label: '예', correct: false },
					{ id: 2, label: '아니오', correct: true }
				],
				result: null
			}
		});
		expect(choiceInputs().map((i) => (i as HTMLInputElement).value)).toEqual(['예', '아니오']);
		expect((screen.getByRole('radio', { name: '2. 아니오' }) as HTMLInputElement).checked).toBe(true);
	});

	it('취소를 누르면 onCancel', async () => {
		const { onCancel } = setup();
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		expect(onCancel).toHaveBeenCalled();
	});
});

describe('칸별 오류(AC3)', () => {
	const refuse = (field: string | null, message: string, index?: number) =>
		vi.fn((): Promise<void> => Promise.reject(new ApiError(422, message, field, index === undefined ? {} : { index })));

	it('문제 오류는 문제 칸에 보이고 칸이 잘못됐다고 알린다', async () => {
		setup({ onSave: refuse('prompt', '문제는 1~300자로 써 주세요.') });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(prompt().getAttribute('aria-invalid')).toBe('true'));
		const id = prompt().getAttribute('aria-describedby')!;
		expect(document.getElementById(id)!.textContent).toContain('문제는 1~300자로 써 주세요.');
	});

	it('선택지 오류는 그 칸(index)에 보인다: 같은 선택지 문구도', async () => {
		setup({ onSave: refuse('choices', '같은 선택지가 있습니다. 하나를 고쳐 주세요.', 1) });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(choiceInputs()[1].getAttribute('aria-invalid')).toBe('true'));
		expect(choiceInputs()[0].getAttribute('aria-invalid')).not.toBe('true');
		const id = choiceInputs()[1].getAttribute('aria-describedby')!;
		expect(document.getElementById(id)!.textContent).toContain('같은 선택지가 있습니다. 하나를 고쳐 주세요.');
	});

	it('정답 오류는 정답 묶음 아래에 보이고 라디오마다 걸리며, 첫 라디오로 포커스가 간다', async () => {
		setup({ onSave: refuse('correct', '정답을 하나 골라 주세요.') });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		const radios = within(screen.getByRole('group', { name: '정답' })).getAllByRole('radio');
		await waitFor(() => expect(radios.every((r) => r.getAttribute('aria-describedby'))).toBe(true));
		expect(document.getElementById(radios[0].getAttribute('aria-describedby')!)!.textContent).toContain('정답을 하나 골라 주세요.');
		expect(document.activeElement).toBe(radios[0]);
		expect(screen.getAllByRole('alert')).toHaveLength(1);
	});

	it('칸 오류는 나타날 때 읽힌다(role="alert")', async () => {
		setup({ onSave: refuse('prompt', '문제는 1~300자로 써 주세요.') });
		const save = screen.getByRole('button', { name: '저장' });
		save.focus(); // 저장 버튼에서 눌러도 문제 칸으로 포커스가 간다
		await fireEvent.click(save);
		expect((await screen.findByRole('alert')).textContent).toContain('문제는 1~300자로 써 주세요.');
		expect(screen.getAllByRole('alert')).toHaveLength(1); // 칸 오류는 폼 아래 일반 오류로 한 번 더 나오지 않는다
		expect(document.activeElement).toBe(prompt());
	});

	it('선택지 수 오류(칸 번호 없음)는 선택지 묶음 아래에 보인다', async () => {
		setup({ onSave: refuse('choices', '선택지는 2~5개로 만들어 주세요.') });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('선택지는 2~5개로 만들어 주세요.');
		expect(screen.getAllByRole('alert')).toHaveLength(1);
		expect(choiceInputs().every((i) => i.getAttribute('aria-invalid') !== 'true')).toBe(true);
	});

	it('선택지 오류는 위 칸을 빼도 그 칸에 남는다', async () => {
		setup({ onSave: refuse('choices', '같은 선택지가 있습니다. 하나를 고쳐 주세요.', 2) });
		await fireEvent.click(screen.getByRole('button', { name: '선택지 추가' }));
		await fireEvent.input(choiceInputs()[2], { target: { value: '셋째' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(choiceInputs()[2].getAttribute('aria-invalid')).toBe('true'));
		expect(document.activeElement).toBe(choiceInputs()[2]);
		await fireEvent.click(screen.getByRole('button', { name: '선택지 1 빼기' }));
		const [first, second] = choiceInputs() as HTMLInputElement[];
		expect(second.value).toBe('셋째');
		expect(second.getAttribute('aria-invalid')).toBe('true');
		expect(first.getAttribute('aria-invalid')).not.toBe('true');
	});

	it('글자 수는 서버가 센다: 칸에 maxlength가 없어 긴 글이 잘리지 않는다', () => {
		setup();
		expect(prompt().hasAttribute('maxlength')).toBe(false);
		expect(choiceInputs().some((i) => i.hasAttribute('maxlength'))).toBe(false);
	});

	it('칸이 없는 거절(409 등)은 폼 아래에 서버 안내 그대로', async () => {
		setup({
			onSave: vi.fn((): Promise<void> => Promise.reject(new ApiError(409, '이미 연 퀴즈는 고치거나 지울 수 없습니다.', null)))
		});
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('이미 연 퀴즈는 고치거나 지울 수 없습니다.');
	});

	it('네트워크 실패는 저장하지 못했다고 알리고 쓴 글은 남는다', async () => {
		setup({ onSave: vi.fn((): Promise<void> => Promise.reject(new TypeError('fetch failed'))) });
		await fireEvent.input(prompt(), { target: { value: '남는 글' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('퀴즈를 저장하지 못했습니다.');
		expect((prompt() as HTMLTextAreaElement).value).toBe('남는 글');
	});

	it('다시 저장하면 앞의 오류는 지워진다', async () => {
		const onSave: Save = vi
			.fn<(input: QuizInput) => Promise<void>>()
			.mockRejectedValueOnce(new ApiError(422, '문제는 1~300자로 써 주세요.', 'prompt', {}))
			.mockResolvedValueOnce(undefined);
		setup({ onSave });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(prompt().getAttribute('aria-invalid')).toBe('true'));
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(prompt().getAttribute('aria-invalid')).not.toBe('true'));
	});
});
