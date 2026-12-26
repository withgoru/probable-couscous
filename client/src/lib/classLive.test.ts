import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from './chat';
import {
	classSocketUrl,
	connectClass,
	HEARTBEAT_TIMEOUT_MS,
	MINE_JITTER_MS,
	RETRY_DELAYS,
	type ClassSnapshot,
	type LiveState
} from './classLive';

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

type Server = {
	sessions: { live_session_id: number | null; items?: { id: number; status: string }[] };
	live: LiveState;
	fail?: number;
	/** 004 이전 글(`chat/older`). 없으면 404. */
	older?: (url: string) => Response | Promise<Response>;
};

function fakeFetch(server: Server) {
	return vi.fn(async (url: string) => {
		if (server.fail) {
			server.fail -= 1;
			return new Response(JSON.stringify({ detail: '잠시 뒤 다시' }), { status: 503 });
		}
		if (url === '/api/class/7/sessions') return Response.json({ items: [], ...server.sessions });
		if (url.includes('/chat/older')) return server.older ? server.older(url) : new Response('{}', { status: 404 });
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

function setup(options: { role?: 'professor' | 'projector' | 'student' | 'assistant'; sessionId?: number | null; server?: Partial<Server>; onEvent?: (e: Record<string, unknown>) => void; gotoTimeoutMs?: number; heartbeatTimeoutMs?: number } = {}) {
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
		onEvent: options.onEvent,
		gotoTimeoutMs: options.gotoTimeoutMs,
		heartbeatTimeoutMs: options.heartbeatTimeoutMs
	});
	const unsubscribe = live.subscribe((s) => snapshots.push(s));
	const now = () => snapshots[snapshots.length - 1];
	return { server, fetchFn, doc, live, now, snapshots, unsubscribe };
}

/** fetch 마이크로태스크만 비운다. 45초 watchdog 타이머를 건드리지 않는다. */
async function flush() {
	await vi.advanceTimersByTimeAsync(0);
}

/** 연결이 열리고 `ready`를 받은 뒤 상태를 다 받을 때까지. */
async function ready(socket = last()) {
	socket.push({ type: 'ready', role: 'student' });
	await flush();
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
		await flush();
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
		await flush();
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
		await flush();
		expect(fetchFn).toHaveBeenCalledTimes(4);
	});

	it('회차 상태가 바뀌면 다시 받는다(수업 시작·종료, AC23, AC38)', async () => {
		const { fetchFn, server, now } = setup({ server: { sessions: { live_session_id: null } } });
		await ready();
		server.sessions = { live_session_id: 5 };
		last().push({ type: 'session.updated', session_id: 5, status: 'live', version: 1 });
		await flush();
		expect(fetchFn).toHaveBeenCalledTimes(3);
		expect(now().state?.session.status).toBe('live');
	});

	it('불러오는 동안 온 발행은 받은 뒤에 차례로 적용한다', async () => {
		const { now } = setup();
		last().push({ type: 'ready', role: 'student' });
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 4 });
		await flush();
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
		await flush();
		expect(fetchFn).toHaveBeenCalledTimes(4);
	});

	it('화면이 다시 보이면 통째로 다시 받는다(휴대폰 화면을 껐다 켬)', async () => {
		const { fetchFn, doc } = setup();
		await ready();
		doc.show();
		await flush();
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

describe('넘기기 응답 시간 제한', () => {
	it('10초 안에 ack가 없으면 timeout으로 실패하고, 늦은 ack는 무시한다', async () => {
		const { live } = setup({ role: 'professor' });
		await ready();
		const settled = vi.fn();
		const done = live.goto({ slide: 3, click: 0 });
		done.then(settled, settled);
		const sent = last().sent[0] as { req: string };
		await vi.advanceTimersByTimeAsync(9_999);
		expect(settled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		await expect(done).rejects.toMatchObject({ reason: 'timeout' });
		last().push({ type: 'ack', req: sent.req, version: 4 });
		expect(settled).toHaveBeenCalledTimes(1);
	});

	it('제한 시간은 gotoTimeoutMs로 바꾼다', async () => {
		const { live } = setup({ role: 'professor', gotoTimeoutMs: 500 });
		await ready();
		const done = live.goto({ slide: 3, click: 0 });
		const failed = expect(done).rejects.toMatchObject({ reason: 'timeout' });
		await vi.advanceTimersByTimeAsync(500);
		await failed;
	});

	it.each(['ack', 'error', 'close', 'stop'])('%s로 끝나면 타이머를 남기지 않는다', async (how) => {
		const { live } = setup({ role: 'professor' });
		await ready();
		const done = live.goto({ slide: 3, click: 0 }).catch(() => {});
		const sent = last().sent[0] as { req: string };
		expect(vi.getTimerCount()).toBe(2); // goto + heartbeat watchdog
		if (how === 'ack') last().push({ type: 'ack', req: sent.req, version: 4 });
		if (how === 'error') last().push({ type: 'error', req: sent.req, reason: 'not_live', message: 'x' });
		if (how === 'close') last().drop();
		if (how === 'stop') live.stop();
		await done;
		// ack·error는 watchdog 하나, close는 다시 붙기 타이머 하나가 남고 stop은 모두 정리한다
		expect(vi.getTimerCount()).toBe(how === 'stop' ? 0 : 1);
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
		await flush();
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
		await flush();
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
		await flush();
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
		await flush();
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
		await flush();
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
		await flush();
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
		await flush();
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
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다시 받는 중에 온 알림은 받은 상태 위에 적용한다', async () => {
		const { now } = withMine();
		await ready();
		last().push({ type: 'session.updated', session_id: 5 });
		last().push({ type: 'attendance.mine', session_id: 5, status: 'present', request: 'none' });
		await flush();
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
	const CHAT = { mode: 'free', on_projector: false, messages: [msg(1), msg(3)], server_now: at(10) };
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
		await flush();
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
		await flush();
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
		last().push({ type: 'chat.settings', session_id: 5, mode: 'read_only', on_projector: true, version: 4 });
		expect(now().state?.chat).toMatchObject({ mode: 'read_only', on_projector: true });
		expect(now().state?.session.version).toBe(4);
		last().push({ type: 'chat.settings', session_id: 5, mode: 'free', on_projector: false, version: 4 });
		last().push({ type: 'chat.settings', session_id: 5, mode: 'free', on_projector: false, version: 2 });
		expect(now().state?.chat).toMatchObject({ mode: 'read_only', on_projector: true });
	});

	it('chat.settings가 version을 건너뛰면 통째로 다시 받는다', async () => {
		const { fetchFn } = withChat();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.settings', session_id: 5, mode: 'read_only', on_projector: false, version: 6 });
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('형식이 맞지 않는 설정은 통째로 다시 받는다', async () => {
		const { now, fetchFn } = withChat();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.settings', session_id: 5, mode: 'paused', on_projector: false, version: 4 });
		expect(now().state?.chat?.mode).toBe('free');
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다른 회차의 채팅 알림은 무시한다', async () => {
		const { now } = withChat();
		await ready();
		const before = now().state;
		last().push({ type: 'chat.message', session_id: 6, message: msg(2) });
		last().push({ type: 'chat.hidden', session_id: 6, message_id: 1 });
		last().push({ type: 'chat.settings', session_id: 6, mode: 'read_only', on_projector: true, version: 4 });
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
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('채팅 정보가 없는 상태에 오면 통째로 다시 받는다', async () => {
		const { fetchFn } = setup({ role: 'student' });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('resync를 받으면 채팅 목록을 통째로 바꿔 끼운다', async () => {
		const { now, server } = withChat();
		await ready();
		last().push({ type: 'chat.message', session_id: 5, message: msg(2) });
		(server.live as LiveState).chat = { mode: 'read_only', on_projector: false, messages: [msg(3)] };
		last().push({ type: 'resync' });
		await flush();
		expect(now().state?.chat).toEqual({ mode: 'read_only', on_projector: false, messages: [msg(3)] });
	});

	it('다시 연결되면 채팅 목록을 통째로 바꿔 끼운다(끊긴 동안 놓친 글·숨김, C12)', async () => {
		const { now, server } = withChat();
		await ready();
		last().drop();
		(server.live as LiveState).chat = { mode: 'free', on_projector: false, messages: [msg(3), msg(5)] };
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
		await flush();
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
		await flush();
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

describe('최근 30개와 이전 글 (004 T031)', () => {
	const at = '2026-03-01T09:00:00+00:00';
	const msg = (id: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
		id,
		author: 'student',
		nickname: `학생${id}`,
		body: `글${id}`,
		at,
		...extra
	});
	const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => from + k);
	const chatOf = (list: number[], has_more: boolean) => ({
		mode: 'free',
		on_projector: false,
		messages: list.map((id) => msg(id)),
		has_more,
		server_now: at
	});
	const ids = (s: ClassSnapshot) => s.state?.chat?.messages.map((m) => m.id);
	/** 응답을 직접 풀어 주는 이전 글 서버. 요청 주소를 모은다. */
	function olderServer() {
		const asked: string[] = [];
		const answers: ((r: Response) => void)[] = [];
		const older = (url: string) => {
			asked.push(url);
			return new Promise<Response>((resolve) => answers.push(resolve));
		};
		const answer = (body: unknown, status = 200) => answers.shift()!(Response.json(body, { status }));
		return { asked, older, answer };
	}
	const withRecent = (role: 'professor' | 'projector' | 'student' = 'student', has_more = true) => {
		const remote = olderServer();
		const ctx = setup({
			role,
			server: { live: { ...structuredClone(LIVE), chat: chatOf(range(41, 70), has_more) } as LiveState, older: remote.older }
		});
		return { ...ctx, remote };
	};

	it('다시 받으면 목록이 받은 30개와 has_more로 바뀐다(쌓인 글과 더 본 글은 버린다, AC34)', async () => {
		const { now, server, live, remote } = withRecent();
		await ready();
		for (const id of range(71, 80)) last().push({ type: 'chat.message', session_id: 5, message: msg(id) });
		const loading = live.loadOlder();
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await loading;
		expect(now().state?.chat?.messages).toHaveLength(70);
		server.live = { ...structuredClone(LIVE), chat: chatOf(range(51, 80), true) } as LiveState;
		last().push({ type: 'resync' });
		await flush();
		expect(ids(now())).toEqual(range(51, 80));
		expect(now().state?.chat?.has_more).toBe(true);
	});

	it('새 글 알림은 30개를 넘어도 쌓이고 줄지 않는다(AC35)', async () => {
		const { now } = withRecent();
		await ready();
		for (const id of range(71, 100)) last().push({ type: 'chat.message', session_id: 5, message: msg(id) });
		expect(ids(now())).toEqual(range(41, 100));
	});

	it('더 오래된 글이 남아 있으면 경계보다 오래된 글의 복원 알림은 넣지 않는다(학생·프로젝터)', async () => {
		for (const role of ['student', 'projector'] as const) {
			FakeSocket.all = [];
			const { now } = withRecent(role);
			await ready();
			last().push({ type: 'chat.message', session_id: 5, message: msg(12) });
			expect(ids(now())).toEqual(range(41, 70));
			last().push({ type: 'chat.message', session_id: 5, message: msg(45) });
			expect(ids(now())).toEqual(range(41, 70)); // 이미 있는 글은 그 자리에서 바뀐다
		}
	});

	it('교수 화면은 모든 글이라 오래된 글의 복원도 자리에 넣는다(AC12)', async () => {
		const { now } = withRecent('professor', false);
		await ready();
		last().push({ type: 'chat.message', session_id: 5, message: msg(12, { hidden: false }) });
		expect(ids(now())?.[0]).toBe(12);
	});

	it('loadOlder: 가장 작은 번호를 경계로 받아 위에 붙이고 has_more를 바꾼다', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		const loading = live.loadOlder();
		expect(remote.asked).toEqual(['/api/class/7/sessions/5/chat/older?before=41']);
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await expect(loading).resolves.toBe('loaded');
		expect(ids(now())).toEqual(range(11, 70));
		expect(now().state?.chat?.has_more).toBe(true);
		const next = live.loadOlder();
		expect(remote.asked.at(-1)).toBe('/api/class/7/sessions/5/chat/older?before=11');
		remote.answer({ messages: range(1, 10).map((id) => msg(id)), has_more: false });
		await next;
		expect(ids(now())).toEqual(range(1, 70));
		expect(now().state?.chat?.has_more).toBe(false);
	});

	it('loadOlder: 불러오는 중에 다시 부르면 같은 요청을 기다린다(두 번 요청하지 않음)', async () => {
		const { live, remote } = withRecent();
		await ready();
		const first = live.loadOlder();
		const second = live.loadOlder();
		expect(remote.asked).toHaveLength(1);
		remote.answer({ messages: [msg(40)], has_more: false });
		await expect(Promise.all([first, second])).resolves.toEqual(['loaded', 'loaded']);
	});

	it('loadOlder: 붙이기 바로 전에만 알린다(화면이 그 순간만 낭독을 끈다, 위험 10, T032 리뷰)', async () => {
		const { now, live, remote, snapshots } = withRecent();
		await ready();
		const seen: (number[] | undefined)[] = [];
		const beforeMerge = vi.fn(() => seen.push(ids(now())));
		const loading = live.loadOlder(beforeMerge);
		await Promise.resolve();
		expect(beforeMerge).not.toHaveBeenCalled(); // 요청하는 동안은 아니다
		const count = snapshots.length;
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await loading;
		expect(beforeMerge).toHaveBeenCalledTimes(1);
		expect(seen).toEqual([range(41, 70)]); // 붙이기 전의 목록에서 불렸다
		expect(snapshots.length).toBe(count + 1);
		expect(ids(now())).toEqual(range(11, 70));
	});

	it('loadOlder: 실패하거나 버린 응답이면 붙이기 전 알림이 없다', async () => {
		const { live, remote, server } = withRecent();
		await ready();
		const beforeMerge = vi.fn();
		const failing = live.loadOlder(beforeMerge);
		remote.answer({ detail: '잠시 뒤 다시' }, 503);
		await expect(failing).rejects.toThrow();
		const stale = live.loadOlder(beforeMerge);
		server.live = { ...structuredClone(LIVE), chat: chatOf(range(51, 80), true) } as LiveState;
		last().push({ type: 'resync' });
		await flush();
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await expect(stale).resolves.toBe('stale');
		expect(beforeMerge).not.toHaveBeenCalled();
	});

	it('loadOlder: 실패하면 목록을 그대로 두고 실패를 알린다. 다시 부르면 같은 경계로 요청한다', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		const before = now().state?.chat;
		const failing = live.loadOlder();
		remote.answer({ detail: '잠시 뒤 다시' }, 503);
		await expect(failing).rejects.toThrow();
		expect(now().state?.chat).toEqual(before);
		const again = live.loadOlder();
		expect(remote.asked).toEqual([
			'/api/class/7/sessions/5/chat/older?before=41',
			'/api/class/7/sessions/5/chat/older?before=41'
		]);
		remote.answer({ messages: [msg(40), msg(41)], has_more: false });
		await again;
		expect(ids(now())).toEqual(range(40, 70)); // 41은 한 번만
	});

	it('loadOlder: 불러오는 사이 다시 받았으면 늦게 온 응답은 버린다', async () => {
		const { now, live, remote, server } = withRecent();
		await ready();
		const loading = live.loadOlder();
		server.live = { ...structuredClone(LIVE), chat: chatOf(range(51, 80), true) } as LiveState;
		last().push({ type: 'resync' });
		await flush();
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await expect(loading).resolves.toBe('stale');
		expect(ids(now())).toEqual(range(51, 80));
	});

	it('loadOlder: 불러오는 사이 온 숨김·복원 알림도 붙인 글에 반영된다(AC34)', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		const loading = live.loadOlder();
		// 서버는 숨김·복원 전에 쪽을 읽었고(30은 보이고 33은 숨겨진 채), 알림이 응답보다 먼저 왔다
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 30 });
		last().push({ type: 'chat.message', session_id: 5, message: msg(33) });
		last().push({ type: 'chat.message', session_id: 5, message: msg(25) }); // 새 경계 밖: 다음 쪽에서 온다
		const page = range(26, 40).filter((id) => id !== 33);
		remote.answer({ messages: page.map((id) => msg(id)), has_more: true });
		await loading;
		expect(ids(now())).toEqual([...range(26, 29), ...range(31, 70)]);
	});

	it('loadOlder: 붙인 뒤 온 숨김 알림도 반영된다(내 글은 숨김 항목)', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		const loading = live.loadOlder();
		remote.answer({ messages: [msg(38), msg(39, { mine: true }), msg(40)], has_more: false });
		await loading;
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 38 });
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 39 });
		expect(now().state?.chat?.messages.slice(0, 2)).toEqual([{ id: 39, hidden: true, mine: true }, msg(40)]);
	});

	it('loadOlder: 더 볼 글이 없거나 채팅을 모르면 요청하지 않는다', async () => {
		const { live, remote } = withRecent('student', false);
		await ready();
		await expect(live.loadOlder()).resolves.toBe('none');
		expect(remote.asked).toEqual([]);
	});

	it('처음 열 때와 다시 연결될 때도 받은 목록의 경계를 정한다', async () => {
		const { now, live, remote, server } = withRecent();
		await ready();
		expect(now().state?.chat?.floor).toBe(41);
		server.live = { ...structuredClone(LIVE), chat: chatOf(range(61, 90), true) } as LiveState;
		last().close();
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		await ready();
		expect(ids(now())).toEqual(range(61, 90));
		live.loadOlder();
		expect(remote.asked.at(-1)).toBe('/api/class/7/sessions/5/chat/older?before=61');
	});

	it('숨김으로 목록이 비어도 더 보기는 같은 경계로 요청한다(리뷰)', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		for (const id of range(41, 70)) last().push({ type: 'chat.hidden', session_id: 5, message_id: id });
		expect(ids(now())).toEqual([]);
		last().push({ type: 'chat.message', session_id: 5, message: msg(12) }); // 경계 밖 복원은 넣지 않는다
		expect(ids(now())).toEqual([]);
		last().push({ type: 'chat.message', session_id: 5, message: msg(41) }); // 원래 목록 안의 글 복원은 넣는다
		expect(ids(now())).toEqual([41]);
		const loading = live.loadOlder();
		expect(remote.asked).toEqual(['/api/class/7/sessions/5/chat/older?before=41']);
		remote.answer({ messages: [msg(40)], has_more: false });
		await loading;
		expect(ids(now())).toEqual([40, 41]);
	});

	it('경계를 정할 글이 없으면 요청하지 않는다(서버가 빈 목록에 has_more를 준 경우)', async () => {
		const remote = olderServer();
		const { live } = setup({
			server: { live: { ...structuredClone(LIVE), chat: chatOf([], true) } as LiveState, older: remote.older }
		});
		await ready();
		await expect(live.loadOlder()).resolves.toBe('none');
		expect(remote.asked).toEqual([]);
	});

	it('맨 위 글이 숨김으로 빠져도 더 보기의 경계는 처음 받은 번호다(리뷰)', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		last().push({ type: 'chat.hidden', session_id: 5, message_id: 41 });
		expect(ids(now())?.[0]).toBe(42);
		const loading = live.loadOlder();
		expect(remote.asked).toEqual(['/api/class/7/sessions/5/chat/older?before=41']);
		remote.answer({ messages: [msg(40)], has_more: false });
		await loading;
		expect(ids(now())).toEqual([40, ...range(42, 70)]);
	});

	it('교수 화면은 더 보기를 요청하지 않는다(AC12)', async () => {
		const { live, remote } = withRecent('professor', false);
		await ready();
		await expect(live.loadOlder()).resolves.toBe('none');
		expect(remote.asked).toEqual([]);
	});

	it('다시 받는 중에 온 응답은 붙이지 않는다(리뷰)', async () => {
		const { now, live, remote, server, fetchFn } = withRecent();
		await ready();
		const loading = live.loadOlder();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const real = fetchFn.getMockImplementation()!;
		fetchFn.mockImplementation(async (url: string) => {
			if (url.includes('/live')) await gate;
			return real(url);
		});
		server.live = { ...structuredClone(LIVE), chat: chatOf(range(51, 80), true) } as LiveState;
		last().push({ type: 'resync' });
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await expect(loading).resolves.toBe('stale');
		expect(ids(now())).toEqual(range(41, 70));
		release();
		await flush();
		expect(ids(now())).toEqual(range(51, 80));
	});

	it('경계 밖이 된 내 글 보내기 응답은 넣지 않는다(리뷰)', async () => {
		const { now, live } = withRecent();
		await ready();
		live.putChat(5, msg(12, { mine: true, pending_until: at }));
		expect(ids(now())).toEqual(range(41, 70));
		live.putChat(5, msg(71, { mine: true, pending_until: at }));
		expect(ids(now())?.at(-1)).toBe(71);
	});

	it('더 보기 중에 새 글이 와도 아래에 한 번만 있다(위험 11)', async () => {
		const { now, live, remote } = withRecent();
		await ready();
		const loading = live.loadOlder();
		last().push({ type: 'chat.message', session_id: 5, message: msg(71) });
		last().push({ type: 'chat.message', session_id: 5, message: msg(72) });
		remote.answer({ messages: range(11, 40).map((id) => msg(id)), has_more: true });
		await loading;
		expect(ids(now())).toEqual(range(11, 72));
	});

	it('불러오는 중에 연결을 멈추면 응답을 버린다', async () => {
		const { live, remote } = withRecent();
		await ready();
		const loading = live.loadOlder();
		live.stop();
		remote.answer({ messages: [msg(40)], has_more: false });
		await expect(loading).resolves.toBe('stale');
	});

	it('더 보기 경계는 seq를 쓰고, 불러오는 중 승인으로 큰 seq가 오면 맨 아래에 남는다 (007 T005)', async () => {
		const withSeq = (id: number, seq: number): ChatMessage => ({ ...msg(id), seq });
		const remote = olderServer();
		const { now, live } = setup({
			server: {
				live: {
					...structuredClone(LIVE),
					chat: {
						mode: 'free',
						on_projector: false,
						messages: [withSeq(10, 41), withSeq(11, 50)],
						has_more: true,
						server_now: at
					}
				} as LiveState,
				older: remote.older
			}
		});
		await ready();
		expect(now().state?.chat?.floor).toBe(41);
		const loading = live.loadOlder();
		expect(remote.asked).toEqual(['/api/class/7/sessions/5/chat/older?before=41']);
		// 더 보기를 읽는 사이에 글 2가 seq=60으로 승인되어 맨 아래에 도착했다
		last().push({ type: 'chat.message', session_id: 5, message: withSeq(2, 60) });
		remote.answer({ messages: [withSeq(2, 20), withSeq(9, 30)], has_more: false });
		await loading;
		expect(now().state?.chat?.messages.map((m) => [m.id, m.seq])).toEqual([
			[9, 30],
			[10, 41],
			[11, 50],
			[2, 60]
		]);
	});
});

