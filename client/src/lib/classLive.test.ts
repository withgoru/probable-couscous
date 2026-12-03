import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './chat';
import { classSocketUrl, connectClass, RETRY_DELAYS, type ClassSnapshot, type LiveState } from './classLive';

/** 브라우저 WebSocket을 흉내 낸다. 테스트가 서버 쪽 동작(메시지, 닫힘)을 직접 일으킨다. */
class FakeSocket {
	static all: FakeSocket[] = [];
	static readonly OPEN = 1;
	readyState = 1;
	onmessage: ((e: { data: string }) => void) | null = null;
	onclose: ((e: { code: number }) => void) | null = null;
	sent: unknown[] = [];
	constructor(public url: string) {
		FakeSocket.all.push(this);
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = 3;
		this.onclose?.({ code: 1000 });
	}
	// 테스트용: 서버가 보낸 것처럼
	push(data: unknown) {
		this.onmessage?.({ data: JSON.stringify(data) });
	}
	drop(code = 1006) {
		this.readyState = 3;
		this.onclose?.({ code });
	}
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

const LIVE: LiveState = {
	session: { id: 5, title: '1회차', status: 'live', version: 3 },
	deck: { id: 9, slide_count: 4, available: true, public: true },
	current: { slide: 2, click: 0 },
	items: [{ id: 1, body: '첫 자료', url: null, created_at: '2026-03-01T09:00:00+00:00' }]
};

type Server = { sessions: { live_session_id: number | null }; live: LiveState; fail?: number };

function fakeFetch(server: Server) {
	return vi.fn(async (url: string) => {
		if (server.fail) {
			server.fail -= 1;
			return new Response(JSON.stringify({ detail: '잠시 뒤 다시' }), { status: 503 });
		}
		if (url === '/api/class/7/sessions') return Response.json({ items: [], ...server.sessions });
		if (url.startsWith('/api/class/7/sessions/')) return Response.json(structuredClone(server.live));
		return new Response('{}', { status: 404 });
	});
}

class FakeDocument extends EventTarget {
	visibilityState: 'visible' | 'hidden' = 'visible';
	show() {
		this.visibilityState = 'visible';
		this.dispatchEvent(new Event('visibilitychange'));
	}
}

function setup(options: { role?: 'professor' | 'projector' | 'student'; sessionId?: number | null; server?: Partial<Server>; onEvent?: (e: Record<string, unknown>) => void } = {}) {
	const server: Server = { sessions: { live_session_id: 5 }, live: structuredClone(LIVE), ...options.server };
	const fetchFn = fakeFetch(server);
	const doc = new FakeDocument();
	const snapshots: ClassSnapshot[] = [];
	const live = connectClass(7, {
		role: options.role ?? 'student',
		sessionId: options.sessionId,
		fetchFn: fetchFn as unknown as typeof fetch,
		location: { protocol: 'http:', host: 'localhost:8000' },
		Socket: FakeSocket as unknown as typeof WebSocket,
		document: doc,
		onEvent: options.onEvent
	});
	const unsubscribe = live.subscribe((s) => snapshots.push(s));
	const now = () => snapshots[snapshots.length - 1];
	return { server, fetchFn, doc, live, now, snapshots, unsubscribe };
}

/** 연결이 열리고 `ready`를 받은 뒤 상태를 다 받을 때까지. */
async function ready(socket = last()) {
	socket.push({ type: 'ready', role: 'student' });
	await vi.runAllTimersAsync();
}

beforeEach(() => {
	FakeSocket.all = [];
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('주소', () => {
	it('같은 출처의 /ws/class/{강좌}로 연결하고 프로젝터는 role을 붙인다', () => {
		const where = { protocol: 'http:', host: 'localhost:8000' };
		expect(classSocketUrl(7, 'professor', where)).toBe('ws://localhost:8000/ws/class/7');
		expect(classSocketUrl(7, 'student', where)).toBe('ws://localhost:8000/ws/class/7');
		expect(classSocketUrl(7, 'projector', { protocol: 'https:', host: 'class.example.kr' })).toBe(
			'wss://class.example.kr/ws/class/7?role=projector'
		);
	});
});

describe('연결 → 구독 → 상태 통째로 받기 (C13)', () => {
	it('ready를 받은 뒤에 회차 목록과 진행 중 회차의 상태를 받는다', async () => {
		const { fetchFn, now } = setup();
		expect(now().status).toBe('connecting');
		expect(fetchFn).not.toHaveBeenCalled(); // 구독이 걸리기 전에는 불러오지 않는다
		await ready();
		expect(fetchFn.mock.calls.map((c) => c[0])).toEqual(['/api/class/7/sessions', '/api/class/7/sessions/5/live']);
		expect(now()).toMatchObject({ status: 'live', liveSessionId: 5, state: LIVE });
	});

	it('처음 불러오기를 마쳤는지 알린다(불러오는 중과 수업 없음을 가르려고)', async () => {
		const { now } = setup({ server: { sessions: { live_session_id: null }, fail: 1 } });
		expect(now().loaded).toBe(false);
		last().push({ type: 'ready', role: 'student' });
		await vi.advanceTimersByTimeAsync(0);
		expect(now()).toMatchObject({ status: 'live', loaded: false, loadError: '잠시 뒤 다시' });
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		expect(now()).toMatchObject({ loaded: true, state: null, loadError: null });
	});

	it('정한 회차가 있으면(다시 보기) 그 회차를 받는다', async () => {
		const { fetchFn, now } = setup({ sessionId: 3 });
		await ready();
		expect(fetchFn.mock.calls.map((c) => c[0])).toContain('/api/class/7/sessions/3/live');
		expect(now().state?.session.id).toBe(5); // 가짜 서버는 같은 상태를 돌려준다
	});

	it('진행 중인 회차가 없으면 상태 없이 기다린다 (AC23)', async () => {
		const { fetchFn, now } = setup({ server: { sessions: { live_session_id: null } } });
		await ready();
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(now()).toMatchObject({ status: 'live', liveSessionId: null, state: null });
	});

	it('불러오기에 실패하면 잠시 뒤 다시 불러온다', async () => {
		const { fetchFn, now } = setup({ server: { fail: 1 } });
		last().push({ type: 'ready', role: 'student' });
		await vi.advanceTimersByTimeAsync(0);
		expect(now().state).toBeNull();
		expect(now().loadError).toBe('잠시 뒤 다시');
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		expect(fetchFn.mock.calls.length).toBe(3);
		expect(now().state).toEqual(LIVE);
		expect(now().loadError).toBeNull();
	});
});

describe('받은 version보다 큰 발행만 적용한다', () => {
	it('바로 다음 version의 위치를 적용한다 (AC25)', async () => {
		const { now } = setup();
		await ready();
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 4 });
		expect(now().state).toMatchObject({
			current: { slide: 3, click: 0 },
			session: { version: 4 }
		});
	});

	it('공개·비공개가 바뀌면 묶음을 바꾸고 위치는 둔다 (AC48)', async () => {
		const { now } = setup();
		await ready();
		last().push({ type: 'deck.updated', session_id: 5, deck: { id: 9, slide_count: 4, available: true, public: false }, version: 4 });
		expect(now().state).toMatchObject({
			deck: { id: 9, public: false },
			current: { slide: 2, click: 0 },
			session: { version: 4 }
		});
		expect(now().state).not.toHaveProperty('limit'); // 볼 수 있는 끝은 없다(2026-11-26)
		last().push({ type: 'deck.updated', session_id: 5, deck: { id: 9, slide_count: 4, available: true, public: true }, version: 5 });
		expect(now().state?.deck?.public).toBe(true);
	});

	it('교수 화면도 공개·비공개 바뀜을 그대로 적용한다', async () => {
		const { now, fetchFn } = setup({ role: 'professor' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'deck.updated', session_id: 5, deck: { id: 9, slide_count: 4, available: true, public: true }, version: 4 });
		expect(now().state?.deck?.public).toBe(true);
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('형식이 맞지 않는 묶음 알림이면 통째로 다시 받는다', async () => {
		const { fetchFn } = setup();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'deck.updated', session_id: 5, deck: { id: 9 }, version: 4 });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('이미 받은 version이나 더 오래된 발행은 무시한다', async () => {
		const { now } = setup();
		await ready();
		last().push({ type: 'position', session_id: 5, current: { slide: 1, click: 0 }, version: 3 });
		last().push({ type: 'position', session_id: 5, current: { slide: 1, click: 0 }, version: 2 });
		expect(now().state?.current).toEqual({ slide: 2, click: 0 });
	});

	it('다른 회차의 발행은 무시한다', async () => {
		const { now } = setup();
		await ready();
		last().push({ type: 'position', session_id: 6, current: { slide: 4, click: 0 }, version: 4 });
		expect(now().state?.current).toEqual({ slide: 2, click: 0 });
	});

	it('건너뛴 version이 있으면 놓친 것이 있으니 통째로 다시 받는다', async () => {
		const { fetchFn, server, now } = setup();
		await ready();
		server.live = { ...structuredClone(LIVE), current: { slide: 4, click: 0 }, session: { ...LIVE.session, version: 6 } };
		last().push({ type: 'position', session_id: 5, current: { slide: 4, click: 0 }, version: 6 });
		await vi.runAllTimersAsync();
		expect(fetchFn).toHaveBeenCalledTimes(4);
		expect(now().state?.session.version).toBe(6);
	});

	it('학생에게는 보낸 항목을 맨 뒤에 붙이고, 거둔 항목은 뺀다 (AC33, AC35)', async () => {
		const { now } = setup();
		await ready();
		const item = { id: 2, body: null, url: 'https://example.com', created_at: '2026-03-01T09:05:00+00:00' };
		last().push({ type: 'item.created', session_id: 5, item, version: 4 });
		expect(now().state?.items.map((i) => i.id)).toEqual([1, 2]);
		last().push({ type: 'item.retracted', session_id: 5, item_id: 1, version: 5 });
		expect(now().state?.items.map((i) => i.id)).toEqual([2]);
		expect(now().state?.session.version).toBe(5);
	});

	it('교수에게는 항목이 바뀌면 거둔 시각까지 다시 받는다', async () => {
		const { fetchFn } = setup({ role: 'professor' });
		await ready();
		last().push({ type: 'item.retracted', session_id: 5, item_id: 1, version: 4 });
		await vi.runAllTimersAsync();
		expect(fetchFn).toHaveBeenCalledTimes(4);
	});

	it('회차 상태가 바뀌면 다시 받는다(수업 시작·종료, AC23, AC38)', async () => {
		const { fetchFn, server, now } = setup({ server: { sessions: { live_session_id: null } } });
		await ready();
		server.sessions = { live_session_id: 5 };
		last().push({ type: 'session.updated', session_id: 5, status: 'live', version: 1 });
		await vi.runAllTimersAsync();
		expect(fetchFn).toHaveBeenCalledTimes(3);
		expect(now().state?.session.status).toBe('live');
	});

	it('불러오는 동안 온 발행은 받은 뒤에 차례로 적용한다', async () => {
		const { now } = setup();
		last().push({ type: 'ready', role: 'student' });
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 4 });
		await vi.runAllTimersAsync();
		expect(now().state?.current).toEqual({ slide: 3, click: 0 });
	});

	it('교수에게는 현황 숫자를 둔다 (AC15)', async () => {
		const { now } = setup({ role: 'professor' });
		await ready();
		last().push({ type: 'presence', follow: 3, browse: 1 });
		expect(now().presence).toEqual({ follow: 3, browse: 1 });
	});
});

describe('다시 받는 때', () => {
	it('resync를 받으면 통째로 다시 받는다', async () => {
		const { fetchFn } = setup();
		await ready();
		last().push({ type: 'resync' });
		await vi.runAllTimersAsync();
		expect(fetchFn).toHaveBeenCalledTimes(4);
	});

	it('화면이 다시 보이면 통째로 다시 받는다(휴대폰 화면을 껐다 켬)', async () => {
		const { fetchFn, doc } = setup();
		await ready();
		doc.show();
		await vi.runAllTimersAsync();
		expect(fetchFn).toHaveBeenCalledTimes(4);
	});

	it('끊긴 상태에서 화면이 다시 보이면 기다리지 않고 바로 다시 붙는다', async () => {
		const { doc } = setup();
		await ready();
		last().drop();
		expect(FakeSocket.all).toHaveLength(1);
		doc.show();
		expect(FakeSocket.all).toHaveLength(2);
	});
});

describe('끊기면 1·2·5·10초 간격으로 다시 붙는다 (C12)', () => {
	it('간격을 늘려 가며 다시 붙고, 다시 붙으면 통째로 다시 받는다', async () => {
		const { fetchFn, now } = setup();
		await ready();
		for (const wait of [1_000, 2_000, 5_000, 10_000, 10_000]) {
			last().drop();
			expect(now().status).toBe('reconnecting');
			const count = FakeSocket.all.length;
			await vi.advanceTimersByTimeAsync(wait - 1);
			expect(FakeSocket.all).toHaveLength(count);
			await vi.advanceTimersByTimeAsync(1);
			expect(FakeSocket.all).toHaveLength(count + 1);
		}
		expect(RETRY_DELAYS).toEqual([1_000, 2_000, 5_000, 10_000]);
		await ready();
		expect(now().status).toBe('live');
		// 처음 받기 한 번과 다시 붙은 뒤 한 번. 붙기 전에 닫힌 연결마다 볼 수 있는지 묻는 목록 요청은 따로 센다
		expect(fetchFn.mock.calls.filter(([url]) => String(url).endsWith('/live'))).toHaveLength(2);
	});

	it('끊겨도 마지막 상태는 그대로 둔다', async () => {
		const { now } = setup();
		await ready();
		last().drop();
		expect(now().state).toEqual(LIVE);
	});

	it('다시 붙으면 학생의 직접 넘겨 보기 상태를 다시 알린다', async () => {
		const { live } = setup();
		await ready();
		live.setMode('browse');
		expect(last().sent).toEqual([{ type: 'mode', mode: 'browse' }]);
		last().drop();
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		await ready();
		expect(last().sent).toEqual([{ type: 'mode', mode: 'browse' }]);
	});

	it('처음 상태(따라가는 중)는 따로 알리지 않는다(서버가 그렇게 센다)', async () => {
		setup();
		await ready();
		expect(last().sent).toEqual([]);
	});
});

describe('내보내기 (AC44)', () => {
	it('goodbye를 받으면 안내를 두고 다시 붙지 않는다', async () => {
		const { now } = setup();
		await ready();
		last().push({ type: 'goodbye', reason: 'removed', message: '명단에서 빠졌습니다.' });
		last().drop(4403);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toHaveLength(1);
		expect(now()).toMatchObject({ status: 'gone', goodbye: { reason: 'removed', message: '명단에서 빠졌습니다.' } });
	});

	it('goodbye 없이 4403으로 닫혀도 다시 붙지 않는다', async () => {
		const { now } = setup();
		await ready();
		last().drop(4403);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toHaveLength(1);
		expect(now().status).toBe('gone');
	});
});

describe('교수 넘기기 (AC13)', () => {
	it('goto를 보내고 ack를 받으면 그 version으로 끝난다', async () => {
		const { live } = setup({ role: 'professor' });
		await ready();
		const done = live.goto({ slide: 3, click: 1 });
		const sent = last().sent[0] as { req: string };
		expect(sent).toMatchObject({ type: 'goto', session_id: 5, slide: 3, click: 1 });
		last().push({ type: 'ack', req: sent.req, version: 4 });
		await expect(done).resolves.toBe(4);
	});

	it('서버가 거절하면 그 안내로 실패한다', async () => {
		const { live } = setup({ role: 'professor' });
		await ready();
		const done = live.goto({ slide: 9, click: 0 });
		const sent = last().sent[0] as { req: string };
		last().push({ type: 'error', req: sent.req, reason: 'out_of_range', message: '그 위치로 넘길 수 없습니다.' });
		await expect(done).rejects.toMatchObject({ reason: 'out_of_range', message: '그 위치로 넘길 수 없습니다.' });
	});

	it('요청마다 다른 req를 붙이고 제 응답만 받는다', async () => {
		const { live } = setup({ role: 'professor' });
		await ready();
		const a = live.goto({ slide: 2, click: 1 });
		const b = live.goto({ slide: 3, click: 0 });
		const [ra, rb] = last().sent as { req: string }[];
		expect(ra.req).not.toBe(rb.req);
		last().push({ type: 'ack', req: rb.req, version: 5 });
		last().push({ type: 'ack', req: ra.req, version: 4 });
		await expect(a).resolves.toBe(4);
		await expect(b).resolves.toBe(5);
	});

	it('연결이 없거나 끊기면 기다리지 않고 실패한다', async () => {
		const { live } = setup({ role: 'professor' });
		await expect(live.goto({ slide: 2, click: 0 })).rejects.toMatchObject({ reason: 'offline' });
		await ready();
		const pending = live.goto({ slide: 2, click: 0 });
		last().drop();
		await expect(pending).rejects.toMatchObject({ reason: 'offline', message: '연결이 끊겼습니다. 다시 연결되면 넘겨 주세요.' });
	});
});

describe('정리', () => {
	it('멈추면 닫고 다시 붙지 않으며 화면 보임 신호도 듣지 않는다', async () => {
		const { live, doc, fetchFn } = setup();
		await ready();
		live.stop();
		expect(last().readyState).toBe(3);
		await vi.advanceTimersByTimeAsync(60_000);
		doc.show();
		await vi.runAllTimersAsync();
		expect(FakeSocket.all).toHaveLength(1);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	});

	it('구독을 풀면 더 알리지 않는다', async () => {
		const { snapshots, unsubscribe } = setup();
		unsubscribe();
		const count = snapshots.length;
		await ready();
		expect(snapshots).toHaveLength(count);
	});

	it('알 수 없는 형식의 메시지는 무시한다', async () => {
		const { now } = setup();
		await ready();
		last().onmessage?.({ data: 'not json' });
		last().push({ nope: 1 });
		last().push({ type: 'position', session_id: 5, version: 4 }); // 위치가 없다
		expect(now().state).toEqual(LIVE);
	});
});

describe('받은 알림을 그대로 알려 준다 (T037)', () => {
	it('다른 회차의 알림도 onEvent로 넘긴다(다시 보기가 알아본다)', async () => {
		const seen: Record<string, unknown>[] = [];
		setup({ onEvent: (e) => seen.push(e) });
		await ready();
		const other = { type: 'deck.updated', session_id: 4, deck: { id: 7, slide_count: 4, available: true, public: true }, version: 2 };
		last().push(other);
		last().push({ type: 'session.updated', session_id: 4, status: 'ended', version: 2 });
		expect(seen).toContainEqual(other);
		expect(seen.map((e) => e.type)).toContain('session.updated');
	});
});

describe('onEvent가 실패해도 (T037 검증 뒤)', () => {
	it('연결 처리는 그대로 이어 간다', async () => {
		const { now } = setup({ onEvent: () => { throw new Error('boom'); } });
		await ready();
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 4 });
		expect(now().state?.current).toEqual({ slide: 3, click: 0 });
		expect(now().status).toBe('live');
	});
});

