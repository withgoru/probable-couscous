// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), replaceState: vi.fn() }));
const api = vi.hoisted(() => ({
	fetchPublishCard: vi.fn(),
	fetchPublishPreview: vi.fn(),
	startPublish: vi.fn(),
	fetchPublishAttempt: vi.fn(),
	fetchPublishRepos: vi.fn(),
	linkPublishRepo: vi.fn(),
	fetchPdfInfo: vi.fn(async () => null)
}));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import PublishPage from './+page.svelte';

afterEach(() => {
	cleanup();
	sessionStorage.clear();
});

const session = (id: number, title: string, status: 'scheduled' | 'live' | 'ended') => ({
	id, title, status, sort_order: id, created_at: 'x', can_delete: status === 'scheduled', deck: null
});
const SESSIONS = [session(1, '1회차', 'ended'), session(2, '2회차', 'live')];
const MINE = { id: 7, name: '알고리즘', section_name: null, status: 'active', student_count: 0, session_count: 2, created_at: 'x' } as const;
const none = { empty_message: '없음', candidates: [] };
const PREVIEW = {
	session: { id: 1, title: '1회차', status: 'ended', version: 1, started_at: null },
	state: 'none',
	republish: false,
	last_published_at: null,
	blocked: null,
	repo: { name: 'me/notes', status: 'connected', visibility: 'public', message: null },
	repo_url: 'https://github.com/me/notes',
	pages: { state: 'on' },
	limits: { max_files: 300, max_bytes: 60 * 1024 * 1024 },
	document: { file_count: 1, bytes: 4096 },
	items: { empty_message: null, candidates: [{ id: 1, checked: true, is_new: false, warning: null, blocked: null, file_count: 0, bytes: 10, preview: { text: '안내', url: null } }] },
	pdf: none,
	deck: { ...none, message: null },
	quizzes: none,
	snapshot: 's'
};
const CARD = {
	configured: true,
	message: null,
	connection: null,
	settings_url: null,
	sessions: SESSIONS.map((s) => ({ session_id: s.id, state: 'none', last_published_at: null, commit_url: null, folder_url: null }))
};
const CONNECTED = { ...CARD, connection: { repo: 'me/notes', status: 'connected', visibility: 'public', message: null } };
const props = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived' } = MINE) => ({
	params: { id: '7' },
	data: { me: null, classroom, sessions: SESSIONS, notice: null }
});

beforeEach(() => {
	api.fetchPublishCard.mockReset().mockResolvedValue(CARD);
	api.fetchPublishRepos.mockReset();
	api.fetchPublishPreview.mockReset();
	nav.replaceState.mockReset();
	window.history.replaceState(null, '', '/courses/7/publish');
});

