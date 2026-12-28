// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, tick } from 'svelte';
import type { AttendanceWindow, ClassSnapshot, LiveState } from '#lib/classLive.js';
import type { DeckSnapshot } from '#lib/deckBridge.js';

const live = vi.hoisted(() => ({ listener: null as ((s: unknown) => void) | null, stop: vi.fn(), setMode: vi.fn(), reload: vi.fn(), putChat: vi.fn(), loadOlder: vi.fn(), setMine: vi.fn(), options: null as unknown, id: 0 }));
vi.mock('#lib/classLive.js', () => ({
	connectClass: (id: number, options: unknown) => {
		live.id = id;
		live.options = options;
		return {
			subscribe: (fn: (s: unknown) => void) => {
				live.listener = fn;
				return () => {};
			},
			goto: vi.fn(),
			setMode: live.setMode,
			reload: live.reload,
			putChat: live.putChat,
			loadOlder: live.loadOlder,
			setMine: live.setMine,
			stop: live.stop
		};
	}
}));
type FakeDeck = { listener: ((s: DeckSnapshot) => void) | null; onIntent?: (d: 'next' | 'prev') => void; goto: ReturnType<typeof vi.fn>; setMode: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
const decks = vi.hoisted(() => ({ all: [] as FakeDeck[] }));
vi.mock('#lib/deckBridge.js', () => ({
	connectDeck: (_frame: unknown, options: { onIntent?: (d: 'next' | 'prev') => void } = {}) => {
		const deck: FakeDeck = { listener: null, onIntent: options.onIntent, goto: vi.fn(), setMode: vi.fn(), stop: vi.fn() };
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
const api = vi.hoisted(() => ({
	fetchClassSessions: vi.fn(),
	fetchDeckNotes: vi.fn(),
	fetchClassLive: vi.fn(),
	checkInAttendance: vi.fn(),
	requestAttendance: vi.fn(),
	postChat: vi.fn(),
	fetchChatReplay: vi.fn(),
	answerQuiz: vi.fn()
}));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchClassSessions: api.fetchClassSessions,
	fetchDeckNotes: api.fetchDeckNotes,
	fetchClassLive: api.fetchClassLive,
	checkInAttendance: api.checkInAttendance,
	requestAttendance: api.requestAttendance,
	postChat: api.postChat,
	fetchChatReplay: api.fetchChatReplay,
	answerQuiz: api.answerQuiz
}));

const prefetch = vi.hoisted(() => ({ prefetchDeck: vi.fn() }));
vi.mock('#lib/deckPrefetch.js', () => ({
	prefetchDeck: prefetch.prefetchDeck,
	prefetchSlideSource: (target: { deck: { id: number } }) => prefetch.prefetchDeck(target.deck.id)
}));
import { ApiError } from '#lib/api.js';
import StudentClass from './StudentClass.svelte';

const STATE: LiveState = {
	session: { id: 5, title: '3주차 1회차', status: 'live', version: 3 },
	deck: { id: 9, slide_count: 4, available: true, public: true }, // 공개 묶음: 처음부터 끝까지 넘긴다
	current: { slide: 2, click: 1 },
	items: [
		{ id: 1, body: '첫 자료', url: null, created_at: '2026-03-04T05:01:00+00:00' },
		{ id: 2, body: null, url: 'https://example.com/b', created_at: '2026-03-04T05:02:00+00:00' }
	]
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
const PAST = [
	{ id: 4, title: '2주차 2회차', status: 'ended', started_at: 'a', ended_at: '2026-02-26T06:00:00+00:00', deck: null },
	{ id: 3, title: '2주차 1회차', status: 'ended', started_at: 'a', ended_at: '2026-02-24T06:00:00+00:00', deck: null }
];

async function server(s: ClassSnapshot) {
	await act(() => live.listener?.(s));
}
function mount() {
	render(StudentClass, { classroomId: 7, title: '웹 프로그래밍 · 월수반', nickname: '느긋한 고래' });
}
const deck = () => decks.all[0];
/** 자료 탭을 연다(004 T015부터 처음 탭은 채팅이다). */
async function openMaterials() {
	const materialsTab = screen.getByRole('tab', { name: /^자료/ });
	await fireEvent.mouseDown(materialsTab);
	await fireEvent.click(materialsTab);
}
const WAITING = '지금 진행 중인 수업이 없습니다. 수업이 시작되면 이 화면이 바뀝니다.';

beforeEach(() => {
	decks.all = [];
	live.listener = null;
	live.stop.mockReset();
	live.setMode.mockReset();
	live.setMine.mockReset();
	api.answerQuiz.mockReset();
	api.fetchClassSessions.mockReset();
	api.fetchClassSessions.mockResolvedValue({ items: PAST, live_session_id: null });
	api.fetchDeckNotes.mockReset();
	api.fetchClassLive.mockReset();
	api.fetchChatReplay.mockReset();
	api.fetchChatReplay.mockResolvedValue([]);
	prefetch.prefetchDeck.mockReset();
	prefetch.prefetchDeck.mockResolvedValue(true);
	api.fetchClassLive.mockImplementation(async (_c: number, sid: number) => ({
		...STATE,
		deck: { ...STATE.deck!, public: true }, // 다시 보기에서 슬라이드를 보는 공개 묶음
		session: { ...STATE.session, id: sid, title: sid === 5 ? '3주차 1회차' : '2주차 2회차', status: 'ended' }
	}));
});
afterEach(() => {
	cleanup();
	vi.useRealTimers(); // 가짜 시계를 쓴 테스트가 다음 테스트로 새지 않게
});

describe('수업이 없을 때 (AC23)', () => {
	it('입장했다는 것과 대기 문구, 지난 회차 목록이 보인다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(screen.getByText('입장했습니다')).toBeTruthy();
		expect(screen.getByRole('heading', { level: 1, name: '웹 프로그래밍 · 월수반' })).toBeTruthy();
		expect(screen.getByText('느긋한 고래')).toBeTruthy();
		expect(screen.getByText(WAITING)).toBeTruthy();
		const list = await screen.findByRole('list', { name: '지난 회차' });
		expect(within(list).getAllByRole('listitem').map((li) => li.textContent?.trim().replace(/\s+/g, ' '))).toEqual([
			expect.stringContaining('2주차 2회차'),
			expect.stringContaining('2주차 1회차')
		]);
		expect(api.fetchClassSessions).toHaveBeenCalledWith(7);
	});

	it('지난 회차가 없으면 그렇게 알린다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(await screen.findByText('아직 끝난 회차가 없습니다.')).toBeTruthy();
	});

	it('수업이 시작되면 새로 고치지 않고 수업 화면으로 바뀌고 화면 낭독기에도 알린다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const status = document.querySelector('[data-class-status]') as HTMLElement;
		expect(status.getAttribute('role')).toBe('status');
		await server(snapshot());
		expect(screen.queryByText(WAITING)).toBeNull();
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		expect(document.querySelector('[data-class-status]')).toBe(status); // 같은 알림 자리
		expect(status.textContent).toContain('수업이 시작되었습니다.');
	});

	it('진행 중이 아닌 회차 상태(끝남)를 받으면 대기 화면이다', async () => {
		mount();
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.getByText(WAITING)).toBeTruthy();
		expect(screen.queryByTitle('수업 슬라이드')).toBeNull();
	});

	it('지난 회차에는 끝난 회차만 보인다', async () => {
		api.fetchClassSessions.mockResolvedValue({
			items: [{ id: 6, title: '진행 중인 회차', status: 'live', started_at: 'a', ended_at: null, deck: null }, ...PAST],
			live_session_id: 6
		});
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		expect(list.textContent).not.toContain('진행 중인 회차');
	});

	it('지난 회차를 불러오지 못하면 없다고 하지 않고 그렇게 알린다', async () => {
		api.fetchClassSessions.mockRejectedValue(new Error('500'));
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(await screen.findByText('지난 회차를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.')).toBeTruthy();
		expect(screen.queryByText('아직 끝난 회차가 없습니다.')).toBeNull();
	});

	it('늦게 온 예전 목록이 새 목록을 덮지 않는다', async () => {
		let oldAnswer: (v: unknown) => void = () => {};
		api.fetchClassSessions
			.mockReturnValueOnce(new Promise((r) => (oldAnswer = r)))
			.mockResolvedValueOnce({ items: PAST, live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await act(async () => (await screen.findByRole('button', { name: '지난 회차 목록으로' })).click()); // 끝난 회차 다시 보기에서 나온다
		await screen.findByText('2주차 2회차');
		await act(() => oldAnswer({ items: [], live_session_id: null }));
		expect(screen.getByText('2주차 2회차')).toBeTruthy();
	});

	it('불러오는 동안과 불러오기 실패를 알린다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null, loaded: false, status: 'connecting' }));
		expect(screen.getByText('수업을 불러오는 중…')).toBeTruthy();
		await server(snapshot({ state: null, liveSessionId: null, loaded: false, loadError: '불러오지 못했습니다 (500)' }));
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('불러오지 못했습니다 (500)');
		expect(alert.textContent).toContain('잠시 뒤 자동으로 다시 불러옵니다.');
	});
});

describe('수업 화면 (AC24, AC25, AC29, AC30)', () => {
	it('학생으로 이 강좌의 수업에 연결한다', async () => {
		mount();
		expect(live.id).toBe(7);
		expect(live.options).toMatchObject({ role: 'student' });
	});

	it('슬라이드, 수업 정보 줄(강좌·회차, 닉네임), 따라가기 줄, 채팅 / 자료 탭 순서다', async () => {
		mount();
		await server(snapshot());
		const slide = screen.getByTitle('수업 슬라이드');
		const info = screen.getByRole('heading', { level: 1, name: '웹 프로그래밍 · 월수반' });
		const sessionTitle = screen.getByText('3주차 1회차');
		const nickname = screen.getByText('느긋한 고래');
		const follow = screen.getByText('교수 화면 따라가는 중');
		const tabs = screen.getByRole('tablist');
		// 보이는 순서(좁은 화면)는 조각마다 CSS order로 정한다(010 T008): DOM은 왼쪽 묶음(슬라이드, 따라가기)이 먼저다
		const orderOf = (el: Element) => Number(/max-lg:order-(\d+)/.exec((el.closest('[data-student-part]') as HTMLElement).className)?.[1]);
		const order = [slide, info, follow, tabs];
		for (let i = 0; i < order.length - 1; i += 1) expect(orderOf(order[i])).toBeLessThan(orderOf(order[i + 1]));
		const infoLines = [info, sessionTitle, nickname];
		for (let i = 0; i < infoLines.length - 1; i += 1) {
			expect(infoLines[i].compareDocumentPosition(infoLines[i + 1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		}
		expect((slide.parentElement as HTMLElement).className).toContain('aspect-video');
	});

	it('처음에는 교수 화면을 따라가는 중이고 교수 위치에서 시작한다(수업 중에 들어와도)', async () => {
		mount();
		await server(snapshot());
		expect(deck().setMode).toHaveBeenCalledWith('follow');
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 });
	});

	it('교수가 넘기면 같은 위치로 따라간다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
		expect(decks.all).toHaveLength(1);
	});

	it('이번 회차에 이미 보낸 항목이 자료에 최근 것부터 보인다', async () => {
		mount();
		await server(snapshot());
		await openMaterials();
		const list = screen.getByRole('list', { name: '자료' });
		const rows = within(list).getAllByRole('listitem');
		expect(rows[0].textContent).toContain('https://example.com/b');
		expect(rows[1].textContent).toContain('첫 자료');
	});

	it('다른 회차의 수업이 시작되면 그 회차의 자료를 새로 받은 것으로 세지 않는다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 }, items: [{ id: 9, body: '6회차 자료', url: null, created_at: '2026-03-11T05:00:00+00:00' }] } }));
		expect(screen.getByText('6회차 자료')).toBeTruthy();
		expect((document.querySelector('[data-arrival]') as HTMLElement).textContent?.trim()).toBe('');
	});

	it('자료가 없으면 그렇게 알린다', async () => {
		mount();
		await server(snapshot({ state: { ...STATE, items: [] } }));
		expect(screen.getByText('아직 받은 자료가 없습니다.')).toBeTruthy();
	});

	it('발표자 노트는 화면 어디에도 없다(슬라이드 안은 E2E가 본다)', async () => {
		mount();
		await server(snapshot());
		expect(screen.queryByText(/노트/)).toBeNull();
	});

	it('자료 링크는 새 탭으로 안전하게 연다', async () => {
		mount();
		await server(snapshot());
		await openMaterials();
		const link = within(screen.getByRole('list', { name: '자료' })).getByRole('link');
		expect(link.getAttribute('target')).toBe('_blank');
		expect(link.getAttribute('rel')).toContain('noopener');
	});

	it('내 닉네임은 무엇인지 글로 보인다', async () => {
		mount();
		await server(snapshot());
		expect(screen.getByText('내 닉네임').parentElement?.textContent).toContain('느긋한 고래');
	});

	it('슬라이드는 화면 폭 전체를 쓴다(옆 여백을 넘어선다)', async () => {
		mount();
		await server(snapshot());
		expect((screen.getByTitle('수업 슬라이드').parentElement as HTMLElement).className).toContain('-mx-6');
	});

	it('다른 상태(자료가 오는 등)가 바뀌어도 위치가 같으면 슬라이드에 다시 보내지 않는다', async () => {
		mount();
		await server(snapshot());
		const sent = deck().goto.mock.calls.length;
		await server(snapshot({ state: { ...STATE, items: [...STATE.items, { id: 3, body: '새 자료', url: null, created_at: '2026-03-04T05:03:00+00:00' }] } }));
		expect(deck().goto.mock.calls.length).toBe(sent);
	});

	it('슬라이드가 없는 수업은 그렇게 알리고 자료는 그대로 보인다', async () => {
		mount();
		await server(snapshot({ state: { ...STATE, deck: null } }));
		expect(screen.getByText('이번 수업은 슬라이드 없이 진행합니다. 자료를 확인하세요.')).toBeTruthy();
		expect(screen.queryByTitle('수업 슬라이드')).toBeNull();
		await openMaterials();
		expect(screen.getByRole('list', { name: '자료' })).toBeTruthy();
	});

	it('슬라이드를 열 수 없으면 그렇게 알린다', async () => {
		mount();
		await server(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		expect(screen.getByText('슬라이드를 열 수 없습니다. 자료는 계속 볼 수 있습니다.')).toBeTruthy();
	});

	it('화면을 떠나면 연결을 닫는다', async () => {
		mount();
		cleanup();
		expect(live.stop).toHaveBeenCalled();
	});
});

describe('지난 회차 목록을 다시 받는 때', () => {
	it('수업이 끝나 대기로 돌아오면 목록을 다시 받는다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(1));
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(2));
	});
});

// --- T024: 넘기면 따라가기 풀기와 다시 따라가기(AC26~AC28) ------------------------------------------

