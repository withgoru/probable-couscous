// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import SessionRow from './SessionRow.svelte';

afterEach(cleanup);

const session = (over: Record<string, unknown> = {}) => ({
	id: 5,
	title: '1주차',
	status: 'scheduled' as const,
	sort_order: 1,
	created_at: '2026-03-01T09:00:00+00:00',
	can_delete: true,
	deck: null,
	pdf: null,
	quiz_count: 0,
	...over
});
const pub = { label: '공개 안 함', icon: 'lock' as const, tone: 'secondary' as const };
const row = (s = session(), p = pub) => render(SessionRow, { classroomId: 3, session: s, publish: p });

describe('회차 줄 (AC18~AC21)', () => {
	it('이름, 수업 상태, 자료 상태, 공개 상태가 글로 보인다', () => {
		row();
		const li = screen.getByRole('listitem');
		expect(within(li).getByText('1주차')).toBeTruthy();
		expect(within(li).getByText('수업 전')).toBeTruthy();
		expect(within(li).getByText('자료 없음')).toBeTruthy();
		expect(within(li).getByText('공개 안 함')).toBeTruthy();
		expect(li.querySelectorAll('[aria-hidden="true"] svg').length).toBeGreaterThanOrEqual(2); // 수업 상태·공개 상태 아이콘
	});
	it('수업 상태 세 가지가 글과 서로 다른 아이콘으로 구분된다 (AC3)', () => {
		const icons: string[] = [];
		for (const [status, text] of [['scheduled', '수업 전'], ['live', '수업 중'], ['ended', '수업 종료']] as const) {
			const view = row(session({ status }));
			const badge = within(screen.getByRole('listitem')).getByText(text).closest('.badge') as HTMLElement;
			const svg = badge.querySelector('[aria-hidden="true"] svg');
			expect(svg, `${text} 아이콘`).toBeTruthy();
			icons.push((svg as SVGElement).outerHTML);
			view.unmount();
		}
		expect(new Set(icons).size, '상태마다 아이콘이 다르다(색만으로 구분하지 않는다)').toBe(3);
	});
	it('이름을 누르면 회차 화면으로 가는 링크이고 수업 시작 버튼은 없다', () => {
		row();
		expect(screen.getByRole('link', { name: /1주차/ }).getAttribute('href')).toBe('/courses/3/sessions/5');
		expect(screen.queryByText('수업 시작')).toBeNull();
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.queryByRole('link', { name: /수업 화면으로/ })).toBeNull();
	});
	it('수업 중인 줄에만 수업 화면으로 링크가 있다', () => {
		row(session({ status: 'live' }));
		expect(screen.getByText('수업 중')).toBeTruthy();
		expect(screen.getByRole('link', { name: /수업 화면으로/ }).getAttribute('href')).toBe('/courses/3/live');
	});
	it('수업 종료 줄에는 수업 화면으로가 없다', () => {
		row(session({ status: 'ended' }));
		expect(screen.getByText('수업 종료')).toBeTruthy();
		expect(screen.queryByRole('link', { name: /수업 화면으로/ })).toBeNull();
	});
	it('자료가 있으면 개수를 적는다', () => {
		row(session({ pdf: { original_name: 'a.pdf', size_bytes: 1 }, quiz_count: 2 }));
		expect(screen.getByText('슬라이드 묶음 없음 · PDF 있음 · 퀴즈 2개')).toBeTruthy();
	});
	it('줄 높이와 글자 크기는 상태와 상관없이 같은 클래스다', () => {
		const a = row(session());
		const clsA = screen.getByRole('listitem').className;
		a.unmount();
		row(session({ status: 'live', title: '아주 긴 이름 '.repeat(20) }));
		expect(screen.getByRole('listitem').className).toBe(clsA);
	});
});
