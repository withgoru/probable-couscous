import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminSocketUrl, connectAdmin, HEARTBEAT_TIMEOUT_MS, RETRY_DELAYS } from './adminLive';

/** 브라우저 WebSocket을 흉내 낸다. 테스트가 서버 쪽 동작(열림, 메시지, 닫힘)을 직접 일으킨다. */
class FakeSocket {
	static all: FakeSocket[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: string }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	closed = false;
	constructor(public url: string) {
		FakeSocket.all.push(this);
	}
	close() {
		this.closed = true;
		this.onclose?.();
	}
	// 테스트용
	send(data: unknown) {
		this.onmessage?.({ data: JSON.stringify(data) });
	}
	drop() {
		this.onclose?.();
	}
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

class FakeDocument extends EventTarget {
	visibilityState: 'visible' | 'hidden' = 'visible';
	show() {
		this.visibilityState = 'visible';
		this.dispatchEvent(new Event('visibilitychange'));
	}
}

function setup(options: { heartbeatTimeoutMs?: number } = {}) {
	const handlers = { onReady: vi.fn(), onEvent: vi.fn(), onStatus: vi.fn() };
	const doc = new FakeDocument();
	const stop = connectAdmin(7, handlers, {
		location: { protocol: 'http:', host: 'localhost:8000' },
		Socket: FakeSocket as unknown as typeof WebSocket,
		document: doc,
		heartbeatTimeoutMs: options.heartbeatTimeoutMs
	});
	return { handlers, stop, doc };
}

beforeEach(() => {
	FakeSocket.all = [];
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('주소', () => {
	it('같은 출처의 /ws/admin/{강좌}로 연결한다(http면 ws, https면 wss)', () => {
		expect(adminSocketUrl(7, { protocol: 'http:', host: 'localhost:8000' })).toBe('ws://localhost:8000/ws/admin/7');
		expect(adminSocketUrl(7, { protocol: 'https:', host: 'class.example.kr' })).toBe('wss://class.example.kr/ws/admin/7');
	});
});

describe('이벤트 전달 (AC40, AC45)', () => {
	it('ready를 받으면 목록을 불러오라고 알리고 연결됨 상태가 된다', () => {
		const { handlers } = setup();
		expect(last().url).toBe('ws://localhost:8000/ws/admin/7');
		last().send({ type: 'ready' });
		expect(handlers.onReady).toHaveBeenCalledTimes(1);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('live');
	});

	it('그 밖의 이벤트는 종류 그대로 넘긴다', () => {
		const { handlers } = setup();
		last().send({ type: 'ready' });
		last().send({ type: 'join_request.created', id: 3 });
		last().send({ type: 'resync' });
		expect(handlers.onEvent.mock.calls.map((c) => c[0].type)).toEqual(['join_request.created', 'resync']);
	});

	it('알 수 없는 형식의 메시지는 무시한다', () => {
		const { handlers } = setup();
		last().onmessage?.({ data: 'not json' });
		last().send({ nope: 1 });
		expect(handlers.onEvent).not.toHaveBeenCalled();
		expect(handlers.onReady).not.toHaveBeenCalled();
	});
});

describe('끊기면 다시 연결한다 (C13)', () => {
	it('끊기면 다시 연결 중 상태가 되고 정해진 간격 뒤에 새로 연결한다', () => {
		const { handlers } = setup();
		last().send({ type: 'ready' });
		last().drop();
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		expect(FakeSocket.all).toHaveLength(1);
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(2);
	});

	it('다시 연결한 뒤 ready를 받으면 목록을 다시 불러온다(끊긴 사이의 변화를 놓치지 않는다)', () => {
		const { handlers } = setup();
		last().send({ type: 'ready' });
		last().drop();
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		last().send({ type: 'ready' });
		expect(handlers.onReady).toHaveBeenCalledTimes(2);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('live');
	});

	it('계속 실패하면 간격을 늘리되 상한을 넘지 않는다', () => {
		setup();
		for (let i = 0; i < RETRY_DELAYS.length + 3; i++) {
			last().drop();
			const wait = RETRY_DELAYS[Math.min(i, RETRY_DELAYS.length - 1)];
			vi.advanceTimersByTime(wait - 1);
			expect(FakeSocket.all).toHaveLength(i + 1);
			vi.advanceTimersByTime(1);
			expect(FakeSocket.all).toHaveLength(i + 2);
		}
	});

	it('ready까지 받은 뒤 끊기면 간격을 처음부터 다시 센다', () => {
		setup();
		last().drop();
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		last().drop();
		vi.advanceTimersByTime(RETRY_DELAYS[1]);
		last().send({ type: 'ready' });
		last().drop();
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(4);
	});

	it('한 번도 연결되지 못하면 그 사실도 알린다(화면이 HTTP로 한 번 불러오게)', () => {
		const { handlers } = setup();
		last().drop();
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		expect(handlers.onStatus).toHaveBeenCalledWith('never-connected');
	});

	it('멈추면 연결을 닫고 다시 연결하지 않는다(화면을 떠날 때)', () => {
		const { stop } = setup();
		last().send({ type: 'ready' });
		const socket = last();
		stop();
		expect(socket.closed).toBe(true);
		vi.advanceTimersByTime(60_000);
		expect(FakeSocket.all).toHaveLength(1);
	});

	it('다시 연결을 기다리는 중에 멈춰도 새로 연결하지 않는다', () => {
		const { stop } = setup();
		last().drop();
		stop();
		vi.advanceTimersByTime(60_000);
		expect(FakeSocket.all).toHaveLength(1);
	});
});

describe('half-open 연결 감지와 heartbeat watchdog (T054, 이슈 #11)', () => {
	it('기본 watchdog 제한 시간은 45초이고 heartbeatTimeoutMs로 바꿀 수 있다', () => {
		expect(HEARTBEAT_TIMEOUT_MS).toBe(45_000);
		const { handlers, stop } = setup({ heartbeatTimeoutMs: 5_000 });
		last().send({ type: 'ready' });
		vi.advanceTimersByTime(4_999);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('live');
		vi.advanceTimersByTime(1);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		stop();
	});

	it('heartbeat는 onEvent·onReady·onStatus를 부르지 않고 watchdog만 리셋한다', () => {
		const { handlers, stop } = setup();
		last().send({ type: 'ready' });
		handlers.onReady.mockClear();
		handlers.onStatus.mockClear();
		handlers.onEvent.mockClear();

		vi.advanceTimersByTime(20_000);
		last().send({ type: 'heartbeat' });
		expect(handlers.onEvent).not.toHaveBeenCalled();
		expect(handlers.onReady).not.toHaveBeenCalled();
		expect(handlers.onStatus).not.toHaveBeenCalled();

		vi.advanceTimersByTime(44_999);
		expect(FakeSocket.all).toHaveLength(1);
		expect(handlers.onStatus).not.toHaveBeenCalled();

		vi.advanceTimersByTime(1);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		last().send({ type: 'ready' });
		expect(handlers.onReady).toHaveBeenCalledTimes(1);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('live');
		stop();
	});

	it('임의의 유효 메시지는 watchdog을 리셋하고, 잘못된 메시지는 리셋하지 않는다', () => {
		const { handlers, stop } = setup();
		last().send({ type: 'ready' });
		vi.advanceTimersByTime(30_000);
		last().send({ type: 'join_request.created', id: 1 });
		vi.advanceTimersByTime(30_000);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('live');
		last().onmessage?.({ data: 'not json' });
		last().send({ nope: 1 });
		vi.advanceTimersByTime(15_000);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		stop();
	});

	it('close() 직후 onclose가 즉시 오지 않거나 늦게 와도 중복 재연결·이중 타이머가 생기지 않는다', () => {
		const { handlers, stop } = setup();
		last().send({ type: 'ready' });
		const first = last();
		first.close = () => {
			first.closed = true;
			// onclose를 바로 호출하지 않는다
		};
		vi.advanceTimersByTime(HEARTBEAT_TIMEOUT_MS);
		expect(first.closed).toBe(true);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		expect(vi.getTimerCount()).toBe(1);
		first.drop(); // 늦은 onclose
		expect(vi.getTimerCount()).toBe(1);
		vi.advanceTimersByTime(RETRY_DELAYS[0]);
		expect(FakeSocket.all).toHaveLength(2);
		stop();
	});

	it('visibilitychange: 45초 이상 무수신이면 즉시 새 소켓으로 재연결하고 미만이면 유지한다', () => {
		vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
		const { handlers, stop, doc } = setup();
		last().send({ type: 'ready' });
		const first = last();
		handlers.onStatus.mockClear();

		vi.setSystemTime(new Date('2026-12-20T10:00:44.999Z'));
		doc.show();
		expect(FakeSocket.all).toHaveLength(1);
		expect(handlers.onStatus).not.toHaveBeenCalled();

		vi.setSystemTime(new Date('2026-12-20T10:00:45Z'));
		doc.show();
		expect(first.closed).toBe(true);
		expect(handlers.onStatus).toHaveBeenLastCalledWith('reconnecting');
		expect(FakeSocket.all).toHaveLength(2);
		last().send({ type: 'ready' });
		expect(handlers.onReady).toHaveBeenCalledTimes(2);
		stop();
	});

	it('stop() 시 watchdog 타이머와 visibilitychange 리스너를 정리한다', () => {
		vi.setSystemTime(new Date('2026-12-20T10:00:00Z'));
		const { stop, doc } = setup();
		last().send({ type: 'ready' });
		expect(vi.getTimerCount()).toBe(1);
		stop();
		expect(vi.getTimerCount()).toBe(0);
		vi.setSystemTime(new Date('2026-12-20T10:05:00Z'));
		doc.show();
		vi.advanceTimersByTime(120_000);
		expect(FakeSocket.all).toHaveLength(1);
	});
});