/** 수업 화면을 열고 슬라이드가 그 위치를 그렸다고 알린다(단계 수 3개인 2번 슬라이드). */
async function classAt(over: Partial<LiveState> = {}, clicksTotal = 3) {
	mount();
	const state = { ...STATE, ...over };
	await server(snapshot({ state }));
	await drawn(state.current, clicksTotal);
	return state;
}
async function drawn(position: { slide: number; click: number }, clicksTotal: number) {
	await act(() => deck().listener?.({ ready: true, total: 4, position: { ...position }, clicksTotal }));
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const FOLLOWING = '교수 화면 따라가는 중';

describe('넘기면 따라가기가 풀린다 (AC26)', () => {
	it('따라가는 중에 다음을 누르면 풀리고 한 단계 움직인다', async () => {
		await classAt();
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		await act(() => button('다음').click());
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 2 });
		expect(screen.queryByText(FOLLOWING)).toBeNull();
		expect(screen.getByText('직접 넘겨 보는 중 · 교수 화면은 2번 슬라이드입니다.')).toBeTruthy();
		expect(button('교수 화면으로')).toBeTruthy();
		expect(deck().setMode).toHaveBeenLastCalledWith('browse');
		expect(live.setMode).toHaveBeenLastCalledWith('browse'); // 서버 현황(AC15)
	});

	it('이전을 눌러도 풀리고 앞 단계로 간다', async () => {
		await classAt();
		await act(() => button('이전').click());
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
	});

	it('슬라이드를 밀거나 ←·→를 눌러 넘기려 하면(deck:intent) 같다', async () => {
		await classAt();
		await act(() => deck().onIntent?.('prev'));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
	});

	it('화면의 ←·→ 키도 같다(글 입력 칸에서는 아니다)', async () => {
		await classAt();
		const input = document.createElement('input');
		document.body.append(input);
		await act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 2 });
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
		input.remove();
	});

	it('풀린 뒤에는 교수가 넘겨도 학생 슬라이드는 그대로이고 교수 위치 번호만 바뀐다', async () => {
		await classAt();
		await act(() => button('다음').click());
		const calls = deck().goto.mock.calls.length;
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(deck().goto.mock.calls.slice(calls).every((c) => c[0].slide === 2 && c[0].click === 2)).toBe(true);
		expect(screen.getByText('직접 넘겨 보는 중 · 교수 화면은 3번 슬라이드입니다.')).toBeTruthy();
	});

	it('묶음의 끝에서 더 넘기려 하면 움직이지 않고 따라가기도 그대로다', async () => {
		await classAt({ current: { slide: 4, click: 1 } }, 1);
		const calls = deck().goto.mock.calls.length;
		await act(() => deck().onIntent?.('next'));
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })));
		expect(deck().goto.mock.calls.length).toBe(calls);
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		expect(live.setMode).not.toHaveBeenCalled();
	});

	it('←도 같고, 다른 요소가 이미 처리한 키는 넘기지 않는다', async () => {
		await classAt();
		const handled = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true });
		handled.preventDefault();
		await act(() => window.dispatchEvent(handled));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
	});

	it('슬라이드가 아직 그리지 않았거나 열 수 없으면 넘기려 해도 아무 일도 없다', async () => {
		await classAt();
		// 교수가 (2,0)으로 돌아갔고 슬라이드는 아직 (2,1)이다: 단계 수를 모른 채 넘기면 단계를 건너뛴다
		await server(snapshot({ state: { ...STATE, current: { slide: 2, click: 0 } } }));
		await act(() => button('다음').click());
		await act(() => deck().onIntent?.('next'));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		cleanup();
		decks.all = [];
		mount();
		await server(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		expect(live.setMode).not.toHaveBeenCalled();
	});

	it('묶음이 바뀌면 예전 묶음의 단계 수를 버린다', async () => {
		await classAt(); // 2번(단계 3개)
		await server(snapshot({ state: { ...STATE, deck: { id: 10, slide_count: 4, available: true, public: true }, current: { slide: 3, click: 0 } } }));
		await act(() => decks.all[1].listener?.({ ready: true, total: 4, position: { slide: 3, click: 0 }, clicksTotal: 0 }));
		await act(() => button('이전').click());
		expect(decks.all[1].goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
	});

	it('자료로 옮기거나 스크롤해도 따라가기는 그대로다(그런 동작에는 넘기기가 걸려 있지 않다)', async () => {
		await classAt();
		window.dispatchEvent(new Event('scroll'));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
	});

	it('슬라이드가 따라오는 중에는 단계를 건너뛰지 않게 넘기지 않는다', async () => {
		await classAt();
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(button('다음').getAttribute('aria-disabled')).toBe('true');
		await act(() => button('다음').click());
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
	});
});

describe('공개 묶음은 처음부터 끝까지 (AC26)', () => {
	it('교수보다 앞으로도 넘겨 보고, 범위 안내 문구는 없다', async () => {
		await classAt({ current: { slide: 2, click: 3 } });
		await act(() => button('다음').click());
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 }); // 교수는 2번에 있다
		await drawn({ slide: 3, click: 0 }, 2);
		expect(button('다음').getAttribute('aria-disabled')).toBe('false');
		expect(screen.queryByText(/보여 주지 않은/)).toBeNull();
	});

	it('묶음의 마지막이면 다음이 흐려진다(초점을 잃지 않게 흐리게만)', async () => {
		await classAt({ current: { slide: 4, click: 1 } }, 1);
		expect(button('다음').getAttribute('aria-disabled')).toBe('true');
		expect(button('다음').disabled).toBe(false);
		expect(button('다음').getAttribute('aria-describedby')).toBeNull();
		expect(screen.queryByText(/보여 주지 않은/)).toBeNull();
	});

	it('처음이면 이전이 흐려진다', async () => {
		await classAt({ current: { slide: 1, click: 0 } }, 0);
		expect(button('이전').getAttribute('aria-disabled')).toBe('true');
	});

	it('슬라이드에 볼 수 있는 끝을 보내지 않는다(애드온에 범위가 없다)', async () => {
		await classAt();
		expect(Object.keys(deck())).not.toContain('setLimit');
	});
});

const PRIVATE_LINE = '교수 화면 따라가는 중 · 교수님이 슬라이드를 공개하면 직접 넘겨 볼 수 있습니다.';
const UNPUBLISHED = '교수님이 슬라이드를 비공개로 바꿨습니다. 교수 화면을 따라갑니다.';
const privateDeck = { ...STATE.deck!, public: false };

describe('비공개 묶음은 따라가기만 (AC27)', () => {
	it('이전·다음과 교수 화면으로가 없고, 따라가기 줄에 안내가 있다', async () => {
		await classAt({ deck: privateDeck });
		expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
		expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
		expect(screen.queryByRole('button', { name: '교수 화면으로' })).toBeNull();
		const line = screen.getByText(PRIVATE_LINE);
		expect(line.closest('[role="status"]')).toBeTruthy();
	});

	it('슬라이드를 밀거나 ←·→를 눌러도 움직이지 않고 따라가기가 그대로다', async () => {
		await classAt({ deck: privateDeck });
		const calls = deck().goto.mock.calls.length;
		await act(() => deck().onIntent?.('next'));
		await act(() => deck().onIntent?.('prev'));
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })));
		await act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
		expect(deck().goto.mock.calls.length).toBe(calls);
		expect(screen.getByText(PRIVATE_LINE)).toBeTruthy();
		expect(live.setMode).not.toHaveBeenCalled();
	});

	it('교수가 넘기면 그대로 따라간다', async () => {
		await classAt({ deck: privateDeck });
		await server(snapshot({ state: { ...STATE, deck: privateDeck, current: { slide: 3, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
	});
});

describe('수업 중에 공개 여부가 바뀌면 (AC48)', () => {
	it('공개로 바뀌면 이전·다음이 나타난다', async () => {
		await classAt({ deck: privateDeck });
		await server(snapshot({ state: { ...STATE, deck: { ...privateDeck, public: true } } }));
		expect(button('다음')).toBeTruthy();
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		expect(screen.queryByText(UNPUBLISHED)).toBeNull();
	});

	it('비공개로 바뀌면 직접 넘겨 보던 학생은 교수 위치로 돌아가 따라가고, 안내가 보이며 읽힌다', async () => {
		await classAt();
		await act(() => button('다음').click()); // 직접 넘겨 보는 중 (2,2)
		live.setMode.mockClear();
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 }); // 교수 위치
		expect(screen.getByText(PRIVATE_LINE)).toBeTruthy();
		expect(screen.getByText(UNPUBLISHED, { selector: ':not([data-class-status])' })).toBeTruthy();
		expect((document.querySelector('[data-class-status]') as HTMLElement).textContent).toBe(UNPUBLISHED);
		expect(live.setMode).toHaveBeenLastCalledWith('follow'); // 교수 화면의 현황
		expect(deck().setMode).toHaveBeenLastCalledWith('follow');
	});

	it('따라가던 학생에게는 비공개로 바뀌었다는 안내를 따로 하지 않는다', async () => {
		await classAt();
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		expect(screen.getByText(PRIVATE_LINE)).toBeTruthy();
		expect(screen.queryByText(UNPUBLISHED)).toBeNull();
	});

	it('다시 공개되면 안내가 사라진다', async () => {
		await classAt();
		await act(() => button('다음').click());
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		await server(snapshot({ state: { ...STATE } }));
		expect(screen.queryByText(UNPUBLISHED, { selector: ':not([data-class-status])' })).toBeNull();
	});

	it('초점이 넘기기 버튼에 있었으면 사라진 버튼 대신 수업 제목으로 옮긴다', async () => {
		await classAt();
		button('다음').focus();
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
	});

	it('초점이 다른 곳에 있었으면 옮기지 않는다', async () => {
		await classAt();
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(document.body);
	});
});

describe('교수 화면으로 다시 따라간다 (AC28)', () => {
	it('누르면 교수의 현재 위치로 가고 다시 따라가는 중이 된다', async () => {
		await classAt();
		await act(() => button('이전').click());
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		await act(() => button('교수 화면으로').click());
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		expect(screen.queryByRole('button', { name: '교수 화면으로' })).toBeNull();
		expect(deck().setMode).toHaveBeenLastCalledWith('follow');
		expect(live.setMode).toHaveBeenLastCalledWith('follow');
		// 다시 따라가므로 교수가 넘기면 따라간다
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 4, click: 0 });
	});

	it('교수 화면으로를 누르면 초점이 넘기기 버튼으로 옮겨 간다(사라진 버튼에 남지 않게)', async () => {
		await classAt();
		await act(() => button('이전').click());
		await drawn({ slide: 2, click: 0 }, 3);
		button('교수 화면으로').focus();
		await act(() => button('교수 화면으로').click());
		await waitFor(() => expect(document.activeElement).toBe(button('다음')));
	});

	it('직접 넘기다 교수와 같은 위치에 닿아도 저절로 다시 따라가지 않는다', async () => {
		await classAt();
		await act(() => button('이전').click()); // (2,0)
		await drawn({ slide: 2, click: 0 }, 3);
		await act(() => button('다음').click()); // (2,1) = 교수 위치
		await drawn({ slide: 2, click: 1 }, 3);
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
		expect(button('교수 화면으로')).toBeTruthy();
	});

	it('다른 회차의 수업이 시작되면 다시 따라가는 중에서 시작한다', async () => {
		await classAt();
		await act(() => button('다음').click());
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 }, current: { slide: 1, click: 0 } } }));
		expect(screen.getByText(FOLLOWING)).toBeTruthy();
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 1, click: 0 });
		expect(live.setMode).toHaveBeenLastCalledWith('follow');
		expect(deck().setMode).toHaveBeenLastCalledWith('follow');
	});

	it('새 회차에서는 예전 회차에서 본 단계 수로 돌아가지 않는다', async () => {
		await classAt(); // 2번 슬라이드(단계 3개)를 그렸다
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 }, current: { slide: 3, click: 0 } } }));
		await drawn({ slide: 3, click: 0 }, 0);
		await act(() => button('이전').click());
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
	});

	it('따라가기 줄은 바뀔 때 화면 낭독기에도 읽힌다', async () => {
		await classAt();
		const line = screen.getByText(FOLLOWING).closest('[role="status"]') as HTMLElement;
		expect(line).toBeTruthy();
		await act(() => button('다음').click());
		expect(line.textContent).toContain('직접 넘겨 보는 중');
	});
});

// --- T026: 수업 끝남과 지난 회차 다시 보기(AC38, AC39) --------------------------------------------

describe('수업이 끝나면 (AC38)', () => {
	it('새로 고치지 않고 "수업이 끝났습니다."와 같은 회차의 다시 보기로 바뀐다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null })); // 교수가 끝냈다
		expect(await screen.findByText('수업이 끝났습니다.', { selector: ':not([data-class-status])' })).toBeTruthy();
		expect(await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' })).toBeTruthy();
		expect(api.fetchClassLive).toHaveBeenCalledWith(7, 5);
		expect(screen.queryByText(WAITING)).toBeNull();
	});

	it('입력 줄이 사라지고, 다시 보기에서 그 회차의 채팅을 읽기만 한다 (004 AC8)', async () => {
		api.fetchChatReplay.mockResolvedValue([{ id: 1, author: 'student', nickname: '조용한 구름', body: '끝난 수업 질문', at: '2026-03-04T05:03:00+00:00' }]);
		mount();
		await server(snapshot());
		expect(screen.getByRole('textbox', { name: '채팅 입력' })).toBeTruthy();
		await server(snapshot({ state: null, liveSessionId: null })); // 교수가 끝냈다
		expect(await screen.findByText('끝난 수업 질문')).toBeTruthy();
		expect(api.fetchChatReplay).toHaveBeenCalledWith(7, 5);
		expect(screen.queryByRole('textbox', { name: '채팅 입력' })).toBeNull();
		expect(screen.queryByRole('tab', { name: /^채팅/ })).toBeNull();
	});

	it('다시 보는 회차의 채팅 알림(공개·숨김)이 오면 채팅을 다시 받는다(끝나기 직전에 쓴 글, 004 AC8)', async () => {
		const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' });
		await waitFor(() => expect(api.fetchChatReplay).toHaveBeenCalledTimes(1));
		const liveCalls = api.fetchClassLive.mock.calls.length;
		await event({ type: 'chat.message', session_id: 5, message: { id: 9, author: 'student', nickname: '조용한 구름', body: '막 공개', at: 'x' } });
		await waitFor(() => expect(api.fetchChatReplay).toHaveBeenCalledTimes(2));
		await event({ type: 'chat.hidden', session_id: 5, message_id: 9 });
		await waitFor(() => expect(api.fetchChatReplay).toHaveBeenCalledTimes(3));
		await event({ type: 'chat.message', session_id: 6, message: { id: 10 } }); // 다른 회차
		await act(() => Promise.resolve());
		expect(api.fetchChatReplay).toHaveBeenCalledTimes(3);
		expect(api.fetchClassLive.mock.calls.length).toBe(liveCalls); // 회차 상태는 다시 받지 않는다
	});

	it('대기 화면에는 채팅이 없다 (004 AC8)', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		expect(screen.queryByRole('log', { name: '채팅' })).toBeNull();
		expect(screen.queryByRole('region', { name: '채팅' })).toBeNull();
		expect(screen.queryByRole('textbox', { name: '채팅 입력' })).toBeNull();
	});

	it('다시 보기에서 목록으로 가면 대기 화면과 지난 회차가 보인다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await act(async () => (await screen.findByRole('button', { name: '지난 회차 목록으로' })).click());
		expect(screen.getByText(WAITING)).toBeTruthy();
	});

	it('다시 보는 중에 새 수업이 시작되면 수업 화면으로 간다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByText('수업이 끝났습니다.', { selector: ':not([data-class-status])' });
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6, title: '3주차 2회차' } }, liveSessionId: 6 }));
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		expect(screen.queryByText('수업이 끝났습니다.')).toBeNull();
	});
});

// --- T047: 수업 시작 취소(AC56) -----------------------------------------------------------------