describe('끊긴 동안 내보내진 학생 (AC44, T027 검증 뒤)', () => {
	it('다시 붙기 전에 닫히고 서버가 거절하면(403) 내보낸 것으로 보고 더 붙지 않는다', async () => {
		const { fetchFn, now } = setup();
		await ready();
		last().drop(); // 붙어 있던 연결이 끊겼다
		await vi.advanceTimersByTimeAsync(1_000);
		fetchFn.mockImplementation(async () => new Response(JSON.stringify({ detail: '거절' }), { status: 403 }));
		last().drop(); // 다시 붙으려 했지만 서버가 받지 않았다(코드 없이 닫힘)
		await vi.advanceTimersByTimeAsync(0);
		expect(now().status).toBe('gone');
		const count = FakeSocket.all.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(FakeSocket.all).toHaveLength(count);
	});

	it('로그인이 끊겨 401이어도 같다', async () => {
		const { fetchFn, now } = setup();
		await ready();
		last().drop();
		await vi.advanceTimersByTimeAsync(1_000);
		fetchFn.mockImplementation(async () => new Response('{}', { status: 401 }));
		last().drop();
		await vi.advanceTimersByTimeAsync(0);
		expect(now().status).toBe('gone');
	});

	it('묻지 못하면(네트워크) 계속 다시 붙는다', async () => {
		const { fetchFn, now } = setup();
		await ready();
		last().drop();
		await vi.advanceTimersByTimeAsync(1_000);
		fetchFn.mockImplementation(async () => {
			throw new TypeError('Failed to fetch');
		});
		const count = FakeSocket.all.length;
		last().drop();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(now().status).toBe('reconnecting');
		expect(FakeSocket.all.length).toBe(count + 1);
	});

	it('교수 화면은 묻지 않고 다시 붙는다', async () => {
		const { fetchFn } = setup({ role: 'professor' });
		await ready();
		last().drop();
		await vi.advanceTimersByTimeAsync(1_000);
		const calls = fetchFn.mock.calls.length;
		last().drop();
		await vi.advanceTimersByTimeAsync(0);
		expect(fetchFn.mock.calls.length).toBe(calls);
	});
});

