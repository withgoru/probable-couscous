// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttendanceWindow, ClassSnapshot, LiveState } from '#lib/classLive.js';
import type { DeckSnapshot } from '#lib/deckBridge.js';
import type { ChatMessage, LiveChat } from '#lib/chat.js';

// 수업 연결과 슬라이드 다리는 흉내 낸다(교수 수업 화면 테스트와 같은 방식)
const live = vi.hoisted(() => ({ listener: null as ((s: unknown) => void) | null, goto: vi.fn(), stop: vi.fn(), reload: vi.fn(), options: null as unknown }));
vi.mock('#lib/classLive.js', () => ({
	connectClass: (_id: number, options: unknown) => {
		live.options = options;
		return {
			subscribe: (fn: (s: unknown) => void) => {
				live.listener = fn;
				return () => {};
			},
			goto: live.goto,
			setMode: vi.fn(),
			reload: live.reload,
			stop: live.stop
		};
	}
}));
type FakeDeck = { listener: ((s: DeckSnapshot) => void) | null; options: { onIntent?: unknown }; goto: ReturnType<typeof vi.fn>; setMode: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
const decks = vi.hoisted(() => ({ all: [] as FakeDeck[] }));
vi.mock('#lib/deckBridge.js', () => ({
	connectDeck: (_frame: unknown, options: { onIntent?: unknown } = {}) => {
		const deck: FakeDeck = { listener: null, options, goto: vi.fn(), setMode: vi.fn(), stop: vi.fn() };
		decks.all.push(deck);
		return {
			subscribe: (fn: (s: DeckSnapshot) => void) => {
				deck.listener = fn;
				return () => {};
			},
			goto: deck.goto,
			setMode: deck.setMode,
			stop: deck.stop
		};
	}
}));

// 출석코드 받아 오기(T015)도 흉내 낸다. 테스트가 코드를 넣는다
const attendance = vi.hoisted(() => ({
	listener: null as ((s: unknown) => void) | null,
	ids: [] as [number, number][],
	onClosed: null as (() => void) | null,
	stop: vi.fn()
}));
vi.mock('#lib/attendanceCode.js', async (original) => ({
	...(await original<object>()),
	connectAttendanceCode: (classroomId: number, sessionId: number, options: { onClosed?: () => void }) => {
		attendance.ids.push([classroomId, sessionId]);
		attendance.onClosed = options.onClosed ?? null;
		return {
			subscribe: (fn: (s: unknown) => void) => {
				attendance.listener = fn;
				fn({ status: 'loading', code: null, slotEndsAt: null, closesAt: null, stale: false, message: null });
				return () => {};
			},
			serverNow: () => Date.now(),
			refresh: vi.fn(),
			stop: attendance.stop
		};
	}
}));

import ProjectorPage from './+page.svelte';

const CLASSROOM = { id: 7, name: '웹 프로그래밍', section_name: null, status: 'active', student_count: 40, session_count: 3, created_at: 'x' } as const;
const STATE: LiveState = {
	session: { id: 5, title: '3주차 1회차', status: 'live', version: 3, started_at: '2026-03-04T05:00:00+00:00' },
	deck: { id: 9, slide_count: 4, available: true, public: false },
	current: { slide: 2, click: 1 },
	items: []
};
const snapshot = (over: Partial<ClassSnapshot> = {}): ClassSnapshot => ({
	status: 'live',
	liveSessionId: 5,
	state: STATE,
	presence: null,
	goodbye: null,
	loadError: null,
	loaded: true,
	...over
});

async function server(s: ClassSnapshot) {
	await act(() => live.listener?.(s));
}
async function open(s: ClassSnapshot = snapshot()) {
	render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
	await server(s);
}
const deck = () => decks.all[0];

beforeEach(() => {
	decks.all = [];
	live.listener = null;
	live.goto.mockReset();
	live.stop.mockReset();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	// 테스트가 넣은 전체 화면 API를 치운다(다음 테스트로 새지 않게)
	delete (document.documentElement as { requestFullscreen?: unknown }).requestFullscreen;
	delete (document as { exitFullscreen?: unknown }).exitFullscreen;
	Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
});

describe('슬라이드만 화면 가득 (AC19)', () => {
	it('프로젝터로 연결하고 슬라이드 하나만 보인다', async () => {
		await open();
		expect(live.options).toMatchObject({ role: 'projector' });
		const frame = screen.getByTitle('슬라이드') as HTMLIFrameElement;
		expect(frame.getAttribute('src')).toBe('/decks/9/');
		expect(document.querySelectorAll('iframe')).toHaveLength(1); // 다음 슬라이드 미리보기 없음
		expect(screen.queryByText(/노트/)).toBeNull();
		expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
		expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
		expect(document.title).toContain('3주차 1회차');
		// 화면 낭독기용 제목은 있지만 보이지 않는다(슬라이드 위에 얹지 않는다)
		expect(screen.getByRole('heading', { level: 1, name: '3주차 1회차 · 프로젝터 화면' }).className).toContain('sr-only');
	});

	it('16:9 맞춤 상자에 슬라이드를 얹는다', async () => {
		await open();
		const box = (screen.getByTitle('슬라이드') as HTMLElement).parentElement as HTMLElement;
		expect(box.className).toContain('aspect-video');
	});

	it('전체 화면 버튼과 F 키로 전체 화면이 된다', async () => {
		const request = vi.fn(() => Promise.resolve());
		document.documentElement.requestFullscreen = request;
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '전체 화면' }));
		expect(request).toHaveBeenCalledTimes(1);
		await fireEvent.keyDown(window, { key: 'f' });
		await fireEvent.keyDown(window, { key: 'F' });
		expect(request).toHaveBeenCalledTimes(3);
	});

	it('전체 화면이면 F 키로 빠져나오고 전체 화면 버튼을 숨긴다', async () => {
		const exit = vi.fn(() => Promise.resolve());
		document.exitFullscreen = exit;
		await open();
		Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => document.documentElement });
		await act(() => document.dispatchEvent(new Event('fullscreenchange')));
		expect(screen.queryByRole('button', { name: '전체 화면' })).toBeNull();
		await fireEvent.keyDown(window, { key: 'f' });
		expect(exit).toHaveBeenCalled();
		Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
		await act(() => document.dispatchEvent(new Event('fullscreenchange')));
		expect(screen.getByRole('button', { name: '전체 화면' })).toBeTruthy();
	});

	it('F 키는 다른 키를 함께 누르거나(Ctrl+F 찾기) 길게 누르면 받지 않고, 받으면 브라우저 기본 동작을 막는다', async () => {
		const request = vi.fn(() => Promise.resolve());
		document.documentElement.requestFullscreen = request;
		await open();
		for (const mod of ['ctrlKey', 'metaKey', 'altKey']) await fireEvent.keyDown(window, { key: 'f', [mod]: true });
		await fireEvent.keyDown(window, { key: 'f', repeat: true });
		expect(request).not.toHaveBeenCalled();
		const event = new KeyboardEvent('keydown', { key: 'f', cancelable: true });
		window.dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('전체 화면을 켤 수 없으면 무엇을 하면 되는지 구석에 알린다', async () => {
		document.documentElement.requestFullscreen = vi.fn(() => Promise.reject(new Error('denied')));
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '전체 화면' }));
		expect(await screen.findByText('전체 화면을 켤 수 없습니다. 브라우저의 전체 화면(F11)을 써 주세요.')).toBeTruthy();
	});

	it('전체 화면 버튼은 마우스를 움직이지 않으면 3초 뒤 숨고, 움직이거나 초점이 가면 다시 보인다', async () => {
		vi.useFakeTimers();
		await open();
		expect(screen.getByRole('button', { name: '전체 화면' })).toBeTruthy();
		await act(() => vi.advanceTimersByTime(3_000));
		expect(screen.queryByRole('button', { name: '전체 화면' })).toBeNull();
		await fireEvent.mouseMove(window);
		const button = screen.getByRole('button', { name: '전체 화면' });
		button.focus();
		await act(() => vi.advanceTimersByTime(10_000));
		expect(screen.getByRole('button', { name: '전체 화면' })).toBeTruthy(); // 초점이 있으면 숨기지 않는다
		await fireEvent.keyDown(window, { key: 'Tab' });
		expect(screen.getByRole('button', { name: '전체 화면' })).toBeTruthy();
	});

	it('전체 화면 버튼은 오른쪽 아래 구석에 있다(왼쪽 위에 얹지 않는다, AC21)', async () => {
		await open();
		const button = screen.getByRole('button', { name: '전체 화면' });
		expect(button.closest('[data-corner="bottom-right"]')).toBeTruthy();
	});
});