describe('수업 시작이 취소되면 (AC56)', () => {
	const status = () => document.querySelector('[data-class-status]') as HTMLElement;
	const gone = (ended: number[] | undefined) => snapshot({ state: null, liveSessionId: null, endedSessionIds: ended });
	const startedOnly = (items: unknown[]) => api.fetchClassSessions.mockResolvedValue({ items, live_session_id: null });

	it('다시 보기 없이 대기 화면이 되고 "지금 진행 중인 수업이 없습니다."를 알린다', async () => {
		mount();
		await server(snapshot());
		await server(gone([4, 3])); // 5번은 끝난 회차 목록에 없다
		expect(screen.getByText(WAITING)).toBeTruthy();
		expect(screen.queryByText('수업이 끝났습니다.', { selector: ':not([data-class-status])' })).toBeNull();
		expect(screen.queryByRole('heading', { name: /다시 보기/ })).toBeNull();
		expect(api.fetchClassLive).not.toHaveBeenCalled();
		expect(status().textContent).toBe('지금 진행 중인 수업이 없습니다.');
	});

	it('초점이 수업 화면 안에 있었으면 대기 화면 제목으로 옮긴다', async () => {
		mount();
		await server(snapshot());
		screen.getByRole('button', { name: '다음' }).focus();
		await server(gone([]));
		const heading = await screen.findByRole('heading', { level: 1, name: '웹 프로그래밍 · 월수반' });
		await waitFor(() => expect(document.activeElement).toBe(heading));
	});

	it('초점이 수업 화면 밖에 있었으면 옮기지 않는다', async () => {
		mount();
		await server(snapshot());
		const next = screen.getByRole('button', { name: '다음' });
		next.focus();
		await act(() => next.blur());
		await server(gone([]));
		await screen.findByText(WAITING);
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(document.body);
	});

	it('끝난 회차 번호를 모르면(필드 없음) 예전처럼 끝난 것으로 본다', async () => {
		mount();
		await server(snapshot());
		await server(gone(undefined));
		expect(await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' })).toBeTruthy();
		expect(status().textContent).toBe('수업이 끝났습니다.');
	});

	it('끝난 회차 목록에 있으면 다시 보기가 열린다', async () => {
		mount();
		await server(snapshot());
		await server(gone([5, 4]));
		expect(await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' })).toBeTruthy();
		expect(status().textContent).toBe('수업이 끝났습니다.');
	});

	it('직접 넘겨 보던 중이면 따라가기로 돌아가고, 다시 시작해도 넘기던 위치가 남지 않는다', async () => {
		await classAt();
		await act(() => button('다음').click());
		expect(screen.getByText(/직접 넘겨 보는 중/)).toBeTruthy();
		await server(gone([]));
		expect(live.setMode).toHaveBeenLastCalledWith('follow');
		await server(snapshot());
		expect(screen.queryByText(/직접 넘겨 보는 중/)).toBeNull();
		expect(screen.queryByText('수업이 끝났습니다.', { selector: ':not([data-class-status])' })).toBeNull();
		expect(status().textContent).toBe('수업이 시작되었습니다.');
	});

	it('취소 → 다시 시작 → 끝남이면 그때는 다시 보기가 열린다', async () => {
		mount();
		await server(snapshot());
		await server(gone([]));
		await server(snapshot());
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		await server(gone([5]));
		expect(await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' })).toBeTruthy();
	});

	it('다른 회차가 이미 진행 중이면 그 수업을 바로 보인다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6, title: '3주차 2회차' } }, liveSessionId: 6, endedSessionIds: [] }));
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		expect(screen.queryByText(WAITING)).toBeNull();
	});

	it('공개 묶음이 있는 취소된 회차는 미리 볼 수 있는 회차에 보인다', async () => {
		startedOnly([{ id: 5, title: '3주차 1회차', status: 'scheduled', started_at: null, ended_at: null, deck: { id: 9, slide_count: 4, available: true, public: true } }]);
		mount();
		await server(snapshot());
		await server(gone([]));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		expect(within(list).getByText(/3주차 1회차/)).toBeTruthy();
	});
});

describe('지난 회차 (AC39)', () => {
	it('끝난 회차마다 다시 보기가 있고, 누르면 그 회차를 처음부터 다시 본다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		expect(await screen.findByRole('heading', { level: 1, name: '2주차 2회차 다시 보기' })).toBeTruthy();
		expect(api.fetchClassLive).toHaveBeenCalledWith(7, 4);
		expect(screen.queryByText('수업이 끝났습니다.')).toBeNull(); // 일부러 연 것이라 끝났다는 안내는 없다
	});
});

describe('다시 보기의 초점', () => {
	it('목록으로 돌아가면 대기 화면 제목으로 초점이 간다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await act(async () => (await screen.findByRole('button', { name: '지난 회차 목록으로' })).click());
		await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
		expect(document.activeElement?.textContent).not.toContain('다시 보기');
	});
});

describe('끝남과 시작을 화면 낭독기에 알린다', () => {
	const status = () => document.querySelector('[data-class-status]') as HTMLElement;
	it('끝나면 늘 있는 알림 자리가 알리고, 다음 수업이 시작되면 다시 알린다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await server(snapshot());
		expect(status().textContent).toBe('수업이 시작되었습니다.');
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(status().textContent).toBe('수업이 끝났습니다.');
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 } }, liveSessionId: 6 }));
		expect(status().textContent).toBe('수업이 시작되었습니다.');
	});
});

describe('수업이 끝날 때의 초점', () => {
	it('초점이 수업 화면 안에 있었으면 다시 보기 제목으로 옮긴다', async () => {
		mount();
		await server(snapshot());
		screen.getByRole('button', { name: '다음' }).focus();
		await server(snapshot({ state: null, liveSessionId: null }));
		const heading = await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' });
		await waitFor(() => expect(document.activeElement).toBe(heading));
	});

	it('학생이 초점을 수업 화면 밖으로 옮긴 뒤에 끝나면 옮기지 않는다', async () => {
		mount();
		await server(snapshot());
		const next = screen.getByRole('button', { name: '다음' });
		next.focus();
		await act(() => next.blur());
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' });
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(document.body);
	});

	it('수업 화면 밖에 있었으면 옮기지 않는다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('heading', { level: 1, name: '3주차 1회차 다시 보기' });
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(document.body);
	});
});

describe('다시 보기의 시작 위치', () => {
	const replayDeck = () => decks.all.at(-1)!;
	it('끝나서 이어 보면 교수의 마지막 위치에서, 목록에서 열면 처음부터다', async () => {
		mount();
		await server(snapshot());
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByTitle('다시 보는 슬라이드');
		expect(replayDeck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 });
		await act(async () => (await screen.findByRole('button', { name: '지난 회차 목록으로' })).click());
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		await screen.findByTitle('다시 보는 슬라이드');
		expect(replayDeck().goto).toHaveBeenLastCalledWith({ slide: 1, click: 0 });
	});
});

describe('공개 여부와 초점: 검증 뒤 추가', () => {
	it('공개 묶음이라도 열 수 없으면 넘기기 버튼이 없다', async () => {
		mount();
		await server(snapshot({ state: { ...STATE, deck: { ...STATE.deck!, available: false } } }));
		expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
		expect(screen.queryByRole('button', { name: '이전' })).toBeNull();
	});

	it('직접 넘겨 보던 중에 묶음을 열 수 없게 되면 교수 화면으로 돌아가되, 비공개 안내는 하지 않는다', async () => {
		await classAt();
		await act(() => button('다음').click());
		live.setMode.mockClear();
		await server(snapshot({ state: { ...STATE, deck: { ...STATE.deck!, available: false } } }));
		expect(screen.queryByText(/직접 넘겨 보는 중/)).toBeNull();
		expect(live.setMode).toHaveBeenLastCalledWith('follow');
		expect(screen.queryByText(UNPUBLISHED)).toBeNull();
	});

	it('수업이 끝나고 다음 수업이 시작되면 앞 수업의 비공개 안내가 남지 않는다', async () => {
		await classAt();
		await act(() => button('다음').click());
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		expect(screen.getByText(UNPUBLISHED, { selector: ':not([data-class-status])' })).toBeTruthy();
		await server(snapshot({ state: null, liveSessionId: null }));
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 }, deck: privateDeck }, liveSessionId: 6 }));
		expect(screen.queryByText(UNPUBLISHED, { selector: ':not([data-class-status])' })).toBeNull();
	});

	it('초점을 넘기기 버튼에서 다른 곳으로 옮긴 뒤 비공개가 되면 초점을 빼앗지 않는다', async () => {
		await classAt();
		const other = document.createElement('input');
		document.body.append(other);
		button('다음').focus();
		await act(async () => {
			other.focus();
			await Promise.resolve();
		});
		await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(other);
		other.remove();
	});

	it('버튼에 초점이 있던 채로 수업이 끝나고 다음 수업에서 다른 곳을 쓰고 있으면 초점을 빼앗지 않는다', async () => {
		await classAt();
		button('다음').focus();
		await server(snapshot({ state: null, liveSessionId: null })); // 화면이 사라져도 focusout은 오지 않는다
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 } }, liveSessionId: 6 }));
		await drawn(STATE.current, 3);
		const other = document.createElement('input');
		document.body.append(other);
		other.focus();
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 }, deck: privateDeck }, liveSessionId: 6 }));
		await act(() => Promise.resolve());
		expect(document.activeElement).toBe(other);
		other.remove();
	});

	it('비공개로 다시 바뀌면 같은 안내도 화면 낭독기에 다시 읽힌다', async () => {
		await classAt();
		const status = document.querySelector('[data-class-status]') as HTMLElement;
		const texts: string[] = [];
		const observer = new MutationObserver(() => texts.push(status.textContent ?? ''));
		observer.observe(status, { childList: true, characterData: true, subtree: true });
		for (let i = 0; i < 2; i += 1) {
			await act(() => button('다음').click());
			await server(snapshot({ state: { ...STATE, deck: privateDeck } }));
			await waitFor(() => expect(status.textContent).toBe(UNPUBLISHED));
			await server(snapshot({ state: { ...STATE } }));
			await drawn(STATE.current, 3);
		}
		observer.disconnect();
		expect(texts.filter((t) => t === UNPUBLISHED).length).toBe(2); // 비웠다가 다시 써서 바뀐 것으로 읽힌다
	});
});

describe('다시 보는 회차가 바뀌면 다시 받는다 (AC41, T037)', () => {
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));

	it('그 회차의 묶음이 바뀌거나 공개 여부가 바뀌면 다시 보기가 상태를 다시 받는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		await screen.findByRole('heading', { level: 1, name: '2주차 2회차 다시 보기' });
		expect(api.fetchClassLive).toHaveBeenCalledTimes(1);
		await event({ type: 'deck.updated', session_id: 4, deck: { id: 9, slide_count: 4, available: true, public: false }, version: 9 });
		await waitFor(() => expect(api.fetchClassLive).toHaveBeenCalledTimes(2));
		await event({ type: 'session.updated', session_id: 4, status: 'ended', version: 9 }); // 묶음을 올리거나 지움
		await waitFor(() => expect(api.fetchClassLive).toHaveBeenCalledTimes(3));
	});

	it('다른 회차의 알림에는 다시 받지 않는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		await screen.findByRole('heading', { level: 1, name: '2주차 2회차 다시 보기' });
		await event({ type: 'deck.updated', session_id: 3, deck: { id: 7, slide_count: 4, available: true, public: true }, version: 2 });
		await event({ type: 'position', session_id: 4, current: { slide: 2, click: 0 }, version: 10 });
		await act(() => Promise.resolve());
		expect(api.fetchClassLive).toHaveBeenCalledTimes(1);
	});
});

describe('다시 보는 중에 다시 연결되면', () => {
	it('끊긴 동안 놓친 바뀜이 있을 수 있어 다시 보기가 상태를 다시 받는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		await screen.findByRole('heading', { level: 1, name: '2주차 2회차 다시 보기' });
		await act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.({ type: 'ready' }));
		await waitFor(() => expect(api.fetchClassLive).toHaveBeenCalledTimes(2));
	});
});

describe('다시 보기: 검증 뒤 추가', () => {
	async function openReplay() {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '지난 회차' });
		await act(() => within(list).getByRole('button', { name: '2주차 2회차 다시 보기' }).click());
		await screen.findByRole('heading', { level: 1, name: '2주차 2회차 다시 보기' });
	}
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));

	it('서버가 놓친 알림 대신 resync를 보내면 다시 보기도 다시 받는다', async () => {
		await openReplay();
		await event({ type: 'resync' });
		await waitFor(() => expect(api.fetchClassLive).toHaveBeenCalledTimes(2));
	});

	it('다시 보기의 공개·비공개 알림은 늘 있는 알림 자리로 읽힌다', async () => {
		await openReplay();
		api.fetchClassLive.mockImplementationOnce(async () => ({
			...STATE,
			deck: { ...STATE.deck!, public: false },
			session: { ...STATE.session, id: 4, title: '2주차 2회차', status: 'ended' }
		}));
		await event({ type: 'deck.updated', session_id: 4, deck: { id: 9, slide_count: 4, available: true, public: false }, version: 9 });
		await waitFor(() =>
			expect((document.querySelector('[data-class-status]') as HTMLElement).textContent).toBe('이 회차의 슬라이드는 공개되지 않았습니다.')
		);
	});
});

