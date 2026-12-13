// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
	invalidate: vi.fn(() => Promise.resolve()),
	goto: vi.fn(() => Promise.resolve()),
	beforeNavigate: vi.fn()
}));
const api = vi.hoisted(() => ({ fetchJoinRequests: vi.fn(), fetchPendingAuth: vi.fn() }));
type Handlers = { onReady: () => void; onEvent: (e: { type: string; id?: number }) => void; onStatus: (s: string) => void };
const live = vi.hoisted(() => ({ handlers: null as unknown, stop: vi.fn(), connectAdmin: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchJoinRequests: api.fetchJoinRequests,
	fetchPendingAuth: api.fetchPendingAuth
}));
vi.mock('#lib/adminLive.js', () => ({
	connectAdmin: (id: number, handlers: unknown) => {
		live.handlers = handlers;
		live.connectAdmin(id);
		return live.stop;
	}
}));
const server = () => live.handlers as Handlers;

import { ApiError } from '#lib/api.js';
import { load } from './+page';
import Page from './+page.svelte';

const MINE = { id: 7, name: '알고리즘', section_name: null, status: 'active', student_count: 0, session_count: 0, created_at: 'x' } as const;
const ROSTER = { entries: [{ id: 1, student_no: '2024', name: '김철수', email: 'a@x.kr', entered: true }], count: 1, limit: 200 };
const REQUESTS = [{ id: 1, student_no: '9', name: '박민수', email: 'b@x.kr', created_at: '2026-03-02T05:00:00+00:00' }];
const PENDING = [
	{ id: 11, student_no: '8', name: '이영희', notified_at: '2026-03-02T05:05:00+00:00', status: 'waiting', code: '349498', expires_at: '2999-01-01T00:00:00+00:00' }
];
const DATA = { classroom: MINE, roster: ROSTER, rosterFailed: false, notice: null };

