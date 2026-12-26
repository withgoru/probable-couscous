// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '#lib/api.js';
import { DELETED_COURSE_MESSAGE as DELETED, NOT_FOUND_MESSAGE as NOT_FOUND, SESSIONS_LOAD_FAILED as LOAD_FAILED } from '#lib/courseNotice.js';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), afterNavigate: vi.fn() }));
const state = vi.hoisted(() => ({ url: new URL('http://localhost/courses/7/sessions') }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/state', () => ({ page: state }));
// 009 T009: 실시간 연결은 레이아웃이 시작한다. 연결 자체는 courseWaiting.test.ts가 본다
const waiting = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), push: null as null | ((n: number) => void) }));
vi.mock('#lib/courseWaiting.js', () => ({
	startCourseWaiting: (id: number, onTotal: (n: number) => void) => {
		waiting.start(id);
		waiting.push = onTotal;
		return waiting.stop;
	}
}));

import { load } from './+layout.js';
import Layout from './+layout.svelte';

const COURSE = { id: 7, name: '자료구조', section_name: 'A분반', status: 'active', student_count: 3, session_count: 1, created_at: '' } as const;
const SESSION = { id: 1, title: '1주차', status: 'scheduled', sort_order: 1, created_at: '', can_delete: true, deck: null } as const;

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
function routed(classroom: Response | Error, sessions: Response | Error) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const r = String(input).endsWith('/sessions') ? sessions : classroom;
		if (r instanceof Error) throw r;
		return r.clone();
	});
}
const run = (fetch: unknown, id: string, pathname = `/courses/${id}/sessions`, depends = vi.fn()) =>
	load({ fetch, params: { id }, url: new URL(`http://localhost${pathname}`), depends } as never) as Promise<{
		classroom: unknown;
		sessions: unknown;
		sessionsFailed: boolean;
		notice: { status: number; message: string } | null;
	}>;

afterEach(() => {
	cleanup();
	vi.clearAllMocks();
	state.url = new URL('http://localhost/courses/7/sessions');
});

describe('강좌 레이아웃 불러오기', () => {
	it('강좌와 회차 목록을 불러온다', async () => {
		const result = await run(routed(res(200, COURSE), res(200, { items: [SESSION] })), '7');
		expect(result.classroom).toEqual(COURSE);
		expect(result.sessions).toEqual([SESSION]);
		expect(result.sessionsFailed).toBe(false);
		expect(result.notice).toBeNull();
	});

	it('회차 목록이 바뀌면 다시 불러오도록 app:sessions에 의존한다', async () => {
		const depends = vi.fn();
		await run(routed(res(200, COURSE), res(200, { items: [] })), '7', undefined, depends);
		expect(depends).toHaveBeenCalledWith('app:sessions');
	});

	it('없는 강좌(404)·남의 강좌(403)·숫자가 아닌 주소는 같은 안내로 돌려준다', async () => {
		const a = await run(routed(res(404, { detail: 'x' }), res(404, { detail: 'x' })), '999');
		const b = await run(routed(res(403, { detail: 'y' }), res(403, { detail: 'y' })), '7');
		const fetch = vi.fn();
		const c = await run(fetch, 'abc');
		for (const r of [a, b, c]) {
			expect(r.classroom).toBeNull();
			expect(r.notice?.message).toBe(NOT_FOUND);
		}
		expect(fetch).not.toHaveBeenCalled();
		// 403과 404를 구별해 알려 주지 않는다: 남의 강좌가 있는지 새지 않는다
		expect(a.notice).toEqual(b.notice);
	});

	it('삭제된 강좌(404 "삭제된 강좌입니다.")는 그 문구를 그대로 알린다(AC62)', async () => {
		const r = await run(routed(res(404, { detail: '삭제된 강좌입니다.' }), res(404, { detail: '삭제된 강좌입니다.' })), '7');
		expect(r.classroom).toBeNull();
		expect(r.notice).toEqual({ status: 404, message: DELETED });
		expect(DELETED).toBe('삭제된 강좌입니다.');
	});

	it('회차 목록만 못 불러오면 강좌는 그대로 두고 실패를 표시한다', async () => {
		const result = await run(routed(res(200, COURSE), res(500, { detail: 'boom' })), '7');
		expect(result.classroom).toEqual(COURSE);
		expect(result.sessions).toBeNull();
		expect(result.sessionsFailed).toBe(true);
		const net = await run(routed(res(200, COURSE), new TypeError('network')), '7');
		expect(net.sessionsFailed).toBe(true);
	});

	it('수업 화면(live, projector)에서는 아무것도 부르지 않는다', async () => {
		const fetch = vi.fn();
		for (const p of ['/courses/7/live', '/courses/7/projector']) {
			const r = await run(fetch, '7', p);
			expect(r.classroom).toBeNull();
			expect(r.notice).toBeNull();
		}
		expect(fetch).not.toHaveBeenCalled();
	});

	it('강좌를 불러오다 서버 오류가 나면 안내와 다시 시도 길을 준다', async () => {
		const result = await run(routed(res(500, { detail: 'boom' }), res(200, { items: [] })), '7');
		expect(result.classroom).toBeNull();
		expect(result.notice?.status).toBe(500);
		expect(result.notice?.message).toContain('불러오지 못했습니다');
	});

	it('로그인이 풀린 401은 삼키지 않고 그대로 던진다', async () => {
		await expect(run(routed(res(401, { detail: 'x' }), res(401, { detail: 'x' })), '7')).rejects.toBeInstanceOf(ApiError);
	});
});