describe('미리 볼 수 있는 회차 (AC49)', () => {
	const PREVIEW = [
		{ id: 8, title: '4주차 1회차', status: 'scheduled', started_at: null, ended_at: null, deck: { id: 21, slide_count: 4, available: true, public: true } },
		{ id: 9, title: '4주차 2회차', status: 'scheduled', started_at: null, ended_at: null, deck: { id: 22, slide_count: 4, available: true, public: true } }
	];
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));

	it('지난 회차 위에 공개 묶음이 있는 예정 회차가 회차 순서대로 보인다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [...PREVIEW, ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
			expect.stringContaining('4주차 1회차'),
			expect.stringContaining('4주차 2회차')
		]);
		const previewHeading = screen.getByRole('heading', { level: 2, name: '미리 볼 수 있는 회차' });
		const pastHeading = screen.getByRole('heading', { level: 2, name: '지난 회차' });
		expect(previewHeading.compareDocumentPosition(pastHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		// 지난 회차에는 끝난 회차만
		expect(within(screen.getByRole('list', { name: '지난 회차' })).queryByText('4주차 1회차')).toBeNull();
	});

	it('그런 회차가 없으면 목록이 보이지 않는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		expect(screen.queryByRole('heading', { name: '미리 볼 수 있는 회차' })).toBeNull();
	});

	it('공개 묶음이 아닌 예정 회차는 서버가 보내도 보이지 않는다', async () => {
		const closed = { ...PREVIEW[0], deck: { ...PREVIEW[0].deck, public: false } };
		api.fetchClassSessions.mockResolvedValue({ items: [closed, ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		expect(screen.queryByText('4주차 1회차')).toBeNull();
	});

	it('열면 그 회차를 처음부터 미리 본다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [...PREVIEW, ...PAST], live_session_id: null });
		api.fetchClassLive.mockImplementation(async (_c: number, sid: number) => ({
			...STATE,
			session: { ...STATE.session, id: sid, title: '4주차 1회차', status: 'scheduled' }
		}));
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await act(() => within(list).getByRole('button', { name: '4주차 1회차 미리 보기' }).click());
		const heading = await screen.findByRole('heading', { level: 1, name: '4주차 1회차 미리 보기' });
		expect(api.fetchClassLive).toHaveBeenCalledWith(7, 8);
		await waitFor(() => expect(document.activeElement).toBe(heading));
		expect(screen.getByTitle('미리 보는 슬라이드')).toBeTruthy();
		expect(decks.all.at(-1)!.goto).toHaveBeenLastCalledWith({ slide: 1, click: 0 });
		expect(screen.queryByText('수업이 끝났습니다.', { selector: ':not([data-class-status])' })).toBeNull();
	});

	it('목록으로 돌아갈 수 있다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [...PREVIEW, ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await act(() => within(list).getByRole('button', { name: '4주차 1회차 미리 보기' }).click());
		await act(async () => (await screen.findByRole('button', { name: '회차 목록으로' })).click());
		expect(screen.getByText(WAITING)).toBeTruthy();
	});

	it('미리 보는 중에 그 회차의 수업이 시작되면 수업 화면으로 바뀐다 (AC23)', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [...PREVIEW, ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await act(() => within(list).getByRole('button', { name: '4주차 1회차 미리 보기' }).click());
		await screen.findByTitle('미리 보는 슬라이드');
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 8, title: '4주차 1회차' } }, liveSessionId: 8 }));
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		expect((document.querySelector('[data-class-status]') as HTMLElement).textContent).toBe('수업이 시작되었습니다.');
	});

	it('기다리는 동안 교수가 예정 회차를 공개하거나 묶음을 바꾸면 목록을 다시 받는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		expect(api.fetchClassSessions).toHaveBeenCalledTimes(1);
		api.fetchClassSessions.mockResolvedValue({ items: [PREVIEW[0], ...PAST], live_session_id: null });
		await event({ type: 'deck.updated', session_id: 8, deck: PREVIEW[0].deck, version: 1 });
		expect(await screen.findByRole('list', { name: '미리 볼 수 있는 회차' })).toBeTruthy();
		await event({ type: 'session.updated', session_id: 8, status: 'scheduled', version: 1 });
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(3));
	});

	it('목록을 다시 받는 동안에도 보던 목록을 그대로 둔다(깜빡이지 않게)', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [...PREVIEW, ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		api.fetchClassSessions.mockReturnValue(new Promise(() => {}));
		await event({ type: 'deck.updated', session_id: 9, deck: PREVIEW[1].deck, version: 1 });
		expect(screen.getByRole('list', { name: '미리 볼 수 있는 회차' })).toBeTruthy();
		expect(screen.queryByText('목록을 불러오는 중…')).toBeNull();
	});
});

describe('미리 볼 수 있는 회차: 검증 뒤 추가', () => {
	const preview = (id: number, title: string, extra = {}) => ({
		id, title, status: 'scheduled', started_at: null, ended_at: null,
		deck: { id: id + 20, slide_count: 4, available: true, public: true }, ...extra
	});
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));
	const publicDeck = { id: 30, slide_count: 4, available: true, public: true };

	it('진행 중·끝난 회차는 공개 묶음이어도 미리 보기에 없다', async () => {
		api.fetchClassSessions.mockResolvedValue({
			items: [preview(8, '4주차 1회차'), { ...PAST[0], deck: publicDeck }, { ...PAST[1], status: 'live', ended_at: null, deck: publicDeck }],
			live_session_id: null
		});
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		expect(within(list).getAllByRole('listitem')).toHaveLength(1);
		expect(within(screen.getByRole('list', { name: '지난 회차' })).getByText('2주차 2회차')).toBeTruthy();
	});

	it('열 수 없는 공개 묶음의 예정 회차는 미리 보기에 없다', async () => {
		api.fetchClassSessions.mockResolvedValue({
			items: [preview(8, '4주차 1회차', { deck: { id: 28, slide_count: 4, available: false, public: true } }), ...PAST],
			live_session_id: null
		});
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		expect(screen.queryByRole('list', { name: '미리 볼 수 있는 회차' })).toBeNull();
	});

	it('기다리는 동안 다시 연결되거나 resync가 오면 목록을 다시 받고, 다른 알림에는 받지 않는다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		await event({ type: 'presence', follow: 1, browse: 0 });
		await event({ type: 'item.created', session_id: 4, version: 3 });
		expect(api.fetchClassSessions).toHaveBeenCalledTimes(1);
		await event({ type: 'ready' });
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(2));
		await event({ type: 'resync' });
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(3));
	});

	it('수업 중에는 묶음 알림이 와도 목록을 받지 않는다', async () => {
		mount();
		await server(snapshot());
		const calls = api.fetchClassSessions.mock.calls.length;
		await event({ type: 'deck.updated', session_id: 8, deck: publicDeck, version: 1 });
		await event({ type: 'session.updated', session_id: 8, status: 'scheduled', version: 1 });
		expect(api.fetchClassSessions.mock.calls.length).toBe(calls);
	});

	it('다시 받기가 실패하면 보던 목록을 그대로 두고 실패 안내를 하지 않는다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, '4주차 1회차'), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		api.fetchClassSessions.mockRejectedValueOnce(new Error('down'));
		await event({ type: 'deck.updated', session_id: 8, deck: publicDeck, version: 1 });
		await act(() => Promise.resolve());
		expect(screen.getByRole('list', { name: '미리 볼 수 있는 회차' })).toBeTruthy();
		expect(screen.queryByText(/지난 회차를 불러오지 못했습니다/)).toBeNull();
	});

	it('처음 목록을 받는 중에 다시 받기가 끼어들어 실패해도 불러오는 중에 머물지 않는다', async () => {
		api.fetchClassSessions.mockReturnValueOnce(new Promise(() => {})).mockRejectedValueOnce(new Error('down'));
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await event({ type: 'deck.updated', session_id: 8, deck: publicDeck, version: 1 });
		expect(await screen.findByText('지난 회차를 불러오지 못했습니다. 잠시 뒤 다시 열어 주세요.')).toBeTruthy();
	});

	it('수업이 끝나 대기로 돌아오면 새 목록이 오기 전까지 예전 미리 보기를 보이지 않는다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, '4주차 1회차'), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 8 } }, liveSessionId: 8 }));
		api.fetchClassSessions.mockReturnValue(new Promise(() => {}));
		await server(snapshot({ state: null, liveSessionId: null }));
		await act(async () => (await screen.findByRole('button', { name: '지난 회차 목록으로' })).click());
		expect(screen.queryByRole('list', { name: '미리 볼 수 있는 회차' })).toBeNull();
	});

	it('미리 보기에서 목록으로 돌아오면 목록을 다시 받는다(지워진 회차가 남지 않게)', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, '4주차 1회차'), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		const list = await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await act(() => within(list).getByRole('button', { name: '4주차 1회차 미리 보기' }).click());
		api.fetchClassSessions.mockResolvedValue({ items: [...PAST], live_session_id: null });
		await act(async () => (await screen.findByRole('button', { name: '회차 목록으로' })).click());
		await waitFor(() => expect(screen.queryByRole('list', { name: '미리 볼 수 있는 회차' })).toBeNull());
	});
});

describe('연결 끊김과 느린 로딩 (오류 동작, C12)', () => {
	const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';
	const banner = () => document.querySelector('[data-connection]') as HTMLElement;

	it('끊기면 슬라이드는 그대로이고 위쪽에 안내가 보이며 읽힌다', async () => {
		await classAt();
		const sent = deck().goto.mock.calls.length;
		await server(snapshot({ status: 'reconnecting' }));
		expect(banner().getAttribute('role')).toBe('status'); // 늘 있는 알림 자리
		expect(banner().textContent).toContain(OFFLINE);
		expect(screen.getByTitle('수업 슬라이드')).toBeTruthy();
		expect(deck().goto.mock.calls.length).toBe(sent); // 슬라이드는 마지막 화면 그대로
		const heading = screen.getByRole('heading', { level: 1 });
		expect(banner().compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(); // 위쪽
	});

	it('다시 붙으면 안내가 사라지고, 따라가던 학생은 교수 위치로 가며 놓친 항목이 나타나고 거둔 항목은 사라진다', async () => {
		await classAt();
		await server(snapshot({ status: 'reconnecting' }));
		const missed = { id: 3, body: '끊긴 동안 보낸 자료', url: null, created_at: '2026-03-04T05:03:00+00:00' };
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 }, items: [STATE.items[0], missed] } }));
		expect(banner().textContent?.trim()).toBe('');
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 4, click: 0 });
		await openMaterials();
		const list = screen.getByRole('list', { name: '자료' });
		expect(within(list).getByText('끊긴 동안 보낸 자료')).toBeTruthy();
		expect(within(list).queryByText('https://example.com/b')).toBeNull(); // 끊긴 동안 거뒀다
	});

	it('직접 넘겨 보던 학생은 다시 붙어도 보던 곳에 머문다', async () => {
		await classAt();
		await act(() => button('다음').click()); // (2,2)
		await server(snapshot({ status: 'reconnecting' }));
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 } } }));
		expect(deck().goto).toHaveBeenLastCalledWith({ slide: 2, click: 2 });
		expect(screen.getByText('직접 넘겨 보는 중 · 교수 화면은 4번 슬라이드입니다.')).toBeTruthy();
	});

	it('처음 연결하는 중이나 입장이 끝난 뒤에는 끊김 안내가 없다', async () => {
		mount();
		await server(snapshot({ status: 'connecting', state: null, liveSessionId: null, loaded: false }));
		expect(banner().textContent?.trim()).toBe('');
		await server(snapshot({ status: 'gone', goodbye: { reason: 'removed', message: 'x' } }));
		expect(banner().textContent?.trim()).toBe('');
	});

	it('대기 화면이나 다시 보기에서도 끊기면 안내가 보인다', async () => {
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await server(snapshot({ state: null, liveSessionId: null, status: 'reconnecting' }));
		expect(banner().textContent).toContain(OFFLINE);
	});

	it('슬라이드를 받는 중에는 그 자리에 불러오는 중이 보이고, 자료는 쓸 수 있다', async () => {
		mount();
		await server(snapshot());
		expect(screen.getByText('슬라이드를 불러오는 중…')).toBeTruthy();
		await openMaterials();
		expect(screen.getByRole('list', { name: '자료' })).toBeTruthy();
		expect(screen.getByRole('button', { name: /^복사/ })).toBeTruthy();
		await drawn(STATE.current, 3); // 준비됐다
		expect(screen.queryByText('슬라이드를 불러오는 중…')).toBeNull();
	});

	it('끊김으로 입장이 끝나면(goodbye) 화면을 연 쪽에 알린다', async () => {
		const onGone = vi.fn();
		render(StudentClass, { classroomId: 7, title: '웹', nickname: '고래', onGone });
		await server(snapshot());
		await server(snapshot({ status: 'gone', goodbye: { reason: 'removed', message: '명단에서 빠졌습니다.' } }));
		expect(onGone).toHaveBeenCalledWith('명단에서 빠졌습니다.');
		await server(snapshot({ status: 'gone', goodbye: { reason: 'removed', message: '명단에서 빠졌습니다.' } }));
		expect(onGone).toHaveBeenCalledTimes(1);
	});
});

describe('연결과 로딩: 검증 뒤 추가', () => {
	const banner = () => document.querySelector('[data-connection]') as HTMLElement;

	it('끊김 안내 자리는 비어 있을 때 화면 흐름을 차지하지 않는다', async () => {
		await classAt();
		expect(banner().className).toContain('sr-only');
		await server(snapshot({ status: 'reconnecting' }));
		expect(banner().className).not.toContain('sr-only');
	});

	it('다시 붙으면 다시 연결되었다고 읽힌다', async () => {
		await classAt();
		await server(snapshot({ status: 'reconnecting' }));
		await server(snapshot());
		await waitFor(() => expect((document.querySelector('[data-class-status]') as HTMLElement).textContent).toBe('다시 연결되었습니다.'));
	});

	it('처음 연결될 때는 다시 연결되었다고 하지 않는다', async () => {
		mount();
		await server(snapshot({ status: 'connecting', state: null, liveSessionId: null, loaded: false }));
		await server(snapshot());
		await act(() => Promise.resolve());
		expect((document.querySelector('[data-class-status]') as HTMLElement).textContent).not.toBe('다시 연결되었습니다.');
	});

	it('슬라이드가 15초 안에 준비되지 않으면 열 수 없다고 알리고, 자료는 쓸 수 있다', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			mount();
			await server(snapshot());
			expect(screen.getByText('슬라이드를 불러오는 중…')).toBeTruthy();
			await act(() => vi.advanceTimersByTime(15_000));
			expect(screen.getByText('슬라이드를 열 수 없습니다. 자료는 계속 볼 수 있습니다.')).toBeTruthy();
			expect(screen.queryByText('슬라이드를 불러오는 중…')).toBeNull();
			await drawn(STATE.current, 3); // 늦게라도 준비되면 슬라이드가 보인다
			expect(screen.queryByText('슬라이드를 열 수 없습니다. 자료는 계속 볼 수 있습니다.')).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it('불러오는 중 안내는 슬라이드 위를 가린다(글자가 슬라이드와 겹치지 않게)', async () => {
		mount();
		await server(snapshot());
		expect(screen.getByText('슬라이드를 불러오는 중…').className).toContain('bg-foreground');
	});
});

describe('공개 묶음 미리 받기 (T038, plan 위험 4)', () => {
	const preview = (id: number, deckId: number, isPublic = true) => ({
		id, title: `${id}회차`, status: 'scheduled', started_at: null, ended_at: null,
		deck: { id: deckId, slide_count: 4, available: true, public: isPublic }
	});
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));

	it('기다리는 동안 미리 볼 수 있는 회차 가운데 첫 회차의 묶음을 한 번 미리 받는다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 21), preview(9, 22), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '미리 볼 수 있는 회차' });
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalledWith(21));
		expect(prefetch.prefetchDeck).toHaveBeenCalledTimes(1);
		await event({ type: 'deck.updated', session_id: 9, deck: preview(9, 22).deck, version: 2 }); // 목록을 다시 받아도
		await waitFor(() => expect(api.fetchClassSessions).toHaveBeenCalledTimes(2));
		expect(prefetch.prefetchDeck).toHaveBeenCalledTimes(1); // 이미 받은 묶음은 다시 받지 않는다
	});

	it('미리 볼 수 있는 회차가 없으면(비공개·묶음 없음) 받지 않는다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 21, false), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await screen.findByRole('list', { name: '지난 회차' });
		await act(() => Promise.resolve());
		expect(prefetch.prefetchDeck).not.toHaveBeenCalled();
	});

	it('첫 회차의 묶음이 바뀌면 새 묶음을 받는다', async () => {
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 21), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalledWith(21));
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 30), ...PAST], live_session_id: null });
		await event({ type: 'session.updated', session_id: 8, status: 'scheduled', version: 2 });
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalledWith(30));
	});

	it('미리 받지 못해도 화면에 아무것도 알리지 않는다', async () => {
		prefetch.prefetchDeck.mockResolvedValue(false);
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 21), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalled());
		expect(screen.queryByRole('alert')).toBeNull();
	});
});

