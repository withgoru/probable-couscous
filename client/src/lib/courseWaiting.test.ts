import { describe, expect, it, vi } from 'vitest';
import type { AdminEvent, AdminHandlers } from './adminLive.js';
import { fetchWaiting, type Waiting } from './api.js';
import { assistantCodeTotal, startCourseWaiting, waitingTotal } from './courseWaiting.js';

// 009 T009(AC12): 수강생 탭 이름 옆 대기 건수. 개수만 받고(코드 열람 기록 없음) 실시간 이벤트와 재연결 때 다시 받는다.
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('fetchWaiting', () => {
	it('waiting API만 부르고 개수를 돌려준다(pending-auth 목록은 부르지 않는다)', async () => {
		const fetch = vi.fn(async () => json({ join_requests: 2, pending_auth: 1 }));
		expect(await fetchWaiting(7, fetch as never)).toEqual({ join_requests: 2, pending_auth: 1 });
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe('/api/classrooms/7/waiting');
	});
});

describe('assistantCodeTotal (007 T024, AC21)', () => {
	it('조교 코드 수만 센다. 수강생 건수와 섞이지 않고, 없거나 낡은 서버면 0', () => {
		expect(assistantCodeTotal({ join_requests: 2, pending_auth: 1, assistant_codes: 4 })).toBe(4);
		expect(waitingTotal({ join_requests: 2, pending_auth: 1, assistant_codes: 4 })).toBe(3);
		expect(assistantCodeTotal({ join_requests: 2, pending_auth: 1 })).toBe(0);
		expect(assistantCodeTotal(null)).toBe(0);
	});
});

describe('waitingTotal', () => {
	it('입장 요청과 대기 중인 인증을 더한다. 값이 없으면 0', () => {
		expect(waitingTotal({ join_requests: 2, pending_auth: 1 })).toBe(3);
		expect(waitingTotal(null)).toBe(0);
	});
});

function setup() {
	let handlers!: AdminHandlers;
	const stop = vi.fn();
	const connect = vi.fn((_id: number, h: AdminHandlers) => {
		handlers = h;
		return stop;
	});
	const counts: Waiting = { join_requests: 0, pending_auth: 0, assistant_codes: 0 };
	const get = vi.fn(async () => ({ ...counts }));
	const seen: number[] = [];
	const codes: number[] = [];
	const end = startCourseWaiting(7, (n, c) => (seen.push(n), codes.push(c)), { connect: connect as never, fetchWaiting: get });
	const flush = () => new Promise((r) => setTimeout(r, 0));
	return { handlers: () => handlers, stop, connect, counts, get, seen, codes, end, flush };
}

describe('startCourseWaiting', () => {
	it('이 강좌에 연결하고, 준비되면(ready) 건수를 받는다', async () => {
		const t = setup();
		expect(t.connect.mock.calls[0][0]).toBe(7);
		expect(t.get).not.toHaveBeenCalled();
		t.counts.join_requests = 2;
		t.counts.pending_auth = 1;
		t.handlers().onReady();
		await t.flush();
		expect(t.seen).toEqual([3]);
		expect(t.codes).toEqual([0]);
	});

	it('조교 코드 수를 수강생 건수와 따로 알린다', async () => {
		const t = setup();
		t.counts.assistant_codes = 2;
		t.handlers().onEvent({ type: 'assistant_pending.created', id: 1 });
		await t.flush();
		expect([t.seen, t.codes]).toEqual([[0], [2]]);
	});

	it('입장 요청·대기 인증 이벤트와 resync가 오면 다시 받는다. 관계없는 이벤트는 무시한다', async () => {
		const t = setup();
		const send = async (type: string) => {
			t.get.mockClear();
			t.handlers().onEvent({ type } as AdminEvent);
			await t.flush();
			return t.get.mock.calls.length;
		};
		expect(await send('join_request.created')).toBe(1);
		expect(await send('join_request.updated')).toBe(1);
		expect(await send('pending_auth.created')).toBe(1);
		expect(await send('pending_auth.updated')).toBe(1);
		expect(await send('assistant_pending.created')).toBe(1); // 조교의 '교수님께 알리기'(007)
		expect(await send('assistant_pending.updated')).toBe(1);
		expect(await send('resync')).toBe(1);
		expect(await send('chat.message')).toBe(0);
	});

	it('끊겼다 다시 붙으면(ready가 다시 옴) 다시 받는다', async () => {
		const t = setup();
		t.handlers().onReady();
		await t.flush();
		t.handlers().onStatus('reconnecting');
		t.counts.join_requests = 4;
		t.handlers().onReady();
		await t.flush();
		expect(t.seen).toEqual([0, 4]);
	});

	it('한 번도 연결되지 않아도 건수는 한 번 받는다', async () => {
		const t = setup();
		t.handlers().onStatus('never-connected');
		await t.flush();
		expect(t.get).toHaveBeenCalledTimes(1);
	});

	it('받기에 실패하면 이전 숫자를 그대로 둔다', async () => {
		const t = setup();
		t.counts.join_requests = 2;
		t.handlers().onReady();
		await t.flush();
		t.get.mockRejectedValueOnce(new Error('x'));
		t.handlers().onEvent({ type: 'resync' });
		await t.flush();
		expect(t.seen).toEqual([2]);
	});

	it('먼저 보낸 요청의 늦은 응답이 나중 응답을 덮지 않는다', async () => {
		const t = setup();
		let first!: (v: { join_requests: number; pending_auth: number }) => void;
		t.get.mockImplementationOnce(() => new Promise((r) => (first = r)));
		t.handlers().onEvent({ type: 'join_request.created' });
		t.counts.join_requests = 5;
		t.handlers().onEvent({ type: 'join_request.created' });
		await t.flush();
		first({ join_requests: 1, pending_auth: 0 });
		await t.flush();
		expect(t.seen).toEqual([5]);
	});

	it('멈추면 연결을 닫고 이후 응답은 무시한다', async () => {
		const t = setup();
		let late!: (v: { join_requests: number; pending_auth: number }) => void;
		t.get.mockImplementationOnce(() => new Promise((r) => (late = r)));
		t.handlers().onReady();
		t.end();
		expect(t.stop).toHaveBeenCalled();
		late({ join_requests: 9, pending_auth: 0 });
		await t.flush();
		expect(t.seen).toEqual([]);
	});
});