const body = createRawSnippet(() => ({ render: () => '<p>본문</p>' }));
const ME = { id: 1, name: '교수' };

describe('강좌 레이아웃 화면', () => {
	const data = (over: object = {}) => ({
		me: ME,
		classroom: COURSE,
		sessions: [SESSION],
		sessionsFailed: false,
		notice: null,
		...over
	});

	it('이동 경로(내 강좌 / 강좌 이름 · 분반)와 본문을 보인다', () => {
		render(Layout, { data: data(), children: body });
		const nav = screen.getByRole('navigation', { name: '이동 경로' });
		expect(nav.textContent).toContain('내 강좌');
		expect(screen.getByRole('link', { name: '내 강좌' }).getAttribute('href')).toBe('/courses');
		expect(nav.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('자료구조 · A분반 · 강좌 바꾸기'); // 강좌 칸은 현재 위치이자 강좌 바꾸기 버튼(T019)
		expect(screen.getByText('본문')).toBeTruthy();
	});

	it('회차 화면에서는 이동 경로가 내 강좌 / 강좌 이름 · 분반 / 회차 이름이고 강좌 칸은 강좌 바꾸기 버튼이다(T012, T019)', () => {
		state.url = new URL('http://localhost/courses/7/sessions/1');
		render(Layout, { data: data(), children: body });
		const nav = screen.getByRole('navigation', { name: '이동 경로' });
		const course = screen.getByRole('button', { name: /자료구조 · A분반/ });
		expect(course.getAttribute('aria-expanded')).toBe('false');
		expect(course.getAttribute('aria-current')).toBeNull();
		expect(nav.querySelector('[aria-current="page"]')?.textContent).toBe('1주차');
		// 하위 주소에서도 회차 탭이 열려 있다
		expect(screen.getByRole('tab', { name: '회차' }).getAttribute('aria-selected')).toBe('true');
	});

	it('없는 회차 주소의 이동 경로 마지막 칸은 회차다(T012)', () => {
		state.url = new URL('http://localhost/courses/7/sessions/99');
		render(Layout, { data: data(), children: body });
		expect(screen.getByRole('navigation', { name: '이동 경로' }).querySelector('[aria-current="page"]')?.textContent).toBe('회차');
	});

	it('분반 이름이 없으면 강좌 이름만 보인다', () => {
		render(Layout, { data: data({ classroom: { ...COURSE, section_name: null } }), children: body });
		expect(screen.getByRole('navigation', { name: '이동 경로' }).querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('자료구조 · 강좌 바꾸기');
	});

	it('없는 강좌·남의 강좌 안내에도 이동 경로 첫 칸과 내 강좌로 돌아가기가 있고 본문은 가린다', () => {
		render(Layout, { data: data({ classroom: null, sessions: null, notice: { status: 404, message: NOT_FOUND } }), children: body });
		expect(screen.getByRole('alert').textContent).toContain('찾을 수 없습니다. 주소를 확인하거나 내 강좌에서 다시 열어 주세요.');
		expect(screen.getByRole('link', { name: '내 강좌' }).getAttribute('href')).toBe('/courses');
		expect(screen.getByRole('link', { name: '내 강좌로 돌아가기' }).getAttribute('href')).toBe('/courses');
		expect(screen.queryByText('본문')).toBeNull();
	});

	it('회차 목록을 못 불러오면 안내와 다시 시도가 보이고 이동 경로는 그대로이며 다시 시도가 목록을 다시 받는다', async () => {
		render(Layout, { data: data({ sessions: null, sessionsFailed: true }), children: body });
		expect(screen.getByRole('alert').textContent).toContain(LOAD_FAILED);
		expect(screen.getByRole('navigation', { name: '이동 경로' }).textContent).toContain('자료구조 · A분반');
		expect(screen.getByText('본문')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
		expect(nav.invalidate).toHaveBeenCalledWith('app:sessions');
	});

	it('수업 화면에서는 이동 경로와 안내를 덧씌우지 않고 본문만 그린다', () => {
		state.url = new URL('http://localhost/courses/7/live');
		render(Layout, { data: data({ classroom: null, sessions: null }), children: body });
		expect(screen.queryByRole('navigation')).toBeNull();
		expect(screen.getByText('본문')).toBeTruthy();
	});
});

describe('강좌 주소 /courses/[id]', () => {
	it('회차 탭으로 보낸다', async () => {
		const page = await import('./+page.js');
		try {
			page.load({ params: { id: '7' }, url: new URL('http://localhost/courses/7') } as never);
			expect.unreachable();
		} catch (e) {
			expect((e as { status: number; location: string }).status).toBe(302);
			expect((e as { location: string }).location).toBe('/courses/7/sessions');
		}
	});
});

describe('강좌 레이아웃의 탭 줄 (009 T008)', () => {
	const data = (over: object = {}) => ({ me: ME, classroom: COURSE, sessions: [SESSION], sessionsFailed: false, notice: null, ...over });

	it('탭 주소에서는 탭 줄을 보이고 현재 탭을 연다', () => {
		state.url = new URL('http://localhost/courses/7/roster');
		render(Layout, { data: data(), children: body });
		expect(screen.getAllByRole('tab')).toHaveLength(6);
		expect(screen.getByRole('tab', { selected: true }).textContent).toContain('수강생');
		expect(screen.getByRole('tabpanel').textContent).toContain('본문');
	});

	it('탭이 아닌 주소(옛 관리 페이지)에서는 탭 줄을 덧씌우지 않는다', () => {
		state.url = new URL('http://localhost/courses/7/admin');
		render(Layout, { data: data(), children: body });
		expect(screen.queryByRole('tablist')).toBeNull();
		expect(screen.getByText('본문')).toBeTruthy();
	});

	it('없는 강좌 안내에는 탭 줄이 없다', () => {
		state.url = new URL('http://localhost/courses/7/sessions');
		render(Layout, { data: data({ classroom: null, sessions: null, notice: { status: 404, message: NOT_FOUND } }), children: body });
		expect(screen.queryByRole('tablist')).toBeNull();
	});
});

describe('강좌 레이아웃의 수강생 탭 대기 건수 (009 T009)', () => {
	const data = (over: object = {}) => ({ me: ME, classroom: COURSE, sessions: [SESSION], sessionsFailed: false, notice: null, ...over });

	it('탭 화면이 열리면 이 강좌의 실시간 연결을 시작하고, 알려 주는 건수가 수강생 탭에 보인다(다른 탭에서도)', async () => {
		state.url = new URL('http://localhost/courses/7/sessions');
		render(Layout, { data: data(), children: body });
		expect(waiting.start).toHaveBeenCalledWith(7);
		expect(screen.getByRole('tab', { name: '수강생' })).toBeTruthy();
		waiting.push?.(3);
		expect(await screen.findByRole('tab', { name: '수강생 3, 처리할 요청 3건' })).toBeTruthy();
		waiting.push?.(0);
		expect(await screen.findByRole('tab', { name: '수강생' })).toBeTruthy();
	});

	it('화면을 떠나면 연결을 닫는다', () => {
		state.url = new URL('http://localhost/courses/7/invite');
		const view = render(Layout, { data: data(), children: body });
		view.unmount();
		expect(waiting.stop).toHaveBeenCalled();
	});

	it('탭 줄이 없는 화면(옛 관리 페이지, 수업 화면, 없는 강좌 안내)에서는 연결하지 않는다', () => {
		state.url = new URL('http://localhost/courses/7/admin');
		render(Layout, { data: data(), children: body });
		cleanup();
		state.url = new URL('http://localhost/courses/7/live');
		render(Layout, { data: data({ classroom: null, sessions: null }), children: body });
		cleanup();
		state.url = new URL('http://localhost/courses/7/sessions');
		render(Layout, { data: data({ classroom: null, sessions: null, notice: { status: 404, message: NOT_FOUND } }), children: body });
		expect(waiting.start).not.toHaveBeenCalled();
	});

});
