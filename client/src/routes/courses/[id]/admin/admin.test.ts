// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), replaceState: vi.fn() }));
const api = vi.hoisted(() => ({
	addStudent: vi.fn(),
	regenerateInvite: vi.fn(),
	fetchJoinRequests: vi.fn(),
	fetchPendingAuth: vi.fn(),
	approveJoinRequest: vi.fn(),
	fetchAttendanceTable: vi.fn(async () => ({ started: false })),
	downloadAttendanceCsv: vi.fn(() => new Promise(() => {})),
	fetchSessionChat: vi.fn(async (): Promise<unknown[]> => []),
	lookupAuthor: vi.fn(),
	fetchLookups: vi.fn(async (): Promise<unknown[]> => []),
	fetchQuizzes: vi.fn(async (): Promise<unknown[]> => []),
	fetchPublishCard: vi.fn(),
	fetchPublishPreview: vi.fn(),
	startPublish: vi.fn(),
	fetchPublishAttempt: vi.fn(),
	fetchPublishRepos: vi.fn(),
	linkPublishRepo: vi.fn(),
	fetchPdfInfo: vi.fn(async () => null)
}));
// 실시간 연결은 흉내 낸다: 화면이 넘긴 처리기를 잡아 두고 테스트가 서버 이벤트를 일으킨다
type Handlers = { onReady: () => void; onEvent: (e: { type: string; id?: number }) => void; onStatus: (s: string) => void };
const live = vi.hoisted(() => ({ handlers: null as unknown, classroomId: 0, stop: vi.fn(), connectAdmin: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	addStudent: api.addStudent,
	regenerateInvite: api.regenerateInvite,
	fetchJoinRequests: api.fetchJoinRequests,
	fetchPendingAuth: api.fetchPendingAuth,
	approveJoinRequest: api.approveJoinRequest,
	fetchAttendanceTable: api.fetchAttendanceTable,
	downloadAttendanceCsv: api.downloadAttendanceCsv,
	fetchSessionChat: api.fetchSessionChat,
	lookupAuthor: api.lookupAuthor,
	fetchLookups: api.fetchLookups,
	fetchQuizzes: api.fetchQuizzes,
	fetchPublishCard: api.fetchPublishCard,
	fetchPublishPreview: api.fetchPublishPreview,
	startPublish: api.startPublish,
	fetchPublishAttempt: api.fetchPublishAttempt,
	fetchPublishRepos: api.fetchPublishRepos,
	linkPublishRepo: api.linkPublishRepo,
	fetchPdfInfo: api.fetchPdfInfo
}));
vi.mock('#lib/adminLive.js', () => ({
	connectAdmin: (id: number, handlers: unknown) => {
		live.classroomId = id;
		live.handlers = handlers;
		live.connectAdmin(id);
		return live.stop;
	}
}));
const server = () => live.handlers as Handlers;

import { act, fireEvent, waitFor, within } from '@testing-library/svelte';
import { beforeEach } from 'vitest';
import { load } from './+page';
import AdminPage from './+page.svelte';

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals(); // fetch 스텁이 실패한 테스트에서 다음 테스트로 남지 않게 한다(리뷰)
});

const reply = (status: number, body: unknown) => () =>
	Promise.resolve(new Response(JSON.stringify(body), { status }));
const params = (id: string) => ({ id });
const ROSTER = { entries: [], count: 0, limit: 200 };
const session = (id: number, title: string, status: 'scheduled' | 'live' | 'ended') => ({
	id, title, status, sort_order: id, created_at: 'x', can_delete: status === 'scheduled', deck: null
});
const SESSIONS = [session(1, '1회차', 'ended'), session(2, '2회차', 'live'), session(3, '3회차', 'scheduled')];
const INVITE = { token: 'abc', url: 'http://localhost:8000/join/abc' };
// 강좌와 명단을 주소로 구분해 답한다
const routed = (
	classroom: () => Response | Promise<Response>,
	roster: () => Response | Promise<Response> = () => new Response(JSON.stringify(ROSTER)),
	invite: () => Response | Promise<Response> = () => new Response(JSON.stringify(INVITE)),
	sessions: () => Response | Promise<Response> = () => new Response(JSON.stringify({ items: SESSIONS }))
) =>
	vi.fn((url: string) =>
		Promise.resolve(
			url.endsWith('/roster')
				? roster()
				: url.endsWith('/invite')
					? invite()
					: url.endsWith('/sessions')
						? sessions()
						: classroom()
		)
	);
const res = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const MINE = { id: 7, name: '알고리즘', section_name: null, status: 'active', student_count: 0, session_count: 0, created_at: 'x' } as const;

