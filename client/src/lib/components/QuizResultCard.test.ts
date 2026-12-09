// @vitest-environment jsdom
// 변형 검사(T021)가 찾은 빈틈: 결과 카드의 조건·아이콘·색, 결과 줄 표시
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verdict, type ChoicePublicResult, type ShownQuiz } from '#lib/quiz.js';

const api = vi.hoisted(() => ({ answerQuiz: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), answerQuiz: api.answerQuiz }));

import PublicQuizResult from './PublicQuizResult.svelte';
import StudentQuiz from './StudentQuiz.svelte';

afterEach(cleanup);

const CHECK_D = 'M5 13L9 17L19 7';
const XMARK_D = 'M6.75827 17.2426L12.0009 12M17.2435 6.75736L12.0009 12M12.0009 12L6.75827 6.75736M12.0009 12L17.2435 17.2426';
const iconD = (el: Element | null) => el!.querySelector('svg path')!.getAttribute('d')!;

const CHOICES = [
	{ id: 101, label: 'GET' },
	{ id: 102, label: 'POST' }
];
const RESULT: ChoicePublicResult = { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 };
const base = (over: Partial<ShownQuiz> = {}): ShownQuiz => ({
	id: 31,
	kind: 'choice',
	prompt: '안전한 메서드는?',
	choices: CHOICES,
	state: 'closed',
	result_shown: true,
	result: RESULT,
	mine: { choice_id: 101, text: null },
	...over
});
const flat = (c: HTMLElement) => c.textContent!.replace(/\s+/g, ' ');
const mount = (quiz: ShownQuiz) =>
	render(StudentQuiz, { classroomId: 7, sessionId: 5, quiz, offline: false, onAnswered: vi.fn(), onStale: vi.fn() });

