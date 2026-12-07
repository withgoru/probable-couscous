// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import QuizStateBadge from './QuizStateBadge.svelte';

afterEach(cleanup);

describe('퀴즈 상태 배지(AC1, AC30)', () => {
	it.each([
		['ready', '준비됨', 'badge-secondary'],
		['open', '열림', 'badge-info'],
		['closed', '마감됨', 'badge-outline']
	] as const)('%s: 글, 색, 아이콘', (state, label, badge) => {
		const { container } = render(QuizStateBadge, { state });
		const el = container.querySelector('.badge')!;
		expect(el.textContent?.trim()).toBe(label);
		expect(el.classList.contains(badge)).toBe(true);
		expect(el.querySelector('svg')).not.toBeNull();
	});
});
