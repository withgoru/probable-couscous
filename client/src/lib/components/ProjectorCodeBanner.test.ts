// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/svelte';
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

import ProjectorCodeBanner from './ProjectorCodeBanner.svelte';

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
	const view = render(ProjectorCodeBanner, {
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
const card = () => screen.getByRole('region', { name: '출석코드' });
const digits = () => screen.getByTestId('projector-code');

beforeEach(() => {
	vi.useFakeTimers({ now: T });
	code.listener = null;
	code.options = null;
	code.connects = 0;
	code.serverNow = T + 4_000; // 지금 칸이 끝나기 11초 전
	code.refresh.mockReset();
	code.stop.mockReset();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('프로젝터 출석코드 배너 (010 AC2, AC3)', () => {
	it('창이 열려 있으면 이 회차의 코드를 받아 코드와 원형 남은 시간을 보이고 "15초마다 바뀝니다" 줄은 없다', async () => {
		setup();
		expect(code.ids).toEqual([7, 5]);
		await push({});
		expect(digits().textContent?.trim()).toBe('482913');
		expect(card().textContent).not.toContain('15초마다 바뀝니다');
		const ring = card().querySelector('[data-ring]') as SVGCircleElement;
		// 남은 시간(11/15)만큼 원이 남아 있다
		expect(Number(ring.getAttribute('data-remaining'))).toBeCloseTo(11 / 15, 2);
	});

	it('원은 서버 시각으로 줄어든다', async () => {
		setup();
		await push({});
		code.serverNow += 6_000;
		await act(() => vi.advanceTimersByTimeAsync(500));
		const ring = card().querySelector('[data-ring]') as SVGCircleElement;
		expect(Number(ring.getAttribute('data-remaining'))).toBeCloseTo(5 / 15, 2);
	});

	it('숫자는 한 줄이고 카드 폭에 맞춘 크기다(슬라이드 위로 넘치지 않는다)', async () => {
		setup();
		await push({});
		expect(digits().className).toContain('whitespace-nowrap');
		expect(digits().getAttribute('style')).toContain('cqw'); // 카드 폭 비율로 정한다
		expect(card().className).toContain('overflow-hidden');
	});

	it('글꼴이 넓어 넘치면 카드 폭에 맞게 줄인다', async () => {
		// jsdom에는 배치가 없어 폭을 흉내 낸다: 카드 안 폭 300, 숫자 폭 400(지금 크기)
		const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
			this: HTMLElement
		) {
			return this.querySelector('[data-testid="projector-code"]') ? 300 : 0;
		});
		const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
			this: HTMLElement
		) {
			return this.dataset.testid === 'projector-code' ? 400 : 0;
		});
		setup();
		await push({});
		const cqw = (style: string | null) => parseFloat(/([\d.]+)\s*cqw/.exec(style ?? '')?.[1] ?? 'NaN');
		expect(cqw(digits().getAttribute('style'))).toBeCloseTo((100 / (6 * 0.57)) * 0.75, 2);
		client.mockRestore();
		scroll.mockRestore();
	});

	it('카드는 화면 낭독기 알림 자리가 아니다(15초마다 읽지 않는다)', async () => {
		setup();
		await push({});
		expect(digits().closest('[aria-live], [role="status"], [role="alert"]')).toBeNull();
	});

	it('창이 없거나 닫혀 있으면 카드가 없고 코드를 받지 않는다', () => {
		setup({ attendanceWindow: null });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		cleanup();
		setup({ attendanceWindow: { ...WINDOW, open: false, closed_at: WINDOW.closes_at } });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(code.connects).toBe(0);
	});

	it('코드를 받기 전에는 배너를 보이지 않는다(빈 상자를 그리지 않는다)', () => {
		setup();
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
	});

	it('창이 닫히면 보이던 배너가 사라지고, 다시 열면 다시 나타난다 (AC4)', async () => {
		const { view } = setup();
		await push({});
		expect(card()).toBeTruthy();
		await view.rerender({ attendanceWindow: { ...WINDOW, open: false, closed_at: WINDOW.closes_at } });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		await view.rerender({ attendanceWindow: { ...WINDOW, opened_at: new Date(T + 120_000).toISOString() } });
		await push({ code: '551204' });
		expect(card()).toBeTruthy();
	});
});

