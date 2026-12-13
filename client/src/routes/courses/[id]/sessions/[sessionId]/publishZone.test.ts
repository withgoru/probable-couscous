// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
const api = vi.hoisted(() => ({
	fetchPublishCard: vi.fn(),
	fetchPublishPreview: vi.fn(),
	fetchPublishRepos: vi.fn(),
	fetchPdfInfo: vi.fn(async () => null)
}));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import PublishZone from './PublishZone.svelte';

afterEach(() => {
	cleanup();
	sessionStorage.clear();
	vi.clearAllMocks();
});

const session = (id: number, title: string, status: 'scheduled' | 'live' | 'ended') => ({
	id, title, status, sort_order: id, created_at: 'x', can_delete: status === 'scheduled', deck: null
});
const CONNECTION = { repo: 'me/notes', status: 'connected', visibility: 'public', message: null };
const card = (over: object = {}, state = 'none') => ({
	configured: true,
	message: null,
	connection: CONNECTION,
	settings_url: null,
	sessions: [
		{ session_id: 1, state, last_published_at: '2026-03-01T09:00:00+00:00', commit_url: null, folder_url: 'https://github.com/me/notes/tree/main/a' },
		{ session_id: 2, state: 'none', last_published_at: null, commit_url: null, folder_url: null }
	],
	...over
});
const show = (s = session(1, '1회차', 'ended'), archived = false) =>
	render(PublishZone, { classroomId: 7, session: s, archived });

describe('수업 후 공개 구역(AC26)', () => {
	it('그 회차 하나의 공개 상태만 보이고 다른 회차는 보이지 않는다', async () => {
		api.fetchPublishCard.mockResolvedValue(card());
		show();
		expect(screen.getByRole('heading', { name: '수업 후 공개' })).toBeTruthy();
		expect(await screen.findByText('공개 안 함')).toBeTruthy();
		expect(screen.getByRole('button', { name: '공개: 1회차' })).toBeTruthy();
		expect(screen.queryByText('2회차')).toBeNull();
	});

	it('공개된 회차에는 다시 공개와 내리기가 있다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({}, 'published'));
		show();
		expect(await screen.findByRole('button', { name: '다시 공개: 1회차' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '내리기: 1회차' })).toBeTruthy();
	});

	it('연결·바꾸기·끊기와 공개 기록은 없다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({}, 'published'));
		show();
		await screen.findByText(/공개됨/);
		for (const name of ['저장소 바꾸기', '연결 끊기', '저장소 연결', 'GitHub 저장소 연결']) {
			expect(screen.queryByRole('button', { name })).toBeNull();
			expect(screen.queryByRole('link', { name })).toBeNull();
		}
		expect(screen.queryByText('me/notes')).toBeNull();
		expect(screen.queryByRole('heading', { name: '공개 기록' })).toBeNull();
		expect(api.fetchPublishRepos).not.toHaveBeenCalled();
	});

	it('저장소가 연결되어 있지 않으면 수업 후 공개 탭으로 가는 링크가 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		show();
		const link = await screen.findByRole('link', { name: /수업 후 공개 탭/ });
		expect(link.getAttribute('href')).toBe('/courses/7/publish');
		expect(screen.queryByRole('link', { name: 'GitHub 저장소 연결' })).toBeNull();
	});

	it('연결 전에 공개를 누르면 같은 링크로 안내한다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		show();
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		expect(screen.getAllByRole('link', { name: /수업 후 공개 탭/ }).length).toBeGreaterThan(0);
	});

	it('공개 정보를 불러오지 못하면 이유를 보인다', async () => {
		api.fetchPublishCard.mockRejectedValue(new Error('x'));
		show();
		expect((await screen.findByRole('alert')).textContent).toContain('수업 후 공개 정보를 불러오지 못했습니다.');
	});

	it('공개를 누르면 이 구역 안에서 공개 준비가 열리고 돌아올 수 있다', async () => {
		api.fetchPublishCard.mockResolvedValue(card());
		api.fetchPublishPreview.mockReturnValue(new Promise(() => {}));
		show();
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		const back = await screen.findByRole('button', { name: /수업 후 공개로|돌아가기|으로/ });
		await fireEvent.click(back);
		await waitFor(() => expect(screen.getByRole('button', { name: '공개: 1회차' })).toBeTruthy());
		expect(document.activeElement?.id).toBe('zone-publish');
	});
});
