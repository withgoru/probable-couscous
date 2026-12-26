// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ShownQuiz } from '#lib/quiz.js';
import ProjectorQuiz from './ProjectorQuiz.svelte';

// 프로젝터 오른쪽 사이드바의 퀴즈 카드(005 AC21~AC24, T022). 학생 모두가 보는 화면이라 버튼·입력·낭독 알림 자리가 없다.
afterEach(cleanup);

const CHOICES = [
	{ id: 101, label: 'GET' },
	{ id: 102, label: 'POST' },
	{ id: 103, label: 'PUT' }
];
const RESULT = { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 };
const quiz = (over: Partial<ShownQuiz> = {}): ShownQuiz => ({
	id: 31,
	kind: 'choice',
	prompt: '안전한 메서드는?',
	choices: CHOICES,
	state: 'open',
	result_shown: false,
	count: 0,
	...over
});
const mount = (q: ShownQuiz) => render(ProjectorQuiz, { quiz: q });
const card = () => screen.getByRole('region', { name: '퀴즈' });
const flat = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();

describe('열린 퀴즈 (AC21)', () => {
	it('"퀴즈", 문제, 선택지, "응답 N명"이 보인다', () => {
		mount(quiz({ count: 7 }));
		const c = card();
		expect(within(c).getByRole('heading', { name: '퀴즈' })).toBeTruthy();
		expect(flat(c)).toContain('안전한 메서드는?');
		const items = within(c).getAllByRole('listitem');
		expect(items.map((li) => flat(li))).toEqual(['1 GET', '2 POST', '3 PUT']);
		expect(flat(c)).toContain('응답 7명');
	});

	it('정답 표시도 분포도 없다(정답·막대·%)', () => {
		mount(quiz({ count: 3 }));
		const c = card();
		expect(c.querySelector('[data-quiz-correct], [data-correct], [data-bar]')).toBeNull();
		expect(flat(c)).not.toMatch(/정답|%/);
	});

	it('응답 0명이면 "응답 0명"', () => {
		mount(quiz({ count: 0 }));
		expect(flat(card())).toContain('응답 0명');
	});

	it('응답 인원을 아직 모르면(null) 인원 줄을 그리지 않는다(응답 null명·가짜 0명이 아니다)', () => {
		mount(quiz({ count: null }));
		expect(flat(card())).not.toMatch(/응답|null|0명/);
	});

	it('단답이면 선택지 없이 문제와 응답 인원', () => {
		mount(quiz({ kind: 'short', choices: [], count: 2 }));
		const c = card();
		expect(within(c).queryAllByRole('listitem')).toHaveLength(0);
		expect(flat(c)).toContain('응답 2명');
	});

	it('버튼·입력·낭독 알림 자리가 없다(AC24)', () => {
		mount(quiz({ count: 1 }));
		const c = card();
		expect(c.querySelector('button, input, textarea, select, a, [role="status"], [role="alert"], [aria-live]')).toBeNull();
	});

	it('선택지가 모두 짧으면 두 칸, 하나라도 길면 한 칸에 두 줄까지만 보인다(T013 결정)', () => {
		const { container, unmount } = mount(quiz());
		const list = container.querySelector('ul')!;
		expect(list.className).toContain('grid-cols-2');
		unmount();
		const long = mount(quiz({ choices: [{ id: 1, label: '아주 긴 선택지 '.repeat(10) }, { id: 2, label: 'B' }] }));
		const l = long.container.querySelector('ul')!;
		expect(l.className).not.toContain('grid-cols-2');
		const text = l.querySelector('[data-choice-label]')!;
		expect(text.className).toContain('line-clamp-2');
		// 전체 글은 화면 낭독기에도 그대로 있다
		expect(flat(text)).toBe('아주 긴 선택지 '.repeat(10).trim());
	});

	it('밝은 카드 위에 그려 어두운 사이드바에서도 대비가 있다', () => {
		mount(quiz());
		expect(card().className).toContain('bg-background');
		expect(card().className).toContain('flex-none');
	});
});

describe('마감한 퀴즈 (AC22)', () => {
	it('"마감되었습니다"와 응답 인원이 보이고, 정답은 아직 없다', () => {
		mount(quiz({ state: 'closed', count: 12 }));
		const c = card();
		expect(flat(c)).toContain('마감되었습니다');
		expect(flat(c)).toContain('응답 12명');
		expect(flat(c)).not.toMatch(/정답|%/);
	});

	it('"마감되었습니다"는 색과 함께 아이콘과 글로 보인다(AC30)', () => {
		const { container } = mount(quiz({ state: 'closed', count: 1 }));
		const line = [...container.querySelectorAll('p')].find((p) => p.textContent?.includes('마감되었습니다'))!;
		expect(line.querySelector('svg')).not.toBeNull();
	});

	it('마감 카드도 인원을 모르면 인원 줄이 없다', () => {
		mount(quiz({ state: 'closed', count: null }));
		expect(flat(card())).toContain('마감되었습니다');
		expect(flat(card())).not.toMatch(/응답/);
	});

	it('결과가 실려 있어도 보이기 전이면(result_shown 아님) 결과를 그리지 않는다', () => {
		mount(quiz({ state: 'closed', count: 2, result: RESULT }));
		expect(flat(card())).not.toMatch(/정답/);
	});
});

