// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ClassSession } from '#lib/api.js';
import PrepSummary from './PrepSummary.svelte';

const DECK = { id: 9, original_name: 'week03.zip', slide_count: 24, size_bytes: 1, uploaded_at: 'x', available: true, public: false };
const session = (over: Partial<ClassSession> = {}): ClassSession => ({
	id: 3, title: '3회차', status: 'scheduled', sort_order: 3, created_at: 'x', can_delete: true, deck: null, ...over
});
const rows = () => within(screen.getByRole('list', { name: '준비 요약' })).getAllByRole('listitem').map((li) => li.textContent!.replace(/\s+/g, ' ').trim());

afterEach(cleanup);

describe('준비 요약 (AC51)', () => {
	it('다 올렸으면 파일 이름·장수·있음·퀴즈 수·공개 상태를 글로 보인다', () => {
		render(PrepSummary, { session: session({ deck: DECK, pdf: { original_name: 'a.pdf', size_bytes: 1 }, quiz_count: 2 }) });
		expect(rows()).toEqual([
			'슬라이드 묶음 올라가 있음 · week03.zip · 슬라이드 24장',
			'슬라이드 PDF 있음',
			'퀴즈 2개',
			'학생 공개 비공개 · 학생은 수업 중 교수 화면을 따라갈 때만 봅니다.'
		]);
		expect(screen.getByRole('list', { name: '준비 요약' }).querySelectorAll('svg').length).toBeGreaterThanOrEqual(4);
		expect(screen.getByText('수업을 시작하면 학생에게 열립니다. 공개한 슬라이드는 지금도 학생이 미리 볼 수 있습니다.')).toBeTruthy();
	});

	it('비어 있으면 비어 있음·없음이 보이고 학생 공개 줄은 없다. 필드가 없어도 같다', () => {
		render(PrepSummary, { session: session() });
		expect(rows()).toEqual(['슬라이드 묶음 비어 있음', '슬라이드 PDF 비어 있음', '퀴즈 없음']);
		for (const text of ['없음', '비어 있음']) for (const el of screen.getAllByText(text)) expect(el.className).toContain('text-warning-text');
	});

	it('비어 있는 줄은 색만이 아니라 아이콘도 다르다 (C14)', () => {
		render(PrepSummary, { session: session({ deck: DECK }) });
		const icon = (name: RegExp) => screen.getByRole('link', { name }).querySelector('svg')!.innerHTML;
		expect(icon(/슬라이드 PDF/)).not.toBe(icon(/슬라이드 묶음/));
		expect(icon(/퀴즈/)).toBe(icon(/슬라이드 PDF/));
	});

	it('공개한 묶음은 공개 문구를 보인다', () => {
		render(PrepSummary, { session: session({ deck: { ...DECK, public: true } }) });
		expect(rows()[3]).toBe('학생 공개 공개 · 학생이 언제든 처음부터 끝까지 볼 수 있습니다.');
	});

	it('열 수 없는 묶음은 올라가 있다고 하지 않는다', () => {
		render(PrepSummary, { session: session({ deck: { ...DECK, available: false } }) });
		expect(rows()[0]).toBe('슬라이드 묶음 열 수 없음 · 다시 올려 주세요');
	});

	it('줄은 해당 구역으로 가는 링크이고, 값이 바뀌면 바로 바뀐다', async () => {
		const view = render(PrepSummary, { session: session({ deck: DECK }) });
		expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['#deck-heading', '#zone-pdf', '#quiz-heading', '#deck-public']);
		await view.rerender({ session: session({ deck: DECK, quiz_count: 1 }) });
		expect(rows()[2]).toBe('퀴즈 1개');
	});

	it('links=false면 링크가 없다(확인 창)', () => {
		render(PrepSummary, { session: session({ deck: DECK }), links: false });
		expect(screen.queryAllByRole('link')).toEqual([]);
		expect(rows()).toHaveLength(4);
	});
});