describe('관리 페이지 load (AC8)', () => {
	it('내 강좌면 강좌를 돌려준다', async () => {
		const classroom = MINE;
		const fetch = routed(res(200, classroom));
		expect(await load({ fetch, params: params('7'), depends: vi.fn() } as never)).toEqual({
			classroom,
			roster: ROSTER,
			invite: INVITE,
			sessions: SESSIONS,
			notice: null
		});
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/sessions', expect.anything());
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/invite', expect.anything());
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7', expect.anything());
		expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/roster', expect.anything());
	});

	it('명단을 다시 불러올 수 있게 의존성을 등록한다', async () => {
		const depends = vi.fn();
		await load({ fetch: routed(res(200, MINE)), params: params('7'), depends } as never);
		expect(depends).toHaveBeenCalledWith('app:roster');
		expect(depends).toHaveBeenCalledWith('app:invite');
		expect(depends).toHaveBeenCalledWith('app:sessions'); // 회차를 만들거나 지운 뒤 다시 불러온다
	});

	it('다른 교수의 강좌(403)는 오류 화면이 아니라 안내로 돌려준다', async () => {
		const fetch = routed(res(403, { detail: '이 강좌를 볼 권한이 없습니다.' }), res(403, { detail: '이 강좌를 볼 권한이 없습니다.' }));
		const result = await load({ fetch, params: params('7'), depends: vi.fn() } as never);
		expect(result).toEqual({
			classroom: null,
			roster: null,
			invite: null,
			sessions: null,
			notice: { status: 403, message: '이 강좌를 볼 권한이 없습니다.' }
		});
	});

	it('없는 강좌(404)도 안내로 돌려준다', async () => {
		const result = (await load({ fetch: routed(res(404, { detail: '찾을 수 없는 강좌입니다.' }), res(404, { detail: '찾을 수 없는 강좌입니다.' })), params: params('999'), depends: vi.fn() } as never)) as {
			notice: { status: number };
		};
		expect(result.notice.status).toBe(404);
	});

	it('숫자가 아닌 주소는 서버를 부르지 않고 없는 강좌로 본다', async () => {
		const fetch = vi.fn(reply(200, {}));
		const result = (await load({ fetch, params: params('abc'), depends: vi.fn() } as never)) as { notice: { status: number } };
		expect(result.notice.status).toBe(404);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('서버 오류는 안내가 아니라 오류로 올린다', async () => {
		await expect(load({ fetch: reply(500, {}), params: params('7'), depends: vi.fn() } as never)).rejects.toThrow();
	});

	it('초대 링크를 불러오지 못하면 오류로 올린다', async () => {
		const fetch = routed(res(200, MINE), undefined, res(500, {}));
		await expect(load({ fetch, params: params('7'), depends: vi.fn() } as never)).rejects.toThrow();
	});

	it('명단을 불러오지 못하면 오류로 올린다', async () => {
		const fetch = routed(res(200, MINE), res(500, {}));
		await expect(load({ fetch, params: params('7'), depends: vi.fn() } as never)).rejects.toThrow();
	});

	it('회차 목록을 불러오지 못하면 오류로 올린다', async () => {
		const fetch = routed(res(200, MINE), undefined, undefined, res(500, {}));
		await expect(load({ fetch, params: params('7'), depends: vi.fn() } as never)).rejects.toThrow();
	});
});

describe('관리 페이지 위쪽의 회차 선택 (002 AC1, AC3)', () => {
	const page = (sessions: typeof SESSIONS) => ({
		params: { id: '7' },
		data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions, notice: null }
	});
	const trigger = () => screen.getByRole('button', { name: /회차 선택/ });

	it('진행 중인 회차가 있으면 그 회차가 처음 선택돼 있다', () => {
		render(AdminPage, page(SESSIONS));
		expect(trigger().textContent).toContain('2회차');
		expect(trigger().textContent).toContain('진행 중');
	});

	it('진행 중인 회차가 없으면 아직 끝나지 않은 첫 예정 회차가 선택돼 있다', () => {
		render(AdminPage, page([session(1, '1회차', 'ended'), session(3, '3회차', 'scheduled'), session(4, '4회차', 'scheduled')]));
		expect(trigger().textContent).toContain('3회차');
	});

	it('모두 끝났으면 마지막 회차가 선택돼 있다', () => {
		render(AdminPage, page([session(1, '1회차', 'ended'), session(2, '2회차', 'ended')]));
		expect(trigger().textContent).toContain('2회차');
	});

	it('회차가 없으면 안내와 회차 만들기가 보인다', () => {
		render(AdminPage, page([]));
		expect(screen.getByText('아직 회차가 없습니다. 회차를 만들어 수업을 준비하세요.')).toBeTruthy();
		expect(screen.getByRole('button', { name: '회차 만들기' })).toBeTruthy();
	});

	it('고른 회차의 자료와 수업 버튼이 보인다 (002 AC5, AC9, AC18)', () => {
		render(AdminPage, page(SESSIONS));
		expect(screen.getByRole('region', { name: '이 회차의 자료' })).toBeTruthy();
		expect(screen.getByRole('link', { name: '수업 화면으로' }).getAttribute('href')).toBe('/courses/7/live');
	});

	it('회차가 없으면 자료와 수업 버튼도 없다', () => {
		render(AdminPage, page([]));
		expect(screen.queryByRole('region', { name: '이 회차의 자료' })).toBeNull();
		expect(screen.queryByRole('button', { name: '수업 시작' })).toBeNull();
	});

	it('보관된 강좌에서는 수업 시작 대신 안내가 보인다 (002 AC11)', () => {
		render(AdminPage, {
			params: { id: '7' },
			data: { me: null, classroom: { ...MINE, status: 'archived' }, roster: ROSTER, invite: INVITE, sessions: [session(3, '3회차', 'scheduled')], notice: null }
		});
		expect(screen.getByText('보관된 강좌는 수업을 시작할 수 없습니다.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: '수업 시작' })).toBeNull();
	});

	it('다른 회차를 고르면 그 회차가 선택된다', async () => {
		render(AdminPage, page(SESSIONS));
		await fireEvent.keyDown(trigger(), { key: 'Enter' });
		await fireEvent.click(await screen.findByRole('menuitemradio', { name: /3회차/ }));
		await waitFor(() => expect(trigger().textContent).toContain('3회차'));
	});
});

describe('관리 페이지 화면', () => {
	it('권한이 없으면 AC8의 문구와 돌아갈 길을 보여 준다', () => {
		render(AdminPage, {
			params: { id: '7' },
			data: { me: null, classroom: null, roster: null, invite: null, sessions: null, notice: { status: 403, message: '이 강좌를 볼 권한이 없습니다.' } }
		});
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('이 강좌를 볼 권한이 없습니다');
		expect(alert.textContent).toContain('내 강좌');
		expect(screen.getByRole('link', { name: '내 강좌로 돌아가기' }).getAttribute('href')).toBe('/courses');
	});

	it('없는 강좌면 그렇게 알려 준다', () => {
		render(AdminPage, {
			params: { id: '7' },
			data: { me: null, classroom: null, roster: null, invite: null, sessions: null, notice: { status: 404, message: '찾을 수 없는 강좌입니다.' } }
		});
		expect(screen.getByRole('alert').textContent).toContain('찾을 수 없는 강좌입니다');
	});

	it('내 강좌면 이름과 수강생 명단이 보인다', () => {
		render(AdminPage, { params: { id: '7' },
			data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions: [], notice: null } });
		expect(screen.getByRole('heading', { level: 1, name: '관리 페이지' })).toBeTruthy();
		expect(screen.getByText('알고리즘')).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: '수강생 명단' })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: '초대 링크' })).toBeTruthy();
		expect((screen.getByLabelText('초대 링크 주소') as HTMLInputElement).value).toBe(INVITE.url);
		expect(screen.queryByRole('alert')).toBeNull();
	});

	it('권한이 없을 때는 명단 영역이 없다', () => {
		render(AdminPage, { params: { id: '7' },
			data: { me: null, classroom: null, roster: null, invite: null, sessions: null, notice: { status: 403, message: 'x' } } });
		expect(screen.queryByRole('heading', { name: '수강생 명단' })).toBeNull();
		expect(screen.queryByRole('heading', { name: '초대 링크' })).toBeNull();
	});

	it('링크를 다시 만들면 초대 링크를 다시 불러온다(app:invite)', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'http://localhost:8000/join/n' });
		nav.invalidate.mockClear();
		render(AdminPage, { params: { id: '7' }, data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions: [], notice: null } });
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:invite'));
	});

	it('학생을 추가하면 명단을 다시 불러온다(app:roster)', async () => {
		api.addStudent.mockResolvedValue({ id: 3, student_no: '3', name: '박', email: 'p@x.kr' });
		render(AdminPage, { params: { id: '7' }, data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions: [], notice: null } });
		for (const [l, v] of [['학번', '3'], ['이름', '박'], ['이메일', 'p@x.kr']]) {
			await fireEvent.input(screen.getByLabelText(l), { target: { value: v } });
		}
		await fireEvent.click(screen.getByRole('button', { name: '학생 추가' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:roster'));
	});
});