describe('교수 위치를 따라오고 직접 넘기지 않는다 (AC20)', () => {
	it('서버의 위치(슬라이드와 단계)로 슬라이드를 옮긴다', async () => {
		await open();
		expect(deck().setMode).toHaveBeenCalledWith('present');
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 });
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
		console.log("DECKS", decks.all.length); // 위치가 바뀌어도 다리를 다시 만들지 않는다
	});

	it('iframe이 먼저 생기고 위치가 나중에 와도 그 위치로 간다', async () => {
		render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ state: { ...STATE, current: { slide: 1, click: 0 } } }));
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
	});

	it('묶음이 바뀌면 예전 다리를 닫고 새 다리로 지금 위치를 보낸다', async () => {
		await open();
		const old = deck();
		await server(snapshot({ state: { ...STATE, deck: { id: 10, slide_count: 4, available: true, public: false } } }));
		expect(old.stop).toHaveBeenCalled();
		expect(decks.all).toHaveLength(2);
		expect(decks.all[1].goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 });
		expect((screen.getByTitle('슬라이드') as HTMLIFrameElement).getAttribute('src')).toBe('/decks/10/');
	});

	it('키보드와 슬라이드 안의 넘기기로 넘겨지지 않는다', async () => {
		await open();
		for (const key of ['ArrowRight', 'ArrowLeft', ' ', 'PageDown', 'Enter']) await fireEvent.keyDown(window, { key });
		expect(live.goto).not.toHaveBeenCalled();
		expect(deck().options.onIntent).toBeUndefined();
	});

	it('슬라이드 iframe은 누르거나 초점을 받지 않는다(F 키가 늘 이 화면에 온다)', async () => {
		await open();
		const frame = screen.getByTitle('슬라이드') as HTMLIFrameElement;
		expect(frame.getAttribute('tabindex')).toBe('-1');
		expect(frame.className).toContain('pointer-events-none');
	});
});

describe('연결 끊김 표시 (AC21)', () => {
	it('평소에는 아무 표시도 없고, 끊기면 오른쪽 아래에만 작게 보인다', async () => {
		await open();
		const corner = document.querySelector('[data-connection-notice]') as HTMLElement;
		expect(corner.getAttribute('role')).toBe('status');
		expect(corner.textContent?.trim()).toBe('');
		await server(snapshot({ status: 'reconnecting' }));
		expect(corner.textContent).toContain('연결 끊김');
		expect(corner.closest('[data-corner="bottom-right"]')).toBeTruthy();
		expect(screen.getByTitle('슬라이드')).toBeTruthy(); // 슬라이드는 그대로
	});

	it('다시 붙으면 표시가 사라지고 교수의 현재 위치로 간다', async () => {
		await open();
		await server(snapshot({ status: 'reconnecting' }));
		await server(snapshot({ status: 'live', state: { ...STATE, current: { slide: 4, click: 0 } } }));
		expect((document.querySelector('[data-connection-notice]') as HTMLElement).textContent?.trim()).toBe('');
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 4, click: 0 });
	});
});

describe('슬라이드를 보일 수 없을 때', () => {
	it('불러오는 동안', async () => {
		render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ state: null, liveSessionId: null, loaded: false, status: 'connecting' }));
		expect(screen.getByText('수업을 불러오는 중…')).toBeTruthy();
	});

	it('처음 불러오기에 실패하면 이유와 할 일을 보인다', async () => {
		render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ state: null, liveSessionId: null, loaded: false, loadError: '불러오지 못했습니다 (500)' }));
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('불러오지 못했습니다 (500)');
		expect(alert.textContent).toContain('잠시 뒤 자동으로 다시 불러옵니다.');
	});

	it('보던 수업이 끝나면(진행 중인 회차가 사라지면) 수업이 끝났다고 알린다', async () => {
		await open();
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
		expect(screen.queryByText('진행 중인 수업이 없습니다.')).toBeNull();
		expect(deck().stop).toHaveBeenCalled();
	});

	it('진행 중인 수업이 없으면 그렇게 알린다', async () => {
		await open(snapshot({ state: null, liveSessionId: null }));
		expect(screen.getByText('진행 중인 수업이 없습니다.')).toBeTruthy();
	});

	it('수업이 끝나면 그렇게 알린다', async () => {
		await open(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
		expect(screen.queryByTitle('슬라이드')).toBeNull();
	});

	it('슬라이드가 없는 수업은 회차 이름을 크게 보인다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		expect(screen.getByText('3주차 1회차', { selector: 'p' })).toBeTruthy();
		expect(screen.queryByTitle('슬라이드')).toBeNull();
	});

	it('묶음이 열리지 않으면 그렇게 알린다', async () => {
		await open(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		expect(screen.getByText('슬라이드를 열 수 없습니다.')).toBeTruthy();
	});

	it('권한이 없거나 없는 강좌면 안내만 보인다', () => {
		render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: null, notice: { status: 403, message: '이 강좌를 볼 권한이 없습니다.' } } });
		expect(screen.getByRole('alert').textContent).toContain('이 강좌를 볼 권한이 없습니다.');
		expect(decks.all).toHaveLength(0);
	});

	it('화면을 떠나면 연결을 닫는다', async () => {
		await open();
		cleanup();
		expect(live.stop).toHaveBeenCalled();
	});
});

// --- T047: 수업 시작 취소(AC56) -----------------------------------------------------------------