describe('출석 창 알림 (003 T016)', () => {
	const WINDOW = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:15:00+00:00', closed_at: null };

	it('attendance.updated를 받으면 창 요약과 version을 바로 바꾼다(다시 받지 않는다)', async () => {
		const { now, fetchFn } = setup({ role: 'professor' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.updated', session_id: 5, window: WINDOW, version: 4 });
		expect(now().state?.attendance?.window).toEqual(WINDOW);
		expect(now().state?.session.version).toBe(4);
		// 그다음 넘기기(version 5)가 빠진 것으로 보이지 않는다
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 5 });
		expect(now().state?.current).toEqual({ slide: 3, click: 0 });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('다른 회차의 출석 알림이나 지난 version은 무시한다', async () => {
		const { now } = setup({ role: 'professor' });
		await ready();
		const before = now().state;
		last().push({ type: 'attendance.updated', session_id: 6, window: WINDOW, version: 4 });
		last().push({ type: 'attendance.updated', session_id: 5, window: WINDOW, version: 3 });
		expect(now().state).toBe(before);
	});

	it.each([
		['문자열', 'x'],
		['열림이 참거짓이 아님', { ...WINDOW, open: 'yes' }],
		['연 시각이 없음', { ...WINDOW, opened_at: undefined }],
		['마감 시각이 없음', { ...WINDOW, closes_at: 5 }],
		['닫은 시각이 문자열도 null도 아님', { ...WINDOW, closed_at: 5 }],
		['창이 빠짐', undefined]
	])('형식이 맞지 않는 출석 알림(%s)이면 통째로 다시 받는다', async (_name, window) => {
		const { fetchFn } = setup({ role: 'professor' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.updated', session_id: 5, window, version: 4 });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('학생 화면은 창만 바꾸고 자기 상태는 그대로 둔다', async () => {
		const { now } = setup({
			role: 'student',
			server: { live: { ...structuredClone(LIVE), attendance: { window: null, status: 'present', request: 'none' } } }
		});
		await ready();
		last().push({ type: 'attendance.updated', session_id: 5, window: WINDOW, version: 4 });
		expect(now().state?.attendance).toMatchObject({ window: WINDOW, status: 'present', request: 'none' });
	});

	it('창이 없다는 알림(null)도 그대로 적용한다', async () => {
		const { now } = setup({ role: 'professor' });
		await ready();
		last().push({ type: 'attendance.updated', session_id: 5, window: null, version: 4 });
		expect(now().state?.attendance?.window).toBeNull();
	});
});

describe('출석 수 알림 (003 AC6, T017)', () => {
	it('attendance.tally를 받으면 출석 N / M과 요청 수를 바로 바꾸고 창은 그대로 둔다', async () => {
		const WINDOW = { open: true, opened_at: 'a', closes_at: 'b', closed_at: null };
		const { now, fetchFn } = setup({
			role: 'professor',
			server: { live: { ...structuredClone(LIVE), attendance: { window: WINDOW, present: 1, roster: 40, pending: 0 } } }
		});
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.tally', session_id: 5, present: 2, roster: 40, pending: 3 });
		expect(now().state?.attendance).toEqual({ window: WINDOW, present: 2, roster: 40, pending: 3 });
		expect(now().state?.session.version).toBe(3); // version과 상관없다
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('다른 회차의 수나 형식이 맞지 않는 수는 무시한다', async () => {
		const window = { open: true, opened_at: 'a', closes_at: 'b', closed_at: null };
		const { now } = setup({
			role: 'professor',
			server: { live: { ...structuredClone(LIVE), attendance: { window, present: 1, roster: 40, pending: 0 } } }
		});
		await ready();
		const before = now().state;
		last().push({ type: 'attendance.tally', session_id: 6, present: 2, roster: 40, pending: 0 });
		last().push({ type: 'attendance.tally', session_id: 5, present: '2', roster: 40, pending: 0 });
		last().push({ type: 'attendance.tally', session_id: 5, present: 2, roster: '40', pending: 0 });
		last().push({ type: 'attendance.tally', session_id: 5, present: 2, roster: 40, pending: null });
		expect(now().state).toBe(before);
	});

	it('출석 정보가 없는 상태에 수가 오면 창을 지어내지 않고 통째로 다시 받는다', async () => {
		const { now, fetchFn } = setup({ role: 'professor' }); // LIVE에는 attendance가 없다
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.tally', session_id: 5, present: 2, roster: 40, pending: 0 });
		expect(now().state?.attendance).toBeUndefined();
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다시 받는 중에 온 수는 받은 상태 위에 적용한다(더 오래된 수로 덮이지 않는다)', async () => {
		const WINDOW = { open: true, opened_at: 'a', closes_at: 'b', closed_at: null };
		const { now, server } = setup({
			role: 'professor',
			server: { live: { ...structuredClone(LIVE), attendance: { window: WINDOW, present: 1, roster: 40, pending: 0 } } }
		});
		await ready();
		last().push({ type: 'session.updated', session_id: 5 }); // 다시 받기 시작(받는 상태는 아직 1명)
		last().push({ type: 'attendance.tally', session_id: 5, present: 2, roster: 40, pending: 0 });
		await vi.runAllTimersAsync();
		expect(server.live.attendance?.present).toBe(1);
		expect(now().state?.attendance?.present).toBe(2);
	});
});

describe('학생 자기 출석 알림 (003 T020)', () => {
	const WINDOW = { open: true, opened_at: 'a', closes_at: 'b', closed_at: null };
	const withMine = () =>
		setup({
			role: 'student',
			server: { live: { ...structuredClone(LIVE), attendance: { window: WINDOW, status: 'absent', request: 'none' } } }
		});

	it('attendance.mine을 받으면 내 상태와 요청 상태를 바로 바꾼다(창은 그대로, 다시 받지 않는다)', async () => {
		const { now, fetchFn } = withMine();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.mine', session_id: 5, status: 'manual', request: 'approved' });
		expect(now().state?.attendance).toEqual({ window: WINDOW, status: 'manual', request: 'approved' });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('다른 회차나 형식이 맞지 않는 알림은 무시한다', async () => {
		const { now } = withMine();
		await ready();
		const before = now().state;
		last().push({ type: 'attendance.mine', session_id: 6, status: 'present', request: 'none' });
		last().push({ type: 'attendance.mine', session_id: 5, status: 1, request: 'none' });
		last().push({ type: 'attendance.mine', session_id: 5, status: 'present', request: null });
		expect(now().state).toBe(before);
	});

	it('출석 정보가 없는 상태에 오면 통째로 다시 받는다', async () => {
		const { fetchFn } = setup({ role: 'student' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'attendance.mine', session_id: 5, status: 'present', request: 'none' });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다시 받는 중에 온 알림은 받은 상태 위에 적용한다', async () => {
		const { now } = withMine();
		await ready();
		last().push({ type: 'session.updated', session_id: 5 });
		last().push({ type: 'attendance.mine', session_id: 5, status: 'present', request: 'none' });
		await vi.runAllTimersAsync();
		expect(now().state?.attendance?.status).toBe('present');
	});
});

describe('채팅 (004 T014)', () => {
	const at = (s: number) => `2026-03-01T09:00:${String(s).padStart(2, '0')}+00:00`;
	const msg = (id: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
		id,
		author: 'student',
		nickname: `학생${id}`,
		body: `글${id}`,
		at: at(id),
		...extra
	});
	const CHAT = { read_only: false, on_projector: false, messages: [msg(1), msg(3)], server_now: at(10) };
	const withChat = (role: 'professor' | 'projector' | 'student' = 'student', chat: Record<string, unknown> = CHAT) =>
		setup({ role, server: { live: { ...structuredClone(LIVE), chat: structuredClone(chat) } as LiveState } });
	const ids = (s: ClassSnapshot) => s.state?.chat?.messages.map((m) => m.id);

	it('live.chat을 받는다', async () => {
		const { now } = withChat();
		await ready();
		expect(now().state?.chat).toEqual(CHAT);
	});

	it('chat.message는 번호 순서 자리에 넣고 version을 바꾸지 않는다(다시 받지 않는다)', async () => {
		const { now, fetchFn } = withChat();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		expect(ids(now())).toEqual([1, 2, 3]);
		expect(now().state?.session.version).toBe(3);
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('같은 번호의 글은 한 번만 들어가고, 내 글이면 mine을 지킨다(복원 포함)', async () => {
		const mine = { ...CHAT, messages: [msg(1), { id: 2, hidden: true, mine: true } as ChatMessage] };
		const { now } = withChat('student', mine);
		await ready();
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		expect(now().state?.chat?.messages).toEqual([msg(1), { ...msg(2), mine: true }]);
	});

	it('chat.hidden: 학생은 남의 글을 빼고 내 글은 숨김 항목으로 바꾼다', async () => {
		const mine = { ...CHAT, messages: [msg(1, { mine: true }), msg(3)] };
		const { now } = withChat('student', mine);
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 3 });
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 1 });
		expect(now().state?.chat?.messages).toEqual([{ id: 1, hidden: true, mine: true }]);
	});

	it('chat.hidden: 프로젝터는 뺀다', async () => {
		const { now } = withChat('projector');
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 1 });
		expect(ids(now())).toEqual([3]);
	});

	it('chat.hidden: 교수는 숨김 표시로 바꾸고, 모르는 글이면 통째로 다시 받는다', async () => {
		const prof = { ...CHAT, messages: [msg(1, { hidden: false, pending_until: at(6) })] };
		const { now, fetchFn } = withChat('professor', prof);
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 1 });
		expect(now().state?.chat?.messages[0].hidden).toBe(true);
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 99 });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('chat.created는 교수 화면만 반영한다(대기 중 글, 공개 전 복원)', async () => {
		const prof = { ...CHAT, messages: [msg(1, { hidden: true, pending_until: at(6) })] };
		const { now } = withChat('professor', prof);
		await ready();
		last().push({ type: 'chat.created', session_id: 5, message: msg(1, { hidden: false, pending_until: at(6) }) });
		last().push({ type: 'chat.created', session_id: 5, message: msg(4, { hidden: false, pending_until: at(9) }) });
		expect(now().state?.chat?.messages).toEqual([
			msg(1, { hidden: false, pending_until: at(6) }),
			msg(4, { hidden: false, pending_until: at(9) })
		]);
	});

	it('학생·프로젝터는 chat.created를 무시한다', async () => {
		for (const role of ['student', 'projector'] as const) {
			FakeSocket.all = [];
			const { now } = withChat(role);
			await ready();
			const before = now().state;
			last().push({ type: 'chat.created', session_id: 5, message: msg(2) });
			expect(now().state).toBe(before);
		}
	});

	it('chat.settings는 바로 다음 version이면 적용하고 낡은 것은 버린다', async () => {
		const { now } = withChat();
		await ready();
		last().push({ type: 'chat.settings', session_id: 5, read_only: true, on_projector: true, version: 4 });
		expect(now().state?.chat).toMatchObject({ read_only: true, on_projector: true });
		expect(now().state?.session.version).toBe(4);
		last().push({ type: 'chat.settings', session_id: 5, read_only: false, on_projector: false, version: 4 });
		last().push({ type: 'chat.settings', session_id: 5, read_only: false, on_projector: false, version: 2 });
		expect(now().state?.chat).toMatchObject({ read_only: true, on_projector: true });
	});

	it('chat.settings가 version을 건너뛰면 통째로 다시 받는다', async () => {
		const { fetchFn } = withChat();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.settings', session_id: 5, read_only: true, on_projector: false, version: 6 });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('형식이 맞지 않는 설정은 통째로 다시 받는다', async () => {
		const { now, fetchFn } = withChat();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.settings', session_id: 5, read_only: 'yes', on_projector: false, version: 4 });
		expect(now().state?.chat?.read_only).toBe(false);
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다른 회차의 채팅 알림은 무시한다', async () => {
		const { now } = withChat();
		await ready();
		const before = now().state;
		last().push({ type: 'chat.message', session_id: 6, message: msg(2) });
		last().push({ type: 'chat.hidden', session_id: 6, message_id: 1 });
		last().push({ type: 'chat.settings', session_id: 6, read_only: true, on_projector: true, version: 4 });
		expect(now().state).toBe(before);
	});

	it.each([
		['message 없음', { type: 'chat.message', session_id: 5 }],
		['message가 문자열', { type: 'chat.message', session_id: 5, message: '글' }],
		['번호가 문자열', { type: 'chat.message', session_id: 5, message: { id: '3', body: '번호 문자열' } }],
		['교수에게 번호 없는 chat.created', { type: 'chat.created', session_id: 5, message: { body: 'x' } }],
		['숨김 번호가 문자열', { type: 'chat.hidden', session_id: 5, message_id: '1' }],
		['숨김 번호 없음', { type: 'chat.hidden', session_id: 5 }]
	])('형식이 맞지 않는 글 알림(%s)은 넣지 않고 통째로 다시 받는다', async (_name, event) => {
		const { now, fetchFn } = withChat('professor');
		await ready();
		const before = now().state;
		const calls = fetchFn.mock.calls.length;
		last().push(event);
		expect(now().state).toBe(before);
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('채팅 정보가 없는 상태에 오면 통째로 다시 받는다', async () => {
		const { fetchFn } = setup({ role: 'student' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		await vi.runAllTimersAsync();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('resync를 받으면 채팅 목록을 통째로 바꿔 끼운다', async () => {
		const { now, server } = withChat();
		await ready();
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		(server.live as LiveState).chat = { read_only: true, on_projector: false, messages: [msg(3)] };
		last().push({ type: 'resync' });
		await vi.runAllTimersAsync();
		expect(now().state?.chat).toEqual({ read_only: true, on_projector: false, messages: [msg(3)] });
	});

	it('다시 연결되면 채팅 목록을 통째로 바꿔 끼운다(끊긴 동안 놓친 글·숨김, C12)', async () => {
		const { now, server } = withChat();
		await ready();
		last().drop();
		(server.live as LiveState).chat = { read_only: false, on_projector: false, messages: [msg(3), msg(5)] };
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		await ready();
		expect(ids(now())).toEqual([3, 5]);
	});

	it('다시 받는 중에 온 채팅 알림은 받은 상태 위에 적용한다', async () => {
		const { now } = withChat();
		await ready();
		last().push({ type: 'session.updated', session_id: 5 });
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 1 });
		await vi.runAllTimersAsync();
		expect(ids(now())).toEqual([2, 3]);
	});

	it('프로젝터는 live를 ?role=projector로 받는다(공개 보기: 숨긴 글·대기 글 없음, AC21)', async () => {
		const { fetchFn } = withChat('projector');
		await ready();
		const urls = fetchFn.mock.calls.map((c) => String(c[0]));
		expect(urls).toContain('/api/class/7/sessions/5/live?role=projector');
		expect(urls.filter((u) => u.includes('/live') && !u.endsWith('?role=projector'))).toEqual([]);
	});

	it('교수·학생의 live 주소에는 role을 붙이지 않는다', async () => {
		for (const role of ['professor', 'student'] as const) {
			FakeSocket.all = [];
			const { fetchFn } = withChat(role);
			await ready();
			expect(fetchFn.mock.calls.map((c) => String(c[0]))).toContain('/api/class/7/sessions/5/live');
		}
	});

	it('putChat: 다시 받는 중에 온 응답은 받은 상태 위에 넣는다(옛 스냅숏에 덮여 사라지지 않는다)', async () => {
		const { now, live } = withChat('student', { ...CHAT, messages: [] });
		await ready();
		last().push({ type: 'session.updated', session_id: 5 }); // 다시 받기 시작. 받은 목록에는 새 글이 없다
		live.putChat(5, msg(4, { mine: true, pending_until: at(9) }));
		await vi.runAllTimersAsync();
		expect(now().state?.chat?.messages).toEqual([msg(4, { mine: true, pending_until: at(9) })]);
		last().push({ type: 'chat.message', session_id: 5, message: msg(4) });
		expect(now().state?.chat?.messages).toEqual([msg(4, { mine: true })]); // 공개된 뒤에도 내 글
	});

	it('putChat: 이미 있는 글은 늦게 온 응답으로 덮지 않는다(공개 알림이 먼저 옴)', async () => {
		const { now, live } = withChat('student', { ...CHAT, messages: [] });
		await ready();
		live.putChat(5, msg(4, { mine: true, pending_until: at(9) }));
		last().push({ type: 'chat.message', session_id: 5, message: msg(4) });
		live.putChat(5, msg(4, { mine: true, pending_until: at(9) })); // 같은 키 다시 보내기의 늦은 응답
		expect(now().state?.chat?.messages).toEqual([msg(4, { mine: true })]);
	});

	it('putChat: 응답보다 숨김 알림이 먼저 왔으면 내 글을 숨김 항목으로 넣는다(AC17)', async () => {
		const { now, live } = withChat('student', { ...CHAT, messages: [] });
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 4 });
		live.putChat(5, msg(4, { mine: true, pending_until: at(9) }));
		expect(now().state?.chat?.messages).toEqual([{ id: 4, hidden: true, mine: true }]);
	});

	it('putChat: 숨김 뒤 복원 알림까지 왔으면 숨김으로 넣지 않는다', async () => {
		const { now, live } = withChat('student', { ...CHAT, messages: [] });
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 4 });
		last().push({ type: 'chat.message', session_id: 5, message: msg(4) });
		live.putChat(5, msg(4, { mine: true, pending_until: at(9) }));
		expect(now().state?.chat?.messages).toEqual([msg(4, { mine: true })]);
	});

	it('putChat: 보내기 응답의 글을 같은 규칙으로 넣는다(알림이 먼저 와도 한 번만)', async () => {
		const { now, live } = withChat('professor', { ...CHAT, messages: [] });
		await ready();
		const post: ChatMessage = { id: 2, author: 'professor', body: '공지', at: at(2) };
		last().push({ type: 'chat.message', session_id: 5, message: post });
		live.putChat(5, post);
		live.putChat(6, { ...post, id: 8 }); // 다른 회차의 응답은 넣지 않는다
		expect(now().state?.chat?.messages).toEqual([post]);
	});
});