// --- 005 퀴즈(T014) -------------------------------------------------------------------------------

describe('퀴즈 (005 T014)', () => {
	const CHOICES = [
		{ id: 11, label: 'GET' },
		{ id: 12, label: 'POST' }
	];
	const open = (id = 1) => ({ id, kind: 'choice', prompt: '안전한 메서드는?', choices: CHOICES, state: 'open', result_shown: false });
	const studentLive = (shown: unknown) => ({ ...structuredClone(LIVE), quiz: { shown } }) as LiveState;
	const QUIZZES = [
		{ id: 1, kind: 'choice', prompt: '안전한 메서드는?', state: 'open', daily: false, choices: [], result: { total: 0, choices: [], correct_percent: null } },
		{ id: 2, kind: 'short', prompt: '수도는?', state: 'ready', daily: false, choices: [], result: null }
	];
	const profLive = () =>
		({ ...structuredClone(LIVE), quiz: { quizzes: structuredClone(QUIZZES), shown: { id: 1, result_shown: false }, connected: 3 } }) as LiveState;

	it('live의 quiz를 그대로 받고, 다시 받으면 통째로 바뀐다', async () => {
		const { server, now, live } = setup({ server: { live: studentLive({ ...open(), mine: null }) } });
		await ready();
		expect(now().state!.quiz).toEqual({ shown: { ...open(), mine: null } });
		server.live = studentLive(null);
		live.reload();
		await flush();
		expect(now().state!.quiz).toEqual({ shown: null });
	});

	it('quiz.shown은 바로 다음 version만 적용하고, 낡은 것은 버리고, 건너뛰면 다시 받는다', async () => {
		const { now, fetchFn } = setup({ server: { live: studentLive(null) } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: open() });
		expect(now().state!.quiz!.shown).toEqual({ ...open(), mine: null });
		expect(now().state!.session.version).toBe(4);
		last().push({ type: 'quiz.shown', session_id: 5, seq: 19, version: 4, shown: null }); // 낡은 것
		expect(now().state!.quiz!.shown).not.toBeNull();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 22, version: 6, shown: null }); // 하나를 놓쳤다
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('다른 회차의 퀴즈 알림은 버린다(끝난 회차에서 결과 보이기, T011 넘길 것)', async () => {
		const { now } = setup({ server: { live: studentLive(null) } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 6, seq: 20, version: 4, shown: open() });
		expect(now().state!.quiz!.shown).toBeNull();
		expect(now().state!.session.version).toBe(3);
	});

	it('학생: 같은 퀴즈면 내 답을 지키고, 새로 연 퀴즈는 답이 없고, 기억에 없는 마감 퀴즈면 다시 받는다', async () => {
		const mine = { choice_id: 12, text: null };
		const { now, fetchFn } = setup({ server: { live: studentLive({ ...open(), mine }) } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: { ...open(), state: 'closed' } });
		expect(now().state!.quiz!.shown).toMatchObject({ state: 'closed', mine });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: open(2) });
		expect(now().state!.quiz!.shown).toMatchObject({ id: 2, mine: null });
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 22, version: 6, shown: { ...open(3), state: 'closed', result_shown: true } });
		await vi.advanceTimersByTimeAsync(MINE_JITTER_MS);
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls); // 기억에 없는 퀴즈 3
	});

	it('프로젝터: 같은 퀴즈면 응답 인원을 지키고, 새로 연 퀴즈는 0명, quiz.count는 보이는 퀴즈일 때만', async () => {
		const live = { ...structuredClone(LIVE), quiz: { shown: { ...open(), count: 4 } } } as LiveState;
		const { now } = setup({ role: 'projector', server: { live } });
		await ready();
		last().push({ type: 'quiz.count', session_id: 5, quiz_id: 1, n: 7 });
		expect(now().state!.quiz!.shown).toMatchObject({ count: 7 });
		last().push({ type: 'quiz.count', session_id: 5, quiz_id: 9, n: 30 }); // 늦게 온 다른 퀴즈의 수
		last().push({ type: 'quiz.count', session_id: 6, quiz_id: 1, n: 30 }); // 다른 회차
		expect(now().state!.quiz!.shown).toMatchObject({ count: 7 });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: { ...open(), state: 'closed' } });
		expect(now().state!.quiz!.shown).toMatchObject({ state: 'closed', count: 7 });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: open(2) });
		expect(now().state!.quiz!.shown).toMatchObject({ id: 2, count: 0 });
	});

	it('프로젝터: 앞의 카드와 다른 마감 퀴즈의 결과는 뒤따르는 quiz.count로 인원을 안다', async () => {
		const live = { ...structuredClone(LIVE), quiz: { shown: null } } as LiveState;
		const { now } = setup({ role: 'projector', server: { live } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: { ...open(), state: 'closed', result_shown: true } });
		expect(now().state!.quiz!.shown).toMatchObject({ id: 1, count: null });
		last().push({ type: 'quiz.count', session_id: 5, quiz_id: 1, n: 12 });
		expect(now().state!.quiz!.shown).toMatchObject({ count: 12 });
	});

	it('교수: quiz.shown은 보이는 퀴즈 번호와 결과 보임만 바꾼다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: { ...open(2), state: 'closed', result_shown: true } });
		expect(now().state!.quiz).toMatchObject({ shown: { id: 2, result_shown: true }, connected: 3 });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: null });
		expect(now().state!.quiz).toMatchObject({ shown: null });
	});

	it('교수: quiz.list는 마지막으로 받은 seq보다 큰 것만 목록을 통째로 바꾼다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		const closed = [{ ...QUIZZES[0], state: 'closed' }, QUIZZES[1]];
		last().push({ type: 'quiz.list', to: 'professor', session_id: 5, seq: 30, quizzes: closed });
		expect(now().state!.quiz).toMatchObject({ quizzes: closed });
		last().push({ type: 'quiz.list', to: 'professor', session_id: 5, seq: 29, quizzes: QUIZZES }); // 늦게 온 앞의 것
		expect(now().state!.quiz).toMatchObject({ quizzes: closed });
		last().push({ type: 'quiz.list', to: 'professor', session_id: 6, seq: 31, quizzes: [] }); // 다른 회차
		expect(now().state!.quiz).toMatchObject({ quizzes: closed });
	});

	it('교수: quiz.tally는 그 퀴즈의 실제 숫자만 바꾸고 quiz.count는 쓰지 않는다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		const tally = { total: 2, choices: [{ choice_id: 11, count: 2, percent: 100 }], correct_percent: 100 };
		last().push({ type: 'quiz.tally', to: 'professor', session_id: 5, quiz_id: 1, tally });
		last().push({ type: 'quiz.count', to: 'screens', session_id: 5, quiz_id: 1, n: 99 });
		const quiz = now().state!.quiz as { quizzes: { id: number; result: unknown }[] };
		expect(quiz.quizzes.map((q) => q.result)).toEqual([tally, null]);
		expect(now().state!.quiz).not.toHaveProperty('shown.count');
	});

	it('학생은 quiz.tally·quiz.count·quiz.list를 쓰지 않는다(서버도 보내지 않는다)', async () => {
		const { now, fetchFn } = setup({ server: { live: studentLive({ ...open(), mine: null }) } });
		await ready();
		const before = now().state!.quiz;
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.count', session_id: 5, quiz_id: 1, n: 9 });
		last().push({ type: 'quiz.tally', session_id: 5, quiz_id: 1, tally: { total: 9 } });
		last().push({ type: 'quiz.list', session_id: 5, seq: 50, quizzes: [] });
		await flush();
		expect(now().state!.quiz).toEqual(before);
		expect(fetchFn).toHaveBeenCalledTimes(calls);
	});

	it('퀴즈 정보를 모르는 상태에서 퀴즈 알림이 오면 다시 받는다', async () => {
		const { fetchFn } = setup();
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: open() });
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	// --- T014 변이 검사·리뷰 보강 ---

	it('학생: 내린 퀴즈의 결과를 다시 보여도 다시 받지 않고 기억한 내 답을 쓴다(리뷰: 다시 받기 몰림)', async () => {
		const mine = { choice_id: 12, text: null };
		const { now, fetchFn } = setup({ server: { live: studentLive({ ...open(), state: 'closed', result_shown: true, mine }) } });
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: null }); // 내리기
		expect(now().state!.quiz!.shown).toBeNull();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: open(2) });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 22, version: 6, shown: { ...open(2), state: 'closed' } });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 23, version: 7, shown: { ...open(1), state: 'closed', result_shown: true } });
		await flush();
		expect(now().state!.quiz!.shown).toMatchObject({ id: 1, result_shown: true, mine });
		expect(fetchFn).toHaveBeenCalledTimes(calls);
	});

	it('학생: 기억에 없는 마감 퀴즈는 내 답을 비운 채 먼저 그리고, 조금 늦춰 한 번 다시 받는다', async () => {
		const { now, fetchFn, server } = setup({ server: { live: studentLive(null) } });
		await ready();
		const calls = fetchFn.mock.calls.length;
		const closed = { ...open(1), state: 'closed', result_shown: true };
		server.live = studentLive({ ...closed, mine: { choice_id: 11, text: null } });
		server.live.session.version = 4;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: closed });
		expect(now().state!.quiz!.shown).toMatchObject({ id: 1, result_shown: true });
		expect(now().state!.quiz!.shown).not.toHaveProperty('mine');
		expect(fetchFn).toHaveBeenCalledTimes(calls); // 바로 다시 받지 않는다
		await vi.advanceTimersByTimeAsync(MINE_JITTER_MS);
		await flush();
		expect(fetchFn.mock.calls.length).toBe(calls + 2); // sessions + live 한 번
		expect(now().state!.quiz!.shown).toMatchObject({ mine: { choice_id: 11, text: null } });
	});

	it('setMine: 보이는 퀴즈면 화면에 넣고, 기억해 두어 결과를 다시 보일 때 쓴다(T020이 부른다)', async () => {
		const { now, fetchFn, live } = setup({ server: { live: studentLive({ ...open(), mine: null }) } });
		await ready();
		const mine = { choice_id: 11, text: null };
		live.setMine(1, mine);
		expect(now().state!.quiz!.shown).toMatchObject({ mine });
		live.setMine(9, { choice_id: 1, text: null }); // 보이지 않는 퀴즈: 화면은 그대로
		expect(now().state!.quiz!.shown).toMatchObject({ id: 1, mine });
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: null });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: { ...open(), state: 'closed', result_shown: true } });
		await flush();
		expect(now().state!.quiz!.shown).toMatchObject({ mine });
		expect(fetchFn).toHaveBeenCalledTimes(calls);
	});

	it('setMine: 다시 받는 중에 온 답 응답은 늦게 도착한 낡은 live가 덮지 못한다 (T020 리뷰)', async () => {
		const { now, fetchFn, live } = setup({ server: { live: studentLive({ ...open(), mine: null }) } });
		await ready();
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		const real = fetchFn.getMockImplementation()!;
		fetchFn.mockImplementation(async (...args) => {
			if (String(args[0]).includes('/live')) await gate;
			return real(...args);
		});
		live.reload(); // 서버가 답을 기록하기 전의 상태를 읽었다
		const mine = { choice_id: 11, text: null };
		live.setMine(1, mine);
		expect(now().state!.quiz!.shown).toMatchObject({ mine });
		release();
		await flush();
		expect(now().state!.quiz!.shown).toMatchObject({ mine });
		// 기억한 답도 낡은 값으로 바뀌지 않는다
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: null });
		last().push({ type: 'quiz.shown', session_id: 5, seq: 21, version: 5, shown: { ...open(), state: 'closed', result_shown: true } });
		expect(now().state!.quiz!.shown).toMatchObject({ mine });
	});

	it('프로젝터: 카드를 내리면(shown: null) 비운다', async () => {
		const live = { ...structuredClone(LIVE), quiz: { shown: { ...open(), count: 4 } } } as LiveState;
		const { now } = setup({ role: 'projector', server: { live } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: null });
		expect(now().state!.quiz).toEqual({ shown: null });
	});

	it('교수: 결과 보임이 false면 false로 남는다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		last().push({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: { ...open(2), state: 'closed', result_shown: false } });
		expect(now().state!.quiz).toMatchObject({ shown: { id: 2, result_shown: false } });
	});

	it('교수: 단답 tally({total, groups})도 그 퀴즈에 넣는다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		const tally = { total: 2, groups: [{ text: '서울', count: 2 }] };
		last().push({ type: 'quiz.tally', to: 'professor', session_id: 5, quiz_id: 2, tally });
		const quiz = now().state!.quiz as { quizzes: { result: unknown }[] };
		expect(quiz.quizzes[1].result).toEqual(tally);
	});

	it('교수: quiz.list seq는 다시 받아도 되돌리지 않는다(낡은 목록이 받은 목록을 덮지 않는다)', async () => {
		const { now, live } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		last().push({ type: 'quiz.list', to: 'professor', session_id: 5, seq: 30, quizzes: QUIZZES });
		live.reload();
		await flush();
		last().push({ type: 'quiz.list', to: 'professor', session_id: 5, seq: 29, quizzes: [] });
		expect((now().state!.quiz as { quizzes: unknown[] }).quizzes).toHaveLength(2);
	});

	it('다시 받는 중에 온 퀴즈 알림은 받은 상태 위에 적용한다', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		const tally = { total: 1, choices: [{ choice_id: 11, count: 1, percent: 100 }], correct_percent: 100 };
		last().push({ type: 'session.updated', session_id: 5 }); // 다시 받기 시작
		last().push({ type: 'quiz.tally', to: 'professor', session_id: 5, quiz_id: 1, tally });
		await flush();
		expect((now().state!.quiz as { quizzes: { result: unknown }[] }).quizzes[0].result).toEqual(tally);
	});

	it('교수: presence가 오면 접속 M명도 따라 바뀐다(AC9, 리뷰)', async () => {
		const { now } = setup({ role: 'professor', server: { live: profLive() } });
		await ready();
		last().push({ type: 'presence', follow: 10, browse: 2 });
		expect(now().state!.quiz).toMatchObject({ connected: 12 });
		expect(now().presence).toEqual({ follow: 10, browse: 2 });
	});

	describe('모양이 맞지 않는 퀴즈 알림·상태는 다시 받는다', () => {
		const reloads = async (role: 'professor' | 'student', live: LiveState, event: Record<string, unknown>) => {
			const { fetchFn } = setup({ role, server: { live } });
			await ready();
			const calls = fetchFn.mock.calls.length;
			last().push(event);
			await flush();
			return fetchFn.mock.calls.length > calls;
		};
		const shown = (s: unknown) => ({ type: 'quiz.shown', session_id: 5, seq: 20, version: 4, shown: s });

		it('교수인데 퀴즈 정보가 없을 때 quiz.list', async () => {
			expect(await reloads('professor', structuredClone(LIVE) as LiveState, { type: 'quiz.list', session_id: 5, seq: 30, quizzes: [] })).toBe(true);
		});
		it('seq나 quizzes가 없는 quiz.list', async () => {
			expect(await reloads('professor', profLive(), { type: 'quiz.list', session_id: 5, quizzes: [] })).toBe(true);
			expect(await reloads('professor', profLive(), { type: 'quiz.list', session_id: 5, seq: 30 })).toBe(true);
		});
		it('객체가 아닌 tally, 모르는 퀴즈의 tally(목록을 놓쳤다)', async () => {
			expect(await reloads('professor', profLive(), { type: 'quiz.tally', session_id: 5, quiz_id: 1, tally: 3 })).toBe(true);
			expect(await reloads('professor', profLive(), { type: 'quiz.tally', session_id: 5, quiz_id: 9, tally: { total: 1 } })).toBe(true);
		});
		it('shown이 없거나 번호가 숫자가 아닌 quiz.shown', async () => {
			expect(await reloads('student', studentLive(null), { type: 'quiz.shown', session_id: 5, seq: 20, version: 4 })).toBe(true);
			expect(await reloads('student', studentLive(null), shown({ ...open(), id: '1' }))).toBe(true);
		});
		it('역할과 다른 모양의 퀴즈 상태(교수 모양을 받은 학생, 화면 모양을 받은 교수)', async () => {
			expect(await reloads('student', profLive(), shown(open()))).toBe(true);
			expect(await reloads('professor', studentLive(null), shown(open()))).toBe(true);
		});
		it('맞는 알림은 다시 받지 않는다(대조)', async () => {
			expect(await reloads('professor', profLive(), { type: 'quiz.tally', session_id: 5, quiz_id: 1, tally: { total: 1 } })).toBe(false);
			expect(await reloads('student', studentLive(null), shown(open()))).toBe(false);
		});
	});
});