describe('마감과 다시 열기 (AC9)', () => {
	it('마감 시각이 되어 닫히면 카드를 내리고 알린다', async () => {
		const { onClosed } = setup();
		await push({});
		await push({ status: 'closed', code: null });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		code.options?.onClosed?.();
		expect(onClosed).toHaveBeenCalledTimes(1);
	});

	it('창이 닫히면 코드 받기를 멈춘다', async () => {
		const { view } = setup();
		await view.rerender({ attendanceWindow: { ...WINDOW, open: false, closed_at: WINDOW.closes_at } });
		expect(code.stop).toHaveBeenCalledTimes(1);
	});

	it('다시 열면(새 창) 같은 연결로 다시 받아 카드가 다시 나온다', async () => {
		const { view } = setup();
		await push({ status: 'closed', code: null });
		await view.rerender({ attendanceWindow: { ...WINDOW, opened_at: new Date(T + 120_000).toISOString() } });
		expect(code.refresh).toHaveBeenCalledTimes(1);
		await push({ code: '551204' });
		expect(digits().textContent?.trim()).toBe('551204');
	});

	it('닫혔다 열리면 새로 연결한다(다시 받기를 겹쳐 하지 않는다)', async () => {
		const { view } = setup();
		await view.rerender({ attendanceWindow: { ...WINDOW, open: false, closed_at: WINDOW.closes_at } });
		await view.rerender({ attendanceWindow: { ...WINDOW, opened_at: new Date(T + 120_000).toISOString() } });
		expect(code.connects).toBe(2);
		expect(code.refresh).not.toHaveBeenCalled();
	});
});

