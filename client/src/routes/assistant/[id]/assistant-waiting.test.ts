// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeRoom, liveStateOf, snapshotOf } from '#lib/testing/fakeRoom.svelte.js';

const api = vi.hoisted(() => ({ fetchClassSessions: vi.fn() }));
const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()) }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('$app/navigation', () => nav);

import Page from './+page.svelte';

// 007 AC24, T026: 조교 대기 화면(/assistant/[id]). 진행 중이면 수업 화면으로, 없으면 안내와 회차별 출석 현황 링크.
const sessions = (...items: { id: number; title: string; status: string; ended_at?: string | null }[]) => ({
	items: items.map((i) => ({ started_at: null, ended_at: null, ...i })),
	live_session_id: items.find((i) => i.status === 'live')?.id ?? null
});
const ENDED = [
	{ id: 11, title: '10주차', status: 'ended', ended_at: '2026-03-01T06:00:00+00:00' },
	{ id: 12, title: '11주차', status: 'ended', ended_at: '2026-03-02T06:00:00+00:00' }
];
const show = (fake: ReturnType<typeof createFakeRoom>) => render(Page, { context: fake.context } as never);

beforeEach(() => {
	api.fetchClassSessions.mockReset();
	api.fetchClassSessions.mockResolvedValue(sessions(...ENDED));
	nav.goto.mockClear();
});
afterEach(cleanup);

describe('대기 화면 (AC24)', () => {
	it('처음 불러오는 동안은 "없음"이라고 단정하지 않는다', () => {
		const first = show(createFakeRoom(7, null));
		expect(screen.getByText('수업 상태를 불러오는 중…')).toBeTruthy();
		expect(screen.queryByText('진행 중인 수업이 없습니다.')).toBeNull();
		first.unmount();
		show(createFakeRoom(7, snapshotOf({ loaded: false })));
		expect(screen.getByText('수업 상태를 불러오는 중…')).toBeTruthy();
		expect(screen.queryByRole('heading', { name: '진행 중인 수업이 없습니다.' })).toBeNull();
	});

	it('진행 중인 수업이 없으면 안내와 회차별 출석 현황 링크(최근에 끝난 회차부터)가 보인다', async () => {
		show(createFakeRoom(7, snapshotOf()));
		expect(screen.getByRole('heading', { level: 1, name: '진행 중인 수업이 없습니다.' })).toBeTruthy();
		const list = await screen.findByRole('list', { name: '회차별 출석 현황' });
		const links = within(list).getAllByRole('link');
		expect(links.map((a) => a.textContent?.trim())).toEqual(['11주차', '10주차']);
		expect(links.map((a) => a.getAttribute('href'))).toEqual(['/assistant/7/sessions/12', '/assistant/7/sessions/11']);
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('끝난 회차가 없으면 그렇게 알린다', async () => {
		api.fetchClassSessions.mockResolvedValue(sessions());
		show(createFakeRoom(7, snapshotOf()));
		expect(await screen.findByText('아직 끝난 회차가 없습니다.')).toBeTruthy();
		expect(screen.queryByRole('list', { name: '회차별 출석 현황' })).toBeNull();
	});

	it('목록을 받지 못하면 이유와 다시 불러오기를 보인다', async () => {
		api.fetchClassSessions.mockRejectedValueOnce(new Error('x'));
		show(createFakeRoom(7, snapshotOf()));
		expect((await screen.findByRole('alert')).textContent).toContain('회차 목록을 불러오지 못했습니다.');
		const { fireEvent } = await import('@testing-library/svelte');
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByRole('list', { name: '회차별 출석 현황' })).toBeTruthy();
	});

	it('진행 중인 수업이 있으면 수업 화면으로 보낸다(뒤로 가기에 대기 화면이 남지 않게 replace)', async () => {
		show(createFakeRoom(7, snapshotOf({ liveSessionId: 5, state: liveStateOf() })));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7/live', { replaceState: true }));
	});

	it('대기 중에 교수가 수업을 시작하면 새로 고치지 않아도 수업 화면으로 전환한다', async () => {
		const fake = createFakeRoom(7, snapshotOf());
		show(fake);
		expect(nav.goto).not.toHaveBeenCalled();
		fake.set(snapshotOf({ liveSessionId: 5, state: liveStateOf() }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7/live', { replaceState: true }));
	});

	it('수업이 끝나 끝난 회차가 늘면 목록을 다시 받는다', async () => {
		const fake = createFakeRoom(7, snapshotOf({ endedSessionIds: [11] }));
		show(fake);
		await screen.findByRole('list', { name: '회차별 출석 현황' });
		expect(api.fetchClassSessions).toHaveBeenCalledTimes(1);
		api.fetchClassSessions.mockResolvedValue(sessions(...ENDED, { id: 13, title: '12주차', status: 'ended', ended_at: '2026-03-04T06:00:00+00:00' }));
		fake.set(snapshotOf({ endedSessionIds: [11, 12, 13] }));
		await waitFor(() => expect(screen.getAllByRole('link').map((a) => a.textContent?.trim())).toEqual(['12주차', '11주차', '10주차']));
	});

	it('연결이 끊긴 동안에는 안내가 보이고 다시 연결되면 사라진다', async () => {
		const fake = createFakeRoom(7, snapshotOf({ status: 'reconnecting' }));
		show(fake);
		expect(screen.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeTruthy();
		fake.set(snapshotOf());
		await waitFor(() => expect(screen.queryByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeNull());
	});

	it('로그아웃 단추도, 교수 화면(/courses)으로 가는 길도, 수업 시작·종료도 없다 (C16, 사용자 결정 2026-12-21)', async () => {
		const { container } = show(createFakeRoom(7, snapshotOf()));
		await screen.findByRole('list', { name: '회차별 출석 현황' });
		expect(container.textContent).not.toMatch(/로그아웃|수업 시작|수업 종료|초대 링크/);
		expect(screen.queryByRole('button', { name: /로그아웃|나가기/ })).toBeNull();
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
		for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^\/assistant\//);
	});

	it('모든 링크는 44px 이상 누르는 곳이다', async () => {
		show(createFakeRoom(7, snapshotOf()));
		for (const a of await screen.findAllByRole('link')) expect(a.className).toMatch(/min-h-11|btn/);
	});
});