// --- 입장 요청과 대기 중인 인증, 실시간 (AC40, AC45, T029) -------------------------------------------------------------

describe('관리 페이지의 입장 요청과 대기 중인 인증', () => {
	const REQUESTS = [{ id: 1, name: '박민수', student_no: '20249999', email: 'park@x.kr', created_at: '2026-03-02T05:05:00+00:00' }];
	const PENDING = [
		{ id: 11, student_no: '1', name: '김철수', notified_at: '2026-03-02T05:05:00+00:00', status: 'waiting', code: '349498', expires_at: '2999-01-01T00:00:00+00:00' }
	];
	const DATA = { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions: [], notice: null };

	beforeEach(() => {
		nav.invalidate.mockClear();
		live.stop.mockClear();
		live.connectAdmin.mockClear();
		api.fetchJoinRequests.mockReset().mockResolvedValue(REQUESTS);
		api.fetchPendingAuth.mockReset().mockResolvedValue(PENDING);
		api.approveJoinRequest.mockReset();
	});

	it('화면을 열면 이 강좌의 실시간 연결을 열고, 준비되기 전에는 불러오는 중이다', () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		expect(live.connectAdmin).toHaveBeenCalledWith(7);
		expect(screen.getByRole('heading', { level: 2, name: /입장 요청/ })).toBeTruthy();
		expect(screen.getByRole('heading', { level: 2, name: /대기 중인 인증/ })).toBeTruthy();
		expect(screen.getAllByText('불러오는 중…')).toHaveLength(2);
		expect(api.fetchPendingAuth).not.toHaveBeenCalled(); // 코드를 볼 때마다 기록되므로 준비된 뒤 한 번만 부른다
	});

	it('연결이 준비되면 두 목록을 불러온다', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		expect(await screen.findByText('박민수')).toBeTruthy();
		expect(screen.getByText('349498')).toBeTruthy();
		expect(api.fetchJoinRequests).toHaveBeenCalledWith(7);
		expect(api.fetchPendingAuth).toHaveBeenCalledWith(7);
	});

	it('새 입장 요청 이벤트가 오면 새로고침 없이 입장 요청만 다시 불러온다 (AC40)', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await screen.findByText('박민수');
		api.fetchJoinRequests.mockResolvedValue([...REQUESTS, { ...REQUESTS[0], id: 2, name: '최지은', student_no: '2' }]);
		await act(() => server().onEvent({ type: 'join_request.created', id: 2 }));
		expect(await screen.findByText('최지은')).toBeTruthy();
		expect(api.fetchPendingAuth).toHaveBeenCalledTimes(1); // 대기 중인 인증은 다시 부르지 않는다(코드 열람 기록이 늘지 않게)
	});

	it('대기 중인 인증 이벤트가 오면 그 목록만 다시 불러온다 (AC45)', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await screen.findByText('349498');
		api.fetchPendingAuth.mockResolvedValue([{ ...PENDING[0], status: 'used', used_at: '2026-03-02T05:07:00+00:00', code: undefined }]);
		await act(() => server().onEvent({ type: 'pending_auth.updated', id: 11 }));
		expect(await screen.findByText(/사용됨/)).toBeTruthy();
		expect(api.fetchJoinRequests).toHaveBeenCalledTimes(1);
	});

	it('명단이 바뀌었다는 이벤트가 오면 명단을 다시 불러온다', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await act(() => server().onEvent({ type: 'roster.updated' }));
		expect(nav.invalidate).toHaveBeenCalledWith('app:roster');
	});

	it('resync가 오면(이벤트가 밀렸다) 모두 다시 불러온다', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await act(() => server().onEvent({ type: 'resync' }));
		await waitFor(() => expect(api.fetchPendingAuth).toHaveBeenCalledTimes(2));
		expect(api.fetchJoinRequests).toHaveBeenCalledTimes(2);
		expect(nav.invalidate).toHaveBeenCalledWith('app:roster');
	});

	it('연결이 끊기면 다시 연결 중이라고 알리고, 다시 연결되면 안내를 거둔다', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await act(() => server().onStatus('reconnecting'));
		const banner = screen.getByText(/실시간 연결이 끊겼습니다. 다시 연결하는 중입니다./);
		expect(banner.closest('[role="status"]')).toBeTruthy(); // 읽어 주는 도구에도 알린다
		await act(() => server().onStatus('live'));
		expect(screen.queryByText(/실시간 연결이 끊겼습니다/)).toBeNull();
	});

	it('한 번도 연결되지 못하면 목록은 한 번 불러와 보여 준다', async () => {
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onStatus('never-connected'));
		expect(await screen.findByText('박민수')).toBeTruthy();
		expect(screen.getByText('349498')).toBeTruthy();
	});

	it('목록을 불러오지 못하면 그 구역에 이유와 할 일을 보인다', async () => {
		api.fetchJoinRequests.mockRejectedValue(new TypeError('Failed to fetch'));
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('입장 요청을 불러오지 못했습니다.');
		expect(alert.textContent).toContain('다시 연결되면 자동으로 다시 불러옵니다.');
	});

	it('승인하면 입장 요청과 명단을 다시 불러온다 (AC41)', async () => {
		api.approveJoinRequest.mockResolvedValue({ id: 1, status: 'approved' });
		render(AdminPage, { params: { id: '7' }, data: DATA });
		await act(() => server().onReady());
		await fireEvent.click(await screen.findByRole('button', { name: '승인: 박민수 (20249999)' }));
		await waitFor(() => expect(api.fetchJoinRequests).toHaveBeenCalledTimes(2));
		expect(nav.invalidate).toHaveBeenCalledWith('app:roster');
	});

	it('화면을 떠나면 실시간 연결을 닫는다', () => {
		const { unmount } = render(AdminPage, { params: { id: '7' }, data: DATA });
		unmount();
		expect(live.stop).toHaveBeenCalled();
	});

	it('권한이 없는 화면에서는 연결하지 않는다', () => {
		render(AdminPage, { params: { id: '7' }, data: { me: null, classroom: null, roster: null, invite: null, sessions: null, notice: { status: 403, message: 'x' } } });
		expect(live.connectAdmin).not.toHaveBeenCalled();
	});
});

