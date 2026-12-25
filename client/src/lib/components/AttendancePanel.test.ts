// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttendanceWindow, LiveAttendance } from '#lib/classLive.js';

const api = vi.hoisted(() => ({ controlAttendance: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	controlAttendance: api.controlAttendance
}));
// 코드 받아 오기(T015)는 흉내 낸다. 이 테스트는 상자 바깥(수, 연장·마감·다시 받기)을 본다
const code = vi.hoisted(() => ({ onClosed: null as (() => void) | null }));
vi.mock('#lib/attendanceCode.js', async (original) => ({
	...(await original<object>()),
	connectAttendanceCode: (_c: number, _s: number, options: { onClosed?: () => void }) => ({
		...((code.onClosed = options.onClosed ?? null), {}),
		subscribe: (fn: (s: unknown) => void) => {
			fn({ status: 'open', code: '482913', slotEndsAt: 9_000, closesAt: 300_000, stale: false, message: null });
			return () => {};
		},
		serverNow: () => 0,
		refresh: vi.fn(),
		stop: vi.fn()
	})
}));

import { ApiError } from '#lib/api.js';
import AttendancePanel from './AttendancePanel.svelte';

const OPEN: AttendanceWindow = {
	open: true,
	opened_at: '2026-03-04T05:00:00+00:00',
	closes_at: '2026-03-04T05:10:00+00:00',
	closed_at: null
};
const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:06:00+00:00' };
const tally = (window: AttendanceWindow | null, present = 36, roster = 42): LiveAttendance => ({
	window,
	present,
	roster,
	pending: 0
});