describe('수업 시작이 취소되면 (AC56)', () => {
	const CANCELLED = '수업 시작이 취소되었습니다. 이 창을 닫아도 됩니다.';
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const CHAT: LiveChat = { mode: 'free', on_projector: true, messages: [] };
	const gone = (ended?: number[]) => snapshot({ state: null, liveSessionId: null, endedSessionIds: ended });
	const sidebar = () => document.querySelector('aside[data-projector-sidebar]:not([inert])');
	const banner = () => document.querySelector('[data-projector-code-banner]');

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
	});

	it('진행 중이던 회차가 끝난 회차 목록에 없으면 슬라이드·배너·사이드바를 내리고 취소 문구를 보인다', async () => {
		await open(snapshot({ state: { ...STATE, attendance: { window: WINDOW }, chat: CHAT } }));
		await act(() => attendance.listener?.({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null }));
		expect(banner()).not.toBeNull();
		expect(sidebar()).not.toBeNull();
		await server(gone([4]));
		expect(screen.getByText(CANCELLED)).toBeTruthy();
		expect(screen.queryByText('수업이 끝났습니다.')).toBeNull();
		expect(screen.queryByTitle('슬라이드')).toBeNull();
		expect(banner()).toBeNull();
		expect(sidebar()).toBeNull();
	});

	it('회차가 지워져 목록에서 사라져도(빈 목록) 취소다', async () => {
		await open();
		await server(gone([]));
		expect(screen.getByText(CANCELLED)).toBeTruthy();
	});

	it('예정으로 돌아간 상태를 받아도 취소다', async () => {
		await open();
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'scheduled' } }, liveSessionId: null }));
		expect(screen.getByText(CANCELLED)).toBeTruthy();
		expect(screen.queryByTitle('슬라이드')).toBeNull();
	});

	it('끝난 회차 목록에 있으면 예전처럼 끝났다고 알린다. 목록을 모르면(필드 없음)도 같다', async () => {
		await open();
		await server(gone([5]));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
		expect(screen.queryByText(CANCELLED)).toBeNull();
		await server(snapshot());
		await server(gone(undefined));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
	});

	it('같은 회차가 다시 시작되면 슬라이드로 돌아오고 취소 문구가 남지 않는다. 그 뒤 끝나면 끝남 문구다', async () => {
		await open();
		await server(gone([]));
		await server(snapshot());
		expect(screen.getByTitle('슬라이드')).toBeTruthy();
		expect(screen.queryByText(CANCELLED)).toBeNull();
		await server(gone([5]));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
		expect(screen.queryByText(CANCELLED)).toBeNull();
	});

	it('다른 회차가 시작돼도 돌아오고, 그 회차가 끝나면 끝남 문구다', async () => {
		await open();
		await server(gone([]));
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 } }, liveSessionId: 6 }));
		expect(screen.getByTitle('슬라이드')).toBeTruthy();
		await server(gone([6]));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
	});

	it('수업을 본 적이 없으면 취소 문구를 보이지 않는다', async () => {
		await open(gone([]));
		expect(screen.getByText('진행 중인 수업이 없습니다.')).toBeTruthy();
	});
});

describe('출석코드 배너 (010 AC1, AC4, 003 AC8, AC9)', () => {
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const withWindow = (window: AttendanceWindow | null) => snapshot({ state: { ...STATE, attendance: { window } } });
	async function code(over: Record<string, unknown> = {}) {
		await act(() =>
			attendance.listener?.({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null, ...over })
		);
	}
	const sidebar = () => document.querySelector('aside[data-projector-sidebar]:not([inert])');
	const banner = () => document.querySelector('[data-projector-code-banner]') as HTMLElement | null;

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
		attendance.stop.mockReset();
	});

	it('출석을 받는 동안 배너가 슬라이드 상자 위(오른쪽 위)에 얹히고, 사이드바는 열리지 않으며 슬라이드 크기는 그대로다', async () => {
		await open(withWindow(null));
		const box = (screen.getByTitle('슬라이드') as HTMLElement).parentElement as HTMLElement;
		const before = box.className;
		await server(withWindow(WINDOW));
		expect(attendance.ids).toEqual([[7, 5]]);
		await code();
		expect(sidebar()).toBeNull();
		const b = banner()!;
		expect(b).not.toBeNull();
		expect(b.className).toContain('right-');
		expect(b.className).toContain('top-');
		expect(screen.getByTitle('슬라이드').parentElement).toBe(box);
		expect(box.className).toBe(before);
		// 배너는 슬라이드와 같은 크기의 16:9 상자(위치 기준, 컨테이너) 안에 있다: 상자 바깥 검은 띠가 아니라 슬라이드 위
		const frame = b.parentElement as HTMLElement;
		expect(frame.className).toContain('relative');
		expect(frame.className).toContain('[container-type:size]');
		expect(frame.className).toContain('aspect-video');
		expect(frame.className).toContain('w-[min(100cqw,calc(100cqh*16/9))]');
		expect(frame.closest('[data-stage]')).not.toBeNull();
	});

	it('마감되면 배너가 사라지고, 다시 열면 다시 나온다. 사이드바는 그동안 계속 닫혀 있다', async () => {
		await open(withWindow(WINDOW));
		await code();
		expect(banner()).not.toBeNull();
		await server(withWindow({ ...WINDOW, open: false, closed_at: '2026-03-04T05:10:00+00:00' }));
		expect(banner()).toBeNull();
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		await server(withWindow({ ...WINDOW, opened_at: '2026-03-04T05:30:00+00:00', closes_at: '2026-03-04T05:40:00+00:00' }));
		await code({ code: '551204' });
		expect(banner()).not.toBeNull();
		expect(sidebar()).toBeNull();
		expect(screen.getByTestId('projector-code').textContent?.trim()).toBe('551204');
	});

	it('코드가 4자리여도 배너가 보인다(자릿수에 의존하지 않는다)', async () => {
		await open(withWindow(WINDOW));
		await code({ code: '4829' });
		expect(screen.getByTestId('projector-code').textContent?.trim()).toBe('4829');
	});

	it('창이 없으면 배너도 사이드바도 없다', async () => {
		await open(withWindow(null));
		expect(banner()).toBeNull();
		expect(sidebar()).toBeNull();
		expect(attendance.ids).toEqual([]);
	});

	it('수업 연결이 끊기면 배너에 끊김 안내와 흐린 코드가 보인다', async () => {
		await open(withWindow(WINDOW));
		await code();
		await server({ ...withWindow(WINDOW), status: 'reconnecting' });
		expect(banner()!.textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(screen.getByTestId('projector-code').getAttribute('data-stale')).toBe('true');
	});

	it('수업이 끝나면 배너가 없다', async () => {
		await open(withWindow(WINDOW));
		await code();
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, attendance: { window: WINDOW } } }));
		expect(banner()).toBeNull();
		expect(sidebar()).toBeNull();
	});
});

describe('출석코드 배너: 검증에서 더한 경우', () => {
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const withWindow = (window: AttendanceWindow | null) => snapshot({ state: { ...STATE, attendance: { window } } });
	async function code(over: Record<string, unknown> = {}) {
		await act(() =>
			attendance.listener?.({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null, ...over })
		);
	}
	const sidebar = () => document.querySelector('aside[data-projector-sidebar]:not([inert])');

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
		attendance.onClosed = null;
		attendance.stop.mockReset();
		live.reload.mockReset();
	});

	it('창이 열렸어도 코드를 받기 전에는 빈 배너를 그리지 않는다', async () => {
		await open(withWindow(WINDOW));
		expect(document.querySelector('[data-projector-code-banner]')).toBeNull();
		expect(sidebar()).toBeNull();
	});

	it('수업 연결이 끊겨도 코드는 따로 계속 받는다(C12). 끊김 안내는 배너에만 한 번 보인다', async () => {
		await open(withWindow(WINDOW));
		await code();
		await server({ ...withWindow(WINDOW), status: 'reconnecting' });
		expect(attendance.stop).not.toHaveBeenCalled();
		await code({ code: '551204' });
		expect(screen.getByTestId('projector-code').textContent?.trim()).toBe('551204');
		expect(screen.getAllByText(/연결이 끊겼습니다|연결 끊김/)).toHaveLength(1);
	});

	it('배너가 없으면 끊김은 구석에 보인다(002 AC21)', async () => {
		await open({ ...withWindow(null), status: 'reconnecting' });
		const corner = document.querySelector('[data-connection-notice]') as HTMLElement;
		expect(corner.textContent).toContain('연결 끊김');
	});

	it('마감 시각이 되어 닫히면 수업 상태를 다시 받는다', async () => {
		await open(withWindow(WINDOW));
		attendance.onClosed?.();
		expect(live.reload).toHaveBeenCalled();
	});

	it('마감되거나 수업이 끝나면 코드 받기를 멈춘다', async () => {
		await open(withWindow(WINDOW));
		await code();
		await server(withWindow({ ...WINDOW, open: false, closed_at: '2026-03-04T05:10:00+00:00' }));
		expect(attendance.stop).toHaveBeenCalledTimes(1);
	});

	it('슬라이드 상자는 사이드바를 뺀 자리(stage)의 폭과 높이로 16:9를 맞춘다. 사이드바가 닫혀 있으면 stage가 화면 가득이다', async () => {
		await open(withWindow(WINDOW));
		await code();
		const box = (screen.getByTitle('슬라이드') as HTMLElement).parentElement as HTMLElement;
		expect(box.className).toContain('100cqw');
		expect(box.className).toContain('100cqh');
		const stage = box.closest('[data-stage]') as HTMLElement;
		expect(stage.className).toContain('[container-type:size]');
		expect(stage.className).toContain('flex-1');
	});
});