describe('공개 묶음 미리 받기: 검증 뒤 추가', () => {
	const preview = (id: number, deckId: number) => ({
		id, title: `${id}회차`, status: 'scheduled', started_at: null, ended_at: null,
		deck: { id: deckId, slide_count: 4, available: true, public: true }
	});
	const event = (e: Record<string, unknown>) => act(() => (live.options as { onEvent?: (e: unknown) => void }).onEvent?.(e));

	it('목록이 오기 전에 수업이 시작되면 미리 받지 않는다(기다리는 동안에만)', async () => {
		let answer: (v: unknown) => void = () => {};
		api.fetchClassSessions.mockReturnValueOnce(new Promise((r) => (answer = r)));
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await server(snapshot()); // 수업이 시작됐다
		await act(async () => answer({ items: [preview(8, 21), ...PAST], live_session_id: null }));
		expect(prefetch.prefetchDeck).not.toHaveBeenCalled();
	});

	it('미리 받지 못했으면 목록을 다시 받을 때 다시 해 본다', async () => {
		prefetch.prefetchDeck.mockResolvedValueOnce(false);
		api.fetchClassSessions.mockResolvedValue({ items: [preview(8, 21), ...PAST], live_session_id: null });
		mount();
		await server(snapshot({ state: null, liveSessionId: null }));
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalledTimes(1));
		await act(() => Promise.resolve());
		await event({ type: 'resync' });
		await waitFor(() => expect(prefetch.prefetchDeck).toHaveBeenCalledTimes(2));
	});
});

describe('출석코드 단계로 바뀌기 (003 AC10, AC11, AC15, T020)', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string };
	const withAttendance = (attendance: Mine) => snapshot({ state: { ...STATE, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const classView = () => screen.queryByTitle('수업 슬라이드');

	beforeEach(() => {
		api.checkInAttendance.mockReset();
		live.reload.mockReset();
	});

	it('창이 열려 있고 아직 결석이면 수업 화면 대신 출석코드 단계를 본다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		expect(step()).toBeTruthy();
		expect(classView()).toBeNull();
	});

	it('창이 닫혀 있거나 없으면 단계 없이 수업 화면으로 간다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(step()).toBeNull();
		expect(classView()).toBeTruthy();
		await server(withAttendance({ window: null, status: 'absent', request: 'none' }));
		expect(step()).toBeNull();
	});

	it('이미 출석했으면(코드·수기) 단계 없이 수업 화면으로 간다', async () => {
		mount();
		for (const status of ['present', 'manual']) {
			await server(withAttendance({ window: OPEN, status, request: 'none' }));
			expect(step()).toBeNull();
			expect(classView()).toBeTruthy();
		}
	});

	it('수기 출석을 이미 요청했으면 단계 없이 수업 화면으로 간다(요청이 거절됐으면 코드를 다시 넣을 수 있다)', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'pending' }));
		expect(step()).toBeNull();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'rejected' }));
		expect(step()).toBeTruthy();
	});

	it('진행 중인 수업이 없으면 대기 화면이다', async () => {
		mount();
		await server(snapshot({ liveSessionId: null, state: null }));
		expect(step()).toBeNull();
		expect(await screen.findByText(WAITING)).toBeTruthy();
	});

	it('수업 화면에 있던 학생은 창이 열리면 새로 고치지 않아도 출석코드 단계로 바뀌고 알림을 듣는다', async () => {
		mount();
		await server(withAttendance({ window: null, status: 'absent', request: 'none' }));
		expect(classView()).toBeTruthy();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		expect(step()).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(step()));
		expect(document.querySelector('[data-class-status]')?.textContent).toContain('출석을 받고 있습니다');
	});

	it('이미 출석한 학생은 창이 다시 열려도 바뀌지 않는다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'present', request: 'none' }));
		await server(withAttendance({ window: { ...OPEN, opened_at: '2026-03-04T05:20:00+00:00' }, status: 'present', request: 'none' }));
		expect(step()).toBeNull();
		expect(classView()).toBeTruthy();
	});

	it('출석하기를 누르면 이 회차로 코드를 보내고, 성공하면 수업 상태를 다시 받는다', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: false });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await fireEvent.input(screen.getByLabelText('출석코드 6자리'), { target: { value: '482913' } });
		await fireEvent.click(screen.getByRole('button', { name: '출석하기' }));
		expect(api.checkInAttendance).toHaveBeenCalledWith(7, 5, '482913', expect.any(String));
		await waitFor(() => expect(live.reload).toHaveBeenCalled());
	});

	it('서버가 거절하면 그 안내를 보인다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(new ApiError(422, '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.'));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await fireEvent.input(screen.getByLabelText('출석코드 6자리'), { target: { value: '000000' } });
		await fireEvent.click(screen.getByRole('button', { name: '출석하기' }));
		expect(await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.')).toBeTruthy();
	});

	it('연결이 끊겨 실패하면 무엇을 하면 되는지 보인다', async () => {
		api.checkInAttendance.mockRejectedValue(new TypeError('Failed to fetch'));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await fireEvent.input(screen.getByLabelText('출석코드 6자리'), { target: { value: '482913' } });
		await fireEvent.click(screen.getByRole('button', { name: '출석하기' }));
		expect(await screen.findByText('출석하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
	});
});

describe('출석코드 단계: 검증에서 더한 경우', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string; server_now?: string };
	const withAttendance = (attendance: Mine, session = STATE.session) =>
		snapshot({ state: { ...STATE, session, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const code = () => screen.getByLabelText('출석코드 6자리') as HTMLInputElement;
	async function press(value: string) {
		await fireEvent.input(code(), { target: { value } });
		await fireEvent.click(screen.getByRole('button', { name: /출석하기|확인하는 중/ }));
	}

	beforeEach(() => {
		api.checkInAttendance.mockReset();
		live.reload.mockReset();
	});

	it('수기 요청이 승인된 학생은 단계를 보지 않는다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'approved' }));
		expect(step()).toBeNull();
	});

	it('틀린 코드(422)나 연결 실패면 수업 상태를 다시 받지 않는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		live.reload.mockReset(); // 마감 시각 확인용 다시 받기는 빼고 센다
		api.checkInAttendance.mockRejectedValueOnce(new ApiError(422, '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.'));
		await press('000000');
		await screen.findByText(/코드가 맞지 않습니다/);
		api.checkInAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await press('111111');
		await screen.findByText(/출석하지 못했습니다/);
		expect(live.reload).not.toHaveBeenCalled();
	});

	it('마감돼 거절되면(409) 안내를 보이고 수업 상태를 다시 받는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		live.reload.mockReset();
		api.checkInAttendance.mockRejectedValueOnce(new ApiError(409, '출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.'));
		await press('482913');
		expect(await screen.findByText('출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.')).toBeTruthy();
		expect(live.reload).toHaveBeenCalled();
	});

	it('연결이 끊겨 다시 누르면 같은 열쇠로 보내고, 서버가 답했거나 코드를 바꾸면 새 열쇠다', async () => {
		const { ApiError } = await import('#lib/api.js');
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		api.checkInAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await press('482913');
		await screen.findByText(/출석하지 못했습니다/);
		api.checkInAttendance.mockRejectedValueOnce(new ApiError(422, '코드가 맞지 않습니다.'));
		await press('482913'); // 같은 누름을 다시 보낸다
		await screen.findByText('코드가 맞지 않습니다.');
		api.checkInAttendance.mockRejectedValueOnce(new ApiError(422, '코드가 맞지 않습니다.'));
		await press('482913'); // 서버가 답한 뒤에는 새 누름
		const keys = api.checkInAttendance.mock.calls.map((c) => c[3]);
		expect(keys[0]).toBe(keys[1]);
		expect(keys[2]).not.toBe(keys[1]);
	});

	it('마감 시각(서버 시각)이 지나면 수업 상태를 다시 받아 창이 닫혔는지 확인한다', async () => {
		vi.useFakeTimers({ now: Date.UTC(2026, 2, 4, 5, 9, 0), toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		mount();
		// 서버 시각은 이 기기보다 30초 앞서 있다: 서버로는 마감까지 30초 남았다
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none', server_now: '2026-03-04T05:09:30+00:00' }));
		live.reload.mockReset();
		await act(() => vi.advanceTimersByTimeAsync(29_000));
		expect(live.reload).not.toHaveBeenCalled();
		await act(() => vi.advanceTimersByTimeAsync(2_000));
		expect(live.reload).toHaveBeenCalled();
	});

	it('입장해서 바로 단계를 보면 제목으로 초점만 옮기고(알림은 하지 않는다)', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await waitFor(() => expect(document.activeElement).toBe(step()));
		expect(document.querySelector('[data-class-status]')?.textContent).not.toContain('출석을 받고 있습니다');
	});

	it('출석해서 단계를 떠나면 초점이 수업 제목으로 간다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(step()).toBeNull();
		await waitFor(() =>
			expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: '웹 프로그래밍 · 월수반' }))
		);
	});

	it('회차가 바뀌면 단계를 새로 시작한다(입력과 안내를 비운다)', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValueOnce(new ApiError(422, '코드가 맞지 않습니다.'));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('000000');
		await screen.findByText('코드가 맞지 않습니다.');
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }, { ...STATE.session, id: 6, title: '3주차 2회차' }));
		expect(code().value).toBe('');
		expect(screen.queryByText('코드가 맞지 않습니다.')).toBeNull();
	});
});

describe('코드 입력 결과와 출석 완료 배지 (003 AC12~AC14, AC16, T021)', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string };
	const withAttendance = (attendance: Mine, session = STATE.session) => snapshot({ state: { ...STATE, session, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const code = () => screen.getByLabelText('출석코드 6자리') as HTMLInputElement;
	const badge = () => screen.queryByText('출석 완료');
	const notice = () => document.querySelector('[data-attendance-notice]') as HTMLElement;
	async function press(value: string) {
		await fireEvent.input(code(), { target: { value } });
		await fireEvent.click(screen.getByRole('button', { name: /출석하기|확인하는 중/ }));
	}

	beforeEach(() => {
		api.checkInAttendance.mockReset();
		live.reload.mockReset();
	});

	const spoken = () => (document.querySelector('[data-class-status]') as HTMLElement).textContent;

	it('맞는 코드를 넣으면 성공 알림 상자 없이 수업 화면으로 가고, 수업 정보 줄에 배지가 생긴다 (010 AC21)', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: false });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		await waitFor(() => expect(step()).toBeNull()); // 서버의 다음 상태 전에도 단계가 닫힌다
		expect(screen.queryByText('출석했습니다.')).toBeNull();
		expect(document.querySelector('[data-attendance-notice] .alert')).toBeNull();
		// 서버가 내 상태를 알린다(attendance.mine) → 수업 화면
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(step()).toBeNull();
		expect(screen.queryByText('출석했습니다.')).toBeNull();
		expect(document.querySelector('[data-attendance-notice] .alert')).toBeNull();
		const b = badge()!;
		expect(b.closest('[data-attendance-badge]')?.querySelector('svg')).not.toBeNull(); // 아이콘과 글
		expect(b.closest('[data-attendance-badge]')?.parentElement?.textContent).toContain('3주차 1회차'); // 수업 정보 줄
	});

	it('출석하면 보이지 않는 알림 영역에 "출석했습니다"가 한 번 읽힌다 (010 AC22)', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: false });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		const status = document.querySelector('[data-class-status]') as HTMLElement;
		expect(status.className).toContain('sr-only');
		await press('482913');
		await waitFor(() => expect(spoken()).toBe('출석했습니다'));
		// 서버의 다음 상태가 와도 다시 읽지 않는다(한 번): 비웠다 다시 쓰는 일이 없다
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(status.textContent ?? ''));
		watch.observe(status, { childList: true, characterData: true, subtree: true });
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		await tick();
		watch.disconnect();
		expect(seen).toEqual([]);
		expect(spoken()).toBe('출석했습니다');
	});

	it('처음 불러올 때 이미 출석한 상태이면 읽지 않는다 (010 AC22)', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(badge()).toBeTruthy(); // 다시 접속해도 배지가 보인다(AC21)
		expect(spoken()).toBe('');
	});

	it('교수의 수기 출석 승인(결석 → 수기 출석)도 배지가 나타나고 한 번 읽힌다 (010 AC21, AC22)', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		expect(badge()).toBeNull();
		expect(spoken()).toBe('');
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'approved' }));
		expect(badge()).toBeTruthy();
		expect(spoken()).toBe('출석했습니다');
	});

	it('제출 중에는 "확인하는 중…"이 보이고 출석하기를 누를 수 없다 (010 AC23)', async () => {
		api.checkInAttendance.mockReturnValue(new Promise(() => {}));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		const busy = await screen.findByRole('button', { name: /확인하는 중/ });
		expect(screen.getByText('확인하는 중…')).toBeTruthy();
		await fireEvent.click(busy);
		expect(api.checkInAttendance).toHaveBeenCalledTimes(1);
	});

	it('수기 출석(승인, 교수가 직접)도 배지가 생기고, 요청이 남아 있어도 배지가 먼저다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'pending' }));
		expect(badge()).toBeTruthy();
		expect(screen.queryByText(/요청을 보냈습니다/)).toBeNull();
	});

	it('결석이면 배지가 없다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(badge()).toBeNull();
	});

	it('틀리면 AC13 문구가 보이고 입력 칸이 비워진다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(new ApiError(422, '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.'));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('000000');
		expect(await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.')).toBeTruthy();
		expect(code().value).toBe('');
	});

	it('막히면 남은 초 동안 입력할 수 없다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(
			new ApiError(429, '잠시 뒤에 다시 입력해 주세요. (42초)', undefined, { retry_after: 42 })
		);
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('000000');
		expect(await screen.findByText('잠시 뒤에 다시 입력해 주세요. (42초)')).toBeTruthy();
		expect(code().disabled).toBe(true);
		expect(code().value).toBe('');
	});

	it('마감되면 AC14 문구와 함께 수업 화면으로 간다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(new ApiError(409, '출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.'));
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		await waitFor(() => expect(notice().textContent).toContain('출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.'));
		expect(live.reload).toHaveBeenCalled();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' })); // 다시 받은 상태: 닫힘
		expect(step()).toBeNull();
		expect(notice().textContent).toContain('출석 시간이 끝났습니다.');
	});

	it('출석코드 단계에 있는 동안 마감되면(알림으로) AC14 문구와 함께 수업 화면으로 간다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(step()).toBeNull();
		expect(notice().textContent).toContain('출석 시간이 끝났습니다. 교수님께 수기 출석을 요청하세요.');
	});

	it('이미 출석했으면(다른 기기에서) "이미 출석했습니다."가 보인다', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: true });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		await waitFor(() => expect(notice().textContent).toContain('이미 출석했습니다.'));
	});

	it('교수님이 결석으로 바꾼 뒤 코드를 다시 넣으면 수기 출석을 요청하라고 안내한다(단계에 남는다)', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'absent', already: true });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		expect(await screen.findByText('교수님이 이 회차를 결석으로 처리했습니다. 교수님께 수기 출석을 요청하세요.')).toBeTruthy();
		expect(step()).toBeTruthy();
	});

	it('다른 기기에서 출석하면(attendance.mine) 단계가 닫히고 배지가 생긴다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(step()).toBeNull();
		expect(badge()).toBeTruthy();
		expect(notice()?.textContent ?? '').not.toContain('출석 시간이 끝났습니다');
	});

	it('회차가 바뀌면 지난 안내를 지운다', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: true });
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await press('482913');
		await waitFor(() => expect(notice().textContent).toContain('이미 출석했습니다.'));
		await server(withAttendance({ window: null, status: 'absent', request: 'none' }, { ...STATE.session, id: 6, title: '3주차 2회차' }));
		expect(notice()?.textContent ?? '').not.toContain('이미 출석했습니다.');
	});
});