describe('출석 받는 시간 (003 AC1, T023)', () => {
	const page = (classroom: typeof MINE & { attendance_minutes?: number }) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});

	it('값이 없으면 10분이고, 고르면 이 강좌로 저장한다', async () => {
		const fetch = vi.fn(async () => new Response(JSON.stringify({ attendance_minutes: 5 }), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		render(AdminPage, page(MINE));
		expect((screen.getByRole('radio', { name: '10분' }) as HTMLInputElement).checked).toBe(true);
		await fireEvent.click(screen.getByRole('radio', { name: '5분' }));
		await waitFor(() =>
			expect(fetch).toHaveBeenCalledWith('/api/classrooms/7/attendance-settings', expect.objectContaining({ method: 'PUT' }))
		);
	});

	it('관리 페이지에 강좌의 출석 받는 시간 선택이 있다', () => {
		render(AdminPage, page({ ...MINE, attendance_minutes: 15 }));
		const group = screen.getByRole('radiogroup', { name: '출석 받는 시간' });
		expect((screen.getByRole('radio', { name: '15분' }) as HTMLInputElement).checked).toBe(true);
		expect(group.closest('section')).not.toBeNull();
	});
});

describe('채팅 시작 모드 (004 AC11, T023)', () => {
	const page = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived'; chat_start_read_only?: boolean }) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});
	const section = (name: string) => screen.getByRole('radiogroup', { name }).closest('section');

	it('출석 받는 시간 옆에 있고, 값이 없으면 자유다', () => {
		render(AdminPage, page(MINE));
		expect((screen.getByRole('radio', { name: '자유' }) as HTMLInputElement).checked).toBe(true);
		expect(section('채팅 시작 모드')?.previousElementSibling).toBe(section('출석 받는 시간'));
		const wrap = section('채팅 시작 모드')?.parentElement;
		expect(wrap?.className).toContain('grid'); // 넓은 화면에서는 두 카드가 나란히, 좁으면 한 열로
		expect(wrap?.className).toContain('lg:grid-cols-2');
	});

	it('강좌의 값을 보이고, 고르면 이 강좌로 저장한다', async () => {
		const fetch = vi.fn(async () => new Response(JSON.stringify({ chat_start_read_only: false }), { status: 200 }));
		vi.stubGlobal('fetch', fetch);
		render(AdminPage, page({ ...MINE, chat_start_read_only: true }));
		expect((screen.getByRole('radio', { name: '읽기 전용' }) as HTMLInputElement).checked).toBe(true);
		await fireEvent.click(screen.getByRole('radio', { name: '자유' }));
		await waitFor(() =>
			expect(fetch).toHaveBeenCalledWith(
				'/api/classrooms/7/chat-start-mode',
				expect.objectContaining({ method: 'PUT', body: JSON.stringify({ read_only: false }) })
			)
		);
		expect(await screen.findByText('저장했습니다.')).toBeTruthy();
	});

	it('보관된 강좌도 고를 수 있다', () => {
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		const radio = screen.getByRole('radio', { name: '읽기 전용' }) as HTMLInputElement;
		expect(radio.disabled).toBe(false);
		expect(section('채팅 시작 모드')?.textContent).toContain('새 학기로 복제하면 이 값을 가져갑니다.');
	});
});