// 004 T022: 프로젝터의 채팅(AC20~AC22). 교수가 "프로젝터에 채팅 표시"를 켜면 오른쪽 사이드바에 보인다.
// 출석 카드가 있으면 그 아래, 없으면 사이드바 전체. 공개된 글만, 최근 글이 아래(넘치는 옛 글은 위로 밀림). 프로젝터에는 켜고 끄는 조작이 없다
describe('프로젝터의 채팅 (004 AC20, AC21, AC22)', () => {
	const NOTICE = '닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다.';
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const MESSAGES: ChatMessage[] = [
		{ id: 1, author: 'student', nickname: '단단한 바위', body: '상태 코드 404는 서버 쪽 오류인가요?', at: '2026-03-04T05:01:00+00:00' },
		{ id: 2, author: 'professor', body: '아래 요청에 서버가 어떤 응답을 돌려줄지 적어 보세요.', at: '2026-03-04T05:02:00+00:00' },
		{ id: 3, author: 'student', nickname: '수줍은 여우', body: '<b>굵게</b> https://example.com', at: '2026-03-04T05:03:00+00:00' }
	];
	const chat = (over: Partial<LiveChat> = {}): LiveChat => ({ mode: 'free', on_projector: true, messages: MESSAGES, ...over });
	const state = (c: LiveChat | undefined, window: AttendanceWindow | null = null): ClassSnapshot =>
		snapshot({ state: { ...STATE, attendance: { window }, ...(c ? { chat: c } : {}) } });
	async function code() {
		await act(() =>
			attendance.listener?.({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null })
		);
	}
	const sidebar = () => document.querySelector('aside[data-projector-sidebar]:not([inert])') as HTMLElement | null;
	const chatBox = () => screen.queryByRole('region', { name: '채팅' });
	const rows = () => within(chatBox()!).getAllByRole('listitem');

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
	});

	it('승인된 글은 seq 순서대로 맨 아래에 붙고, 승인 대기·숨긴 글과 "미승인" 같은 표시는 나오지 않는다(007 AC4, AC12)', async () => {
		const list: ChatMessage[] = [
			{ id: 1, seq: 10, author: 'student', nickname: '단단한 바위', body: '먼저 공개된 글', at: '2026-03-04T05:01:00+00:00' },
			{ id: 2, seq: 40, author: 'student', nickname: '수줍은 여우', body: '나중에 승인된 글', at: '2026-03-04T05:00:30+00:00' },
			{ id: 3, seq: 20, author: 'student', nickname: '느긋한 고래', body: '승인 대기 글', at: '2026-03-04T05:02:00+00:00', review: 'pending' },
			{ id: 4, seq: 30, author: 'student', nickname: '조용한 구름', body: '숨긴 글', at: '2026-03-04T05:03:00+00:00', hidden: true }
		];
		await open(state(chat({ messages: [list[0], list[1]] })));
		expect(rows().map((r) => r.querySelector('[data-body]')?.textContent)).toEqual(['먼저 공개된 글', '나중에 승인된 글']);
		await server(state(chat({ messages: list })));
		expect(rows().map((r) => r.querySelector('[data-body]')?.textContent)).toEqual(['먼저 공개된 글', '나중에 승인된 글']);
		expect(chatBox()!.textContent).not.toContain('승인 대기');
		expect(chatBox()!.textContent).not.toContain('숨긴 글');
	});

	it('출석도 없고 채팅도 꺼져 있으면 사이드바가 없고 슬라이드가 화면 가득이다', async () => {
		await open(state(chat({ on_projector: false })));
		expect(sidebar()).toBeNull();
		expect(chatBox()).toBeNull();
	});

	it('채팅을 켜면 출석이 없을 때 사이드바 전체에 채팅이 보이고, 슬라이드는 남은 자리에 맞는다', async () => {
		await open(state(chat()));
		const aside = sidebar()!;
		expect(aside).not.toBeNull();
		expect(aside.className).toContain('w-[400px]');
		const box = chatBox()!;
		expect(aside.contains(box)).toBe(true);
		expect(box.className).toContain('flex-1');
		expect(within(aside).queryByRole('region', { name: '출석코드' })).toBeNull();
		const slide = (screen.getByTitle('슬라이드') as HTMLElement).parentElement as HTMLElement;
		expect(aside.contains(slide)).toBe(false);
		expect(slide.closest('[data-stage]')).not.toBeNull();
	});

	it('더 오래된 글이 있어도 프로젝터에는 이전 글 더 보기가 없다(AC21, T032)', async () => {
		await open(state(chat({ has_more: true })));
		expect(rows()).toHaveLength(3);
		expect(screen.queryByRole('button', { name: '이전 글 더 보기' })).toBeNull();
	});

	it('출석을 받는 동안에도 출석코드는 사이드바가 아니라 배너에 있고, 사이드바는 채팅만 있다(AC4)', async () => {
		await open(state(chat(), WINDOW));
		await code();
		const aside = sidebar()!;
		expect(within(aside).queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(within(aside).getByRole('region', { name: '채팅' })).toBeTruthy();
		const banner = document.querySelector('[data-projector-code-banner]')!;
		expect(aside.contains(banner)).toBe(false);
	});

	it('출석을 받는 동안 채팅이 꺼져 있으면 배너만 있고 사이드바는 닫혀 있다', async () => {
		await open(state(chat({ on_projector: false }), WINDOW));
		await code();
		expect(sidebar()).toBeNull();
		expect(document.querySelector('[data-projector-code-banner]')).not.toBeNull();
		expect(chatBox()).toBeNull();
	});

	it('끄면 채팅이 사라지고 사이드바가 닫힌다. 다시 켜면 나온다(AC22)', async () => {
		await open(state(chat()));
		expect(chatBox()).not.toBeNull();
		await server(state(chat({ on_projector: false })));
		expect(chatBox()).toBeNull();
		expect(sidebar()).toBeNull();
		await server(state(chat()));
		expect(chatBox()).not.toBeNull();
		expect(sidebar()).not.toBeNull();
	});

	it('출석을 받는 동안 채팅을 끄면 사이드바는 닫히고 배너는 남는다', async () => {
		await open(state(chat(), WINDOW));
		await code();
		await server(state(chat({ on_projector: false }), WINDOW));
		expect(chatBox()).toBeNull();
		expect(sidebar()).toBeNull();
		expect(screen.getByRole('region', { name: '출석코드' })).toBeTruthy();
	});

	it('글은 오래된 것부터 위에서 아래로, 닉네임과 내용이 보인다. 교수 글은 "교수" 이름과 정보색이다', async () => {
		await open(state(chat()));
		const [first, second, third] = rows();
		expect(first.textContent).toContain('단단한 바위');
		expect(first.textContent).toContain('상태 코드 404는 서버 쪽 오류인가요?');
		expect(first.getAttribute('data-kind')).toBe('student');
		expect(second.getAttribute('data-kind')).toBe('professor');
		expect(second.textContent).toContain('교수');
		expect(second.querySelector('span')!.className).toContain('text-info-text');
		expect(first.querySelector('span')!.className).not.toContain('text-info-text');
		expect(second.className).toContain('bg-info-tint');
		expect(first.className).not.toContain('bg-info-tint');
		expect(third.textContent).toContain('수줍은 여우');
	});

	it('교수 글은 다른 값이 섞여 와도 "교수"로 보인다', async () => {
		await open(state(chat({ messages: [{ id: 1, author: 'professor', nickname: '이상한 값', body: '공지', at: 'x' }] })));
		expect(rows()[0].textContent).toContain('교수');
		expect(rows()[0].textContent).not.toContain('이상한 값');
	});

	it('글은 쓴 그대로 보인다(HTML이나 링크가 되지 않는다)', async () => {
		await open(state(chat()));
		const row = rows()[2];
		expect(row.textContent).toContain('<b>굵게</b> https://example.com');
		expect(row.querySelector('b, a')).toBeNull();
		// 멀리서 읽으므로 낱말 단위로 줄을 바꾸되, 띄어쓰기 없는 긴 글도 카드 밖으로 넘치지 않는다
		const body = row.querySelector('[data-body]') as HTMLElement;
		expect(body.className).toContain('break-keep');
		expect(body.className).toContain('break-words');
	});

	it('공개된 글만 보인다: 숨긴 글과 내용 없는 항목은 없다', async () => {
		await open(
			state(
				chat({
					messages: [
						...MESSAGES,
						{ id: 4, author: 'student', nickname: '숨은 별', body: '숨긴 글', at: '2026-03-04T05:04:00+00:00', hidden: true },
						{ id: 5, hidden: true },
						{ id: 7, author: 'student', nickname: '빈 글', at: '2026-03-04T05:06:00+00:00' }
					] as ChatMessage[]
				})
			)
		);
		expect(rows()).toHaveLength(3);
		expect(rows().map((r) => r.textContent).join()).not.toContain('숨은 별');
	});

	it('새 글은 아래에 붙고, 숨기면(목록에서 빠져 오면) 사라진다', async () => {
		await open(state(chat()));
		const added: ChatMessage = { id: 6, author: 'student', nickname: '느긋한 고래', body: '방금 온 글', at: '2026-03-04T05:05:00+00:00' };
		await server(state(chat({ messages: [...MESSAGES, added] })));
		expect(rows().at(-1)!.textContent).toContain('방금 온 글');
		await server(state(chat({ messages: [MESSAGES[0], MESSAGES[1], added] })));
		expect(chatBox()!.textContent).not.toContain('굵게');
		expect(rows()).toHaveLength(3);
	});

	it('넘치면 오래된 글이 위로 밀려난다: 목록은 아래에 붙고 위가 잘린다(스크롤하지 않는다)', async () => {
		await open(state(chat()));
		const list = within(chatBox()!).getByRole('list');
		const viewport = list.parentElement as HTMLElement;
		expect(viewport.className).toContain('overflow-hidden');
		expect(viewport.className).toContain('justify-end');
		expect(viewport.className).toContain('min-h-0');
		expect(viewport.className).toContain('flex-1'); // 제목과 안내 사이를 채운다
		expect(chatBox()!.className).toContain('min-h-0'); // 사이드바 높이 안에서 줄어든다
		expect(viewport.getAttribute('tabindex')).toBeNull();
	});

	it('최근 글 50개만 그린다(넘친 옛 글은 어차피 보이지 않는다)', async () => {
		const many: ChatMessage[] = Array.from({ length: 60 }, (_, i) => ({
			id: i + 1,
			author: 'student',
			nickname: `별${i + 1}`,
			body: `글 ${i + 1}`,
			at: '2026-03-04T05:01:00+00:00'
		}));
		await open(state(chat({ messages: [...many, { id: 99, author: 'student', nickname: '숨은 별', body: '숨긴 글', at: 'x', hidden: true }] })));
		expect(rows()).toHaveLength(50);
		expect(rows()[0].textContent).toContain('글 11');
		expect(rows().at(-1)!.textContent).toContain('글 60');
	});

	it('전체 화면 버튼과 끊김 표시는 슬라이드 자리 구석에 있어 채팅 안내를 가리지 않는다', async () => {
		await open({ ...state(chat()), status: 'reconnecting' });
		const corner = document.querySelector('[data-corner="bottom-right"]') as HTMLElement;
		expect(corner.textContent).toContain('연결 끊김');
		expect(corner.closest('[data-stage]')).not.toBeNull();
		expect(corner.closest('aside')).toBeNull();
		expect((corner.closest('[data-stage]') as HTMLElement).className).toContain('relative');
	});

	it('채팅만 있으면 사이드바에 따로 이름을 붙이지 않는다(안의 채팅 구역 이름과 겹치지 않게). 출석은 이름에 들어가지 않는다', async () => {
		await open(state(chat()));
		expect(sidebar()!.getAttribute('aria-label')).toBeNull();
		cleanup();
		await open(state(chat(), WINDOW));
		await code();
		expect(sidebar()!.getAttribute('aria-label')).toBeNull();
	});

	it('아래에 AC21 안내가 보인다', async () => {
		await open(state(chat({ messages: [] })));
		expect(within(chatBox()!).getByText(NOTICE)).toBeTruthy();
	});

	it('프로젝터 화면에는 채팅을 켜고 끄는 조작이 없다(AC22)', async () => {
		await open(state(chat(), WINDOW));
		await code();
		expect(screen.queryAllByRole('switch')).toEqual([]);
		expect(screen.queryAllByRole('checkbox')).toEqual([]);
		// 조작은 사이드바 숨기기(T004)와 전체 화면뿐이다
		expect(screen.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['사이드바 숨기기', '전체 화면']);
	});

	it('학생 모두가 보는 화면이라 채팅은 낭독 알림 자리가 아니다', async () => {
		await open(state(chat()));
		expect(chatBox()!.querySelector('[aria-live], [role="log"], [role="alert"], [role="status"]')).toBeNull();
	});

	it('채팅 정보가 없는 상태(이전 서버)와 끝난 수업에는 채팅이 없다', async () => {
		await open(state(undefined));
		expect(chatBox()).toBeNull();
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, chat: chat() } }));
		expect(chatBox()).toBeNull();
		expect(sidebar()).toBeNull();
	});
});