describe('수업 후 공개 탭 (009 AC15, T016)', () => {
	it('화면 대표 제목(h1)이 있고 강좌의 카드를 받는다. 저장소 연결 상태와 회차마다 한 줄이 있다', async () => {
		render(PublishPage, props());
		expect(screen.getByRole('heading', { level: 1, name: '수업 후 공개' })).toBeTruthy();
		const card = await screen.findByRole('region', { name: '수업 후 공개' });
		expect(api.fetchPublishCard).toHaveBeenCalledWith(7);
		expect(await within(card).findByText(/공개할 GitHub 저장소를 연결하세요/)).toBeTruthy();
		expect(within(card).getAllByRole('listitem')).toHaveLength(SESSIONS.length);
	});

	it('연결돼 있으면 저장소 이름과 바꾸기·끊기가 있다', async () => {
		api.fetchPublishCard.mockResolvedValue(CONNECTED);
		render(PublishPage, props());
		const card = await screen.findByRole('region', { name: '수업 후 공개' });
		expect(await within(card).findByText('연결됨')).toBeTruthy();
		expect(within(card).getByText('me/notes')).toBeTruthy();
		expect(within(card).getByRole('button', { name: /바꾸기/ })).toBeTruthy();
		expect(within(card).getByRole('button', { name: /끊기/ })).toBeTruthy();
	});

	it('카드 요청이 실패해도 제목은 남고 안내가 보인다', async () => {
		api.fetchPublishCard.mockRejectedValue(new Error('x'));
		render(PublishPage, props());
		expect(await screen.findByText('수업 후 공개 정보를 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.getByRole('heading', { level: 1, name: '수업 후 공개' })).toBeTruthy();
	});

	it('GitHub에서 ?publish=choose로 돌아오면 이 탭이 저장소를 받아 고르게 하고 주소에서 publish를 지운다', async () => {
		window.history.replaceState(null, '', '/courses/7/publish?publish=choose');
		api.fetchPublishRepos.mockResolvedValue({ repos: [], settings_url: null });
		render(PublishPage, props());
		await waitFor(() => expect(api.fetchPublishRepos).toHaveBeenCalledWith(7));
		expect(nav.replaceState).toHaveBeenCalledWith('/courses/7/publish', {});
	});

	it('?publish=가 없으면 주소를 건드리지 않는다', async () => {
		render(PublishPage, props());
		await screen.findByRole('region', { name: '수업 후 공개' });
		expect(nav.replaceState).not.toHaveBeenCalled();
		expect(api.fetchPublishRepos).not.toHaveBeenCalled();
	});

	it('회차의 공개를 누르면 이 탭 안에서 공개 준비 구역이 열리고, 닫으면 이 탭의 카드로 돌아온다', async () => {
		api.fetchPublishCard.mockResolvedValue(CONNECTED);
		api.fetchPublishPreview.mockResolvedValue(PREVIEW);
		render(PublishPage, props());
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		expect(await screen.findByRole('heading', { name: '공개 준비 · 1회차' })).toBeTruthy();
		expect(api.fetchPublishPreview).toHaveBeenCalledWith(7, 1);
		expect(screen.queryByRole('region', { name: '수업 후 공개' })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: '수업 후 공개로' }));
		const card = await screen.findByRole('region', { name: '수업 후 공개' });
		await waitFor(() => expect(within(card).getByRole('button', { name: '공개: 1회차' })).toBeTruthy());
		expect(screen.queryByRole('heading', { name: '공개 준비 · 1회차' })).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: '수업 후 공개' }));
	});

	it('공개하기를 누르면 시도를 만들고 화면에 머문다', async () => {
		api.fetchPublishCard.mockResolvedValue(CONNECTED);
		api.fetchPublishPreview.mockResolvedValue(PREVIEW);
		api.startPublish.mockResolvedValue({ attempt_id: 5 });
		api.fetchPublishAttempt.mockReset().mockResolvedValue({ state: 'running' });
		render(PublishPage, props());
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		await fireEvent.click(await screen.findByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }));
		await fireEvent.click(screen.getByRole('button', { name: '공개하기' }));
		await waitFor(() => expect(api.startPublish).toHaveBeenCalledTimes(1));
		expect(await screen.findByText('공개하는 중…')).toBeTruthy();
	});

	it('새로고침했을 때 진행 중이던 시도가 있으면 준비 구역을 열어 이어서 보인다', async () => {
		sessionStorage.setItem('publish-attempt:7:1', '5');
		api.fetchPublishAttempt.mockReset().mockResolvedValue({ state: 'running' });
		render(PublishPage, props());
		expect(await screen.findByRole('heading', { name: '공개 준비 · 1회차' })).toBeTruthy();
		expect(await screen.findByText('공개하는 중…')).toBeTruthy();
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 1, 5);
		expect(api.fetchPublishPreview).not.toHaveBeenCalled();
	});

	it('보관된 강좌는 카드에 안내만 있다', async () => {
		render(PublishPage, props({ ...MINE, status: 'archived' }));
		expect(await screen.findByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeTruthy();
	});
});
