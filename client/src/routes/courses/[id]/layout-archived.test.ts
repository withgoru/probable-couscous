// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), afterNavigate: vi.fn() }));
const state = vi.hoisted(() => ({ url: new URL('http://localhost/courses/7/sessions') }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/state', () => ({ page: state }));

import Layout from './+layout.svelte';

const COURSE = { id: 7, name: '자료구조', section_name: 'A분반', status: 'archived', student_count: 3, session_count: 1, created_at: '', can_unarchive: true } as const;
const body = createRawSnippet(() => ({ render: () => '<p>본문</p>' }));
const data = (classroom: object) => ({ me: { id: 1, name: '교수' }, classroom, sessions: [], sessionsFailed: false, notice: null });

afterEach(() => {
	cleanup();
	state.url = new URL('http://localhost/courses/7/sessions');
});

describe('레이아웃의 보관 배너 (AC17)', () => {
	it('보관된 강좌에서는 탭 줄 위에 안내와 다시 열기가 보인다', () => {
		render(Layout, { data: data(COURSE), children: body } as never);
		expect(screen.getByRole('status').textContent).toContain('보관된 강좌입니다. 기록만 볼 수 있습니다.');
		expect(screen.getByRole('button', { name: '다시 열기' })).toBeTruthy();
		const banner = screen.getByRole('status');
		const tablist = screen.getByRole('tablist');
		expect(banner.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('진행 중인 강좌에는 배너가 없다', () => {
		render(Layout, { data: data({ ...COURSE, status: 'active' }), children: body } as never);
		expect(screen.queryByText(/보관된 강좌입니다/)).toBeNull();
	});

	it('수업 중 화면에는 덧씌우지 않는다', () => {
		state.url = new URL('http://localhost/courses/7/live');
		render(Layout, { data: data(COURSE), children: body } as never);
		expect(screen.queryByText(/보관된 강좌입니다/)).toBeNull();
	});
});