describe('프로젝터의 퀴즈 카드 (005 AC21~AC24, T022)', () => {
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const MESSAGES: ChatMessage[] = [{ id: 1, author: 'student', nickname: '단단한 바위', body: '질문이 있습니다.', at: '2026-03-04T05:01:00+00:00' }];
	const SHOWN = {
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'open' as const,
		result_shown: false,
		count: 0
	};
	const state = (o: { quiz?: unknown; chat?: boolean | null; window?: AttendanceWindow | null }): ClassSnapshot =>
		snapshot({
			state: {
				...STATE,
				attendance: { window: o.window ?? null },
				...(o.chat === null || o.chat === undefined ? {} : { chat: { mode: 'free', on_projector: o.chat, messages: MESSAGES } }),
				quiz: { shown: o.quiz ?? null }
			} as LiveState
		});
	async function code() {
		await act(() =>
			attendance.listener?.({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null })
		);
	}
	const sidebar = () => document.querySelector('aside[data-projector-sidebar]:not([inert])') as HTMLElement | null;
	const quizCard = () => screen.queryByRole('region', { name: '퀴즈' });

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
	});

	it('퀴즈만 열렸으면 사이드바가 생기고, 슬라이드는 남은 자리에 16:9로 맞는다', async () => {
		await open(state({ quiz: SHOWN }));
		const aside = sidebar()!;
		expect(aside).not.toBeNull();
		expect(aside.className).toContain('w-[400px]');
		expect(within(aside).getByRole('region', { name: '퀴즈' })).toBeTruthy();
		const slide = (screen.getByTitle('슬라이드') as HTMLElement).parentElement as HTMLElement;
		expect(aside.contains(slide)).toBe(false);
		expect(slide.closest('[data-stage]')).not.toBeNull();
	});

	// 출석 × 퀴즈 × 채팅 여덟 가지. 사이드바는 퀴즈 카드와 채팅만 있고(출석은 배너), 둘 다 없으면 닫혀 있다
	const cases: [boolean, boolean, boolean][] = [];
	for (const a of [false, true]) for (const q of [false, true]) for (const c of [false, true]) cases.push([a, q, c]);
	it.each(cases)('출석 %s × 퀴즈 %s × 채팅 %s', async (a, q, c) => {
		await open(state({ quiz: q ? SHOWN : null, chat: c, window: a ? WINDOW : null }));
		if (a) await code();
		const want = [q && '퀴즈', c && '채팅'].filter(Boolean);
		expect(!!document.querySelector('[data-projector-code-banner]')).toBe(a);
		if (want.length === 0) {
			expect(sidebar()).toBeNull();
			return;
		}
		const aside = sidebar()!;
		expect(aside).not.toBeNull();
		const got = [...aside.querySelectorAll('section')].map((s) => {
			const id = s.getAttribute('aria-labelledby');
			return id ? document.getElementById(id)?.textContent?.trim() : s.getAttribute('aria-label');
		});
		expect(got).toEqual(want);
	});

	it('퀴즈 카드는 채팅 표시 스위치와 상관없다(켜도 꺼도 있다)', async () => {
		await open(state({ quiz: SHOWN, chat: false }));
		expect(quizCard()).not.toBeNull();
		await server(state({ quiz: SHOWN, chat: true }));
		expect(quizCard()).not.toBeNull();
		await server(state({ quiz: SHOWN, chat: false }));
		expect(quizCard()).not.toBeNull();
	});

	it('퀴즈 카드는 줄어들지 않고 채팅이 남는 높이를 쓴다', async () => {
		await open(state({ quiz: SHOWN, chat: true, window: WINDOW }));
		await code();
		expect(quizCard()!.className).toContain('flex-none');
		expect(screen.getByRole('region', { name: '채팅' }).className).toContain('flex-1');
	});

	it('채팅은 남는 높이를 재는 상자 안에 있고, 남는 자리가 160px 이하면 가는 띠로 남지 않게 숨는다(T013 720p)', async () => {
		await open(state({ quiz: SHOWN, chat: true, window: WINDOW }));
		await code();
		const room = document.querySelector('[data-chat-room]') as HTMLElement;
		expect(room.className).toContain('flex-1');
		expect(room.className).toContain('[container-type:size]');
		expect(room.contains(screen.getByRole('region', { name: '채팅' }))).toBe(true);
		expect(screen.getByRole('region', { name: '채팅' }).className).toContain('[@container(max-height:160px)]:hidden');
	});

	it('내리면 카드가 사라지고, 채팅도 없으면 사이드바가 닫힌다(AC6). 다시 보이면 나온다', async () => {
		await open(state({ quiz: SHOWN }));
		expect(quizCard()).not.toBeNull();
		await server(state({ quiz: null }));
		expect(quizCard()).toBeNull();
		expect(sidebar()).toBeNull();
		await server(state({ quiz: { ...SHOWN, state: 'closed', result_shown: true, result: { total: 3 }, kind: 'short', choices: [] } }));
		expect(quizCard()).not.toBeNull();
	});

	it('내려도 채팅은 남고 배너도 남는다', async () => {
		await open(state({ quiz: SHOWN, chat: true, window: WINDOW }));
		await code();
		await server(state({ quiz: null, chat: true, window: WINDOW }));
		expect(quizCard()).toBeNull();
		expect(sidebar()).not.toBeNull();
		expect(screen.getByRole('region', { name: '채팅' })).toBeTruthy();
		expect(screen.getByRole('region', { name: '출석코드' })).toBeTruthy();
	});

	it('응답 인원이 바뀌면 카드의 인원이 바뀐다', async () => {
		await open(state({ quiz: SHOWN }));
		expect(quizCard()!.textContent).toContain('응답 0명');
		await server(state({ quiz: { ...SHOWN, count: 5 } }));
		expect(quizCard()!.textContent).toContain('응답 5명');
	});

	it('수업이 끝나면 카드가 없다', async () => {
		await open(state({ quiz: SHOWN }));
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, quiz: { shown: null } } as LiveState }));
		expect(quizCard()).toBeNull();
	});

	it('교수용 퀴즈 상태(프로젝터에 올 수 없는 모양)가 와도 카드를 그리지 않는다', async () => {
		await open(snapshot({ state: { ...STATE, quiz: { quizzes: [], shown: null, connected: 0 } } as unknown as LiveState }));
		expect(quizCard()).toBeNull();
		expect(sidebar()).toBeNull();
	});

	it('사이드바의 이름에 퀴즈가 들어간다(출석·퀴즈·채팅 조합)', async () => {
		await open(state({ quiz: SHOWN, chat: true }));
		expect(sidebar()!.getAttribute('aria-label')).toBe('퀴즈와 채팅');
		await server(state({ quiz: SHOWN }));
		expect(sidebar()!.getAttribute('aria-label')).toBe('퀴즈');
		await server(state({ quiz: null, chat: true }));
		expect(sidebar()!.getAttribute('aria-label')).toBeNull();
	});

	it('N50 교수용 모양이 shown 객체를 갖고 와도 카드·사이드바가 없다', async () => {
		await open(snapshot({ state: { ...STATE, quiz: { quizzes: [], shown: { id: 31, result_shown: false }, connected: 0 } } as unknown as LiveState }));
		expect(quizCard()).toBeNull();
		expect(sidebar()).toBeNull();
	});

	it('N57-59 사이드바 이름에는 출석이 들어가지 않는다', async () => {
		await open(state({ quiz: SHOWN, chat: true, window: WINDOW }));
		await code();
		expect(sidebar()!.getAttribute('aria-label')).toBe('퀴즈와 채팅');
		await server(state({ quiz: SHOWN, chat: false, window: WINDOW }));
		expect(sidebar()!.getAttribute('aria-label')).toBe('퀴즈');
	});

	it('N75-76 채팅 상자는 세로 flex에서 줄어들 수 있다', async () => {
		await open(state({ quiz: SHOWN, chat: true }));
		const room = document.querySelector('[data-chat-room]') as HTMLElement;
		expect(room.className).toContain('min-h-0');
		expect(room.className).toContain('flex-col');
	});
});

