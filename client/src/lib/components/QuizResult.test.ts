// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { Quiz } from '#lib/quiz.js';
import QuizResult from './QuizResult.svelte';

afterEach(cleanup);

const CHOICE: Quiz = {
	id: 1,
	kind: 'choice',
	prompt: '안전한 메서드는?',
	state: 'closed',
	daily: false,
	choices: [
		{ id: 11, label: 'GET', correct: true },
		{ id: 12, label: 'POST', correct: false }
	],
	result: {
		total: 30,
		choices: [
			{ choice_id: 11, count: 12, percent: 40 },
			{ choice_id: 12, count: 18, percent: 60 }
		],
		correct_percent: 40
	}
};
const SHORT: Quiz = {
	id: 2,
	kind: 'short',
	prompt: '수도는?',
	state: 'closed',
	daily: false,
	choices: [],
	result: {
		total: 5,
		groups: [
			{ text: '서울', count: 3 },
			{ text: 'Seoul', count: 2 }
		]
	}
};

describe('객관식 실제 숫자 결과(AC12)', () => {
	it('선택지별 수·비율 막대, 정답 표시, 응답 인원, 정답률', () => {
		render(QuizResult, { quiz: CHOICE });
		const rows = within(screen.getByRole('list', { name: '선택지별 결과' })).getAllByRole('listitem');
		expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('12명 · 40%'), expect.stringContaining('18명 · 60%')]);
		expect(within(rows[0]).getByText('정답')).toBeTruthy();
		expect(within(rows[1]).queryByText('정답')).toBeNull();
		expect(screen.getByText('응답 30명')).toBeTruthy();
		expect(screen.getByText('정답률 40%')).toBeTruthy();
	});

	it('응답이 없으면 "응답이 없습니다."만', () => {
		render(QuizResult, { quiz: { ...CHOICE, result: { total: 0, choices: [], correct_percent: null } } });
		expect(screen.getByText('응답이 없습니다.')).toBeTruthy();
		expect(screen.queryByRole('list')).toBeNull();
		expect(screen.queryByText(/정답률/)).toBeNull();
	});
});

describe('단답 실제 숫자 결과(AC15)', () => {
	it('묶은 답과 개수를 받은 순서(많은 것부터)대로, 응답 인원. 정답·정답률은 없다', () => {
		render(QuizResult, { quiz: SHORT });
		const rows = within(screen.getByRole('list', { name: '들어온 답' })).getAllByRole('listitem');
		expect(rows.map((r) => r.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['서울 3명', 'Seoul 2명']);
		expect(screen.getByText(/응답 5명/)).toBeTruthy();
		expect(screen.queryByText(/정답/)).toBeNull();
	});

	it('기본(관리 페이지)은 스크롤 상자 없이 모두 보인다(T016 결정)', () => {
		const { container } = render(QuizResult, { quiz: SHORT });
		expect(container.querySelector('[data-scroll-region], [tabindex], [class*="max-h-"]')).toBeNull();
	});

	it('응답이 없으면 "응답이 없습니다."', () => {
		render(QuizResult, { quiz: { ...SHORT, result: { total: 0, groups: [] } } });
		expect(screen.getByText('응답이 없습니다.')).toBeTruthy();
		expect(screen.queryByRole('list')).toBeNull();
	});
});

it('결과가 없으면(마감 전) 아무것도 그리지 않는다', () => {
	const { container } = render(QuizResult, { quiz: { ...CHOICE, state: 'ready', result: null } });
	expect(container.textContent?.trim()).toBe('');
});