describe('출석 결과: 검증에서 더한 경우', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string };
	const withAttendance = (attendance: Mine) => snapshot({ state: { ...STATE, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const code = () => screen.getByLabelText('출석코드 6자리') as HTMLInputElement;
	const notice = () => document.querySelector('[data-attendance-notice]') as HTMLElement;
	const noticeBox = () => notice().querySelector('p') as HTMLElement;
	async function press(value: string) {
		await fireEvent.input(code(), { target: { value } });
		await fireEvent.click(screen.getByRole('button', { name: /출석하기|확인하는 중/ }));
	}
	async function onStep() {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
	}

	beforeEach(() => {
		api.checkInAttendance.mockReset();
		live.reload.mockReset();
	});

	it('안내의 모양: 이미 출석은 정보, 마감은 경고(출석 성공은 보이는 안내가 없다, 010 AC21)', async () => {
		api.checkInAttendance.mockResolvedValueOnce({ status: 'present', already: true });
		await onStep();
		await press('482913');
		await waitFor(() => expect(noticeBox().className).toContain('alert-info'));
		cleanup();
		await onStep();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(noticeBox().className).toContain('alert-warning');
	});

	it('교수님이 결석으로 바꾼 학생의 다시 넣기는 입력 칸을 비운다', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'absent', already: true });
		await onStep();
		await press('482913');
		await screen.findByText(/교수님이 이 회차를 결석으로 처리했습니다/);
		expect(code().value).toBe('');
	});

	it('연결 실패나 그 밖의 서버 거절(403 등)은 숫자를 남긴다', async () => {
		const { ApiError } = await import('#lib/api.js');
		await onStep();
		api.checkInAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await press('482913');
		await screen.findByText(/출석하지 못했습니다/);
		expect(code().value).toBe('482913');
		api.checkInAttendance.mockRejectedValueOnce(
			new ApiError(403, '이 강좌에 입장한 학생만 출석할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요.')
		);
		await press('482913');
		await screen.findByText(/이 강좌에 입장한 학생만/);
		expect(code().value).toBe('482913');
	});

	it('막힘 응답에 남은 초가 없으면 60초로 막는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(new ApiError(429, '잠시 뒤에 다시 입력해 주세요. (60초)'));
		await onStep();
		await press('000000');
		await screen.findByText('잠시 뒤에 다시 입력해 주세요. (60초)');
		expect(code().disabled).toBe(true);
	});

	it('출석 배지는 회차 제목 줄에 있다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'present', request: 'none' }));
		const badge = screen.getByText('출석 완료').closest('[data-attendance-badge]') as HTMLElement;
		expect(badge.parentElement?.tagName).toBe('P');
		expect(badge.parentElement?.textContent).toContain('3주차 1회차');
		expect(badge.parentElement?.textContent).not.toContain('웹 프로그래밍');
	});

	it('단계를 떠난 까닭이 마감이 아니면 마감 안내를 하지 않는다', async () => {
		await onStep();
		await server(withAttendance({ window: CLOSED, status: 'present', request: 'none' })); // 다른 기기에서 출석했고 창도 닫힘
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
		cleanup();
		await onStep();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'pending' })); // 요청을 보내 단계가 닫힘
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
	});

	it('단계에 없던 학생은 창이 닫혀도 마감 안내를 받지 않는다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'pending' }));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
	});

	it('먼저 받은 다른 안내(수업이 끝남 등)는 마감 안내로 덮지 않는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.checkInAttendance.mockRejectedValue(new ApiError(409, '진행 중인 수업이 아닙니다.'));
		await onStep();
		await press('482913');
		await waitFor(() => expect(notice().textContent).toContain('진행 중인 수업이 아닙니다.'));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(notice().textContent).toContain('진행 중인 수업이 아닙니다.');
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
	});

	it('같은 회차에 창이 다시 열리면 지난 안내를 지운다', async () => {
		await onStep();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(notice().textContent).toContain('출석 시간이 끝났습니다');
		await server(withAttendance({ window: { ...OPEN, opened_at: '2026-03-04T05:20:00+00:00' }, status: 'absent', request: 'none' }));
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
	});

	it('안내가 지금 상태와 맞지 않게 되면 지운다: 이미 출석 안내 뒤 결석으로 바뀜, 마감 뒤 출석함', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: true });
		await onStep();
		await press('482913');
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(notice().textContent).toContain('이미 출석했습니다.');
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' })); // 교수님이 결석으로 바꿈
		expect(notice().textContent).not.toContain('이미 출석했습니다.');
		cleanup();
		await onStep();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(notice().textContent).toContain('출석 시간이 끝났습니다');
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'approved' })); // 요청이 승인됨
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
		expect(screen.getByText('출석 완료')).toBeTruthy();
	});

	it('출석에 성공하면 서버의 다음 상태를 받기 전에도 단계를 닫는다(다시 누르지 않게)', async () => {
		api.checkInAttendance.mockResolvedValue({ status: 'present', already: false });
		await onStep();
		await press('482913');
		await waitFor(() => expect(step()).toBeNull());
		expect(api.checkInAttendance).toHaveBeenCalledTimes(1);
		await server(withAttendance({ window: OPEN, status: 'present', request: 'none' }));
		expect(step()).toBeNull();
	});
});

describe('수기 출석 요청 (003 AC14, AC17, AC19, T022)', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string };
	const withAttendance = (attendance: Mine) => snapshot({ state: { ...STATE, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const requestButton = () => screen.queryByRole('button', { name: /수기 출석 요청/ });
	const notice = () => document.querySelector('[data-attendance-notice]') as HTMLElement;
	const SENT = '요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.';
	const REJECTED = '수기 출석 요청이 받아들여지지 않았습니다. 교수님께 직접 말씀해 주세요.';

	beforeEach(() => {
		api.requestAttendance.mockReset();
		api.requestAttendance.mockResolvedValue({ id: 3, request: 'pending' });
		live.reload.mockReset();
	});

	async function sendFrom(button: HTMLElement) {
		await fireEvent.click(button);
		await screen.findByRole('dialog', { name: '수기 출석 요청' });
		await fireEvent.input(screen.getByLabelText('사유'), { target: { value: '휴대폰 배터리가 없었습니다' } });
		await fireEvent.click(screen.getByRole('button', { name: '요청 보내기' }));
	}

	it('출석코드 단계에서 요청을 열어 보내면 AC17 문구가 보이고 수업 화면으로 간다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await sendFrom(screen.getByRole('button', { name: '수기 출석 요청 보내기' }));
		expect(api.requestAttendance).toHaveBeenCalledWith(7, 5, '휴대폰 배터리가 없었습니다');
		await waitFor(() => expect(notice().textContent).toContain(SENT));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'pending' })); // attendance.mine
		expect(step()).toBeNull();
		expect(document.body.textContent).toContain(SENT);
	});

	it('마감 뒤 수업 화면에 수기 출석 요청 버튼이 남고, 거기서도 보낼 수 있다(AC14)', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(notice().textContent).toContain('출석 시간이 끝났습니다.');
		await sendFrom(requestButton()!);
		await waitFor(() => expect(notice().textContent).toContain(SENT));
	});

	it('창이 열리지 않은 수업에서도 결석이면 요청할 수 있다', async () => {
		mount();
		await server(withAttendance({ window: null, status: 'absent', request: 'none' }));
		expect(requestButton()).toBeTruthy();
	});

	it('보낸 뒤에는 같은 회차에 다시 보낼 수 없다(버튼이 없고 보냈다는 안내가 남는다)', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		expect(requestButton()).toBeNull();
		expect(document.body.textContent).toContain(SENT);
	});

	it('출석했거나(코드·수기) 수업이 진행 중이 아니면 버튼이 없다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'present', request: 'none' }));
		expect(requestButton()).toBeNull();
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'none' }));
		expect(requestButton()).toBeNull();
		await server(snapshot({ liveSessionId: null, state: null }));
		expect(requestButton()).toBeNull();
	});

	it('승인되면(attendance.mine) 배지가 생기고 보냈다는 안내는 사라진다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'approved' }));
		expect(screen.getByText('출석 완료')).toBeTruthy();
		expect(document.body.textContent).not.toContain(SENT);
	});

	it('거절되면 AC19 문구가 보이고 다시 보낼 수 없다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'rejected' }));
		expect(document.body.textContent).toContain(REJECTED);
		expect(requestButton()).toBeNull();
		expect(screen.queryByText('출석 완료')).toBeNull();
	});

	it('거절된 뒤 창이 열려 출석코드 단계에 오면 단계에서도 거절 안내가 보이고 요청 버튼은 없다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'rejected' }));
		expect(step()).toBeTruthy();
		expect(document.body.textContent).toContain(REJECTED);
		expect(requestButton()).toBeNull();
	});

	it('요청 상태 안내는 알림 자리에 있어 바뀌면 읽힌다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'pending' }));
		const region = document.querySelector('[data-request-status]') as HTMLElement;
		expect(region.getAttribute('role')).toBe('status');
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'rejected' }));
		expect(region.textContent).toContain(REJECTED);
	});

	it('대화상자를 닫으면 연 버튼으로 초점이 돌아온다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		const button = requestButton()!;
		await fireEvent.click(button);
		await screen.findByRole('dialog', { name: '수기 출석 요청' });
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(requestButton()));
	});
});

describe('수기 출석 요청: 검증에서 더한 경우', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CLOSED: AttendanceWindow = { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' };
	type Mine = { window: AttendanceWindow | null; status?: string; request?: string };
	const withAttendance = (attendance: Mine, session = STATE.session) => snapshot({ state: { ...STATE, session, attendance } });
	const step = () => screen.queryByRole('heading', { level: 1, name: '출석코드' });
	const classHeading = () => screen.getByRole('heading', { level: 1, name: '웹 프로그래밍 · 월수반' });
	const requestButton = () => screen.queryByRole('button', { name: '수기 출석 요청' });
	const dialog = () => screen.queryByRole('dialog', { name: '수기 출석 요청' });
	const notice = () => document.querySelector('[data-attendance-notice]') as HTMLElement;
	const REJECTED = '수기 출석 요청이 받아들여지지 않았습니다. 교수님께 직접 말씀해 주세요.';

	beforeEach(() => {
		api.requestAttendance.mockReset();
		api.requestAttendance.mockResolvedValue({ id: 3, request: 'pending' });
		live.reload.mockReset();
	});

	async function open(button: HTMLElement) {
		await fireEvent.click(button);
		await screen.findByRole('dialog', { name: '수기 출석 요청' });
	}
	async function send() {
		await fireEvent.input(screen.getByLabelText('사유'), { target: { value: '배터리' } });
		await fireEvent.click(screen.getByRole('button', { name: '요청 보내기' }));
		await waitFor(() => expect(dialog()).toBeNull());
	}

	it('보내면 서버의 다음 상태 전에도 단계와 요청 버튼을 닫고, 수업 상태를 다시 받으며, 초점은 수업 제목으로 간다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await open(screen.getByRole('button', { name: '수기 출석 요청 보내기' }));
		await send();
		expect(step()).toBeNull();
		expect(requestButton()).toBeNull();
		expect(live.reload).toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(classHeading()));
	});

	it('보낸 뒤 서버가 아직 요청이 없다고 하면 그 상태를 따른다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		await open(requestButton()!);
		await send();
		expect(requestButton()).toBeNull();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(requestButton()).toBeTruthy();
	});

	it('이미 보냈다는 거절(409)을 받으면 수업 상태를 다시 받는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.requestAttendance.mockRejectedValue(new ApiError(409, '이미 요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.'));
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		await open(requestButton()!);
		await fireEvent.input(screen.getByLabelText('사유'), { target: { value: '배터리' } });
		await fireEvent.click(screen.getByRole('button', { name: '요청 보내기' }));
		await screen.findByText('이미 요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.');
		expect(live.reload).toHaveBeenCalled();
	});

	it('창이 열린 채 요청할 수 없게 되면(출석함, 수업이 끝남, 회차가 바뀜) 창을 닫는다', async () => {
		mount();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		await open(requestButton()!);
		await server(withAttendance({ window: CLOSED, status: 'manual', request: 'none' })); // 교수님이 직접 출석으로
		await waitFor(() => expect(dialog()).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(classHeading()));
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		await open(requestButton()!);
		await server(snapshot({ liveSessionId: null, state: null })); // 수업이 끝남
		await waitFor(() => expect(dialog()).toBeNull());
		// 다음 수업이 시작돼도 저절로 열리지 않는다
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }, { ...STATE.session, id: 6, title: '3주차 2회차' }));
		expect(dialog()).toBeNull();
	});

	it('출석코드 단계에서 연 창은 그사이 마감돼도 열려 있고(마감 뒤에도 보낼 수 있다), 초점을 빼앗지 않는다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await open(screen.getByRole('button', { name: '수기 출석 요청 보내기' }));
		const textarea = screen.getByLabelText('사유');
		textarea.focus();
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'none' }));
		expect(dialog()).toBeTruthy();
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(textarea);
	});

	it('수업 화면에서 연 창은 그사이 출석이 열려 단계로 바뀌어도 초점을 빼앗지 않고, 닫으면 단계 제목으로 간다', async () => {
		mount();
		await server(withAttendance({ window: null, status: 'absent', request: 'none' }));
		await open(requestButton()!);
		const textarea = screen.getByLabelText('사유');
		textarea.focus();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'none' }));
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(textarea);
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement).toBe(step())); // 연 버튼은 사라졌다
	});

	it('거절됐으면 먼저 받은 마감 안내보다 거절 안내가 보이고, 단계의 요청 안내 카드는 없다', async () => {
		mount();
		await server(withAttendance({ window: OPEN, status: 'absent', request: 'rejected' }));
		expect(document.body.textContent).not.toContain('수기 출석을 요청할 수 있습니다');
		await server(withAttendance({ window: CLOSED, status: 'absent', request: 'rejected' }));
		expect(notice().textContent).toContain(REJECTED);
		expect(notice().textContent).not.toContain('출석 시간이 끝났습니다');
	});
});