describe('끝난 회차 번호 (T047, AC56)', () => {
	it('회차 목록에서 끝난 회차의 번호만 상태와 함께 갱신한다', async () => {
		const { server, now, snapshots } = setup({
			server: { sessions: { live_session_id: 5, items: [{ id: 5, status: 'live' }, { id: 4, status: 'ended' }, { id: 6, status: 'scheduled' }] } }
		});
		await ready();
		expect(now()).toMatchObject({ liveSessionId: 5, endedSessionIds: [4] });
		server.sessions = { live_session_id: null, items: [{ id: 5, status: 'ended' }, { id: 4, status: 'ended' }] };
		last().push({ type: 'session.updated', session_id: 5, status: 'ended', version: 4 });
		await flush();
		expect(now()).toMatchObject({ liveSessionId: null, state: null, endedSessionIds: [5, 4] });
		// 상태와 번호는 한 번의 갱신으로 함께 바뀐다(중간 모습이 없다)
		expect(snapshots.some((s) => s.state === null && s.loaded && s.endedSessionIds?.join() === '4')).toBe(false);
	});

	it('취소는 session.updated 없이 다시 연결한 뒤에도 목록으로 알 수 있다', async () => {
		const { server, now } = setup({ server: { sessions: { live_session_id: 5, items: [{ id: 5, status: 'live' }] } } });
		await ready();
		expect(now().state?.session.id).toBe(5);
		last().drop();
		server.sessions = { live_session_id: null, items: [{ id: 5, status: 'scheduled' }] }; // 끊긴 사이에 취소됐다
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		await ready();
		expect(now()).toMatchObject({ state: null, liveSessionId: null, endedSessionIds: [] });
	});

	it('목록에 items가 없으면 알 수 없다(없음)', async () => {
		const { fetchFn, now } = setup();
		const base = fetchFn.getMockImplementation()!;
		fetchFn.mockImplementation(async (url: string) => (url === '/api/class/7/sessions' ? Response.json({ live_session_id: null }) : base(url)));
		await ready();
		expect(now().endedSessionIds).toBeUndefined();
	});
});