// 010 T003: 기본 숨김 사이드바(AC6~AC8, AC12, AC13, AC14)
describe('기본 숨김 사이드바 (010 T003)', () => {
	const SHOWN = {
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'open' as const,
		result_shown: false,
		count: 0
	};
	const MESSAGES: ChatMessage[] = [{ id: 1, author: 'student', nickname: '단단한 바위', body: '질문이 있습니다.', at: '2026-03-04T05:01:00+00:00' }];
	const st = (o: { quiz?: unknown; chat?: boolean; messages?: ChatMessage[]; current?: { slide: number; click: number } }): ClassSnapshot =>
		snapshot({
			state: {
				...STATE,
				...(o.current ? { current: o.current } : {}),
				chat: { mode: 'free', on_projector: o.chat ?? false, messages: o.messages ?? MESSAGES },
				quiz: { shown: o.quiz ?? null }
			} as LiveState
		});
	const aside = () => document.querySelector('aside[data-projector-sidebar]') as HTMLElement | null;
	const isOpen = () => !!aside() && !aside()!.hasAttribute('inert');

	beforeEach(() => {
		attendance.ids = [];
		attendance.listener = null;
	});

	it('처음 열면 사이드바가 닫혀 있고(폭 0, inert, aria-hidden) 슬라이드가 화면 가득이다(AC1)', async () => {
		await open(st({}));
		const a = aside()!;
		expect(a).not.toBeNull(); // DOM에서 지우지 않는다
		expect(isOpen()).toBe(false);
		expect(a.getAttribute('aria-hidden')).toBe('true');
		expect(a.className).toContain('w-0');
		expect(a.className).not.toContain('w-[400px]');
		expect(a.hasAttribute('hidden')).toBe(false);
		const stage = (screen.getByTitle('슬라이드').parentElement as HTMLElement).closest('[data-stage]') as HTMLElement;
		expect(stage.className).toContain('flex-1');
	});

	it('퀴즈를 열면 열리고 카드가 있고, 결과 보이기도 그대로이며, 내리면 닫힌다(AC6, AC7)', async () => {
		await open(st({}));
		await server(st({ quiz: SHOWN }));
		expect(isOpen()).toBe(true);
		expect(aside()!.getAttribute('aria-hidden')).toBeNull();
		expect(aside()!.className).toContain('w-[400px]');
		expect(within(aside()!).getByRole('region', { name: '퀴즈' })).toBeTruthy();
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		await server(st({ quiz: { ...SHOWN, state: 'closed', result_shown: true, result: { total: 3 } } }));
		expect(isOpen()).toBe(true);
		await server(st({}));
		expect(isOpen()).toBe(false);
	});

	it('채팅 표시를 켜면 열리고 끄면 닫힌다(AC7)', async () => {
		await open(st({}));
		await server(st({ chat: true }));
		expect(isOpen()).toBe(true);
		await server(st({ chat: false }));
		expect(isOpen()).toBe(false);
	});

	it('닫혀 있는 동안 새 채팅 글이 와도 열리지 않고 알림 표시도 없다(AC8)', async () => {
		await open(st({}));
		await server(st({ messages: [...MESSAGES, { id: 2, author: 'student', nickname: '수줍은 여우', body: '새 글', at: '2026-03-04T05:02:00+00:00' }] }));
		expect(isOpen()).toBe(false);
		expect(screen.queryByText(/새 글|새 메시지/)).toBeNull();
		expect(document.querySelector('[role="status"][data-chat-badge], [data-chat-badge]')).toBeNull();
	});

	it('열리고 닫히는 동안 슬라이드 iframe 요소와 위치 메시지는 그대로다(AC12)', async () => {
		await open(st({}));
		const frame = screen.getByTitle('슬라이드');
		await server(st({ quiz: SHOWN }));
		expect(screen.getByTitle('슬라이드')).toBe(frame);
		await server(st({}));
		expect(screen.getByTitle('슬라이드')).toBe(frame);
		// 위치는 서버가 알려 준 그대로만 보낸다(사이드바 때문에 다른 위치로 옮기지 않는다)
		for (const call of deck().goto.mock.calls) expect(call[0]).toEqual({ slide: 2, click: 1 });
		expect(decks.all).toHaveLength(1); // 다리도 다시 만들지 않는다
	});

	it('폭 전환은 움직임 줄이기에서 꺼진다(AC13): motion-safe 전환만 쓴다', async () => {
		await open(st({}));
		const cls = aside()!.className;
		expect(cls).toContain('motion-safe:transition-[width]');
		expect(cls.replace(/motion-safe:transition-\[width\]/g, '')).not.toMatch(/(^|\s)transition/);
	});

	it('처음 불러온 상태에서 퀴즈가 올라와 있으면 열려 있다(AC14)', async () => {
		await open(st({ quiz: SHOWN }));
		expect(isOpen()).toBe(true);
	});

	it('연결이 끊겼다 돌아오면 지금 상태로 다시 그린다(AC14)', async () => {
		await open(st({ quiz: SHOWN }));
		await server({ ...st({ quiz: SHOWN }), status: 'reconnecting' });
		expect(isOpen()).toBe(true);
		await server(st({}));
		expect(isOpen()).toBe(false);
	});

	it('수업이 끝나면 사이드바가 열려 있지 않다', async () => {
		await open(st({ quiz: SHOWN }));
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, quiz: { shown: SHOWN } } as LiveState }));
		expect(isOpen()).toBe(false);
	});
});