describe('퀴즈 카드 (005 AC1, T015)', () => {
	const page = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived' } = MINE) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});

	it('고른 회차의 퀴즈를 자료 카드 바로 아래에서 받는다', async () => {
		render(AdminPage, page());
		const heading = await screen.findByRole('heading', { name: '퀴즈' });
		expect(api.fetchQuizzes).toHaveBeenCalledWith(7, 2); // 고른 회차(진행 중인 2회차)
		const deck = screen.getByRole('heading', { name: '이 회차의 자료' }).closest('section');
		expect(deck?.nextElementSibling).toBe(heading.closest('section'));
		expect(await screen.findByRole('button', { name: '퀴즈 만들기' })).toBeTruthy();
	});

	it('보관된 강좌는 퀴즈를 볼 수만 있다(퀴즈 만들기 없음)', async () => {
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		await screen.findByText(/퀴즈가 없습니다/);
		expect(screen.queryByRole('button', { name: '퀴즈 만들기' })).toBeNull();
	});
});

describe('수업 후 공개 카드 (006 AC1, AC8, T021)', () => {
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
		items: {
			empty_message: null,
			candidates: [{ id: 1, checked: true, is_new: false, warning: null, blocked: null, file_count: 0, bytes: 10, preview: { text: '안내', url: null } }]
		},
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
	const page = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived' } = MINE) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});
	beforeEach(() => {
		api.fetchPublishCard.mockReset().mockResolvedValue(CARD);
		api.fetchPublishRepos.mockReset();
		nav.replaceState.mockReset();
		window.history.replaceState(null, '', '/');
	});

	it('강좌 설정 아래에 카드가 있고 강좌의 카드를 받는다. 회차마다 한 줄이 있다', async () => {
		render(AdminPage, page());
		const card = await screen.findByRole('region', { name: '수업 후 공개' });
		expect(api.fetchPublishCard).toHaveBeenCalledWith(7);
		expect(await within(card).findByText(/공개할 GitHub 저장소를 연결하세요/)).toBeTruthy();
		expect(within(card).getAllByRole('listitem')).toHaveLength(SESSIONS.length);
		const settings = screen.getByRole('heading', { name: '출석 받는 시간' }).closest('section');
		expect(settings!.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('카드 요청이 실패해도 페이지의 다른 부분은 그대로 열린다', async () => {
		api.fetchPublishCard.mockRejectedValue(new Error('x'));
		render(AdminPage, page());
		expect(await screen.findByText('수업 후 공개 정보를 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.getByRole('heading', { name: '이 회차의 자료' })).toBeTruthy();
	});

	it('GitHub에서 ?publish=choose로 돌아오면 저장소를 받아 연결하고 주소에서 publish를 지운다', async () => {
		window.history.replaceState(null, '', '/courses/7/admin?publish=choose');
		api.fetchPublishRepos.mockResolvedValue({ repos: [], settings_url: null });
		render(AdminPage, page());
		await waitFor(() => expect(api.fetchPublishRepos).toHaveBeenCalledWith(7));
		expect(nav.replaceState).toHaveBeenCalledWith('/courses/7/admin', {});
	});

	it('?publish=가 없으면 주소를 건드리지 않는다', async () => {
		render(AdminPage, page());
		await screen.findByRole('region', { name: '수업 후 공개' });
		expect(nav.replaceState).not.toHaveBeenCalled();
		expect(api.fetchPublishRepos).not.toHaveBeenCalled();
	});

	it('회차의 공개를 누르면 관리 페이지 대신 공개 준비 화면이 열리고, 돌아가면 카드가 다시 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue({
			...CARD,
			connection: { repo: 'me/notes', status: 'connected', visibility: 'public', message: null }
		});
		api.fetchPublishPreview.mockResolvedValue(PREVIEW);
		render(AdminPage, page());
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		expect(await screen.findByRole('heading', { name: '공개 준비 · 1회차' })).toBeTruthy();
		expect(api.fetchPublishPreview).toHaveBeenCalledWith(7, 1);
		expect(screen.queryByRole('region', { name: '수업 후 공개' })).toBeNull();
		expect(screen.queryByRole('heading', { name: '이 회차의 자료' })).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: '관리 페이지로' }));
		const card = await screen.findByRole('region', { name: '수업 후 공개' });
		expect(screen.getByRole('heading', { name: '이 회차의 자료' })).toBeTruthy();
		await waitFor(() => expect(within(card).getByRole('button', { name: '공개: 1회차' })).toBeTruthy());
		expect(screen.queryByRole('heading', { name: '공개 준비 · 1회차' })).toBeNull();
	});

	it('공개하기를 누르면 시도를 만들고 화면에 머문다', async () => {
		api.fetchPublishCard.mockResolvedValue({
			...CARD,
			connection: { repo: 'me/notes', status: 'connected', visibility: 'public', message: null }
		});
		api.fetchPublishPreview.mockResolvedValue(PREVIEW);
		api.startPublish.mockResolvedValue({ attempt_id: 5 });
		api.fetchPublishAttempt.mockReset().mockResolvedValue({ state: 'running' });
		render(AdminPage, page());
		await fireEvent.click(await screen.findByRole('button', { name: '공개: 1회차' }));
		await fireEvent.click(await screen.findByRole('checkbox', { name: /^공개하면 저장소 기록에 남아/ }));
		await fireEvent.click(screen.getByRole('button', { name: '공개하기' }));
		await waitFor(() => expect(api.startPublish).toHaveBeenCalledTimes(1));
		expect(await screen.findByText('공개하는 중…')).toBeTruthy();
	});

	it('새로고침했을 때 이 탭에서 진행 중이던 시도가 있으면 준비 화면을 열어 이어서 "공개하는 중…"을 보인다(T024)', async () => {
		sessionStorage.setItem('publish-attempt:7:1', '5');
		api.fetchPublishAttempt.mockReset().mockResolvedValue({ state: 'running' });
		api.fetchPublishPreview.mockReset();
		render(AdminPage, page());
		expect(await screen.findByRole('heading', { name: '공개 준비 · 1회차' })).toBeTruthy();
		expect(await screen.findByText('공개하는 중…')).toBeTruthy();
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 1, 5);
		expect(api.fetchPublishPreview).not.toHaveBeenCalled();
		sessionStorage.clear();
	});

	it('다른 강좌의 시도 기록은 이어 보지 않는다', async () => {
		sessionStorage.setItem('publish-attempt:8:1', '5');
		render(AdminPage, page());
		await screen.findByRole('region', { name: '수업 후 공개' });
		expect(screen.queryByRole('heading', { name: '공개 준비 · 1회차' })).toBeNull();
		sessionStorage.clear();
	});

	it('보관된 강좌는 카드에 안내만 있다(AC5)', async () => {
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		expect(await screen.findByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeTruthy();
	});
});

