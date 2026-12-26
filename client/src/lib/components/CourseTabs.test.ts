// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()), afterNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);

import CourseTabs from './CourseTabs.svelte';

const body = createRawSnippet(() => ({ render: () => '<p>본문</p>' }));
afterEach(() => {
	cleanup();
	nav.goto.mockClear();
});

describe('강좌 탭 줄 (009 AC12, AC32, 008 T025)', () => {
	it('탭 여섯 개가 정해진 순서로 있고 현재 탭이 선택돼 있다', () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		const tabs = screen.getAllByRole('tab');
		expect(tabs.map((t) => t.textContent?.trim())).toEqual(['회차', '수강생', '초대 링크', '참여', '수업 후 공개', '설정']);
		expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false']);
	});

	it('현재 탭은 색 말고도 밑줄과 굵기로 구분된다(선택된 탭만 data-state=active)', () => {
		render(CourseTabs, { courseId: 7, current: 'roster', children: body });
		const active = screen.getAllByRole('tab').filter((t) => t.getAttribute('data-state') === 'active');
		expect(active.map((t) => t.textContent?.trim())).toEqual(['수강생']);
		expect(active[0].className).toContain('tabs-line-trigger');
		expect(active[0].className).toContain('font-semibold');
	});

	it('탭 목록과 탭 패널이 연결되고 본문은 패널 안에 있다', () => {
		render(CourseTabs, { courseId: 7, current: 'invite', children: body });
		expect(screen.getByRole('tablist')).toBeTruthy();
		const panel = screen.getByRole('tabpanel');
		expect(panel.textContent).toContain('본문');
		const selected = screen.getByRole('tab', { selected: true });
		expect(selected.getAttribute('aria-controls')).toBe(panel.id);
		expect(panel.getAttribute('aria-labelledby')).toBe(selected.id);
	});

	it('모든 탭의 aria-controls가 문서 안의 요소를 가리킨다', () => {
		const { container } = render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		for (const tab of screen.getAllByRole('tab')) {
			const id = tab.getAttribute('aria-controls');
			expect(id && container.ownerDocument.getElementById(id)).toBeTruthy();
		}
	});

	it('탭을 누르면 그 탭의 주소로 이동한다', async () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		await fireEvent.click(screen.getByRole('tab', { name: '초대 링크' }), { button: 0 });
		await fireEvent.mouseDown(screen.getByRole('tab', { name: '초대 링크' }));
		expect(nav.goto).toHaveBeenCalledWith('/courses/7/invite');
	});

	it('방향키로 탭 사이를 옮기면 그 탭의 주소로 이동한다', async () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		const first = screen.getByRole('tab', { name: '회차' });
		first.focus();
		await fireEvent.keyDown(first, { key: 'ArrowRight' });
		expect(nav.goto).toHaveBeenCalledWith('/courses/7/roster');
		expect(document.activeElement).toBe(screen.getByRole('tab', { name: '수강생' }));
	});

	it('마지막 탭에서 오른쪽 방향키는 처음 탭으로 돌아간다', async () => {
		render(CourseTabs, { courseId: 7, current: 'settings', children: body });
		const last = screen.getByRole('tab', { name: '설정' });
		last.focus();
		await fireEvent.keyDown(last, { key: 'ArrowRight' });
		expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions');
	});

	it('이미 열린 탭을 다시 눌러도 이동하지 않는다', async () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		await fireEvent.mouseDown(screen.getByRole('tab', { name: '회차' }));
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('탭 높이는 44px 이상(min-h-11)이다', () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		for (const t of screen.getAllByRole('tab')) expect(t.className).toContain('min-h-11');
	});
});

describe('수강생 탭 대기 건수 (009 T009, AC12)', () => {
	it('건수가 있으면 수강생 탭 옆에 숫자가 보이고 보조 기술 이름은 "수강생 3, 처리할 요청 3건"이다', () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', waiting: 3, children: body });
		const tab = screen.getByRole('tab', { name: '수강생 3, 처리할 요청 3건' });
		expect(tab.textContent?.replace(/\s+/g, ' ').trim()).toBe('수강생 3');
	});

	it('0이면 숫자가 없고 이름은 그대로 "수강생"이다', () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', waiting: 0, children: body });
		expect(screen.getByRole('tab', { name: '수강생' }).textContent?.trim()).toBe('수강생');
		render(CourseTabs, { courseId: 7, current: 'sessions', children: body });
		expect(screen.queryByText('0')).toBeNull();
	});

	it('다른 탭에는 숫자가 붙지 않고, 수강생 탭이 열려 있어도 숫자가 보인다', () => {
		render(CourseTabs, { courseId: 7, current: 'roster', waiting: 2, children: body });
		expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['회차', '수강생 2', '초대 링크', '참여', '수업 후 공개', '설정']);
	});

});

describe('설정 탭 조교 코드 건수 (007 T024, AC21)', () => {
	it('조교 코드가 있으면 설정 탭 옆에 숫자가 보이고 이름은 "설정 2, 확인할 조교 인증 코드 2건"이다', () => {
		render(CourseTabs, { courseId: 7, current: 'sessions', assistantCodes: 2, children: body });
		const tab = screen.getByRole('tab', { name: '설정 2, 확인할 조교 인증 코드 2건' });
		expect(tab.textContent?.replace(/\s+/g, ' ').trim()).toBe('설정 2');
	});

	it('0이면 숫자가 없고, 수강생 건수와 따로 보인다', () => {
		render(CourseTabs, { courseId: 7, current: 'settings', waiting: 1, assistantCodes: 0, children: body });
		expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['회차', '수강생 1', '초대 링크', '참여', '수업 후 공개', '설정']);
		cleanup();
		render(CourseTabs, { courseId: 7, current: 'settings', waiting: 1, assistantCodes: 3, children: body });
		expect(screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['회차', '수강생 1', '초대 링크', '참여', '수업 후 공개', '설정 3']);
	});
});
