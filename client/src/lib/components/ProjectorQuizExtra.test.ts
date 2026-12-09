// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShownQuiz } from '#lib/quiz.js';
import ProjectorQuiz from './ProjectorQuiz.svelte';
afterEach(cleanup);
const CH = [{ id: 101, label: 'GET' }, { id: 102, label: 'POST' }];
const RESULT = { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 };
const quiz = (o: Partial<ShownQuiz> = {}): ShownQuiz => ({ id: 1, kind: 'choice', prompt: '문제', choices: CH, state: 'open', result_shown: false, count: 3, ...o });
const mount = (q: ShownQuiz) => render(ProjectorQuiz, { quiz: q });
const card = () => screen.getByRole('region', { name: '퀴즈' });
const flat = (e: Element) => e.textContent!.replace(/\s+/g, ' ').trim();

describe('추가 테스트', () => {
	it('S0 결과 보이기여도 result가 없으면 결과 대신 마감 카드', () => {
		mount(quiz({ state: 'closed', result_shown: true, result: undefined }));
		expect(flat(card())).toContain('마감되었습니다');
		expect(flat(card())).toContain('응답 3명');
	});
	it('S1 열린 상태에서는 result가 실려 와도 결과를 그리지 않는다', () => {
		mount(quiz({ state: 'open', result_shown: true, result: RESULT }));
		expect(flat(card())).not.toMatch(/정답/);
		expect(flat(card())).toContain('GET');
	});
	it('S6 count가 undefined여도 인원 줄이 없다(마감·열림 모두)', () => {
		mount(quiz({ count: undefined }));
		expect(flat(card())).not.toMatch(/응답|undefined/);
		cleanup();
		mount(quiz({ count: undefined, state: 'closed' }));
		expect(flat(card())).not.toMatch(/응답|undefined/);
	});
	it('S9 객관식 결과에서 count null이면 "응답 명" 같은 빈 인원 줄이 없다', () => {
		const { container } = mount(quiz({ state: 'closed', result_shown: true, result: RESULT, count: null }));
		expect(container.querySelector('p.tabular-nums')).toBeNull();
		expect(flat(card())).not.toMatch(/응답\s*명/);
	});
	it('S11 결과 카드의 응답 인원도 큰 글자', () => {
		const { container } = mount(quiz({ state: 'closed', result_shown: true, result: RESULT, count: 4 }));
		expect(container.querySelector('p.tabular-nums')!.className).toContain('text-xl');
	});
	it('S13 단답이면 빈 ul도 그리지 않는다', () => {
		const { container } = mount(quiz({ kind: 'short', choices: [], count: 2 }));
		expect(container.querySelector('ul')).toBeNull();
	});
	it('S15 열린 카드에는 "마감되었습니다"가 없다', () => {
		mount(quiz());
		expect(flat(card())).not.toContain('마감되었습니다');
	});
	it('S23/S26 짧은 선택지: 줄임 없음 / 긴 선택지: 한 칸', () => {
		const a = mount(quiz());
		expect(a.container.querySelector('ul')!.className).toContain('grid-cols-2');
		expect(a.container.querySelector('[data-choice-label]')!.className).not.toContain('line-clamp');
		a.unmount();
		const b = mount(quiz({ choices: [{ id: 1, label: '긴 선택지 '.repeat(12) }, { id: 2, label: 'B' }] }));
		expect(b.container.querySelector('ul')!.className).toContain('grid-cols-1');
	});
	it('S34-49 글자 크기·색·줄바꿈 토큰', () => {
		const { container } = mount(quiz({ state: 'closed' }));
		expect(card().className).toContain('text-foreground');
		const prompt = container.querySelector('p')!;
		expect(prompt.className).toContain('text-xl');
		expect(prompt.className).toContain('break-words');
		const li = container.querySelector('li')!;
		expect(li.className).toContain('text-xl');
		const num = li.querySelector('span')!;
		expect(num.getAttribute('aria-hidden')).toBe('true');
		expect(num.className).toContain('flex-none');
		expect(num.className).toContain('text-muted-foreground');
		const label = li.querySelector('[data-choice-label]')!;
		expect(label.className).toContain('min-w-0');
		expect(label.className).toContain('break-words');
		const foot = [...container.querySelectorAll('div')].find((d) => d.textContent!.includes('마감되었습니다'))!;
		expect(foot.className).toContain('text-xl');
		expect(foot.querySelector('p')!.className).toContain('font-semibold');
	});
});
