// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassSnapshot } from '#lib/classLive.js';

const conn = vi.hoisted(() => {
	const state = { listener: null as null | ((s: unknown) => void), stop: vi.fn(), connect: vi.fn() };
	return state;
});
vi.mock('#lib/classLive.js', () => ({
	connectClass: (...args: unknown[]) => {
		conn.connect(...args);
		return {
			subscribe: (fn: (s: unknown) => void) => {
				conn.listener = fn;
				return () => (conn.listener = null);
			},
			stop: conn.stop
		};
	}
}));

import Host from './AssistantLayoutHost.test.svelte';
import { load } from './+layout';

const snap = (over: Partial<ClassSnapshot> = {}): ClassSnapshot => ({
	status: 'live',
	liveSessionId: null,
	state: null,
	presence: null,
	goodbye: null,
	loadError: null,
	loaded: true,
	...over
});
const push = (s: ClassSnapshot) => conn.listener?.(s);

beforeEach(() => {
	conn.connect.mockClear();
	conn.stop.mockClear();
	localStorage.clear();
});
afterEach(cleanup);

describe('load', () => {
	it('주소의 강좌 번호를 읽는다. 숫자가 아니면 null(/assistant/join처럼 토큰 없는 주소)', () => {
		expect(load({ params: { id: '7' } } as never)).toEqual({ classroomId: 7 });
		for (const id of ['join', '7x', '-1', '', '1.5']) expect(load({ params: { id } } as never)).toEqual({ classroomId: null });
	});
});

describe('조교 수업 연결 레이아웃 (007 AC24, T026)', () => {
	it('조교 역할로 이 강좌에 연결하고, 화면이 떠나면 연결을 닫는다', () => {
		const view = render(Host, { data: { classroomId: 7 } });
		expect(conn.connect).toHaveBeenCalledWith(7, { role: 'assistant' });
		view.unmount();
		expect(conn.stop).toHaveBeenCalledTimes(1);
	});

	it('하위 화면이 같은 연결과 상태를 맥락으로 받는다', async () => {
		render(Host, { data: { classroomId: 7 } });
		expect(screen.getByTestId('room-status').textContent).toBe('none:7:live');
		push(snap({ status: 'reconnecting' }));
		await waitFor(() => expect(screen.getByTestId('room-status').textContent).toBe('reconnecting:7:live'));
	});

	it('다른 강좌 번호로 옮기면 이전 연결을 닫고 새로 연다', async () => {
		const view = render(Host, { data: { classroomId: 7 } });
		await view.rerender({ data: { classroomId: 8 } });
		expect(conn.stop).toHaveBeenCalledTimes(1);
		expect(conn.connect).toHaveBeenLastCalledWith(8, { role: 'assistant' });
	});

	it('같은 강좌 안에서 화면을 옮겨 data가 새 객체로 와도 연결을 다시 열지 않는다(대기 ↔ 수업 ↔ 출석 화면)', async () => {
		const view = render(Host, { data: { classroomId: 7 } });
		push(snap({ status: 'live', loaded: true }));
		await view.rerender({ data: { classroomId: 7 } }); // 루트 레이아웃이 다시 읽혀 data가 새 객체로 온다
		await view.rerender({ data: { classroomId: 7 } });
		expect(conn.connect).toHaveBeenCalledTimes(1);
		expect(conn.stop).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.getByTestId('room-status').textContent).toBe('live:7:live')); // 상태도 지워지지 않았다
	});

	it('강좌 번호가 숫자가 아니면 연결하지 않고 찾을 수 없다는 안내만 보인다', () => {
		render(Host, { data: { classroomId: null } });
		expect(conn.connect).not.toHaveBeenCalled();
		expect(screen.getByRole('heading', { level: 1, name: '찾을 수 없는 주소입니다' })).toBeTruthy();
		expect(screen.queryByTestId('child')).toBeNull();
	});

	it('연결이 끝나면(goodbye) 어느 화면 대신이든 서버 문구와 다시 입장 안내를 보인다', async () => {
		localStorage.setItem('assistant-join:7', 'tok');
		render(Host, { data: { classroomId: 7 } });
		push(snap({ status: 'gone', goodbye: { reason: 'assistant_signed_out', message: '로그인이 끊겼습니다. 다시 입장해 주세요.' } }));
		await waitFor(() => expect(screen.queryByTestId('child')).toBeNull());
		expect(screen.getByRole('alert').textContent).toContain('로그인이 끊겼습니다. 다시 입장해 주세요.');
		expect(screen.getByRole('link', { name: '다시 입장하기' }).getAttribute('href')).toBe('/assistant/join/tok');
	});

	it('권한 해제는 해제 문구만 보이고 다시 입장 링크가 없다', async () => {
		localStorage.setItem('assistant-join:7', 'tok');
		render(Host, { data: { classroomId: 7 } });
		push(snap({ status: 'gone', goodbye: { reason: 'assistant_removed', message: '이 강좌의 조교 권한이 해제되었습니다.' } }));
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('이 강좌의 조교 권한이 해제되었습니다.'));
		expect(screen.queryByRole('link')).toBeNull();
	});

	it('다시 연결하는 중에는 화면을 그대로 두고(마지막 상태), 끝나지 않았으면 안내로 바꾸지 않는다', async () => {
		render(Host, { data: { classroomId: 7 } });
		push(snap({ status: 'reconnecting' }));
		await waitFor(() => expect(screen.getByTestId('child')).toBeTruthy());
		expect(screen.queryByRole('alert')).toBeNull();
	});
});
