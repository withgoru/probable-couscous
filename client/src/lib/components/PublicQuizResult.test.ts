// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChoicePublicResult, ShownQuiz } from '#lib/quiz.js';
import PublicQuizResult from './PublicQuizResult.svelte';

const CHOICES = [
	{ id: 101, label: 'GET' },
	{ id: 102, label: 'POST' },
	{ id: 103, label: 'PUT' }
];
const shown = (result: ShownQuiz['result'], kind: ShownQuiz['kind'] = 'choice'): ShownQuiz => ({
	id: 31,
	kind,
	prompt: '안전한 메서드는?',
	choices: kind === 'choice' ? CHOICES : [],
	state: 'closed',
	result_shown: true,
	result
});
const result = (over: Partial<ChoicePublicResult>): ChoicePublicResult => ({
	correct_choice_id: 101,
	distribution: null,
	other: null,
	correct_percent: null,
	correct_band: null,
	...over
});
const UNDER10 = '응답이 10명 미만이라 선택지 분포는 보이지 않습니다.';
afterEach(cleanup);

const text = (container: HTMLElement) => container.textContent!.replace(/\s+/g, ' ').trim();
const correct = (container: HTMLElement) => container.querySelector('[data-quiz-correct]') as HTMLElement | null;
const bars = () => screen.queryByRole('list', { name: '선택지별 결과' });

describe('학생·프로젝터의 결과 (AC19, AC22, AC24)', () => {
	it('응답이 없으면 "응답이 없습니다."와 정답만 보인다 (사용자 결정)', () => {
		const { container } = render(PublicQuizResult, { quiz: shown(result({})) });
		expect(text(container)).toContain('응답이 없습니다.');
		expect(text(container)).not.toContain(UNDER10);
		expect(text(container)).not.toContain('정답률');
		expect(bars()).toBeNull();
		expect(text(correct(container)!)).toBe('정답: GET');
	});

	it('10명 미만이면 분포 없이 문구와 정답률 구간만 보인다', () => {
		const { container } = render(PublicQuizResult, { quiz: shown(result({ correct_band: 25 })) });
		expect(text(container)).toContain(UNDER10);
		expect(text(container)).toContain('정답률 25~50%');
		expect(text(container)).not.toContain('응답이 없습니다.');
		expect(bars()).toBeNull();
		expect(text(correct(container)!)).toBe('정답: GET');
	});

	it('정답률 구간의 아래 끝이 0이어도 "25% 미만"으로 보인다', () => {
		const { container } = render(PublicQuizResult, { quiz: shown(result({ correct_band: 0 })) });
		expect(text(container)).toContain('정답률 25% 미만');
	});

	it('10명 이상이면 비율 막대와 정답률이 보이고, 막대에 정답 표시가 있다', () => {
		const { container } = render(PublicQuizResult, {
			quiz: shown(
				result({
					distribution: [
						{ choice_id: 101, percent: 60 },
						{ choice_id: 102, percent: 40 }
					],
					correct_percent: 60
				})
			)
		});
		const rows = within(bars()!).getAllByRole('listitem');
		expect(rows.map((r) => text(r))).toEqual(['GET 정답 60%', 'POST 40%']);
		expect(rows[0].getAttribute('data-correct')).toBe('true');
		expect(text(container)).toContain('정답률 60%');
		expect(text(container)).not.toContain(UNDER10);
		expect(text(correct(container)!)).toBe('정답: GET');
	});

	it('정답이 "기타"에 합쳐지면 어느 막대에도 정답 표시가 없고 정답률은 구간이다. 정답은 따로 보인다', () => {
		const { container } = render(PublicQuizResult, {
			quiz: shown(
				result({
					distribution: [{ choice_id: 102, percent: 70 }],
					other: { choice_ids: [101, 103], percent: 30 },
					correct_band: 25
				})
			)
		});
		const rows = within(bars()!).getAllByRole('listitem');
		expect(rows.map((r) => text(r))).toEqual(['POST 70%', '기타 30%']);
		expect(rows.some((r) => r.getAttribute('data-correct') === 'true')).toBe(false);
		expect(text(container)).toContain('정답률 25~50%');
		expect(text(correct(container)!)).toBe('정답: GET');
	});

	it('정답은 아이콘과 글로 보인다 (AC30)', () => {
		const { container } = render(PublicQuizResult, { quiz: shown(result({ correct_band: 25 })) });
		expect(correct(container)!.querySelector('svg')).toBeTruthy();
	});

	it('객관식 결과에는 응답 인원이 없다 (AC20)', () => {
		const { container } = render(PublicQuizResult, {
			quiz: shown(result({ distribution: [{ choice_id: 101, percent: 100 }], correct_percent: 100 }))
		});
		expect(container.textContent).not.toMatch(/\d+명/);
	});

	it('단답은 응답 인원만 보이고 답 글은 없다 (AC19)', () => {
		const { container } = render(PublicQuizResult, { quiz: shown({ total: 12 }, 'short') });
		expect(text(container)).toBe('응답 12명');
		expect(correct(container)).toBeNull();
		expect(bars()).toBeNull();
	});

	it('단답이라도 응답이 없으면 "응답이 없습니다."', () => {
		const { container } = render(PublicQuizResult, { quiz: shown({ total: 0 }, 'short') });
		expect(text(container)).toBe('응답이 없습니다.');
	});

	it('large는 프로젝터용으로 막대와 글이 커진다', () => {
		const quiz = shown(result({ distribution: [{ choice_id: 101, percent: 100 }], correct_percent: 100 }));
		const { unmount } = render(PublicQuizResult, { quiz, large: true });
		expect(bars()!.className).toContain('text-xl');
		unmount();
		render(PublicQuizResult, { quiz });
		expect(bars()!.className).toContain('text-sm');
	});
});