describe('채팅 / 자료 탭 (004 AC1, 002 AC33)', () => {
	const CHAT_STATE: LiveState = {
		...STATE,
		chat: {
			mode: 'free',
			on_projector: false,
			messages: [{ id: 1, author: 'student', nickname: '조용한 구름', body: '첫 질문', at: '2026-03-04T05:03:00+00:00' }]
		}
	};
	const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });

	it('진행 중인 회차에 채팅 / 자료 탭이 있고 처음은 채팅이다', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
		expect(tabs.map((t) => t.textContent?.trim())).toEqual(['채팅', '자료']);
		expect(tab('채팅').getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('log', { name: '채팅' })).toBeTruthy();
		expect(screen.getByText('첫 질문')).toBeTruthy();
		// 자료는 탭을 눌러야 보인다
		expect(screen.queryByRole('list', { name: '자료' })).toBeNull();
	});

	it('자료 탭을 누르면 자료가 보이고, 채팅 목록은 새 글을 읽지 않는다', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		await fireEvent.mouseDown(tab('자료'));
		await fireEvent.click(tab('자료'));
		expect(tab('자료').getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('list', { name: '자료' })).toBeTruthy();
		expect(screen.queryByRole('log', { name: '채팅' })).toBeNull();
		expect(screen.getByRole('log', { name: '채팅', hidden: true }).getAttribute('aria-live')).toBe('off');
	});

	it('채팅 탭에 있는 동안 자료가 오면 "교수님이 자료를 보냈습니다."가 보이고 자료 탭에 새 자료 수가 보인다', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		const items = [...CHAT_STATE.items, { id: 3, body: '새 자료', url: null, created_at: '2026-03-04T05:04:00+00:00' }];
		await server(snapshot({ state: { ...CHAT_STATE, items } }));
		const arrival = document.querySelector('[data-arrival]')!;
		expect(arrival.textContent).toContain('교수님이 자료를 보냈습니다.');
		expect(arrival.closest('[hidden]')).toBeNull(); // 숨긴 탭 안에 갇히지 않는다
		expect(tab('자료').textContent).toContain('새 자료 1');
		await fireEvent.mouseDown(tab('자료'));
		await fireEvent.click(tab('자료'));
		await waitFor(() => expect(tab('자료').textContent?.trim()).toBe('자료'));
	});

	it('채팅 탭을 보는 중에 온 자료 하나를 거두면 탭의 새 자료 수도 줄어든다', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		const two = [
			...CHAT_STATE.items,
			{ id: 3, body: '셋째', url: null, created_at: '2026-03-04T05:04:00+00:00' },
			{ id: 4, body: '넷째', url: null, created_at: '2026-03-04T05:05:00+00:00' }
		];
		await server(snapshot({ state: { ...CHAT_STATE, items: two } }));
		expect(tab('자료').textContent).toContain('새 자료 2');
		await server(snapshot({ state: { ...CHAT_STATE, items: two.filter((i) => i.id !== 4) } }));
		expect(tab('자료').textContent).toContain('새 자료 1');
	});

	it('채팅 패널 자체는 Tab 정지점이 아니고 안의 목록이 정지점이다(같은 곳에 두 번 멈추지 않게)', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		expect(screen.getByRole('tabpanel').getAttribute('tabindex')).toBe('-1');
		expect(screen.getByRole('log', { name: '채팅' }).tabIndex).toBe(0);
	});

	it('채팅 정보가 없는 상태(이전 서버)에서도 탭은 보이고 채팅은 빈 목록이다', async () => {
		mount();
		await server(snapshot());
		expect(tab('채팅').getAttribute('aria-selected')).toBe('true');
		expect(screen.getByText('아직 글이 없습니다.')).toBeTruthy();
	});
});

describe('채팅 보내기 연결 (004 T016)', () => {
	const CHAT_STATE: LiveState = { ...STATE, chat: { mode: 'free', on_projector: false, messages: [] } };

	it('보낸 글은 이 회차로 보내고, 받은 글을 수업 연결에 넣는다(목록에 바로 붙는다, AC2)', async () => {
		const message = { id: 9, author: 'student' as const, nickname: '느긋한 고래', body: '질문', at: 't', mine: true, pending_until: 'p' };
		api.postChat.mockResolvedValue(message);
		live.putChat.mockReset();
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '질문' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await waitFor(() => expect(live.putChat).toHaveBeenCalledWith(5, message));
		expect(api.postChat).toHaveBeenCalledWith(7, 5, { body: '질문', client_key: expect.any(String) });
	});

	it('이전 글 더 보기를 누르면 수업 연결에서 이전 글을 불러온다(AC34, T032)', async () => {
		live.loadOlder.mockReset();
		live.loadOlder.mockResolvedValue('loaded');
		mount();
		await server(snapshot({ state: { ...CHAT_STATE, chat: { ...CHAT_STATE.chat!, messages: [{ id: 31, author: 'professor', body: '공지', at: '2026-03-04T05:01:00+00:00' }], has_more: true } } }));
		await fireEvent.click(screen.getByRole('button', { name: '이전 글 더 보기' }));
		await waitFor(() => expect(live.loadOlder).toHaveBeenCalledTimes(1));
		expect(live.loadOlder).toHaveBeenCalledWith(expect.any(Function)); // 붙이기 전 알림(낭독 끄기)을 넘긴다
	});

	it('연결이 끊기면 맨 위 한 곳에만 안내가 보이고, 보내기는 막히며 그 안내를 가리킨다', async () => {
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		await server(snapshot({ state: CHAT_STATE, status: 'reconnecting' }));
		const log = screen.getByRole('log', { name: '채팅' });
		// 맨 위 안내(002) 한 곳(사용자 결정 2026-12-03). 채팅보다 위에 있다(004 오류 표 "채팅 위에")
		const notice = screen.getByText('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(notice.closest('[role="tabpanel"]')).toBeNull();
		expect(notice.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const button = screen.getByRole('button', { name: '보내기' });
		expect(button.getAttribute('aria-disabled')).toBe('true');
		const described = (button.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '');
		expect(described.join(' ')).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
	});

	it('읽기 전용으로 거절되면 수업 상태를 다시 받는다(바뀜 알림과 응답이 엇갈렸을 수 있다)', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.postChat.mockRejectedValue(new ApiError(409, '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.'));
		mount();
		await server(snapshot({ state: CHAT_STATE }));
		live.reload.mockClear();
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '질문' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await waitFor(() => expect(live.reload).toHaveBeenCalledTimes(1));
	});
});

describe('퀴즈 카드 (005 AC16, AC30)', () => {
	const QUIZ = {
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'open' as const,
		result_shown: false,
		mine: null
	};
	const withQuiz = (shown: unknown, over: Partial<ClassSnapshot> = {}) =>
		snapshot({ state: { ...STATE, quiz: { shown } } as LiveState, ...over });
	const card = () => document.querySelector('[data-quiz-card]');
	const spoken = () => document.querySelector('[data-quiz-announce]')!.textContent!.trim();

	it('퀴즈가 열리면 새로 고치지 않고 밑줄 탭 위에 카드가 나타나고 한 번 알린다', async () => {
		mount();
		await server(withQuiz(null));
		expect(card()).toBeNull();
		await server(withQuiz(QUIZ));
		expect(card()!.textContent).toContain('안전한 메서드는?');
		expect(card()!.compareDocumentPosition(screen.getByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		await waitFor(() => expect(spoken()).toBe('퀴즈가 열렸습니다.'));
		expect(document.querySelector('[data-quiz-announce]')!.getAttribute('role')).toBe('status');
		// 같은 퀴즈의 상태가 다시 와도 알림 글은 그대로다
		const region = document.querySelector('[data-quiz-announce]')!;
		const changed = vi.fn();
		const watch = new MutationObserver(changed);
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		await server(withQuiz({ ...QUIZ }));
		await new Promise((r) => setTimeout(r, 0));
		expect(changed).not.toHaveBeenCalled();
		watch.disconnect();
	});

	it('열었을 때 이미 열려 있던 퀴즈는 알리지 않고 보인다', async () => {
		mount();
		await server(withQuiz(QUIZ));
		expect(card()).toBeTruthy();
		await new Promise((r) => setTimeout(r, 0));
		expect(spoken()).toBe('');
	});

	it('화면에서 내리면 카드가 사라지고 알림 글을 비운다', async () => {
		mount();
		await server(withQuiz(null));
		await server(withQuiz(QUIZ));
		await server(withQuiz(null));
		expect(card()).toBeNull();
		await waitFor(() => expect(spoken()).toBe(''));
	});

	it('한 번에 다른 열린 퀴즈로 바뀌어도 다시 알린다', async () => {
		mount();
		await server(withQuiz(null));
		await server(withQuiz(QUIZ));
		await waitFor(() => expect(spoken()).toBe('퀴즈가 열렸습니다.'));
		const region = document.querySelector('[data-quiz-announce]')!;
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(region.textContent!.trim()));
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		await server(withQuiz({ ...QUIZ, id: 32 }));
		await waitFor(() => expect(seen).toEqual(['', '퀴즈가 열렸습니다.']));
		watch.disconnect();
	});

	it('초점이 있던 카드가 사라지면 초점을 수업 제목으로 옮긴다', async () => {
		mount();
		await server(withQuiz(QUIZ));
		screen.getByRole('radio', { name: /GET/ }).focus();
		await server(withQuiz(null));
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
	});

	it('다시 연결해 받은 내 답이 보인다', async () => {
		mount();
		await server(withQuiz(QUIZ));
		await server(withQuiz(QUIZ, { status: 'reconnecting' }));
		expect(screen.getByRole('button', { name: '답 내기' }).getAttribute('aria-disabled')).toBe('true');
		await server(withQuiz({ ...QUIZ, mine: { choice_id: 102, text: null } }));
		expect((screen.getByRole('radio', { name: /POST/ }) as HTMLInputElement).checked).toBe(true);
	});

	it('선택지에서 누른 화살표 키는 슬라이드를 넘기지 않는다', async () => {
		mount();
		await server(withQuiz(QUIZ));
		await fireEvent.keyDown(screen.getByRole('radio', { name: /GET/ }), { key: 'ArrowRight' });
		expect(live.setMode).not.toHaveBeenCalled();
	});

	it('답을 내면 수업 상태에 내 답을 넣는다', async () => {
		api.answerQuiz.mockResolvedValue({ choice_id: 101, text: null });
		mount();
		await server(withQuiz(QUIZ));
		await fireEvent.click(screen.getByRole('radio', { name: /GET/ }));
		await fireEvent.click(screen.getByRole('button', { name: '답 내기' }));
		await waitFor(() => expect(live.setMine).toHaveBeenCalledWith(31, { choice_id: 101, text: null }));
		expect(api.answerQuiz).toHaveBeenCalledWith(7, 5, 31, { choice_id: 101, client_key: expect.any(String) });
	});

	it('출석코드 단계에서는 퀴즈 카드가 없고, 단계가 끝나 처음 보일 때 알린다(사용자 결정: 출석 먼저)', async () => {
		const open: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2099-01-01T00:00:00+00:00', closed_at: null };
		const state = (status: string) =>
			snapshot({
				state: { ...STATE, quiz: { shown: QUIZ }, attendance: { window: open, status, request: 'none' } } as LiveState
			});
		mount();
		await server(withQuiz(null));
		await server(state('absent'));
		expect(card()).toBeNull();
		expect(spoken()).toBe('');
		await server(state('present'));
		expect(card()).toBeTruthy();
		await waitFor(() => expect(spoken()).toBe('퀴즈가 열렸습니다.'));
	});
});

describe('퀴즈 카드의 알림과 전달 (T020 변형 검사)', () => {
	const Q = { id: 31, kind: 'choice' as const, prompt: '안전한 메서드는?', choices: [{ id: 101, label: 'GET' }, { id: 102, label: 'POST' }], state: 'open' as const, result_shown: false, mine: null };
	const wq = (shown: unknown, over: Partial<ClassSnapshot> = {}) => snapshot({ state: { ...STATE, quiz: { shown } } as LiveState, ...over });
	const ended = () => snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, quiz: { shown: null } } as LiveState });
	const card = () => document.querySelector('[data-quiz-card]');
	const spoken = () => document.querySelector('[data-quiz-announce]')!.textContent!.trim();
	const settle = () => new Promise((r) => setTimeout(r, 0));

	it('마감된 퀴즈도 카드가 보이고 열렸다고 알리지 않는다', async () => {
		mount();
		await server(wq(null));
		await server(wq({ ...Q, state: 'closed' }));
		await settle();
		expect(card()).toBeTruthy();
		expect(spoken()).toBe('');
	});
	it('수업이 끝났다 다시 열릴 때 이미 열린 퀴즈는 알리지 않는다', async () => {
		mount();
		await server(wq(null));
		await server(ended());
		await server(wq(Q));
		await settle();
		expect(spoken()).toBe('');
	});
	it('수업이 끝나면 알림 글을 비운다', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q));
		await server(ended());
		await settle();
		expect(spoken()).toBe('');
	});
	it('내렸다 다시 보인 같은 퀴즈는 다시 알리지 않는다', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q));
		await server(wq(null));
		await server(wq(Q));
		await settle();
		expect(spoken()).toBe('');
	});
	it('이미 열려 있던 퀴즈의 상태가 다시 와도 알리지 않는다', async () => {
		mount();
		await server(wq(Q));
		await server(wq({ ...Q }));
		await settle();
		expect(spoken()).toBe('');
	});
	it('다른 퀴즈로 바뀌면 앞의 고름을 가져가지 않는다', async () => {
		mount();
		await server(wq(Q));
		await fireEvent.click(screen.getByRole('radio', { name: /GET/ }));
		await server(wq({ ...Q, id: 32, choices: [{ id: 201, label: 'PUT' }, { id: 202, label: 'HEAD' }] }));
		await fireEvent.click(screen.getByRole('button', { name: '답 내기' }));
		await settle();
		expect(api.answerQuiz).not.toHaveBeenCalled();
	});
	it('끊기면 답 내기가 맨 위 안내를 가리킨다', async () => {
		mount();
		await server(wq(Q));
		await server(wq(Q, { status: 'reconnecting' }));
		expect(screen.getByRole('button', { name: '답 내기' }).getAttribute('aria-describedby')).toBe('class-offline');
		expect(document.getElementById('class-offline')).toBeTruthy();
	});
	it('서버가 거절하면 수업 상태를 다시 받는다', async () => {
		api.answerQuiz.mockRejectedValue(new ApiError(409, '마감'));
		mount();
		await server(wq(Q));
		live.reload.mockClear();
		await fireEvent.click(screen.getByRole('radio', { name: /GET/ }));
		await fireEvent.click(screen.getByRole('button', { name: '답 내기' }));
		await waitFor(() => expect(live.reload).toHaveBeenCalled());
	});
});