describe('작성자 확인 카드 (004 AC23~AC27, T024)', () => {
	const page = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived' } = MINE) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});
	const trigger = () => screen.getByRole('button', { name: /회차 선택/ });
	const ROW = { id: 21, nickname: '파란고래', at: '2026-12-05T05:01:00Z', body: '1회차의 글', hidden: false };
	beforeEach(() => {
		api.fetchSessionChat.mockClear();
		api.lookupAuthor.mockReset();
	});

	it('페이지 위에서 고른 회차의 학생 글을 받고, 카드에 그 회차 이름이 보인다', async () => {
		api.fetchSessionChat.mockImplementation(async () => [ROW]);
		render(AdminPage, page());
		expect(screen.getByRole('region', { name: '작성자 확인' })).toBeTruthy();
		await waitFor(() => expect(api.fetchSessionChat).toHaveBeenCalledWith(7, 2)); // 진행 중인 회차가 처음 선택된다
		expect(await screen.findByRole('radiogroup', { name: '1. 대상 글 (2회차)' })).toBeTruthy();
		api.fetchSessionChat.mockImplementation(async () => []);
	});

	it('끝난 회차를 고르면 그 회차의 글을 받고, 보이던 결과는 사라진다', async () => {
		api.fetchSessionChat.mockImplementation(async () => [ROW]);
		api.lookupAuthor.mockResolvedValue({ student_no: '20231234', name: '김민준', removed: false });
		render(AdminPage, page());
		await fireEvent.click(await screen.findByRole('radio', { name: /1회차의 글/ }));
		await fireEvent.change(screen.getByRole('combobox', { name: /사유/ }), { target: { value: 'threat' } });
		await fireEvent.click(screen.getByRole('button', { name: '작성자 확인 (기록됩니다)' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '작성자 확인' }));
		expect(await screen.findByText('20231234', { exact: false })).toBeTruthy();
		await fireEvent.keyDown(trigger(), { key: 'Enter' });
		await fireEvent.click(await screen.findByRole('menuitemradio', { name: /1회차/ }));
		await waitFor(() => expect(api.fetchSessionChat).toHaveBeenLastCalledWith(7, 1));
		expect(screen.queryByText('20231234', { exact: false })).toBeNull();
		api.fetchSessionChat.mockImplementation(async () => []);
	});

	it('보관된 강좌에서도 있다', async () => {
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		expect(screen.getByRole('region', { name: '작성자 확인' })).toBeTruthy();
		await waitFor(() => expect(api.fetchSessionChat).toHaveBeenCalled());
	});
});