function setup(attendance: LiveAttendance | undefined = tally(OPEN)) {
	const onStale = vi.fn();
	const onDialogChange = vi.fn();
	const view = render(AttendancePanel, {
		classroomId: 7,
		sessionId: 5,
		attendance,
		offline: false,
		onStale,
		onDialogChange
	});
	return { onStale, onDialogChange, view };
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const ok = { window: OPEN, version: 9, server_now: '2026-03-04T05:01:00+00:00' };

beforeEach(() => {
	code.onClosed = null;
	api.controlAttendance.mockReset();
	api.controlAttendance.mockResolvedValue(ok);
});
afterEach(cleanup);

describe('출석 N / M (AC6)', () => {
	it('출석을 받는 동안에도 수가 보이고, 수가 바뀌면 바로 바뀐다', async () => {
		const { view } = setup();
		expect(screen.getByText('출석 36 / 42')).toBeTruthy();
		await view.rerender({ attendance: tally(OPEN, 37) });
		expect(screen.getByText('출석 37 / 42')).toBeTruthy();
	});

	it('수가 아직 없으면 수 자리를 비운다(0으로 보이지 않는다)', () => {
		setup({ window: OPEN });
		expect(screen.queryByText(/출석 \d+ \/ \d+/)).toBeNull();
	});
});

describe('연장·마감 (AC4)', () => {
	it('출석을 받는 동안 코드 상자 옆에 5분 연장과 출석 마감이 있다', () => {
		setup();
		expect(screen.getByRole('region', { name: '출석코드' })).toBeTruthy();
		expect(button('5분 연장')).toBeTruthy();
		expect(button('출석 마감')).toBeTruthy();
		expect(screen.queryByRole('button', { name: '출석 다시 받기' })).toBeNull();
	});

	it('5분 연장을 누르면 현재 closes_at과 함께 연장을 보낸다', async () => {
		setup();
		await fireEvent.click(button('5분 연장'));
		expect(api.controlAttendance).toHaveBeenCalledWith(7, 5, 'extend', fetch, OPEN.closes_at);
	});

	it('보내는 동안에는 다시 보내지 않는다', async () => {
		let finish: (v: unknown) => void = () => {};
		api.controlAttendance.mockReturnValue(new Promise((r) => (finish = r)));
		setup();
		await fireEvent.click(button('5분 연장'));
		expect(button('연장하는 중…').getAttribute('aria-disabled')).toBe('true'); // 화면 낭독기도 보내는 중임을 안다
		expect(button('출석 마감').getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(button('연장하는 중…'));
		await fireEvent.click(button('출석 마감')); // 보내는 동안에는 마감 확인도 열지 않는다
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(api.controlAttendance).toHaveBeenCalledTimes(1);
		await act(() => finish(ok));
		await waitFor(() => expect(button('5분 연장').getAttribute('aria-disabled')).toBe('false'));
	});

	it('연장이 거절되면 서버의 안내를 보인다', async () => {
		api.controlAttendance.mockRejectedValue(
			new ApiError(409, "출석 시간이 이미 끝났습니다. 다시 받으려면 '출석 다시 받기'를 눌러 주세요.")
		);
		setup();
		await fireEvent.click(button('5분 연장'));
		expect(
			await screen.findByText("출석 시간이 이미 끝났습니다. 다시 받으려면 '출석 다시 받기'를 눌러 주세요.")
		).toBeTruthy();
	});

	it('연결 실패면 무엇을 하면 되는지 보인다', async () => {
		api.controlAttendance.mockRejectedValue(new TypeError('Failed to fetch'));
		setup();
		await fireEvent.click(button('5분 연장'));
		expect(await screen.findByText('연장하지 못했습니다.')).toBeTruthy();
		expect(screen.getByText('네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
	});

	it('출석 마감은 확인을 거친다. 취소하면 보내지 않는다', async () => {
		const { onDialogChange } = setup();
		await fireEvent.click(button('출석 마감'));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('출석을 마감할까요?');
		expect(dialog.textContent).toContain('이후에는 수기 보정으로만 출석할 수 있습니다.');
		expect(onDialogChange).toHaveBeenLastCalledWith(true);
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.controlAttendance).not.toHaveBeenCalled();
		expect(onDialogChange).toHaveBeenLastCalledWith(false);
	});

	it('확인하면 마감을 보내고 창을 닫는다', async () => {
		const { onDialogChange } = setup();
		await fireEvent.click(button('출석 마감'));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.contains(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!)).toBe(true);
		await fireEvent.click(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!);
		expect(api.controlAttendance).toHaveBeenCalledWith(7, 5, 'close');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(onDialogChange).toHaveBeenLastCalledWith(false);
	});

	it('마감이 거절되면 확인 창 안에 안내를 보인다', async () => {
		api.controlAttendance.mockRejectedValue(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		setup();
		await fireEvent.click(button('출석 마감'));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!);
		await waitFor(() => expect(dialog.textContent).toContain('출석 시간이 이미 끝났습니다.'));
	});
});

describe('마감한 뒤 (AC5, AC7)', () => {
	it('마감하면 코드 상자 대신 "출석 마감 · 출석 N / M"과 출석 다시 받기가 보인다', () => {
		setup(tally(CLOSED));
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(screen.getByText('출석 마감 · 출석 36 / 42')).toBeTruthy();
		expect(button('출석 다시 받기')).toBeTruthy();
		expect(screen.queryByRole('button', { name: '5분 연장' })).toBeNull();
		expect(screen.queryByRole('button', { name: '출석 마감' })).toBeNull();
	});

	it('출석 다시 받기를 누르면 다시 받기를 보낸다(확인 없이)', async () => {
		setup(tally(CLOSED));
		await fireEvent.click(button('출석 다시 받기'));
		expect(api.controlAttendance).toHaveBeenCalledWith(7, 5, 'reopen');
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('다시 받기가 거절되면 안내를 보인다', async () => {
		api.controlAttendance.mockRejectedValue(
			new ApiError(409, '이미 출석을 받고 있습니다. 마감한 뒤 다시 받아 주세요.')
		);
		setup(tally(CLOSED));
		await fireEvent.click(button('출석 다시 받기'));
		expect(await screen.findByText('이미 출석을 받고 있습니다. 마감한 뒤 다시 받아 주세요.')).toBeTruthy();
	});

	it('창이 아직 없는 회차(이어서 하기로 연 회차 등)도 닫힌 상태로 시작한다', () => {
		setup(tally(null));
		expect(screen.getByText('출석 마감 · 출석 36 / 42')).toBeTruthy();
		expect(button('출석 다시 받기')).toBeTruthy();
	});

	it('다시 열리면 다시 코드 상자와 연장·마감으로 바뀐다', async () => {
		const { view } = setup(tally(CLOSED));
		await view.rerender({ attendance: tally({ ...OPEN, opened_at: '2026-03-04T05:20:00+00:00' }) });
		expect(screen.getByRole('region', { name: '출석코드' })).toBeTruthy();
		expect(button('5분 연장')).toBeTruthy();
		expect(screen.getByText('출석 36 / 42')).toBeTruthy();
	});

	it('출석 정보가 아직 없으면 아무것도 보이지 않는다', () => {
		render(AttendancePanel, { classroomId: 7, sessionId: 5, attendance: undefined, offline: false, onStale: vi.fn() });
		expect(screen.queryByRole('button')).toBeNull();
		expect(screen.queryByText(/출석/)).toBeNull();
	});
});

describe('바뀐 사실 알리기 (C14)', () => {
	it('조작 안내는 알림 자리에 있어 화면 낭독기가 읽는다', async () => {
		api.controlAttendance.mockRejectedValue(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		setup();
		await fireEvent.click(button('5분 연장'));
		await screen.findByText('출석 시간이 이미 끝났습니다.');
		expect(screen.getByText('출석 시간이 이미 끝났습니다.').closest('[role="alert"], [role="status"]')).not.toBeNull();
	});

	it('다른 조작을 하면 지난 안내를 지운다', async () => {
		api.controlAttendance.mockRejectedValueOnce(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		setup();
		await fireEvent.click(button('5분 연장'));
		await screen.findByText('출석 시간이 이미 끝났습니다.');
		await fireEvent.click(button('5분 연장'));
		await waitFor(() => expect(screen.queryByText('출석 시간이 이미 끝났습니다.')).toBeNull());
	});
});

describe('검증에서 더한 경우', () => {
	it('조작이 성공하거나 서버가 거절하면 수업 상태를 다시 받는다. 연결 실패면 받지 않는다', async () => {
		const { onStale } = setup();
		await fireEvent.click(button('5분 연장'));
		await waitFor(() => expect(onStale).toHaveBeenCalledTimes(1));
		api.controlAttendance.mockRejectedValueOnce(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		await fireEvent.click(button('5분 연장'));
		await waitFor(() => expect(onStale).toHaveBeenCalledTimes(2));
		api.controlAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await fireEvent.click(button('5분 연장'));
		await screen.findByText('연장하지 못했습니다.');
		expect(onStale).toHaveBeenCalledTimes(2);
	});

	it('코드 상자가 마감 시각에 닫히면 다시 받기 전에도 연장·마감 대신 다시 받기를 보인다', async () => {
		const { onStale } = setup();
		await act(() => code.onClosed?.());
		expect(onStale).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole('button', { name: '5분 연장' })).toBeNull();
		expect(screen.getByText('출석 마감 · 출석 36 / 42')).toBeTruthy();
		expect(button('출석 다시 받기')).toBeTruthy();
	});

	it('마감 시각에 닫힌 뒤 다시 열린 창은 다시 연다', async () => {
		const { view } = setup();
		await act(() => code.onClosed?.());
		await view.rerender({
			attendance: tally({ ...OPEN, opened_at: '2026-03-04T05:30:00+00:00', closes_at: '2026-03-04T05:40:00+00:00' })
		});
		expect(button('5분 연장')).toBeTruthy();
	});

	it('보내는 동안에는 지난 안내를 바로 지운다', async () => {
		api.controlAttendance.mockRejectedValueOnce(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		setup();
		await fireEvent.click(button('5분 연장'));
		await screen.findByText('출석 시간이 이미 끝났습니다.');
		api.controlAttendance.mockReturnValueOnce(new Promise(() => {}));
		await fireEvent.click(button('5분 연장'));
		expect(screen.queryByText('출석 시간이 이미 끝났습니다.')).toBeNull();
	});

	it('마감 확인을 열면 지난 안내를 지운다', async () => {
		api.controlAttendance.mockRejectedValueOnce(new ApiError(409, '출석 시간이 이미 끝났습니다.'));
		setup();
		await fireEvent.click(button('5분 연장'));
		await screen.findByText('출석 시간이 이미 끝났습니다.');
		await fireEvent.click(button('출석 마감'));
		expect(screen.queryByText('출석 시간이 이미 끝났습니다.')).toBeNull();
	});

	it('다시 받기와 마감의 연결 실패에도 무엇을 못 했는지 보인다', async () => {
		api.controlAttendance.mockRejectedValue(new TypeError('Failed to fetch'));
		setup(tally(CLOSED));
		await fireEvent.click(button('출석 다시 받기'));
		expect(await screen.findByText('출석을 다시 받지 못했습니다.')).toBeTruthy();
		cleanup();
		setup();
		await fireEvent.click(button('출석 마감'));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!);
		await waitFor(() => expect(dialog.textContent).toContain('마감하지 못했습니다.'));
	});

	it('수가 없고 닫혀 있으면 "출석 마감"만 보인다', () => {
		setup({ window: CLOSED });
		expect(screen.getByText('출석 마감')).toBeTruthy();
		expect(document.body.textContent).not.toContain('undefined');
	});

	it('마감 확인을 취소하면 출석 마감 버튼으로 초점이 돌아온다', async () => {
		setup();
		await fireEvent.click(button('출석 마감'));
		await screen.findByRole('alertdialog');
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe('출석 마감'));
	});

	it('마감하면 초점이 출석 다시 받기로 간다', async () => {
		const { view } = setup();
		api.controlAttendance.mockImplementation(async () => {
			await view.rerender({ attendance: tally(CLOSED) }); // 서버가 attendance.updated를 먼저 보냈다
			return ok;
		});
		await fireEvent.click(button('출석 마감'));
		await screen.findByRole('alertdialog');
		await fireEvent.click(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!);
		await waitFor(() => expect(document.activeElement?.textContent?.trim()).toBe('출석 다시 받기'));
	});

	it('마감을 보내는 동안 다른 조작은 막힌다', async () => {
		api.controlAttendance.mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(button('출석 마감'));
		await screen.findByRole('alertdialog');
		await fireEvent.click(screen.getAllByRole('button', { name: '출석 마감' }).at(-1)!);
		const extend = screen.getByRole('button', { name: '5분 연장', hidden: true });
		expect(extend.getAttribute('aria-disabled')).toBe('true');
	});

	it('확인 창이 열린 채 창이 다른 곳에서 닫히면 확인 창을 닫는다', async () => {
		const { view, onDialogChange } = setup();
		await fireEvent.click(button('출석 마감'));
		await screen.findByRole('alertdialog');
		await view.rerender({ attendance: tally(CLOSED) });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(onDialogChange).toHaveBeenLastCalledWith(false);
	});

	it('확인 창이 열린 채 이 자리가 사라지면 키 막음을 풀어 준다', async () => {
		const { view, onDialogChange } = setup();
		await fireEvent.click(button('출석 마감'));
		await screen.findByRole('alertdialog');
		view.unmount();
		expect(onDialogChange).toHaveBeenLastCalledWith(false);
	});
});

describe('오프라인 차단 (C12)', () => {
	it('offline일 때 5분 연장과 출석 마감이 비활성화되고 눌러도 요청하지 않는다', async () => {
		render(AttendancePanel, {
			classroomId: 7,
			sessionId: 5,
			attendance: tally(OPEN),
			offline: true,
			onStale: vi.fn()
		});
		const extend = button('5분 연장');
		const close = button('출석 마감');
		expect(extend.disabled).toBe(true);
		expect(close.disabled).toBe(true);
		await fireEvent.click(extend);
		await fireEvent.click(close);
		expect(api.controlAttendance).not.toHaveBeenCalled();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('offline일 때 출석 다시 받기가 비활성화되고 눌러도 요청하지 않는다', async () => {
		render(AttendancePanel, {
			classroomId: 7,
			sessionId: 5,
			attendance: tally(CLOSED),
			offline: true,
			onStale: vi.fn()
		});
		const reopen = button('출석 다시 받기');
		expect(reopen.disabled).toBe(true);
		await fireEvent.click(reopen);
		expect(api.controlAttendance).not.toHaveBeenCalled();
	});
});

// 007 T026: 조교 모드. 출석코드는 교수만 받는다(`attendance/code`는 attendance.manage) — 조교 화면에는 상자가 없고 부르지도 않는다.
// 상자의 `onClosed`가 마감 시각에 "다시 받기"로 바꾸던 일은 조교 모드에서 서버 시각 기준 타이머가 한다
describe('조교 모드 (007 AC25, AC28)', () => {
	const asAssistant = (attendance: LiveAttendance | undefined, extra: Record<string, unknown> = {}) => {
		const onStale = vi.fn();
		const view = render(AttendancePanel, { classroomId: 7, sessionId: 5, attendance, offline: false, onStale, assistant: true, ...extra });
		return { onStale, view };
	};

	it('출석코드 상자가 없고 코드를 받으러 가지 않는다. 출석 N / M·5분 연장·출석 마감은 있다', () => {
		asAssistant(tally(OPEN));
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(screen.queryByTestId('attendance-code')).toBeNull();
		expect(code.onClosed).toBeNull(); // 코드 받아 오기가 연결되지 않았다
		expect(screen.getByText('출석 36 / 42')).toBeTruthy();
		expect(button('5분 연장')).toBeTruthy();
		expect(button('출석 마감')).toBeTruthy();
	});

	it('교수 모드에서는 상자가 있다(대조)', () => {
		setup(tally(OPEN));
		expect(screen.getByRole('region', { name: '출석코드' })).toBeTruthy();
	});

	it('마감한 뒤에는 출석 다시 받기가 보이고 누르면 reopen을 보낸다', async () => {
		const { onStale } = asAssistant(tally(CLOSED));
		expect(screen.getByText('출석 마감 · 출석 36 / 42')).toBeTruthy();
		await fireEvent.click(button('출석 다시 받기'));
		await waitFor(() => expect(api.controlAttendance).toHaveBeenCalledWith(7, 5, 'reopen'));
		expect(onStale).toHaveBeenCalled();
	});

	it('마감 시각(서버 시각 기준)이 되면 수업 상태를 다시 받고 연장·마감 대신 다시 받기를 보인다', async () => {
		vi.useFakeTimers();
		try {
			const closes = Date.parse(OPEN.closes_at);
			const { onStale } = asAssistant(tally(OPEN), { serverNow: () => closes - 2_000 });
			expect(button('출석 마감')).toBeTruthy();
			await act(() => vi.advanceTimersByTime(1_900));
			expect(onStale).not.toHaveBeenCalled();
			expect(button('출석 마감')).toBeTruthy();
			await act(() => vi.advanceTimersByTime(200));
			expect(onStale).toHaveBeenCalledTimes(1);
			expect(screen.queryByRole('button', { name: '출석 마감' })).toBeNull();
			expect(screen.queryByRole('button', { name: '5분 연장' })).toBeNull();
			expect(button('출석 다시 받기')).toBeTruthy();
		} finally {
			vi.useRealTimers();
		}
	});

	it('5분 연장으로 마감 시각이 바뀌면 새 시각에 맞춰 다시 잰다(낡은 타이머가 터지지 않는다)', async () => {
		vi.useFakeTimers();
		try {
			const closes = Date.parse(OPEN.closes_at);
			const { onStale, view } = asAssistant(tally(OPEN), { serverNow: () => closes - 1_000 });
			const extended: AttendanceWindow = { ...OPEN, closes_at: '2026-03-04T05:15:00+00:00' };
			await view.rerender({ attendance: tally(extended), serverNow: () => closes - 1_000 });
			await act(() => vi.advanceTimersByTime(5_000));
			expect(onStale).not.toHaveBeenCalled();
			expect(button('출석 마감')).toBeTruthy();
		} finally {
			vi.useRealTimers();
		}
	});
});
