import { beforeEach, describe, expect, it, vi } from 'vitest';

type Nav = { cancel: () => void; to: { url: URL } | null; type: string; willUnload: boolean };
const nav = vi.hoisted(() => ({
	callback: null as null | ((n: Nav) => void),
	beforeNavigate: vi.fn((cb: (n: Nav) => void) => {
		nav.callback = cb;
	}),
	goto: vi.fn(() => Promise.resolve())
}));
vi.mock('$app/navigation', () => nav);

import { unsavedGuard } from './unsavedGuard.svelte';

function attempt(over: Partial<Nav> = {}) {
	const cancel = vi.fn();
	nav.callback?.({ cancel, to: { url: new URL('http://localhost/courses/7/roster') }, type: 'link', willUnload: false, ...over });
	return cancel;
}

beforeEach(() => {
	nav.callback = null;
	nav.beforeNavigate.mockClear();
	nav.goto.mockReset();
	nav.goto.mockImplementation(() => Promise.resolve());
});

describe('입력 보호 (009 오류와 예외: 저장하지 않은 입력)', () => {
	it('beforeNavigate에 한 번 걸린다', () => {
		unsavedGuard(() => false);
		expect(nav.beforeNavigate).toHaveBeenCalledTimes(1);
	});

	it('입력이 비었으면 이동을 막지도 묻지도 않는다', () => {
		const guard = unsavedGuard(() => false);
		const cancel = attempt();
		expect(cancel).not.toHaveBeenCalled();
		expect(guard.pending).toBe(false);
	});

	it('입력이 있으면 이동을 멈추고 확인을 요청한다', () => {
		const guard = unsavedGuard(() => true);
		const cancel = attempt();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(guard.pending).toBe(true);
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('머무르면 이동하지 않고 확인이 닫히며, 다음 이동 시도에서 다시 묻는다', () => {
		const guard = unsavedGuard(() => true);
		attempt();
		guard.stay();
		expect(guard.pending).toBe(false);
		expect(nav.goto).not.toHaveBeenCalled();
		const cancel = attempt();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(guard.pending).toBe(true);
	});

	it('나가면 막아 둔 그 주소로 이동하고, 그 이동은 다시 막지 않는다', async () => {
		const guard = unsavedGuard(() => true);
		attempt();
		const leaving = guard.leave();
		expect(nav.goto).toHaveBeenCalledWith('/courses/7/roster');
		const again = attempt(); // goto가 일으킨 이동
		expect(again).not.toHaveBeenCalled();
		await leaving;
		expect(guard.pending).toBe(false);
	});

	it('쿼리와 해시도 그대로 이동한다', async () => {
		const guard = unsavedGuard(() => true);
		attempt({ to: { url: new URL('http://localhost/courses/7/publish?publish=choose#a') } });
		await guard.leave();
		expect(nav.goto).toHaveBeenCalledWith('/courses/7/publish?publish=choose#a');
	});

	it('저장해서 입력이 비면 더는 묻지 않는다', () => {
		let dirty = true;
		const guard = unsavedGuard(() => dirty);
		dirty = false; // 저장 뒤
		const cancel = attempt();
		expect(cancel).not.toHaveBeenCalled();
		expect(guard.pending).toBe(false);
	});

	it('뒤로 가기(popstate)도 같게 멈춘다', () => {
		const guard = unsavedGuard(() => true);
		const cancel = attempt({ type: 'popstate' });
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(guard.pending).toBe(true);
	});

	it('창을 닫거나 다른 사이트로 가려 하면 브라우저의 기본 확인에 맡긴다(우리 확인 창은 열지 않는다)', () => {
		const guard = unsavedGuard(() => true);
		const cancel = attempt({ willUnload: true, to: null, type: 'leave' });
		expect(cancel).toHaveBeenCalledTimes(1); // cancel이 브라우저의 "나가시겠습니까" 확인을 띄운다
		expect(guard.pending).toBe(false);
	});

	it('입력이 비었을 때는 창을 닫아도 막지 않는다', () => {
		unsavedGuard(() => false);
		expect(attempt({ willUnload: true, to: null, type: 'leave' })).not.toHaveBeenCalled();
	});

	it('이동이 실패해도 확인이 닫히고 다시 시도할 수 있다', async () => {
		const guard = unsavedGuard(() => true);
		attempt();
		nav.goto.mockImplementationOnce(() => Promise.reject(new Error('fail')));
		await guard.leave().catch(() => {});
		expect(guard.pending).toBe(false);
		const cancel = attempt();
		expect(cancel).toHaveBeenCalledTimes(1);
	});
});
