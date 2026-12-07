// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import QuizBars from './QuizBars.svelte';

afterEach(cleanup);

const REAL = [
	{ key: '11', label: 'GET', count: 12, percent: 40, correct: true },
	{ key: '12', label: 'POST', count: 18, percent: 60, correct: false }
];

describe('QuizBars (AC12, AC22, AC30)', () => {
	it('칸마다 이름, 막대 폭, 숫자 글을 그린다(실제 숫자: "N명 · P%")', () => {
		render(QuizBars, { rows: REAL, label: '선택지별 결과' });
		const items = within(screen.getByRole('list', { name: '선택지별 결과' })).getAllByRole('listitem');
		expect(items).toHaveLength(2);
		expect(items[0].textContent).toContain('GET');
		expect(items[0].textContent).toContain('12명 · 40%');
		expect(items[1].textContent).toContain('18명 · 60%');
		const bars = items.map((li) => li.querySelector<HTMLElement>('[data-bar]')!);
		expect(bars.map((b) => b.style.width)).toEqual(['40%', '60%']);
		// 막대는 꾸밈이다. 값은 숫자 글로 읽힌다(AC30)
		expect(bars.every((b) => b.closest('[aria-hidden="true"]'))).toBe(true);
	});

	it('정답 칸은 아이콘과 "정답" 글이 있고 다른 칸에는 없다', () => {
		render(QuizBars, { rows: REAL, label: '선택지별 결과' });
		const [correct, other] = screen.getAllByRole('listitem');
		expect(within(correct).getByText('정답')).toBeTruthy();
		expect(correct.querySelector('svg')).not.toBeNull();
		expect(within(other).queryByText('정답')).toBeNull();
		expect(correct.dataset.correct).toBe('true');
	});

	it('보호한 값도 그린다: 비율만, 맨 끝의 "기타" 칸', () => {
		const rows = [
			{ key: '11', label: 'GET', percent: 50, correct: true },
			{ key: 'other', label: '기타', percent: 50, correct: false }
		];
		render(QuizBars, { rows, label: '결과' });
		const items = screen.getAllByRole('listitem');
		expect(items[0].textContent).toContain('50%');
		expect(items[0].textContent).not.toContain('명');
		expect(items[1].textContent).toContain('기타');
		expect(items[1].textContent).toContain('50%');
	});

	it('목록 역할을 밝혀 둔다(Safari VoiceOver)', () => {
		render(QuizBars, { rows: REAL, label: '결과' });
		expect(screen.getByRole('list').getAttribute('role')).toBe('list');
	});

	it('막대 색: 정답은 success, 나머지는 바탕과 3:1 이상인 info-text', () => {
		render(QuizBars, { rows: REAL, label: '결과' });
		const [correct, other] = screen.getAllByRole('listitem').map((li) => li.querySelector('[data-bar]')!.classList);
		expect([correct.contains('bg-success'), other.contains('bg-info-text'), other.contains('bg-success')]).toEqual([true, true, false]);
	});

	it('large(프로젝터)는 글자와 막대가 크다', () => {
		render(QuizBars, { rows: REAL, label: '결과', large: true });
		expect(screen.getByRole('list').classList.contains('text-xl')).toBe(true);
		expect(screen.getAllByRole('listitem')[0].querySelector('[data-bar]')!.parentElement!.classList.contains('h-3')).toBe(true);
	});

	it('칸이 없으면(분포 없음) 아무것도 그리지 않는다', () => {
		render(QuizBars, { rows: [], label: '결과' });
		expect(screen.queryByRole('list')).toBeNull();
	});

	it('0%여도 막대 자리는 있고 폭이 0이다', () => {
		render(QuizBars, { rows: [{ key: '1', label: 'A', count: 0, percent: 0, correct: false }], label: '결과' });
		expect(screen.getByRole('listitem').querySelector<HTMLElement>('[data-bar]')!.style.width).toBe('0%');
		expect(screen.getByRole('listitem').textContent).toContain('0명 · 0%');
	});
});