describe('퀴즈 결과 낭독 (005 AC30, T021)', () => {
	const RESULT = { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 };
	const quiz = (over: Record<string, unknown> = {}) => ({
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'closed' as const,
		result_shown: false,
		mine: { choice_id: 101, text: null } as { choice_id: number | null; text: string | null } | null | undefined,
		...over
	});
	const shownResult = (over: Record<string, unknown> = {}) => quiz({ result_shown: true, result: RESULT, ...over });
	const withQuiz = (shown: unknown, over: Partial<ClassSnapshot> = {}) =>
		snapshot({ state: { ...STATE, quiz: { shown } } as LiveState, ...over });
	const spoken = () => document.querySelector('[data-quiz-announce]')!.textContent!.trim();
	const settle = () => new Promise((r) => setTimeout(r, 0));
	/** 퀴즈가 마감된 모습으로 시작하고 결과가 나타난다. */
	async function toResult(result: unknown) {
		mount();
		await server(withQuiz(null));
		await server(withQuiz(quiz()));
		await server(withQuiz(result));
	}

	it('맞았으면 "결과가 공개되었습니다. 맞았습니다."', async () => {
		await toResult(shownResult());
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
	});

	it('틀렸으면 "틀렸습니다", 답이 없으면 "답을 내지 않았습니다."', async () => {
		await toResult(shownResult({ mine: { choice_id: 102, text: null } }));
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 틀렸습니다.'));
		cleanup();
		await toResult(shownResult({ mine: null }));
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 답을 내지 않았습니다.'));
	});

	it('단답은 맞음·틀림 없이 "결과가 공개되었습니다."', async () => {
		mount();
		await server(withQuiz(null));
		await server(withQuiz(quiz({ kind: 'short', choices: [], mine: { choice_id: null, text: '서울' } })));
		await server(withQuiz(quiz({ kind: 'short', choices: [], mine: { choice_id: null, text: '서울' }, result_shown: true, result: { total: 3 } })));
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다.'));
	});

	it('열었을 때 이미 결과가 보이던 카드는 알리지 않는다', async () => {
		mount();
		await server(withQuiz(shownResult()));
		await settle();
		expect(document.querySelector('[data-quiz-card]')).toBeTruthy();
		expect(spoken()).toBe('');
	});

	it('내 답을 아직 모르면 알리지 않다가, 알게 되면 맞음·틀림까지 한 번 알린다', async () => {
		await toResult(shownResult({ mine: undefined }));
		await settle();
		expect(spoken()).toBe('');
		await server(withQuiz(shownResult()));
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
	});

	it('그 뒤의 다른 수업 상태(채팅 등)가 와도 알림 글이 지워지거나 다시 쓰이지 않는다', async () => {
		await toResult(shownResult());
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
		const region = document.querySelector('[data-quiz-announce]')!;
		const changed = vi.fn();
		const watch = new MutationObserver(changed);
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		await server(withQuiz(shownResult(), { state: { ...STATE, current: { slide: 3, click: 0 }, quiz: { shown: shownResult() } } as LiveState }));
		await server(withQuiz(shownResult()));
		await settle();
		expect(changed).not.toHaveBeenCalled();
		expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.');
		watch.disconnect();
	});

	it('내렸다가 다시 보이면 다시 알리고, 내리면 비운다', async () => {
		await toResult(shownResult());
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
		await server(withQuiz(null));
		await waitFor(() => expect(spoken()).toBe(''));
		await server(withQuiz(shownResult()));
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
	});

	it('다른 퀴즈의 결과가 바로 나타나도 알린다', async () => {
		await toResult(shownResult());
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
		const region = document.querySelector('[data-quiz-announce]')!;
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(region.textContent!.trim()));
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		await server(withQuiz(shownResult({ id: 32, mine: { choice_id: 102, text: null } })));
		await waitFor(() => expect(seen).toEqual(['', '결과가 공개되었습니다. 틀렸습니다.']));
		watch.disconnect();
	});

	it('결과가 보이던 중 다음 퀴즈가 열리면 "퀴즈가 열렸습니다."를 읽는다', async () => {
		await toResult(shownResult());
		await waitFor(() => expect(spoken()).toBe('결과가 공개되었습니다. 맞았습니다.'));
		await server(withQuiz(quiz({ id: 32, state: 'open', mine: null })));
		await waitFor(() => expect(spoken()).toBe('퀴즈가 열렸습니다.'));
	});

	it('마감만 됐을 때는 결과를 알리지 않는다', async () => {
		mount();
		await server(withQuiz(null));
		await server(withQuiz(quiz()));
		await settle();
		expect(spoken()).toBe('');
	});
});

describe('퀴즈 낭독 틈', () => {
	const RESULT = { correct_choice_id: 101, distribution: null, other: null, correct_percent: null, correct_band: 25 };
	const Q = (over: Record<string, unknown> = {}) => ({
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'closed' as const,
		result_shown: false,
		mine: { choice_id: 101, text: null } as { choice_id: number | null; text: string | null } | null | undefined,
		...over
	});
	const R = (over: Record<string, unknown> = {}) => Q({ result_shown: true, result: RESULT, ...over });
	const wq = (shown: unknown, over: Partial<ClassSnapshot> = {}) => snapshot({ state: { ...STATE, quiz: { shown } } as LiveState, ...over });
	const ended = () => snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' }, quiz: { shown: null } } as LiveState });
	const spoken = () => document.querySelector('[data-quiz-announce]')!.textContent!.trim();
	const settle = () => new Promise((r) => setTimeout(r, 0));

	it('출석코드 단계에서는 결과가 나타나도 알리지 않는다 (resultQuizId의 !showStep)', async () => {
		const open: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2099-01-01T00:00:00+00:00', closed_at: null };
		mount();
		await server(wq(null));
		await server(snapshot({ state: { ...STATE, quiz: { shown: R() }, attendance: { window: open, status: 'absent', request: 'none' } } as LiveState }));
		await settle();
		expect(spoken()).toBe('');
	});

	it('마감인데 result_shown이 아니면(결과가 실려 있어도) 결과를 알리지 않는다', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q()));
		await server(wq(Q({ result: RESULT })));
		await settle();
		expect(spoken()).toBe('');
	});

	it('result_shown이어도 결과 본문이 없으면 알리지 않는다(단답)', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q({ kind: 'short', choices: [], mine: { choice_id: null, text: 'a' } })));
		await server(wq(Q({ kind: 'short', choices: [], mine: { choice_id: null, text: 'a' }, result_shown: true })));
		await settle();
		expect(spoken()).toBe('');
	});

	it('수업이 끝났다 다시 열려도, 기다리던 결과는 이미 있던 것이라 알리지 않는다', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q()));
		await server(wq(R({ mine: undefined }))); // 내 답을 몰라 기다리는 중
		await server(ended());
		await server(wq(R({ mine: undefined }))); // 화면을 다시 열 때 이미 있던 결과
		await server(wq(R())); // 내 답을 알게 됨
		await settle();
		expect(spoken()).toBe('');
	});

	it('처음부터 열려 있던 퀴즈는 내렸다 다시 보여도 알리지 않는다', async () => {
		mount();
		await server(wq(Q({ state: 'open' })));
		await server(wq(null));
		await server(wq(Q({ state: 'open' })));
		await settle();
		expect(spoken()).toBe('');
	});

	it('처음부터 결과가 보이던 카드는 내 답이 뒤늦게 와도 알리지 않는다', async () => {
		mount();
		await server(wq(R({ mine: undefined })));
		await server(wq(R()));
		await settle();
		expect(spoken()).toBe('');
	});

	it('알림을 쓰기 전에 내려가면 낡은 글을 쓰지 않는다 (say의 번호 확인과 hush의 번호 올림)', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q()));
		live.listener!(wq(R()));
		flushSync(); // 효과가 돌아 say가 예약된다
		live.listener!(wq(Q())); // 결과가 내려가 hush
		flushSync();
		await settle();
		expect(spoken()).toBe('');
	});

	it('알림이 연달아 예약되면 앞의 것은 쓰지 않는다 (say의 번호 올림)', async () => {
		mount();
		await server(wq(null));
		await server(wq(Q()));
		const region = document.querySelector('[data-quiz-announce]')!;
		const seen: string[] = [];
		const watch = new MutationObserver(() => seen.push(region.textContent!.trim()));
		watch.observe(region, { subtree: true, childList: true, characterData: true });
		live.listener!(wq(R()));
		flushSync(); // 31번: 맞았습니다 예약
		live.listener!(wq(R({ id: 32, mine: { choice_id: 102, text: null } })));
		flushSync(); // 32번: 틀렸습니다 예약
		await settle();
		watch.disconnect();
		expect(seen.filter((t) => t !== '')).toEqual(['결과가 공개되었습니다. 틀렸습니다.']);
	});
});

describe('넓은 화면 배치 (010 AC15~AC20, T008)', () => {
	const QUIZ = {
		id: 31,
		kind: 'choice' as const,
		prompt: '안전한 메서드는?',
		choices: [
			{ id: 101, label: 'GET' },
			{ id: 102, label: 'POST' }
		],
		state: 'open' as const,
		result_shown: false,
		mine: null
	};
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:10:00+00:00', closed_at: null };
	const CHAT = { mode: 'free', on_projector: false, messages: [] };
	const full = (over: Record<string, unknown> = {}) =>
		snapshot({
			state: {
				...STATE,
				chat: CHAT,
				quiz: { shown: QUIZ },
				attendance: { window: OPEN, status: 'absent', request: 'pending' },
				...over
			} as LiveState
		});
	// 요청 버튼이 보이는 상태(결석, 요청 없음, 창 닫힘)
	const withRequest = () =>
		snapshot({
			state: {
				...STATE,
				chat: CHAT,
				quiz: { shown: QUIZ },
				attendance: { window: { ...OPEN, open: false, closed_at: '2026-03-04T05:08:00+00:00' }, status: 'absent', request: 'none' }
			} as LiveState
		});
	const part = (name: string) => document.querySelector(`[data-student-part="${name}"]`) as HTMLElement;
	const narrowOrder = (el: HTMLElement) => Number(/max-lg:order-(\d+)/.exec(el.className)?.[1] ?? NaN);

	const media = { wide: false, listeners: new Set<() => void>() };
	const original = window.matchMedia;
	beforeEach(() => {
		media.wide = false;
		media.listeners.clear();
		window.matchMedia = ((query: string) => ({
			get matches() {
				return media.wide;
			},
			media: query,
			addEventListener: (_: string, fn: () => void) => media.listeners.add(fn),
			removeEventListener: (_: string, fn: () => void) => media.listeners.delete(fn),
			addListener: () => {},
			removeListener: () => {},
			onchange: null,
			dispatchEvent: () => false
		})) as unknown as typeof window.matchMedia;
	});
	afterEach(() => {
		window.matchMedia = original;
	});
	const resize = async (wide: boolean) => {
		media.wide = wide;
		await act(() => media.listeners.forEach((fn) => fn()));
	};

	it('왼쪽 묶음(슬라이드, 따라가기 줄)과 오른쪽 묶음(수업 정보, 수기 출석 요청, 퀴즈 카드, 탭)이 있다', async () => {
		mount();
		await server(withRequest());
		const left = document.querySelector('[data-student-left]') as HTMLElement;
		const right = document.querySelector('[data-student-right]') as HTMLElement;
		expect(left.contains(part('slide'))).toBe(true);
		expect(left.contains(part('follow'))).toBe(true);
		for (const name of ['info', 'request', 'quiz', 'tabs']) expect(right.contains(part(name))).toBe(true);
		// 좁은 화면에서는 묶음이 풀리고(contents) 넓은 화면에서만 상자가 된다. 바깥은 넓은 화면에서만 두 열이다
		for (const g of [left, right]) {
			expect(g.className).toContain('contents');
			expect(g.className).toContain('lg:flex');
		}
		expect((left.parentElement as HTMLElement).className).toContain('lg:grid');
		expect(left.parentElement).toBe(right.parentElement);
	});

	it('좁은 화면의 순서는 슬라이드, 수업 정보, 따라가기 줄, 수기 출석 요청, 퀴즈 카드, 탭이다', async () => {
		mount();
		await server(withRequest());
		const names = ['slide', 'info', 'follow', 'request', 'quiz', 'tabs'];
		const byOrder = [...names].sort((a, b) => narrowOrder(part(a)) - narrowOrder(part(b)));
		expect(byOrder).toEqual(names);
		// 넓은 화면에서는 순서 지정이 없다(max-lg만): DOM 순서가 곧 순서다
		for (const n of names) expect(part(n).className).not.toMatch(/(^|\s)(lg:)?order-/);
	});

	it('초점이 닿는 조각의 DOM 순서가 좁은 화면에서 보이는 순서와 같다 (AC20)', async () => {
		mount();
		await server(withRequest());
		const focusable = ['slide', 'follow', 'request', 'quiz', 'tabs'];
		const visual = [...focusable].sort((a, b) => narrowOrder(part(a)) - narrowOrder(part(b)));
		for (let i = 0; i < visual.length - 1; i += 1) {
			expect(part(visual[i]).compareDocumentPosition(part(visual[i + 1])) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		}
		// 넓은 화면(DOM 순서)에서도 왼쪽 열(슬라이드, 따라가기) 다음 오른쪽 열이다
		expect(part('follow').compareDocumentPosition(part('info')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('수기 출석 요청 버튼은 따라가기 줄 아래에 있다', async () => {
		mount();
		await server(withRequest());
		const button = screen.getByRole('button', { name: '수기 출석 요청' });
		expect(part('request').contains(button)).toBe(true);
		expect(narrowOrder(part('request'))).toBeGreaterThan(narrowOrder(part('follow')));
	});

	it('퀴즈 카드는 열리면 오른쪽 열의 탭 위에 나타나고 닫히면 사라진다', async () => {
		mount();
		await server(full({ quiz: { shown: null } }));
		expect(part('quiz')).toBeNull();
		await server(full());
		const right = document.querySelector('[data-student-right]') as HTMLElement;
		expect(right.contains(part('quiz'))).toBe(true);
		expect(part('quiz').querySelector('[data-quiz-card]')).toBeTruthy();
		expect(part('quiz').compareDocumentPosition(part('tabs')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(part('info').compareDocumentPosition(part('quiz')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		await server(full({ quiz: { shown: null } }));
		expect(part('quiz')).toBeNull();
	});

	it('슬라이드 폭은 min(열 폭, (창 높이 − 따라가기 줄과 여백) × 16/9)이고 좁은 화면은 지금처럼 화면 폭이다', async () => {
		mount();
		await server(full());
		const box = screen.getByTitle('수업 슬라이드').parentElement as HTMLElement;
		expect(box.className).toContain('aspect-video');
		expect(box.className).toMatch(/lg:w-\[min\(100%,calc\(\(100dvh-[^)]+\)\*16\/9\)\)\]/);
		expect(box.className).toContain('-mx-6');
		expect(box.className).toContain('lg:mx-0');
	});

	it('오른쪽 열의 채팅은 넓은 화면에서만 채우기 모드를 쓴다', async () => {
		mount();
		await server(full());
		const list = () => screen.getByRole('log', { name: '채팅' });
		expect(list().className).toContain('max-h-[60svh]');
		await resize(true);
		expect(list().className).toContain('flex-1');
		expect(list().className).not.toContain('max-h-[60svh]');
		await resize(false);
		expect(list().className).toContain('max-h-[60svh]');
	});

	it('수업 화면인지 페이지에 알린다(onWide): 수업 화면에서만 true', async () => {
		const onWide = vi.fn();
		render(StudentClass, { classroomId: 7, title: '웹 프로그래밍 · 월수반', nickname: '느긋한 고래', onWide });
		await server(snapshot({ state: null, liveSessionId: null }));
		expect(onWide).not.toHaveBeenLastCalledWith(true);
		await server(snapshot());
		expect(onWide).toHaveBeenLastCalledWith(true);
		await server(full({ attendance: { window: OPEN, status: 'absent', request: 'none' } })); // 출석코드 단계
		expect(onWide).toHaveBeenLastCalledWith(false);
		await server(snapshot());
		expect(onWide).toHaveBeenLastCalledWith(true);
		cleanup();
		expect(onWide).toHaveBeenLastCalledWith(false);
	});

	it('창 크기를 바꿔도 같은 요소가 남아 슬라이드, 쓰던 채팅 글, 선택한 탭이 그대로다 (AC19)', async () => {
		mount();
		await server(full());
		const frame = screen.getByTitle('수업 슬라이드');
		const tablist = screen.getByRole('tablist');
		const input = document.querySelector('textarea, input[type="text"]') as HTMLTextAreaElement;
		await fireEvent.input(input, { target: { value: '쓰던 질문' } });
		const materials = screen.getByRole('tab', { name: /^자료/ });
		await fireEvent.mouseDown(materials);
		await fireEvent.click(materials);
		await resize(true);
		await resize(false);
		await resize(true);
		expect(screen.getByTitle('수업 슬라이드')).toBe(frame);
		expect(screen.getByRole('tablist')).toBe(tablist);
		expect(screen.getByRole('tab', { name: /^자료/ }).getAttribute('aria-selected')).toBe('true');
		await fireEvent.click(screen.getByRole('tab', { name: /^채팅/ }));
		expect((document.querySelector('textarea, input[type="text"]') as HTMLTextAreaElement).value).toBe('쓰던 질문');
		expect(decks.all).toHaveLength(1);
	});
});