describe('결과 보이기 (AC22, AC24)', () => {
	const shown = (result: ShownQuiz['result'], over: Partial<ShownQuiz> = {}) =>
		quiz({ state: 'closed', result_shown: true, result, count: 4, ...over });

	it('10명 미만: 스펙 문구와 정답률 구간, 정답은 아이콘과 글로 보인다. 문제도 보인다', () => {
		mount(shown(RESULT));
		const c = card();
		expect(flat(c)).toContain('안전한 메서드는?');
		expect(c.querySelector('[data-quiz-correct]')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('정답: GET');
		expect(flat(c)).toContain('응답이 10명 미만이라 선택지 분포는 보이지 않습니다.');
		expect(flat(c)).toContain('정답률 25~50%');
		expect(c.querySelector('[data-bar]')).toBeNull();
	});

	it('10명 이상: 비율 막대, 정답률. 선택지 목록은 막대로 바뀐다', () => {
		mount(
			shown({
				correct_choice_id: 101,
				distribution: [
					{ choice_id: 101, percent: 60 },
					{ choice_id: 102, percent: 40 }
				],
				other: null,
				correct_percent: 60,
				correct_band: null
			})
		);
		const c = card();
		const bars = within(c).getByRole('list', { name: '선택지별 결과' });
		expect(within(bars).getAllByRole('listitem').map((li) => flat(li))).toEqual(['GET 정답 60%', 'POST 40%']);
		expect(flat(c)).toContain('정답률 60%');
		expect(c.querySelectorAll('ul').length).toBe(1);
	});

	it('정답이 "기타"에 합쳐졌으면 정답률은 구간이고 정답은 따로 보인다', () => {
		mount(
			shown({
				correct_choice_id: 103,
				distribution: [{ choice_id: 102, percent: 70 }],
				other: { choice_ids: [101, 103], percent: 30 },
				correct_percent: null,
				correct_band: 25
			})
		);
		const c = card();
		expect(c.querySelector('[data-quiz-correct]')!.textContent).toContain('PUT');
		expect(flat(c)).toContain('정답률 25~50%');
		expect(c.querySelector('[data-correct="true"]')).toBeNull();
	});

	it('객관식 결과에도 응답 인원이 한 번 보이고(T011 결정), 결과 카드에는 "마감되었습니다"가 없다(사용자 결정)', () => {
		mount(shown(RESULT, { count: 4 }));
		const c = card();
		expect(flat(c).match(/응답 4명/g)).toHaveLength(1);
		expect(flat(c)).not.toContain('마감되었습니다');
	});

	it('객관식 결과에서 인원을 모르면 인원 줄이 없다', () => {
		mount(shown(RESULT, { count: null }));
		expect(flat(card())).not.toMatch(/응답 (null|\d+)명/);
	});

	it('응답이 없으면 "응답이 없습니다."', () => {
		mount(shown({ correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: null }, { count: 0 }));
		expect(flat(card())).toContain('응답이 없습니다.');
	});

	it('단답 결과: "응답 N명"은 한 번만, 정답·막대 없음', () => {
		mount(shown({ total: 12 }, { kind: 'short', choices: [], count: 12 }));
		const c = card();
		expect(flat(c).match(/응답 12명/g)).toHaveLength(1);
		expect(c.querySelector('[data-quiz-correct], [data-bar]')).toBeNull();
	});

	it('결과를 보일 때 긴 문제 글은 여섯 줄까지만 보이고(전체 글은 그대로), 열린 카드에서는 자르지 않는다', () => {
		const prompt = '긴 문제 '.repeat(60);
		const { container, unmount } = mount(shown(RESULT, { prompt }));
		const p = container.querySelector('[data-quiz-prompt]')!;
		expect(p.className).toContain('line-clamp-6');
		expect(flat(p)).toBe(prompt.trim());
		unmount();
		const open = mount(quiz({ prompt }));
		expect(open.container.querySelector('[data-quiz-prompt]')!.className).not.toContain('line-clamp');
	});

	it('결과 카드에도 버튼·입력이 없다', () => {
		mount(shown(RESULT));
		expect(card().querySelector('button, input, a, [role="status"], [aria-live]')).toBeNull();
	});

	it('프로젝터는 멀리서 보므로 큰 글자로 그린다', () => {
		mount(shown(RESULT));
		expect(card().querySelector('[data-quiz-correct]')!.closest('div')!.className).toContain('text-xl');
	});
});

describe('오늘의 퀴즈 미노출 회귀 (008 T032, AC5)', () => {
	it('지정된 퀴즈가 열려도 제목은 "퀴즈" 그대로이고 오늘의 퀴즈 글·배지가 없다', () => {
		const q = quiz({ count: 3 });
		mount(q);
		expect(within(card()).getByRole('heading', { name: '퀴즈' })).toBeTruthy();
		expect(flat(card())).not.toContain('오늘의 퀴즈');
		expect(card().querySelector('[data-daily-badge]')).toBeNull();
		expect('daily' in q).toBe(false);
	});
});