describe('조회 기록 (004 AC28, T025)', () => {
	const page = (classroom: Omit<typeof MINE, 'status'> & { status: 'active' | 'archived' } = MINE) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: SESSIONS, notice: null }
	});
	const ROW = { id: 21, nickname: '파란고래', at: '2026-12-05T05:01:00Z', body: '문제의 글', hidden: false };
	const LOG = {
		id: 1,
		at: '2026-12-05T05:10:00Z',
		reason: 'threat',
		session_id: 2,
		session_title: '2회차',
		message_id: 21,
		nickname: '파란고래',
		excerpt: '문제의 글',
		viewer: 'prof'
	};
	beforeEach(() => {
		api.fetchLookups.mockReset();
		api.fetchLookups.mockImplementation(async () => []);
		api.lookupAuthor.mockReset();
	});

	it('작성자 확인 카드 바로 다음에 강좌의 조회 기록이 있다', async () => {
		render(AdminPage, page());
		const history = screen.getByRole('region', { name: '조회 기록' });
		expect(history.previousElementSibling).toBe(screen.getByRole('region', { name: '작성자 확인' }));
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledWith(7));
		expect(await within(history).findByText('이 강의실에서 작성자를 확인한 기록이 없습니다.')).toBeTruthy();
	});

	it('작성자를 확인하면 조회 기록을 다시 받아 맨 위에 한 줄이 생긴다', async () => {
		api.fetchSessionChat.mockImplementation(async () => [ROW]);
		api.lookupAuthor.mockResolvedValue({ student_no: '20231234', name: '김민준', removed: false });
		render(AdminPage, page());
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledTimes(1));
		api.fetchLookups.mockImplementation(async () => [LOG]);
		await fireEvent.click(await screen.findByRole('radio', { name: /문제의 글/ }));
		await fireEvent.change(screen.getByRole('combobox', { name: /사유/ }), { target: { value: 'threat' } });
		await fireEvent.click(screen.getByRole('button', { name: '작성자 확인 (기록됩니다)' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '작성자 확인' }));
		const history = screen.getByRole('region', { name: '조회 기록' });
		await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(1));
		expect(api.fetchLookups).toHaveBeenCalledTimes(2);
		expect(history.textContent).toContain('협박·위해 예고');
		expect(history.textContent).not.toContain('20231234'); // 결과는 작성자 확인 카드에만
		// 다시 확인할 때마다 다시 받는다(두 번째부터도)
		await fireEvent.click(screen.getByRole('button', { name: '작성자 확인 (기록됩니다)' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '작성자 확인' }));
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledTimes(3));
		api.fetchSessionChat.mockImplementation(async () => []);
	});

	it('확인이 실패해도 조회 기록을 다시 받는다(서버가 기록을 남긴 뒤 응답만 잃었을 수 있다)', async () => {
		api.fetchSessionChat.mockImplementation(async () => [ROW]);
		api.lookupAuthor.mockRejectedValue(new TypeError('Failed to fetch'));
		render(AdminPage, page());
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledTimes(1));
		await fireEvent.click(await screen.findByRole('radio', { name: /문제의 글/ }));
		await fireEvent.change(screen.getByRole('combobox', { name: /사유/ }), { target: { value: 'threat' } });
		await fireEvent.click(screen.getByRole('button', { name: '작성자 확인 (기록됩니다)' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '작성자 확인' }));
		await screen.findByText('작성자를 확인하지 못했습니다. 다시 시도해 주세요.');
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledTimes(2));
		api.fetchSessionChat.mockImplementation(async () => []);
	});

	it('회차와 상관없다: 회차가 없어도 있고, 회차를 바꿔도 다시 받지 않는다', async () => {
		render(AdminPage, { params: { id: '7' }, data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions: [], notice: null } });
		expect(screen.getByRole('region', { name: '조회 기록' })).toBeTruthy();
		cleanup();
		api.fetchLookups.mockClear();
		render(AdminPage, page());
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledTimes(1));
		await fireEvent.keyDown(screen.getByRole('button', { name: /회차 선택/ }), { key: 'Enter' });
		await fireEvent.click(await screen.findByRole('menuitemradio', { name: /1회차/ }));
		await waitFor(() => expect(api.fetchSessionChat).toHaveBeenLastCalledWith(7, 1));
		expect(api.fetchLookups).toHaveBeenCalledTimes(1);
	});

	it('강좌가 바뀌면 그 강좌의 기록을 받는다', async () => {
		const view = render(AdminPage, page());
		await waitFor(() => expect(api.fetchLookups).toHaveBeenLastCalledWith(7));
		await view.rerender(page({ ...MINE, id: 8 } as unknown as typeof MINE));
		await waitFor(() => expect(api.fetchLookups).toHaveBeenLastCalledWith(8));
	});

	it('보관된 강좌에서도 있다', async () => {
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		expect(screen.getByRole('region', { name: '조회 기록' })).toBeTruthy();
		await waitFor(() => expect(api.fetchLookups).toHaveBeenCalledWith(7));
	});
});