describe('끊김 (오류 표 "프로젝터가 끊김")', () => {
	it('코드 받기가 실패하면 작은 끊김 표시와 흐린 코드가 보인다', async () => {
		setup();
		await push({ stale: true });
		expect(card().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(digits().getAttribute('data-stale')).toBe('true');
	});

	it('수업 연결이 끊겨도 같다', async () => {
		setup({ offline: true });
		await push({});
		expect(card().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(digits().getAttribute('data-stale')).toBe('true');
	});

	it('다시 연결되면 지금 코드로 돌아온다', async () => {
		setup();
		await push({ stale: true });
		await push({ code: '551204' });
		expect(card().textContent).not.toContain('연결이 끊겼습니다');
		expect(digits().getAttribute('data-stale')).toBe('false');
	});

	it('받아 둔 코드가 다 지나면 숫자 자리를 비우고 끊김 표시만 남긴다', async () => {
		setup();
		await push({});
		await push({ code: null, slotEndsAt: null, stale: true });
		expect(screen.queryByTestId('projector-code')).toBeNull();
		expect(card().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
	});

	it('볼 수 없으면(로그인 끝남) 그 안내를 보인다', async () => {
		setup();
		await push({
			status: 'denied',
			code: null,
			message: '출석코드를 볼 수 없습니다. 다시 로그인한 뒤 수업 화면을 새로 열어 주세요.'
		});
		expect(card().textContent).toContain('출석코드를 볼 수 없습니다.');
	});
});

describe('검증에서 더한 경우', () => {
	const ring = () => card().querySelector('[data-ring]') as SVGCircleElement;
	const cqw = (style: string | null) => parseFloat(/([\d.]+)\s*cqw/.exec(style ?? '')?.[1] ?? 'NaN');

	it('원은 0에서 1 사이이고, 남은 만큼 그린다', async () => {
		setup();
		await push({});
		const C = 2 * Math.PI * 15;
		expect(Number(ring().getAttribute('stroke-dashoffset'))).toBeCloseTo(C * (1 - 11 / 15), 2);
		await push({ slotEndsAt: code.serverNow - 500 }); // 칸이 이미 지났다
		expect(Number(ring().getAttribute('data-remaining'))).toBe(0);
		await push({ slotEndsAt: code.serverNow + 30_000 }); // 시계 차이로 15초보다 많이 남았다
		expect(Number(ring().getAttribute('data-remaining'))).toBe(1);
	});

	it('닫힘 상태면 수업 연결이 끊겨 있어도 카드를 내린다', async () => {
		setup({ offline: true });
		await push({});
		await push({ status: 'closed', code: null });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
	});

	it('볼 수 없을 때는 끊김 표시와 원을 보이지 않는다', async () => {
		setup({ offline: true });
		await push({
			status: 'denied',
			code: null,
			message: '출석코드를 볼 수 없습니다. 다시 로그인한 뒤 수업 화면을 새로 열어 주세요.'
		});
		expect(card().textContent).toContain('출석코드를 볼 수 없습니다.');
		expect(card().textContent).not.toContain('연결이 끊겼습니다');
		expect(card().querySelector('[data-ring]')).toBeNull();
	});

	it('회차가 바뀌면 새 회차의 코드를 받는다', async () => {
		const { view } = setup();
		await view.rerender({ sessionId: 6 });
		expect(code.connects).toBe(2);
		expect(code.ids).toEqual([7, 6]);
		expect(code.stop).toHaveBeenCalledTimes(1);
	});

	it('카드 폭이 넉넉하면 기본 크기보다 크게 하지 않고, 코드가 바뀌면 다시 잰다', async () => {
		let textWidth = 250;
		const client = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
			this: HTMLElement
		) {
			return this.querySelector('[data-testid="projector-code"]') ? 300 : 0;
		});
		const scroll = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (
			this: HTMLElement
		) {
			if (this.dataset.testid !== 'projector-code') return 0;
			return textWidth * (cqw(this.getAttribute('style')) / (100 / (6 * 0.57))); // 지금 크기에서의 폭
		});
		setup();
		await push({});
		expect(cqw(digits().getAttribute('style'))).toBeCloseTo(100 / (6 * 0.57), 2); // 넉넉하면 그대로(1배)
		textWidth = 400; // 더 넓은 숫자의 코드가 왔다
		await push({ code: '888888' });
		expect(cqw(digits().getAttribute('style'))).toBeCloseTo((100 / (6 * 0.57)) * 0.75, 2);
		textWidth = 250; // 다시 좁아지면 원래 크기로
		await push({ code: '111111' });
		expect(cqw(digits().getAttribute('style'))).toBeCloseTo(100 / (6 * 0.57), 2);
		client.mockRestore();
		scroll.mockRestore();
	});

	it('코드 숫자 크기는 자릿수에서 계산한다: 4자리와 6자리 모두 상자 폭을 넘지 않는다 (AC2)', async () => {
		setup();
		await push({ code: '4829' });
		// 자릿수 × 0.57 글자 폭 ≤ 100cqw
		expect(cqw(digits().getAttribute('style')) * 4 * 0.57).toBeCloseTo(100, 1);
		await push({ code: '482913' });
		expect(cqw(digits().getAttribute('style')) * 6 * 0.57).toBeCloseTo(100, 1);
	});

	it('어두운 불투명 바탕에 밝은 글자이고 오른쪽 위에 얹힌다 (AC2, AC3)', async () => {
		setup();
		await push({});
		const cls = card().className;
		expect(cls).toContain('bg-foreground');
		expect(cls).toContain('text-background');
		expect(cls).not.toMatch(/bg-[\w-]+\/\d+/); // 비침(불투명도) 없음
		expect(cls).not.toMatch(/\bopacity-/);
		expect(cls).toContain('absolute');
		expect(cls).toMatch(/\btop-/);
		expect(cls).toMatch(/\bright-/);
		expect(cls).not.toMatch(/\bleft-/); // 왼쪽 위에는 얹지 않는다
	});

	it('끊기면 코드가 흐려지고 배너 안에 "연결이 끊겼습니다. 다시 연결하는 중…"이 보인다 (AC5)', async () => {
		setup({ offline: true });
		await push({});
		expect(card().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(digits().getAttribute('data-stale')).toBe('true');
		expect(digits().className).toMatch(/\bopacity-/);
		await push({ stale: true, code: null, slotEndsAt: null });
		expect(screen.queryByTestId('projector-code')).toBeNull();
		expect(card().textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
	});

	it('끊김은 색만으로 전하지 않는다(아이콘과 글)', async () => {
		setup({ offline: true });
		await push({});
		expect(card().querySelector('svg[data-icon], [data-notice] svg, [data-notice]')).not.toBeNull();
	});
});
