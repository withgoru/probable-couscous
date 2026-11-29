// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttendanceCodeSnapshot } from '#lib/attendanceCode.js';
import type { AttendanceWindow } from '#lib/classLive.js';

// 코드 받아 오기(T015)는 흉내 낸다: 테스트가 상태를 넣고 서버 시각을 정한다
const code = vi.hoisted(() => ({
	listener: null as ((s: AttendanceCodeSnapshot) => void) | null,
	options: null as { onClosed?: () => void } | null,
	ids: null as [number, number] | null,
	serverNow: 0,
	refresh: vi.fn(),
	stop: vi.fn(),
	connects: 0
}));
vi.mock('#lib/attendanceCode.js', async (original) => ({
	...(await original<object>()),
	connectAttendanceCode: (classroomId: number, sessionId: number, options: { onClosed?: () => void }) => {
		code.connects += 1;
		code.ids = [classroomId, sessionId];
		code.options = options;
		return {
			subscribe: (fn: (s: AttendanceCodeSnapshot) => void) => {
				code.listener = fn;
				fn({ status: 'loading', code: null, slotEndsAt: null, closesAt: null, stale: false, message: null });
				return () => {};
			},
			serverNow: () => code.serverNow,
			refresh: code.refresh,
			stop: code.stop
		};
	}
}));

import AttendanceCodeBox from './AttendanceCodeBox.svelte';

const T = Date.UTC(2026, 2, 4, 5, 0, 0);
const WINDOW: AttendanceWindow = {
	open: true,
	opened_at: new Date(T).toISOString(),
	closes_at: new Date(T + 10 * 60_000).toISOString(),
	closed_at: null
};
const OPEN: AttendanceCodeSnapshot = {
	status: 'open',
	code: '482913',
	slotEndsAt: T + 15_000,
	closesAt: T + 10 * 60_000,
	stale: false,
	message: null
};

function setup(props: Partial<{ attendanceWindow: AttendanceWindow | null; offline: boolean }> = {}) {
	const onClosed = vi.fn();
	const view = render(AttendanceCodeBox, {
		classroomId: 7,
		sessionId: 5,
		attendanceWindow: WINDOW,
		offline: false,
		onClosed,
		...props
	});
	return { onClosed, view };
}
async function push(s: Partial<AttendanceCodeSnapshot>) {
	await act(() => code.listener?.({ ...OPEN, ...s }));
}
const box = () => screen.getByRole('region', { name: '출석코드' });
const digits = () => screen.getByTestId('attendance-code');