// 이슈 #11 (T054): 서버 주기 heartbeat(20초) + 클라이언트 watchdog(기본 45초)으로 half-open 연결을 감지해 재연결한다.
describe('half-open 연결 감지와 heartbeat watchdog (T054, 이슈 #11)', () => {
	it('기본 watchdog 제한 시간은 45초이고 heartbeatTimeoutMs로 바꿀 수 있다', async () => {
		expect(HEARTBEAT_TIMEOUT_MS).toBe(45_000);
		const t = setup({ heartbeatTimeoutMs: 5_000 });
		await ready();
		await vi.advanceTimersByTimeAsync(4_999);
		expect(t.now().status).toBe('live');
		await vi.advanceTimersByTimeAsync(1);
		expect(t.now().status).toBe('reconnecting');
		t.live.stop();
	});

	it('45초 동안 아무 메시지도 오지 않으면 소켓을 닫고 재연결·HTTP 재동기화한다', async () => {
		const t = setup();
		await ready();
		const calls = t.fetchFn.mock.calls.length;
		const first = last();
		await vi.advanceTimersByTimeAsync(HEARTBEAT_TIMEOUT_MS - 1);
		expect(t.now().status).toBe('live');
		expect(first.readyState).toBe(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(first.readyState).toBe(3);
		expect(t.now().status).toBe('reconnecting');
		expect(FakeSocket.all).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		await ready(last());
		expect(t.now().status).toBe('live');
		expect(t.fetchFn.mock.calls.length).toBeGreaterThan(calls);
		t.live.stop();
	});

	it('heartbeat는 상태·version·onEvent·HTTP 요청 없이 watchdog과 마지막 수신 시각만 갱신한다', async () => {
		const onEvent = vi.fn();
		const t = setup({ onEvent });
		await ready();
		const snapshotBefore = t.now();
		const stateBefore = snapshotBefore.state;
		const calls = t.fetchFn.mock.calls.length;
		onEvent.mockClear();
		const snapCount = t.snapshots.length;

		await vi.advanceTimersByTimeAsync(20_000);
		last().push({ type: 'heartbeat' });
		await vi.advanceTimersByTimeAsync(44_999);
		expect(t.now().status).toBe('live');
		expect(t.now().state).toBe(stateBefore);
		expect(t.snapshots).toHaveLength(snapCount);
		expect(onEvent).not.toHaveBeenCalled();
		expect(t.fetchFn.mock.calls.length).toBe(calls);

		await vi.advanceTimersByTimeAsync(1);
		expect(t.now().status).toBe('reconnecting');
		t.live.stop();
	});

	it('임의의 유효 JSON 메시지 수신마다 watchdog이 리셋된다', async () => {
		const t = setup();
		await ready();
		await vi.advanceTimersByTimeAsync(30_000);
		last().push({ type: 'position', session_id: 5, current: { slide: 3, click: 0 }, version: 4 });
		await vi.advanceTimersByTimeAsync(30_000);
		expect(t.now().status).toBe('live');
		last().push({ type: 'presence', follow: 1, browse: 0 });
		await vi.advanceTimersByTimeAsync(44_999);
		expect(t.now().status).toBe('live');
		await vi.advanceTimersByTimeAsync(1);
		expect(t.now().status).toBe('reconnecting');
		t.live.stop();
	});

	it('잘못된 JSON이나 type 없는 메시지는 watchdog을 리셋하지 않는다', async () => {
		const t = setup();
		await ready();
		await vi.advanceTimersByTimeAsync(30_000);
		last().onmessage?.({ data: 'not json' });
		last().push({ nope: 1 });
		await vi.advanceTimersByTimeAsync(15_000);
		expect(t.now().status).toBe('reconnecting');
		t.live.stop();
	});

	it('close() 직후 onclose가 즉시 오지 않거나 늦게 와도 중복 재연결·이중 타이머가 생기지 않는다', async () => {
		const t = setup({ role: 'professor' });
		await ready();
		const first = last();
		first.close = () => {
			first.readyState = 3;
			// onclose를 바로 호출하지 않는다
		};
		await vi.advanceTimersByTimeAsync(HEARTBEAT_TIMEOUT_MS);
		expect(t.now().status).toBe('reconnecting');
		expect(vi.getTimerCount()).toBe(1); // retry 타이머 하나뿐
		first.drop(1006); // 늦게 도착한 onclose
		expect(vi.getTimerCount()).toBe(1);
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		t.live.stop();
	});

	it('watchdog 발화 시 대기 중이던 goto는 offline으로 실패한다', async () => {
		const t = setup({ role: 'professor', gotoTimeoutMs: 60_000 });
		await ready();
		const pending = t.live.goto({ slide: 3, click: 0 });
		const rejected = expect(pending).rejects.toMatchObject({ reason: 'offline' });
		await vi.advanceTimersByTimeAsync(HEARTBEAT_TIMEOUT_MS);
		await rejected;
		t.live.stop();
	});

	it('visibilitychange: 45초 이상 무수신이면 타이머 발화를 기다리지 않고 즉시 새 소켓으로 재연결한다', async () => {
		vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
		const t = setup();
		await ready();
		const first = last();
		// 브라우저 타이머 스로틀링: setTimeout은 아직 안 터졌지만 Date.now()는 45초 경과
		vi.setSystemTime(new Date('2026-12-20T10:00:45Z'));
		t.doc.show();
		expect(first.readyState).toBe(3);
		expect(FakeSocket.all).toHaveLength(2);
		expect(t.now().status).toBe('reconnecting');
		await ready(last());
		expect(t.now().status).toBe('live');
		t.live.stop();
	});

	it('visibilitychange: 45초 미만 무수신이면 같은 소켓을 유지하고 기존 reload()를 수행한다', async () => {
		vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
		const t = setup();
		await ready();
		const calls = t.fetchFn.mock.calls.length;
		vi.setSystemTime(new Date('2026-12-20T10:00:44.999Z'));
		t.doc.show();
		await vi.advanceTimersByTimeAsync(0);
		expect(FakeSocket.all).toHaveLength(1);
		expect(t.now().status).toBe('live');
		expect(t.fetchFn.mock.calls.length).toBeGreaterThan(calls);
		t.live.stop();
	});

	it('goodbye(닫힘 프레임 없음 포함)·4403·stop() 시 watchdog 타이머를 정리하고 재접속하지 않는다', async () => {
		// 1) goodbye만 수신(close 프레임 미도착)
		const t1 = setup();
		await ready();
		last().push({ type: 'goodbye', reason: 'removed', message: '명단에서 빠졌습니다.' });
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(FakeSocket.all).toHaveLength(1);
		expect(t1.now().status).toBe('gone');

		// 2) 4403으로 닫힘
		FakeSocket.all = [];
		const t2 = setup();
		await ready();
		last().drop(4403);
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(FakeSocket.all).toHaveLength(1);
		expect(t2.now().status).toBe('gone');

		// 3) stop()
		FakeSocket.all = [];
		const t3 = setup();
		await ready();
		expect(vi.getTimerCount()).toBe(1);
		t3.live.stop();
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(120_000);
		expect(FakeSocket.all).toHaveLength(1);
	});
});


describe('승인제 채팅 (007 T010)', () => {
	const at = (s: number) => `2026-03-01T09:00:${String(s).padStart(2, '0')}+00:00`;
	const msg = (id: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({
		id,
		seq: id * 10,
		author: 'student',
		nickname: `학생${id}`,
		body: `글${id}`,
		at: at(id),
		...extra
	});
	const chatOf = (messages: ChatMessage[], extra: Record<string, unknown> = {}) => ({
		mode: 'free',
		on_projector: false,
		messages,
		server_now: at(30),
		...extra
	});
	const withChat = (role: 'professor' | 'projector' | 'student', chat: Record<string, unknown>) =>
		setup({ role, server: { live: { ...structuredClone(LIVE), chat: structuredClone(chat) } as LiveState } });
	const ids = (s: ClassSnapshot) => s.state?.chat?.messages.map((m) => m.id);

	it('chat.settings: 3단 mode를 반영한다(승인제, 읽기 전용, 자유)', async () => {
		const { now } = withChat('student', chatOf([]));
		await ready();
		last().push({ type: 'chat.settings', session_id: 5, mode: 'approval', on_projector: false, version: 4 });
		expect(now().state?.chat?.mode).toBe('approval');
		last().push({ type: 'chat.settings', session_id: 5, mode: 'read_only', on_projector: true, version: 5 });
		expect(now().state?.chat).toMatchObject({ mode: 'read_only', on_projector: true });
		last().push({ type: 'chat.settings', session_id: 5, mode: 'free', on_projector: true, version: 6 });
		expect(now().state?.chat?.mode).toBe('free');
	});

	it('옛 read_only만 있는 설정 알림은 모르는 모양이라 통째로 다시 받는다(C18)', async () => {
		const { now, fetchFn } = withChat('student', chatOf([]));
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.settings', session_id: 5, read_only: true, on_projector: false, version: 4 });
		expect(now().state?.chat?.mode).toBe('free');
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('chat.held: 교수 화면은 공개 대기 글을 승인 대기로 바꾼다(공개 시각 표시는 지운다)', async () => {
		const prof = chatOf([msg(1), msg(2, { hidden: false, pending_until: at(33) }), msg(3, { hidden: false, pending_until: at(34) })]);
		const { now } = withChat('professor', prof);
		await ready();
		last().push({ type: 'chat.held', session_id: 5, message_ids: [2, 3] });
		const [, two, three] = now().state!.chat!.messages;
		expect(two).toMatchObject({ id: 2, review: 'pending' });
		expect(three).toMatchObject({ id: 3, review: 'pending' });
		expect('pending_until' in two || 'pending_until' in three).toBe(false);
		expect(now().state?.chat?.messages[0].review).toBeUndefined();
	});

	it('chat.held: 교수 화면이 모르는 글이 있으면 통째로 다시 받는다', async () => {
		const { fetchFn } = withChat('professor', chatOf([msg(1, { hidden: false })]));
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.held', session_id: 5, message_ids: [1, 99] });
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('chat.held: 학생은 내 글만 승인 대기로 바꾸고 남의 글 번호는 무시한다(다시 받지도 않는다)', async () => {
		const student = chatOf([msg(1), msg(2, { mine: true, pending_until: at(33) }), msg(3, { mine: true, pending_until: at(34) })]);
		const { now, fetchFn } = withChat('student', student);
		await ready();
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.held', session_id: 5, message_ids: [2, 77] });
		const [one, two, three] = now().state!.chat!.messages;
		expect(two).toMatchObject({ id: 2, mine: true, review: 'pending' });
		expect('pending_until' in two).toBe(false);
		expect(three.pending_until).toBe(at(34));
		expect(one).toEqual(msg(1));
		await flush();
		expect(fetchFn.mock.calls.length).toBe(calls);
	});

	it('chat.held: 프로젝터는 아무것도 바꾸지 않는다', async () => {
		const { now } = withChat('projector', chatOf([msg(1)]));
		await ready();
		const before = now().state;
		last().push({ type: 'chat.held', session_id: 5, message_ids: [1] });
		expect(now().state).toBe(before);
	});

	it('chat.held: 다른 회차 알림과 모양이 틀린 알림은 다르게 다룬다(다른 회차 무시, 틀린 모양은 다시 받기)', async () => {
		const { now, fetchFn } = withChat('professor', chatOf([msg(1, { hidden: false })]));
		await ready();
		const before = now().state;
		last().push({ type: 'chat.held', session_id: 6, message_ids: [1] });
		expect(now().state).toBe(before);
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'chat.held', session_id: 5, message_ids: 'x' });
		await flush();
		expect(fetchFn.mock.calls.length).toBeGreaterThan(calls);
	});

	it('chat.created: 같은 번호의 글을 승인 대기·승인됨으로 바꾼다. 승인된 글은 새 seq 자리(맨 아래)로 옮긴다', async () => {
		const prof = chatOf([msg(1, { hidden: false, review: 'pending' }), msg(2, { hidden: false })]);
		const { now } = withChat('professor', prof);
		await ready();
		last().push({ type: 'chat.created', session_id: 5, message: msg(1, { seq: 90, hidden: false, review: 'approved' }) });
		expect(ids(now())).toEqual([2, 1]);
		expect(now().state?.chat?.messages[1]).toMatchObject({ id: 1, seq: 90, review: 'approved' });
	});

	it('chat.created가 공개 시각 없이 와도 이전의 공개 시각을 되살리지 않는다', async () => {
		const prof = chatOf([msg(1, { hidden: false, pending_until: at(33) })]);
		const { now } = withChat('professor', prof);
		await ready();
		last().push({ type: 'chat.created', session_id: 5, message: msg(1, { hidden: false, review: 'pending' }) });
		expect(now().state?.chat?.messages[0]).not.toHaveProperty('pending_until');
	});

	it('chat.message: 승인된 글은 seq 순서로 맨 아래에 들어가고, 내 글이면 mine을 지키며 승인 대기 표시가 없어진다', async () => {
		const student = chatOf([msg(2, { seq: 20 }), msg(4, { mine: true, seq: 40, review: 'pending' }), msg(5, { seq: 50 })]);
		const { now } = withChat('student', student);
		await ready();
		last().push({ type: 'chat.message', session_id: 5, message: msg(4, { seq: 60 }) });
		expect(ids(now())).toEqual([2, 5, 4]);
		const mine = now().state!.chat!.messages[2];
		expect(mine).toMatchObject({ id: 4, mine: true, seq: 60 });
		expect(mine).not.toHaveProperty('review');
	});

	it('chat.held가 다시 받는 중에 오면 받은 상태 위에 적용한다(놓치지 않는다)', async () => {
		const prof = chatOf([msg(1, { hidden: false, pending_until: at(33) })]);
		const { now, server } = withChat('professor', prof);
		await ready();
		server.live = {
			...structuredClone(LIVE),
			chat: chatOf([msg(1, { hidden: false, pending_until: at(33) }), msg(2, { hidden: false, pending_until: at(34) })])
		} as LiveState;
		last().push({ type: 'resync' });
		last().push({ type: 'chat.held', session_id: 5, message_ids: [2] });
		await flush();
		expect(now().state?.chat?.messages.map((m) => [m.id, m.review])).toEqual([[1, undefined], [2, 'pending']]);
	});

	it('다시 받을 때 본인의 승인 대기·숨김 글이 온 그대로 남는다(AC10)', async () => {
		const student = chatOf([msg(2, { mine: true, review: 'pending' }), { id: 3, seq: 31, hidden: true, mine: true }], { has_more: false });
		const { now } = withChat('student', student);
		await ready();
		expect(now().state?.chat?.messages).toEqual([msg(2, { mine: true, review: 'pending' }), { id: 3, seq: 31, hidden: true, mine: true }]);
	});

	it('window_seq가 있으면 그것이 이전 글 경계다: 예외로 붙은 본인 글(작은 seq)이 경계를 낮추지 않는다(AC10, T008 노트)', async () => {
		const recent = Array.from({ length: 30 }, (_, k) => msg(41 + k, { seq: 410 + k }));
		const exception = msg(5, { seq: 50, mine: true, review: 'pending' });
		let asked = '';
		const { live, now } = setup({
			role: 'student',
			server: {
				live: { ...structuredClone(LIVE), chat: chatOf([exception, ...recent], { has_more: true, window_seq: 410 }) } as LiveState,
				older: (url: string) => {
					asked = url;
					return Promise.resolve(Response.json({ messages: [], has_more: false }));
				}
			}
		});
		await ready();
		expect(now().state?.chat?.floor).toBe(410);
		expect(now().state?.chat).not.toHaveProperty('window_seq');
		await live.loadOlder();
		expect(asked).toContain('before=410');
	});
});

// --- 007 T023: 조교 연결 ----------------------------------------------------------------------------------------------

/** fetch 호출마다 보낸 X-Actor 머리말(없으면 null). */
const actors = (fetchFn: { mock: { calls: unknown[][] } }) =>
	fetchFn.mock.calls.map((call) => new Headers((call[1] as RequestInit | undefined)?.headers).get('X-Actor'));

describe('조교 연결 (007 T023, AC22, AC23)', () => {
	const where = { protocol: 'http:', host: 'localhost:8000' };

	it('?as=assistant로 연결한다(교수·학생·프로젝터는 그대로)', () => {
		expect(classSocketUrl(7, 'assistant', where)).toBe('ws://localhost:8000/ws/class/7?as=assistant');
		expect(classSocketUrl(7, 'assistant', { protocol: 'https:', host: 'class.example.kr' })).toBe('wss://class.example.kr/ws/class/7?as=assistant');
		expect(classSocketUrl(7, 'professor', where)).toBe('ws://localhost:8000/ws/class/7');
		expect(classSocketUrl(7, 'projector', where)).toBe('ws://localhost:8000/ws/class/7?role=projector');
		setup({ role: 'assistant' });
		expect(last().url).toBe('ws://localhost:8000/ws/class/7?as=assistant');
	});

	it('회차 목록과 상태를 받는 요청에 X-Actor: assistant를 단다(교수·학생에는 달지 않는다)', async () => {
		const mine = setup({ role: 'assistant' });
		await ready();
		expect(mine.fetchFn.mock.calls.map((c) => c[0])).toEqual(['/api/class/7/sessions', '/api/class/7/sessions/5/live']);
		expect(actors(mine.fetchFn)).toEqual(['assistant', 'assistant']);
		const prof = setup({ role: 'professor' });
		await ready();
		expect(actors(prof.fetchFn)).toEqual([null, null]);
		const student = setup({ role: 'student' });
		await ready();
		expect(actors(student.fetchFn)).toEqual([null, null]);
	});

	it('조교 상태에는 슬라이드 묶음이 없어도 채팅을 교수처럼 받는다(승인 대기 알림, 조교 글)', async () => {
		const live = {
			session: { id: 5, title: '1회차', status: 'live', version: 3 },
			items: [],
			chat: { mode: 'approval', on_projector: true, messages: [{ id: 1, seq: 1, author: 'student', nickname: '푸른 고래', body: '질문', review: 'pending' }] }
		} as unknown as LiveState;
		const { now } = setup({ role: 'assistant', server: { live } });
		await ready();
		expect(now().state?.chat?.messages.map((m) => m.id)).toEqual([1]);
		last().push({ type: 'chat.created', session_id: 5, message: { id: 2, seq: 2, author: 'student', nickname: '붉은 여우', body: '또 질문', review: 'pending', hidden: false } });
		await flush();
		expect(now().state?.chat?.messages.map((m) => m.id)).toEqual([1, 2]); // 학생 화면과 달리 운영 알림을 받는다
		last().push({ type: 'chat.message', session_id: 5, message: { id: 3, seq: 3, author: 'assistant', body: '조교 안내', at: '2026-03-01T09:00:00+00:00' } });
		await flush();
		expect(now().state?.chat?.messages.find((m) => m.id === 3)).toMatchObject({ author: 'assistant', body: '조교 안내' });
	});

	it.each([
		['assistant_signed_out', '로그인이 끊겼습니다. 다시 입장해 주세요.'],
		['assistant_removed', '이 강좌의 조교 권한이 해제되었습니다.']
	])('%s: 서버가 준 안내를 두고 닫힘(4403) 뒤에도 다시 붙지 않는다', async (reason, message) => {
		const { now, fetchFn } = setup({ role: 'assistant' });
		await ready();
		const connections = FakeSocket.all.length;
		const calls = fetchFn.mock.calls.length;
		last().push({ type: 'goodbye', reason, message });
		last().drop(4403);
		await vi.advanceTimersByTimeAsync(RETRY_DELAYS[RETRY_DELAYS.length - 1] * 3);
		expect(now()).toMatchObject({ status: 'gone', goodbye: { reason, message } });
		expect(FakeSocket.all.length).toBe(connections); // 다시 연결하지 않는다
		expect(fetchFn.mock.calls.length).toBe(calls); // 다시 받지도 않는다
	});

	it('붙기 전에 거절되면(해제·보관 뒤 다시 연결, 401) 연결 문제가 아니라 끝난 것으로 보고 다시 붙지 않는다', async () => {
		const fetchFn = vi.fn(async () => new Response(JSON.stringify({ detail: '로그인이 필요합니다.' }), { status: 401 }));
		const live = connectClass(7, {
			role: 'assistant',
			fetchFn: fetchFn as unknown as typeof fetch,
			location: where,
			Socket: FakeSocket as unknown as typeof WebSocket,
			document: new FakeDocument()
		});
		const seen: ClassSnapshot[] = [];
		live.subscribe((s) => seen.push(s));
		last().drop(1006); // 연결이 받아지지 않고 닫혔다
		await flush();
		expect(seen[seen.length - 1].status).toBe('gone');
		expect(actors(fetchFn)[0]).toBe('assistant');
		const connections = FakeSocket.all.length;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all.length).toBe(connections);
	});

	it('수업이 없는 대기 화면도 연결된다(live_session_id 없음)', async () => {
		const { now } = setup({ role: 'assistant', server: { sessions: { live_session_id: null } } });
		await ready();
		expect(now()).toMatchObject({ status: 'live', liveSessionId: null, state: null, loaded: true });
	});

	it('조교 상태(deck·current 없음)에서 서버가 조교에게 보내는 모든 알림을 받아도 멈추지 않는다. 슬라이드 알림이 빠져 생기는 버전 건너뜀은 다시 받는다', async () => {
		const live = {
			session: { id: 5, title: '1회차', status: 'live', version: 3 },
			items: [],
			attendance: { window: null, present: 0, roster: 2, pending: 0 },
			chat: { mode: 'free', on_projector: false, messages: [] },
			quiz: { quizzes: [], shown: null, connected: 0 }
		} as unknown as LiveState; // 서버의 조교 `live`: deck·current가 없다
		const { now, fetchFn } = setup({ role: 'assistant', server: { live } });
		await ready();
		const reloads = () => fetchFn.mock.calls.filter((c) => String(c[0]).endsWith('/live')).length;
		expect(reloads()).toBe(1);
		const sent: Record<string, unknown>[] = [
			{ type: 'session.updated', session_id: 5, status: 'live', version: 4 },
			{ type: 'item.created', session_id: 5, item: { id: 1, body: '자료', url: null, created_at: 'x' }, version: 5 },
			{ type: 'item.retracted', session_id: 5, item_id: 1, version: 6 },
			{ type: 'attendance.updated', session_id: 5, window: null, version: 7 },
			{ type: 'attendance.tally', session_id: 5, present: 1, roster: 2, pending: 1 },
			{ type: 'chat.settings', session_id: 5, mode: 'approval', on_projector: true, version: 8 },
			{ type: 'quiz.shown', session_id: 5, seq: 1, shown: null, version: 9 },
			{ type: 'quiz.list', session_id: 5, seq: 1, quizzes: [] },
			{ type: 'quiz.count', session_id: 5, quiz_id: 1, n: 3 },
			{ type: 'chat.hidden', session_id: 5, message_id: 99 },
			{ type: 'presence', follow: 1, browse: 0 }
		];
		for (const event of sent) {
			last().push(event);
			await flush();
			expect(now().status).toBe('live');
		}
		expect(now().state?.deck).toBeUndefined(); // 조교 상태에는 처음부터 없고, 알림이 만들어 넣지도 않는다
		expect(now().state?.current).toBeUndefined();
		// 슬라이드 알림(position·deck.updated)은 조교에게 오지 않아 버전이 건너뛴다: 멈추지 않고 통째로 다시 받는다
		const before = reloads();
		last().push({ type: 'chat.settings', session_id: 5, mode: 'read_only', on_projector: true, version: 20 });
		await flush();
		expect(reloads()).toBe(before + 1);
		expect(now().status).toBe('live');
	});
});