describe('회차별 출석 현황 (003 AC22, AC23, T024)', () => {
	const page = (sessions: typeof SESSIONS) => ({
		params: { id: '7' },
		data: { me: null, classroom: MINE, roster: ROSTER, invite: INVITE, sessions, notice: null }
	});
	const trigger = () => screen.getByRole('button', { name: /회차 선택/ });
	beforeEach(() => api.fetchAttendanceTable.mockClear());

	it('고른 회차의 출석 현황을 이 강좌에서 받아 보인다', async () => {
		render(AdminPage, page(SESSIONS));
		expect(screen.getByRole('heading', { name: '출석 현황' })).toBeTruthy();
		expect(api.fetchAttendanceTable).toHaveBeenCalledWith(7, 2); // 진행 중인 회차가 처음 선택된다
		expect(await screen.findByText('아직 수업하지 않은 회차입니다.')).toBeTruthy();
	});

	it('다른 회차를 고르면 그 회차의 현황을 받는다', async () => {
		render(AdminPage, page(SESSIONS));
		await fireEvent.keyDown(trigger(), { key: 'Enter' });
		await fireEvent.click(await screen.findByRole('menuitemradio', { name: /3회차/ }));
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenLastCalledWith(7, 3));
	});

	it('고른 회차의 상태가 바뀌면(다른 기기에서 시작) 현황을 다시 받는다', async () => {
		const { rerender } = render(AdminPage, page([session(2, '2회차', 'live')]));
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1));
		await rerender(page([session(2, '2회차', 'ended')])); // 같은 회차가 그대로 선택돼 있다
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
		expect(api.fetchAttendanceTable).toHaveBeenLastCalledWith(7, 2);
	});

	it('회차가 없으면 출석 현황이 없다', () => {
		render(AdminPage, page([]));
		expect(screen.queryByRole('heading', { name: '출석 현황' })).toBeNull();
		expect(api.fetchAttendanceTable).not.toHaveBeenCalled();
	});
});

describe('출석부 내려받기 (003 AC24, T025)', () => {
	const page = (classroom: typeof MINE | (Omit<typeof MINE, 'status'> & { status: 'archived' })) => ({
		params: { id: '7' },
		data: { me: null, classroom, roster: ROSTER, invite: INVITE, sessions: [], notice: null }
	});

	it('관리 페이지에 출석부 내려받기가 있다(회차가 없어도, 보관된 강좌도)', () => {
		render(AdminPage, page(MINE));
		expect(screen.getByRole('button', { name: '출석부 내려받기(CSV)' })).toBeTruthy();
		cleanup();
		render(AdminPage, page({ ...MINE, status: 'archived' }));
		expect(screen.getByRole('button', { name: '출석부 내려받기(CSV)' })).toBeTruthy();
	});

	it('누르면 이 강좌의 출석부를 받는다', async () => {
		render(AdminPage, page(MINE));
		await fireEvent.click(screen.getByRole('button', { name: '출석부 내려받기(CSV)' }));
		expect(api.downloadAttendanceCsv).toHaveBeenCalledWith(7);
	});
});