beforeEach(() => {
	vi.useFakeTimers({ now: T });
	code.listener = null;
	code.options = null;
	code.connects = 0;
	code.serverNow = T + 4_000; // 지금 칸이 끝나기 11초 전, 마감 9분 56초 전
	code.refresh.mockReset();
	code.stop.mockReset();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('출석코드 상자 (AC2, AC3)', () => {
	it('창이 열려 있으면 이 회차의 코드를 받아 6자리, 남은 시간 막대, 남은 시간 글을 보인다', async () => {
		setup();
		expect(code.ids).toEqual([7, 5]);
		await push({});
		expect(box()).toBeTruthy();
		expect(digits().textContent?.replace(/\s/g, '')).toBe('482913');
		const bar = screen.getByRole('progressbar', { name: '다음 코드까지 남은 시간' });
		expect(bar.getAttribute('aria-valuemax')).toBe('15');
		expect(bar.getAttribute('aria-valuenow')).toBe('11');
		expect(bar.getAttribute('aria-valuetext')).toBe('11초');
		expect(parseFloat((bar.firstElementChild as HTMLElement).style.width)).toBeCloseTo((11 / 15) * 100, 1);
		expect(box().textContent).toContain('11초 후 바뀜 · 출석 마감 9:56');
	});

	it('남은 시간은 서버 시각으로 줄어든다', async () => {
		setup();
		await push({});
		code.serverNow += 3_000;
		await act(() => vi.advanceTimersByTimeAsync(1_000));
		expect(box().textContent).toContain('8초 후 바뀜 · 출석 마감 9:53');
		expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('8');
	});

	it('막대는 0%에서 100% 사이다', async () => {
		setup();
		const width = () => parseFloat((screen.getByRole('progressbar').firstElementChild as HTMLElement).style.width);
		await push({ slotEndsAt: code.serverNow + 30_000 });
		expect(width()).toBe(100);
		await push({ slotEndsAt: code.serverNow + 600 });
		expect(width()).toBeCloseTo(4, 1);
		await push({ slotEndsAt: code.serverNow - 500 });
		expect(width()).toBe(0);
	});

	it('1분 안쪽이면 0:SS로, 몇 초 남지 않았으면 1초로 보인다', async () => {
		setup();
		await push({ closesAt: code.serverNow + 7_400, slotEndsAt: code.serverNow + 200 });
		expect(box().textContent).toContain('1초 후 바뀜 · 출석 마감 0:08');
	});

	it('코드는 화면 낭독기가 15초마다 읽지 않게 aria-live 밖에 있다', async () => {
		setup();
		await push({});
		expect(digits().closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
		expect(screen.getByRole('progressbar').closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
	});

	it('받는 중에는 코드 대신 받는 중이라고 보인다', () => {
		setup();
		expect(box().textContent).toContain('출석코드를 받는 중…');
		expect(screen.queryByTestId('attendance-code')).toBeNull();
	});

	it('창이 없거나 닫혀 있으면 상자가 없고 코드를 받지 않는다', () => {
		setup({ attendanceWindow: null });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		cleanup();
		setup({ attendanceWindow: { ...WINDOW, open: false, closed_at: WINDOW.closes_at } });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(code.connects).toBe(0);
	});
});

describe('연결 끊김 (오류 표 "교수 연결이 끊김")', () => {
	it('코드 받기가 실패하면 끊김 안내와 흐린 코드가 보인다', async () => {
		setup();
		await push({ stale: true });
		expect(box().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(digits().getAttribute('data-stale')).toBe('true');
		// 흐려도 큰 글자 대비 3:1 이상이어야 한다(C14). 투명도 대신 보조 글자색(5.6:1)으로 흐린다
		expect(digits().className).toContain('text-muted-foreground');
		expect(digits().className).not.toContain('opacity-');
	});

	it('수업 연결이 끊겨도 같다', async () => {
		setup({ offline: true });
		await push({});
		expect(box().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(digits().getAttribute('data-stale')).toBe('true');
	});

	it('수업 연결이 끊긴 것은 화면 위쪽 알림이 읽으므로 상자의 알림 자리는 비운다(두 번 읽지 않게)', async () => {
		setup({ offline: true });
		await push({ stale: true });
		expect(within(box()).getByRole('status').textContent?.trim()).toBe('');
	});

	it('끊김 안내는 알림 자리에 있어 화면 낭독기가 읽는다', async () => {
		setup();
		const status = screen.getByRole('status');
		expect(box().contains(status)).toBe(true);
		await push({ stale: true });
		expect(status.textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
	});

	it('받아 둔 코드가 다 지나면 코드 자리를 비우고 안내만 보인다', async () => {
		setup();
		await push({ code: null, slotEndsAt: null, stale: true });
		expect(screen.queryByTestId('attendance-code')).toBeNull();
		expect(box().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
	});

	it('다시 연결되면 지금 코드로 돌아온다', async () => {
		setup();
		await push({ stale: true });
		await push({ code: '551204' });
		expect(digits().getAttribute('data-stale')).toBe('false');
		expect(box().textContent).not.toContain('연결이 끊겼습니다');
		expect(digits().textContent?.replace(/\s/g, '')).toBe('551204');
	});

	it('볼 수 없으면(로그인 끝남 등) 그 안내를 보인다', async () => {
		setup();
		await push({
			status: 'denied',
			code: null,
			message: '출석코드를 볼 수 없습니다. 다시 로그인한 뒤 수업 화면을 새로 열어 주세요.'
		});
		expect(box().textContent).toContain('다시 로그인한 뒤 수업 화면을 새로 열어 주세요.');
		expect(screen.queryByTestId('attendance-code')).toBeNull();
	});
});

describe('창이 바뀔 때', () => {
	it('연장 등으로 창 요약이 바뀌면 코드를 다시 받는다', async () => {
		const { view } = setup();
		await view.rerender({ attendanceWindow: { ...WINDOW, closes_at: new Date(T + 15 * 60_000).toISOString() } });
		expect(code.refresh).toHaveBeenCalledTimes(1);
		expect(code.connects).toBe(1);
	});

	it('창이 닫히면 코드 받기를 멈추고 상자를 내린다', async () => {
		const { view } = setup();
		await push({});
		await view.rerender({
			attendanceWindow: { ...WINDOW, open: false, closed_at: new Date(T + 60_000).toISOString() }
		});
		expect(code.stop).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
	});

	it('처음 열 때는 새로 연결하며 받으므로 다시 받기를 따로 하지 않는다', () => {
		setup();
		expect(code.connects).toBe(1);
		expect(code.refresh).not.toHaveBeenCalled();
	});

	it('닫혔다가 다시 열리면 새로 연결하고, 다시 받기를 겹쳐 하지 않는다', async () => {
		const { view } = setup();
		await view.rerender({
			attendanceWindow: { ...WINDOW, open: false, closed_at: new Date(T + 60_000).toISOString() }
		});
		await view.rerender({ attendanceWindow: { ...WINDOW, opened_at: new Date(T + 120_000).toISOString() } });
		expect(code.connects).toBe(2);
		expect(code.refresh).not.toHaveBeenCalled();
		expect(box()).toBeTruthy();
	});

	it('열린 채로 다시 받기를 하면(새 창) 같은 연결로 다시 받아 닫힘 상태에서도 다시 보인다', async () => {
		const { view } = setup();
		await push({ status: 'closed', code: null }); // 마감 시각이 되어 모듈이 먼저 닫혔다
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		await view.rerender({ attendanceWindow: { ...WINDOW, opened_at: new Date(T + 120_000).toISOString() } });
		expect(code.refresh).toHaveBeenCalledTimes(1);
		expect(code.connects).toBe(1);
		await push({});
		expect(box()).toBeTruthy();
	});

	it('마감 시각이 되어 닫히면 알려서 수업 상태를 다시 받게 한다', async () => {
		const { onClosed } = setup();
		await push({});
		code.options?.onClosed?.();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it('닫힘 상태가 오면 상자를 내린다(수업 상태가 오기 전에도)', async () => {
		setup();
		await push({ status: 'closed', code: null });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
	});

	it('회차가 바뀌면 이전 것을 멈추고 새 회차의 코드를 받는다', async () => {
		const { view } = setup();
		await view.rerender({ sessionId: 6 });
		expect(code.stop).toHaveBeenCalledTimes(1);
		expect(code.ids).toEqual([7, 6]);
	});

	it('화면을 떠나면 멈춘다', () => {
		const { view } = setup();
		view.unmount();
		expect(code.stop).toHaveBeenCalledTimes(1);
	});
});