describe('사이드바 숨기기·보이기 조작 (010 T004: AC9~AC12, AC25)', () => {
	const SHOWN = {
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'open' as const,
		result_shown: false,
		count: 0
	};
	const st = (o: { quiz?: unknown; chat?: boolean }): ClassSnapshot =>
		snapshot({
			state: {
				...STATE,
				attendance: { window: null },
				chat: { mode: 'free', on_projector: o.chat === true, messages: [] },
				quiz: { shown: o.quiz ?? null }
			} as LiveState
		});
	const isOpen = () => document.querySelector('aside[data-projector-sidebar]:not([inert])') !== null;
	const hideButton = () => screen.queryByRole('button', { name: '사이드바 숨기기' });
	const showButton = () => screen.queryByRole('button', { name: '사이드바 보이기' });
	const key = (k: string, extra: KeyboardEventInit = {}) => fireEvent.keyDown(window, { key: k, ...extra });

	it('내용이 있고 보일 때 S 키가 숨기고, 다시 누르면 보인다(대소문자 모두)', async () => {
		await open(st({ quiz: SHOWN }));
		expect(isOpen()).toBe(true);
		await key('s');
		expect(isOpen()).toBe(false);
		await key('S');
		expect(isOpen()).toBe(true);
	});

	it('내용이 없으면 S 키는 아무 일도 하지 않는다(기본 동작도 막지 않는다)', async () => {
		await open(st({}));
		const event = new KeyboardEvent('keydown', { key: 's', cancelable: true });
		window.dispatchEvent(event);
		expect(isOpen()).toBe(false);
		expect(event.defaultPrevented).toBe(false);
		// 숨은 채로 내용이 생기면 보통대로 나타난다(몰래 눌린 숨김이 남지 않는다)
		await server(st({ quiz: SHOWN }));
		expect(isOpen()).toBe(true);
	});

	it('S 키는 Ctrl·Meta·Alt 조합과 길게 누름을 무시한다', async () => {
		await open(st({ quiz: SHOWN }));
		for (const mod of ['ctrlKey', 'metaKey', 'altKey']) await key('s', { [mod]: true });
		await key('s', { repeat: true });
		expect(isOpen()).toBe(true);
	});

	it('입력 칸에서 누른 S는 글자 입력이라 받지 않는다(AC25)', async () => {
		await open(st({ quiz: SHOWN }));
		const input = document.createElement('input');
		document.body.append(input);
		await fireEvent.keyDown(input, { key: 's', bubbles: true });
		input.remove();
		expect(isOpen()).toBe(true);
	});

	it('직접 숨기면 마감·새 채팅 글로는 안 나타나고, 새 액션(결과 보이기)이면 다시 나타난다(AC9)', async () => {
		await open(st({ quiz: SHOWN }));
		await key('s');
		await server(st({ quiz: { ...SHOWN, state: 'closed' } }));
		expect(isOpen()).toBe(false);
		await server(st({ quiz: { ...SHOWN, state: 'closed', result_shown: true } }));
		expect(isOpen()).toBe(true);
	});

	it('버튼: 보일 때는 "사이드바 숨기기"(aria-expanded=true), 숨은 뒤에는 "사이드바 보이기"(false)로 바뀌고 눌러서 동작한다(AC9, AC10)', async () => {
		await open(st({ quiz: SHOWN }));
		const hide = hideButton()!;
		expect(hide.getAttribute('aria-expanded')).toBe('true');
		expect(hide.querySelector('svg')).not.toBeNull(); // 아이콘과 글을 함께
		await fireEvent.click(hide);
		expect(isOpen()).toBe(false);
		const show = showButton()!;
		expect(show.getAttribute('aria-expanded')).toBe('false');
		expect(hideButton()).toBeNull();
		await fireEvent.click(show);
		expect(isOpen()).toBe(true);
		expect(hideButton()!.getAttribute('aria-expanded')).toBe('true');
	});

	it('버튼은 사이드바를 가리키고(aria-controls) 오른쪽 아래 구석에서 전체 화면 버튼·끊김 표시와 한 줄에 놓인다(AC11)', async () => {
		await open({ ...st({ chat: true }), status: 'reconnecting' });
		const button = hideButton()!;
		const corner = button.closest('[data-corner="bottom-right"]')!;
		expect(corner).not.toBeNull();
		expect(corner.contains(screen.getByRole('button', { name: '전체 화면' }))).toBe(true);
		expect(corner.querySelector('[data-connection-notice]')).not.toBeNull();
		const aside = document.querySelector('aside[data-projector-sidebar]')!;
		expect(aside.id).not.toBe('');
		expect(button.getAttribute('aria-controls')).toBe(aside.id);
		expect(button.className).toContain('btn'); // 44px 이상은 btn이 정한다(C14)
	});

	it('내용이 없으면 버튼이 나타나지 않는다. 내용이 모두 없어지면 버튼도 사라진다(AC10)', async () => {
		await open(st({}));
		expect(hideButton()).toBeNull();
		expect(showButton()).toBeNull();
		await server(st({ chat: true }));
		expect(hideButton()).not.toBeNull();
		await key('s');
		expect(showButton()).not.toBeNull();
		await server(st({}));
		expect(showButton()).toBeNull();
		expect(hideButton()).toBeNull();
	});

	it('수업이 끝나면 버튼이 없다', async () => {
		await open(st({ quiz: SHOWN }));
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, quiz: { shown: SHOWN } } as LiveState }));
		expect(hideButton()).toBeNull();
		expect(showButton()).toBeNull();
	});

	it('버튼은 마우스를 움직이지 않으면 3초 뒤 숨고, 움직이거나 초점이 가면 다시 보이며, 초점이 있으면 숨지 않는다(AC11)', async () => {
		vi.useFakeTimers();
		await open(st({ quiz: SHOWN }));
		expect(hideButton()).not.toBeNull();
		await act(() => vi.advanceTimersByTime(3_000));
		expect(hideButton()).toBeNull();
		await fireEvent.mouseMove(window);
		expect(hideButton()).not.toBeNull();
		hideButton()!.focus();
		await act(() => vi.advanceTimersByTime(10_000));
		expect(hideButton()).not.toBeNull();
	});

	it('S 키를 눌러도 버튼이 나타난다(키보드로 다니는 사람, AC11)', async () => {
		vi.useFakeTimers();
		await open(st({ quiz: SHOWN }));
		await act(() => vi.advanceTimersByTime(3_000));
		expect(hideButton()).toBeNull();
		await key('s');
		expect(showButton()).not.toBeNull();
	});

	it('숨기기·보이기는 서버 요청도 슬라이드 위치 이동도 보내지 않고 슬라이드 iframe도 그대로다(AC12)', async () => {
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		await open(st({ quiz: SHOWN }));
		const frameBefore = screen.getByTitle('슬라이드');
		const gotoBefore = deck().goto.mock.calls.length;
		live.goto.mockClear();
		fetchSpy.mockClear();
		await key('s');
		await key('s');
		await fireEvent.click(hideButton()!);
		await fireEvent.click(showButton()!);
		expect(fetchSpy).not.toHaveBeenCalled();
		expect(live.goto).not.toHaveBeenCalled();
		expect(live.reload).not.toHaveBeenCalled();
		expect(deck().goto.mock.calls.length).toBe(gotoBefore);
		expect(screen.getByTitle('슬라이드')).toBe(frameBefore);
		fetchSpy.mockRestore();
	});

	it('창이 둘이면 서로 영향이 없다: 한 창에서 숨겨도 다른 창은 그대로다(AC12)', async () => {
		const a = render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(st({ quiz: SHOWN }));
		const b = render(ProjectorPage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(st({ quiz: SHOWN }));
		const asideOf = (c: { container: HTMLElement }) => c.container.querySelector('aside[data-projector-sidebar]') as HTMLElement;
		// 시험 환경은 한 window에 두 화면이 붙어 S 키를 둘 다 받는다. 그래서 키로 둘을 숨긴 뒤 한 화면의 버튼만 눌러 화면마다 상태가 따로임을 본다
		await fireEvent.keyDown(window, { key: 's' });
		expect(asideOf(a).hasAttribute('inert')).toBe(true);
		expect(asideOf(b).hasAttribute('inert')).toBe(true);
		await fireEvent.click(within(a.container).getByRole('button', { name: '사이드바 보이기' }));
		expect(asideOf(a).hasAttribute('inert')).toBe(false);
		expect(asideOf(b).hasAttribute('inert')).toBe(true);
	});

	it('창을 닫았다 다시 열면 기본 상태로 시작한다: 내용이 있으면 나타난다(AC12)', async () => {
		await open(st({ quiz: SHOWN }));
		await key('s');
		expect(isOpen()).toBe(false);
		cleanup();
		await open(st({ quiz: SHOWN }));
		expect(isOpen()).toBe(true);
	});

	it('채팅 표시와 함께일 때 버튼 목록에는 숨기기와 전체 화면뿐이다', async () => {
		await open(st({ chat: true }));
		expect(screen.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['사이드바 숨기기', '전체 화면']);
	});
});