describe('PublicQuizResult 틈', () => {
	it('정답률 0%도 "정답률 0%"로 보인다 (correct_percent 0은 거짓값)', () => {
		const { container } = render(PublicQuizResult, {
			quiz: base({
				result: {
					...RESULT,
					distribution: [
						{ choice_id: 101, percent: 0 },
						{ choice_id: 102, percent: 100 }
					],
					correct_percent: 0,
					correct_band: null
				}
			})
		});
		expect(flat(container)).toContain('정답률 0%');
	});

	it('large는 바깥 글자·간격과 정답 아이콘 크기도 키운다. 아니면 작게', () => {
		const big = render(PublicQuizResult, { quiz: base(), large: true });
		const root = big.container.firstElementChild!;
		expect(root.className).toContain('text-xl');
		expect(root.className).toContain('gap-4');
		expect(big.container.querySelector('[data-quiz-correct] span')!.className).toContain('size-6');
		cleanup();
		const small = render(PublicQuizResult, { quiz: base() });
		expect(small.container.firstElementChild!.className).toContain('text-sm');
		expect(small.container.firstElementChild!.className).toContain('gap-3');
		expect(small.container.querySelector('[data-quiz-correct] span')!.className).toContain('size-4');
	});

	it('정답 선택지가 목록에 없어도 "정답: " 뒤에 엉뚱한 글이 붙지 않는다', () => {
		const { container } = render(PublicQuizResult, { quiz: base({ result: { ...RESULT, correct_choice_id: 999 } }) });
		expect(container.querySelector('[data-quiz-correct]')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('정답:');
	});

	it('(꾸밈) 응답 없음 문구는 보조색, 정답률은 굵게, 정답 글은 줄바꿈, 아이콘은 줄어들지 않는다', () => {
		const none = render(PublicQuizResult, { quiz: base({ result: { ...RESULT, correct_band: null } }) });
		expect([...none.container.querySelectorAll('p')].find((p) => p.textContent === '응답이 없습니다.')!.className).toContain('text-muted-foreground');
		cleanup();
		const rate = render(PublicQuizResult, { quiz: base() });
		expect([...rate.container.querySelectorAll('p')].find((p) => p.textContent!.startsWith('정답률'))!.className).toContain('font-medium');
		const correct = rate.container.querySelector('[data-quiz-correct]')!;
		expect(correct.querySelector('span:not(.inline-flex)')!.className).toContain('break-words');
		expect(correct.querySelector('span')!.className).toContain('mt-0.5');
	});

	it('정답 줄은 체크 아이콘이고 성공색 글자다', () => {
		const { container } = render(PublicQuizResult, { quiz: base() });
		const p = container.querySelector('[data-quiz-correct]')!;
		expect(iconD(p)).toBe(CHECK_D);
		expect(p.className).toContain('text-success-text');
	});
});

describe('StudentQuiz 결과 보기 틈', () => {
	it('열려 있으면 결과가 와도(result_shown) 결과 보기가 아니다', () => {
		const { container } = mount(base({ state: 'open' }));
		expect(screen.getAllByRole('radio')).toHaveLength(2);
		expect(container.querySelector('[data-quiz-correct]')).toBeNull();
	});

	it('마감이어도 result_shown이 아니면 결과 보기가 아니다(결과가 실려 있어도)', () => {
		const { container } = mount(base({ result_shown: false }));
		expect(screen.getAllByRole('radio')).toHaveLength(2);
		expect(container.querySelector('[data-quiz-correct]')).toBeNull();
	});

	it('result_shown이어도 결과가 없으면 결과 보기가 아니다', () => {
		mount(base({ result: undefined }));
		expect(screen.getAllByRole('radio')).toHaveLength(2);
	});

	it('답을 내지 않았으면(mine null) "내 답" 줄은 그리지 않는다', () => {
		const { container } = mount(base({ mine: null }));
		expect(container.querySelector('[data-quiz-mine]')).toBeNull();
		expect(container.querySelector('[data-quiz-none]')).toBeTruthy();
	});

	it('고른 선택지가 목록에 없어도 "내 답:" 뒤에 엉뚱한 글이 붙지 않는다', () => {
		const { container } = mount(base({ mine: { choice_id: 999, text: null } }));
		expect(container.querySelector('[data-quiz-mine]')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('내 답:');
	});

	it('맞았습니다는 체크 아이콘·성공색·굵게, 내 답 줄도 체크 아이콘', () => {
		const { container } = mount(base());
		const v = container.querySelector('[data-quiz-verdict]')!;
		expect(iconD(v)).toBe(CHECK_D);
		expect(v.className).toContain('text-success-text');
		expect(v.className).not.toContain('text-destructive-strong');
		expect(v.className).toContain('font-semibold');
		expect(iconD(container.querySelector('[data-quiz-mine]'))).not.toBe(CHECK_D); // 내 답 줄의 아이콘은 정답 표시처럼 보이지 않는다
	});

	it('틀렸습니다는 엑스 아이콘·경고색', () => {
		const { container } = mount(base({ mine: { choice_id: 102, text: null } }));
		const v = container.querySelector('[data-quiz-verdict]')!;
		expect(iconD(v)).toBe(XMARK_D);
		expect(v.className).toContain('text-destructive-strong');
		expect(v.className).not.toContain('text-success-text');
	});

	it('결과가 나타날 때 초점이 카드 밖(채팅 입력 등)에 있으면 빼앗지 않는다', async () => {
		const outside = document.createElement('input');
		document.body.appendChild(outside);
		const view = render(StudentQuiz, {
			classroomId: 7,
			sessionId: 5,
			quiz: base({ result_shown: false }),
			offline: false,
			onAnswered: vi.fn(),
			onStale: vi.fn()
		});
		outside.focus();
		await view.rerender({ classroomId: 7, sessionId: 5, quiz: base(), offline: false, onAnswered: vi.fn(), onStale: vi.fn() });
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(outside);
		outside.remove();
		await waitFor(() => expect(screen.getByRole('heading', { name: '퀴즈' })).toBeTruthy());
	});
});

describe('verdict 틈', () => {
	it('객관식이어도 결과가 객관식 모양이 아니면(단답 결과) null', () => {
		expect(verdict(base({ result: { total: 3 }, mine: { choice_id: 101, text: null } }))).toBeNull();
	});
	it('단답이면 객관식 모양의 결과가 와도 null', () => {
		expect(verdict(base({ kind: 'short', choices: [], mine: { choice_id: null, text: 'a' } }))).toBeNull();
	});
});