beforeEach(() => {
	nav.invalidate.mockClear();
	nav.beforeNavigate.mockClear();
	live.stop.mockClear();
	live.connectAdmin.mockClear();
	api.fetchJoinRequests.mockReset().mockResolvedValue(REQUESTS);
	api.fetchPendingAuth.mockReset().mockResolvedValue(PENDING);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe('수강생 탭 load (AC13)', () => {
	it('명단을 불러오고 다시 불러올 수 있게 의존성을 등록한다', async () => {
		const fetch = reply(200, ROSTER);
		const depends = vi.fn();
		const out = await load({ fetch, params: { id: '7' }, depends } as never);
		expect(out).toEqual({ roster: ROSTER, rosterFailed: false });
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/roster', expect.anything());
		expect(depends).toHaveBeenCalledWith('app:roster');
	});
	it('숫자가 아닌 주소와 남의 강좌(403, 404)는 아무것도 부르지 않거나 비워 둔다(안내는 레이아웃이 한다)', async () => {
		const fetch = reply(200, ROSTER);
		expect(await load({ fetch, params: { id: 'x' }, depends: vi.fn() } as never)).toEqual({ roster: null, rosterFailed: false });
		expect(fetch).not.toHaveBeenCalled();
		const denied = reply(403, { detail: 'x' });
		expect(await load({ fetch: denied, params: { id: '7' }, depends: vi.fn() } as never)).toEqual({ roster: null, rosterFailed: false });
	});
	it('명단을 못 불러오면 실패로 표시한다', async () => {
		const fetch = vi.fn(async () => {
			throw new TypeError('network');
		});
		expect(await load({ fetch, params: { id: '7' }, depends: vi.fn() } as never)).toEqual({ roster: null, rosterFailed: true });
	});
	it('로그인이 풀리면(401) 그대로 던져 로그인 가드가 맡게 한다', async () => {
		await expect(load({ fetch: reply(401, { detail: 'x' }), params: { id: '7' }, depends: vi.fn() } as never)).rejects.toBeInstanceOf(ApiError);
	});
});

describe('수강생 탭 화면 (AC13)', () => {
	it('제목과 명단(CSV 올리기, 학생 추가, 빼기, 로그인 끊기), 입장 요청, 대기 중인 인증이 한 화면에 있다', () => {
		render(Page, { data: DATA });
		expect(screen.getByRole('heading', { level: 1, name: '수강생' })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: /수강생 명단/ })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 3, name: 'CSV로 올리기' })).toBeTruthy();
		expect(screen.getByRole('form', { name: '학생 추가' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /빼기: 김철수/ })).toBeTruthy();
		expect(screen.getByRole('button', { name: /로그인 끊기: 김철수/ })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: /입장 요청/ })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: /대기 중인 인증/ })).toBeTruthy();
	});
	it('탭 제목을 유지한다', () => {
		render(Page, { data: DATA });
		expect(document.title).toBe('수강생 · 강의 상호작용 도구');
	});
	it('연결이 준비되면 입장 요청과 대기 중인 인증을 한 번 불러온다. 열기 전에는 부르지 않는다(AC12)', async () => {
		render(Page, { data: DATA });
		expect(live.connectAdmin).toHaveBeenCalledWith(7);
		expect(api.fetchPendingAuth).not.toHaveBeenCalled();
		await act(() => server().onReady());
		expect(await screen.findByText('박민수')).toBeTruthy();
		expect(await screen.findByText('349498')).toBeTruthy();
		expect(api.fetchPendingAuth).toHaveBeenCalledTimes(1);
	});
	it('입장 요청 이벤트는 입장 요청만, 인증 이벤트는 인증만, 명단 이벤트는 명단만 다시 부른다', async () => {
		render(Page, { data: DATA });
		await act(() => server().onReady());
		await screen.findByText('349498');
		await act(() => server().onEvent({ type: 'join_request.created', id: 2 }));
		expect(api.fetchJoinRequests).toHaveBeenCalledTimes(2);
		expect(api.fetchPendingAuth).toHaveBeenCalledTimes(1);
		await act(() => server().onEvent({ type: 'pending_auth.updated', id: 11 }));
		expect(api.fetchPendingAuth).toHaveBeenCalledTimes(2);
		await act(() => server().onEvent({ type: 'roster.updated' }));
		expect(nav.invalidate).toHaveBeenCalledWith('app:roster');
	});
	it('실시간 연결이 끊기면 알리고, 끝내 연결하지 못해도 목록은 한 번 보여 준다', async () => {
		render(Page, { data: DATA });
		await act(() => server().onStatus('never-connected'));
		expect(screen.getByRole('status').textContent).toMatch(/실시간 연결이 끊겼습니다/);
		expect(api.fetchJoinRequests).toHaveBeenCalledTimes(1);
		expect(api.fetchPendingAuth).toHaveBeenCalledTimes(1);
	});
	it('명단을 못 불러왔으면 이유와 다시 시도를 보인다', async () => {
		render(Page, { data: { ...DATA, roster: null, rosterFailed: true } });
		expect(screen.getByText(/명단을 불러오지 못했습니다/)).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
		expect(nav.invalidate).toHaveBeenCalledWith('app:roster');
	});
	it('화면을 떠나면 실시간 연결을 닫는다', () => {
		const { unmount } = render(Page, { data: DATA });
		unmount();
		expect(live.stop).toHaveBeenCalled();
	});
});

describe('학생 추가 입력 보호 (입력 보호)', () => {
	const leave = () => (nav.beforeNavigate.mock.calls.at(-1) as unknown as [(n: unknown) => void])[0];
	const attempt = () => {
		const cancel = vi.fn();
		leave()({ cancel, willUnload: false, to: { url: new URL('http://localhost/courses/7/invite') } });
		return cancel;
	};
	it('입력이 없으면 이동을 막지 않는다', () => {
		render(Page, { data: DATA });
		expect(attempt()).not.toHaveBeenCalled();
	});
	it('학생 추가 칸에 입력한 채 나가려 하면 확인이 나오고, 취소하면 머문다', async () => {
		render(Page, { data: DATA });
		await fireEvent.input(screen.getByLabelText('이름'), { target: { value: '홍길동' } });
		const cancel = attempt();
		expect(cancel).toHaveBeenCalled();
		expect(await screen.findByText('입력한 내용이 사라집니다. 나갈까요?')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByText('입력한 내용이 사라집니다. 나갈까요?')).toBeNull());
		expect((screen.getByLabelText('이름') as HTMLInputElement).value).toBe('홍길동');
	});
	it('나가기를 고르면 막아 둔 주소로 이동한다', async () => {
		render(Page, { data: DATA });
		await fireEvent.input(screen.getByLabelText('학번'), { target: { value: '1' } });
		attempt();
		await fireEvent.click(await screen.findByRole('button', { name: '나가기' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/invite'));
	});
	it('입력을 비우면 다시 묻지 않는다', async () => {
		render(Page, { data: DATA });
		const box = screen.getByLabelText('이름');
		await fireEvent.input(box, { target: { value: '홍' } });
		await fireEvent.input(box, { target: { value: '' } });
		expect(attempt()).not.toHaveBeenCalled();
	});
});
