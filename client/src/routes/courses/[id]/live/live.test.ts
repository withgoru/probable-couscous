// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttendanceWindow, ClassSnapshot, LiveState } from '#lib/classLive.js';
import type { DeckSnapshot, Position } from '#lib/deckBridge.js';

// 수업 연결은 흉내 낸다: 테스트가 서버 상태(스냅샷)를 넣고, 화면이 보낸 넘기기를 본다
const live = vi.hoisted(() => ({
	listener: null as ((s: unknown) => void) | null,
	goto: vi.fn(),
	stop: vi.fn(),
	reload: vi.fn(),
	putChat: vi.fn(),
	options: null as unknown
}));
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
			putChat: live.putChat,
			stop: live.stop
		};
	}
}));
// 슬라이드 다리도 흉내 낸다. 첫 번째가 현재 슬라이드, 두 번째가 다음 슬라이드 미리보기다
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
// 출석코드 받아 오기(T015)도 흉내 낸다. 상자가 어느 회차로 받는지와 닫힘 알림만 본다
const attendance = vi.hoisted(() => ({ ids: [] as [number, number][], onClosed: null as (() => void) | null, stop: vi.fn() }));
vi.mock('#lib/attendanceCode.js', async (original) => ({
	...(await original<object>()),
	connectAttendanceCode: (classroomId: number, sessionId: number, options: { onClosed?: () => void }) => {
		attendance.ids.push([classroomId, sessionId]);
		attendance.onClosed = options.onClosed ?? null;
		return {
			subscribe: (fn: (s: unknown) => void) => {
				fn({ status: 'open', code: '482913', slotEndsAt: Date.now() + 9_000, closesAt: Date.now() + 300_000, stale: false, message: null });
				return () => {};
			},
			serverNow: () => Date.now(),
			refresh: vi.fn(),
			stop: attendance.stop
		};
	}
}));
const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()) }));
vi.mock('$app/navigation', () => nav);
const api = vi.hoisted(() => ({
	fetchDeckNotes: vi.fn(),
	sendItem: vi.fn(),
	endSession: vi.fn(),
	checkCancelStart: vi.fn(),
	cancelStart: vi.fn(),
	controlAttendance: vi.fn(),
	fetchAttendanceRequests: vi.fn(),
	decideAttendanceRequest: vi.fn(),
	hideChat: vi.fn(),
	postChat: vi.fn(),
	saveChatSettings: vi.fn(),
	runQuiz: vi.fn(),
	fetchInvite: vi.fn()
}));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchDeckNotes: api.fetchDeckNotes,
	sendItem: api.sendItem,
	endSession: api.endSession,
	checkCancelStart: api.checkCancelStart,
	cancelStart: api.cancelStart,
	controlAttendance: api.controlAttendance,
	hideChat: api.hideChat,
	postChat: api.postChat,
	saveChatSettings: api.saveChatSettings,
	runQuiz: api.runQuiz,
	fetchInvite: api.fetchInvite,
	fetchAttendanceRequests: api.fetchAttendanceRequests,
	decideAttendanceRequest: api.decideAttendanceRequest
}));

import LivePage from './+page.svelte';

// 채팅 입력 줄(T020)의 안내 자리(role="alert")는 늘 있다. 슬라이드·넘기기 오류는 그 밖의 알림이다
const pageAlerts = () => screen.queryAllByRole('alert').filter((el) => !el.hasAttribute('data-chat-error'));
const pageAlert = () => waitFor(() => {
	const [only, ...rest] = pageAlerts();
	if (!only || rest.length) throw new Error(`알림 ${pageAlerts().length}개`);
	return only;
});

const CLASSROOM = { id: 7, name: '웹 프로그래밍', section_name: '월수반', status: 'active', student_count: 40, session_count: 3, created_at: 'x' } as const;
const STATE: LiveState = {
	session: { id: 5, title: '3주차 1회차', status: 'live', version: 3, started_at: '2026-03-04T05:00:00+00:00' },
	deck: { id: 9, slide_count: 4, available: true, public: false },
	current: { slide: 2, click: 0 },
	items: []
};
const NOTES = {
	deck_id: 9,
	slide_count: 4,
	slides: [
		{ no: 1, title: '인사', note: '노트 1: 인사하기' },
		{ no: 2, title: '목표', note: '노트 2: 하나씩 보여 준다' },
		{ no: 3, title: '실습', note: '' },
		{ no: 4, title: '정리', note: '노트 4' }
	]
};

const snapshot = (over: Partial<ClassSnapshot> = {}): ClassSnapshot => ({
	status: 'live',
	liveSessionId: 5,
	state: STATE,
	presence: { follow: 30, browse: 4 },
	goodbye: null,
	loadError: null,
	loaded: true,
	...over
});

async function server(s: ClassSnapshot) {
	await act(() => live.listener?.(s));
}
async function slides(deck: FakeDeck, s: Partial<DeckSnapshot>) {
	await act(() => deck.listener?.({ ready: true, total: 4, position: null, clicksTotal: null, ...s }));
}
const main = () => decks.all[0];
const preview = () => decks.all[1];

async function open(s: ClassSnapshot = snapshot()) {
	render(LivePage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
	await server(s);
	// 현재 슬라이드가 서버 위치에 그려졌다(2번, 단계 3개)
	if (s.state?.deck && main()) await slides(main(), { position: { ...s.state.current }, clicksTotal: 3 });
}

// 오른쪽 카드는 '채팅 N / 퀴즈 / 메시지·자료 보내기' 탭이고 처음은 채팅이다(004 AC12). 보내기 칸을 쓰려면 탭을 연다
const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
async function openSend() {
	await fireEvent.mouseDown(tab('메시지·자료 보내기'));
	await fireEvent.click(tab('메시지·자료 보내기'));
}

beforeEach(() => {
	decks.all = [];
	live.listener = null;
	live.goto.mockReset();
	live.stop.mockReset();
	live.reload.mockReset();
	live.putChat.mockReset();
	api.postChat.mockReset();
	api.saveChatSettings.mockReset();
	api.sendItem.mockReset();
	api.endSession.mockReset();
	api.checkCancelStart.mockReset();
	api.cancelStart.mockReset();
	api.fetchInvite.mockReset();
	api.fetchInvite.mockResolvedValue({ token: 't', url: 'http://x/join/t' });
	nav.goto.mockClear();
	api.fetchDeckNotes.mockReset();
	api.fetchDeckNotes.mockResolvedValue(NOTES);
	vi.setSystemTime(new Date('2026-03-04T05:12:30+00:00'));
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('위쪽 줄 (AC12)', () => {
	it('강좌·회차 이름, 경과 시간, 접속 학생 수, 프로젝터 화면 열기, 수업 종료가 있다', async () => {
		await open();
		const top = screen.getByRole('banner');
		expect(top.textContent).toContain('웹 프로그래밍');
		expect(top.textContent).toContain('3주차 1회차');
		expect(top.textContent).toContain('경과 12분');
		expect(top.textContent).toContain('접속 34명');
		expect(screen.getByRole('button', { name: '프로젝터 화면 열기' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '수업 종료' })).toBeTruthy();
		expect(document.title).toContain('3주차 1회차');
	});

	it('딱 한 시간이면 1시간 0분이다', async () => {
		vi.setSystemTime(new Date('2026-03-04T06:00:00+00:00'));
		await open();
		expect(screen.getByRole('banner').textContent).toContain('경과 1시간 0분');
	});

	it('한 시간이 넘으면 시간과 분으로 보인다', async () => {
		vi.setSystemTime(new Date('2026-03-04T06:05:00+00:00'));
		await open();
		expect(screen.getByRole('banner').textContent).toContain('경과 1시간 5분');
	});

	it('초대 링크 복사 버튼이 접속 수 바로 뒤에 늘 있고 링크 다시 만들기는 없다 (AC12, AC58, AC59)', async () => {
		api.fetchInvite.mockResolvedValue({ token: 't', url: 'http://x/join/t' });
		await open();
		const top = screen.getByRole('banner');
		const count = [...top.querySelectorAll('span')].find((s) => s.textContent?.includes('접속 34명'))!;
		const copy = screen.getByRole('button', { name: '초대 링크 복사' });
		expect(count.nextElementSibling === copy || count.nextElementSibling?.contains(copy)).toBe(true);
		expect(screen.queryByText('링크 다시 만들기')).toBeNull();
	});

	it('접속 수를 몰라도 초대 링크 복사 버튼은 보인다', async () => {
		api.fetchInvite.mockResolvedValue({ token: 't', url: 'http://x/join/t' });
		await open(snapshot({ presence: null }));
		expect(screen.getByRole('button', { name: '초대 링크 복사' })).toBeTruthy();
	});

	it('접속 수를 아직 모르면 숫자를 지어내지 않는다', async () => {
		await open(snapshot({ presence: null }));
		expect(screen.getByRole('banner').textContent).not.toContain('접속 0명');
	});

	it('프로젝터 화면 열기는 프로젝터 주소를 새 창으로 연다', async () => {
		const opened = vi.spyOn(window, 'open').mockReturnValue(null);
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '프로젝터 화면 열기' }));
		expect(opened).toHaveBeenCalledWith('/courses/7/projector', 'classroom-projector');
	});

	it('교수 연결로 붙는다', async () => {
		await open();
		expect(live.options).toMatchObject({ role: 'professor' });
	});
});

describe('슬라이드, 다음 슬라이드, 노트 (AC13, AC16)', () => {
	it('현재 슬라이드와 다음 미리보기 iframe에 이름이 있고 묶음 주소를 연다', async () => {
		await open();
		const current = screen.getByTitle('현재 슬라이드') as HTMLIFrameElement;
		const next = screen.getByTitle('다음 슬라이드 미리보기') as HTMLIFrameElement;
		expect(current.getAttribute('src')).toBe('/decks/9/');
		expect(next.getAttribute('src')).toBe('/decks/9/');
	});

	it('현재 슬라이드는 서버 위치로, 미리보기는 다음 위치로 보낸다(다시 열어도 마지막 위치)', async () => {
		await open();
		expect(main().goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
		expect(main().setMode).toHaveBeenCalledWith('present');
		expect(preview().goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 }); // 남은 단계가 있다(AC14)
	});

	it('현재 슬라이드의 발표자 노트가 보인다', async () => {
		await open();
		await waitFor(() => expect(screen.getByText('노트 2: 하나씩 보여 준다')).toBeTruthy());
		expect(api.fetchDeckNotes).toHaveBeenCalledWith(7, 5);
	});

	it('노트가 빈 슬라이드는 그렇다고 알린다', async () => {
		await open(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		expect(await screen.findByText('이 슬라이드에는 노트가 없습니다.')).toBeTruthy();
	});

	it('묶음이 바뀌면 늦게 온 예전 노트로 새 노트를 덮지 않는다', async () => {
		let oldAnswer: (n: typeof NOTES) => void = () => {};
		api.fetchDeckNotes.mockReset();
		api.fetchDeckNotes
			.mockReturnValueOnce(new Promise((r) => (oldAnswer = r)))
			.mockResolvedValueOnce({ ...NOTES, deck_id: 10, slides: NOTES.slides.map((s) => ({ ...s, note: `새 ${s.note}` })) });
		await open();
		await server(snapshot({ state: { ...STATE, deck: { id: 10, slide_count: 4, available: true, public: false } } }));
		await waitFor(() => expect(screen.getByText('새 노트 2: 하나씩 보여 준다')).toBeTruthy());
		await act(() => oldAnswer(NOTES));
		expect(screen.queryByText('노트 2: 하나씩 보여 준다')).toBeNull();
		expect(screen.getByText('새 노트 2: 하나씩 보여 준다')).toBeTruthy();
	});

	it('묶음이 바뀌면 늦게 실패한 예전 노트 요청으로 새 노트를 실패라고 하지 않는다', async () => {
		let oldFail: (e: Error) => void = () => {};
		api.fetchDeckNotes.mockReset();
		api.fetchDeckNotes
			.mockReturnValueOnce(new Promise((_, reject) => (oldFail = reject)))
			.mockResolvedValueOnce(NOTES);
		await open();
		await server(snapshot({ state: { ...STATE, deck: { id: 10, slide_count: 4, available: true, public: false } } }));
		await waitFor(() => expect(screen.getByText('노트 2: 하나씩 보여 준다')).toBeTruthy());
		await act(() => oldFail(new Error('늦은 실패')));
		expect(screen.queryByText('발표자 노트를 불러오지 못했습니다.')).toBeNull();
	});

	it('노트를 불러오지 못하면 알린다', async () => {
		api.fetchDeckNotes.mockRejectedValue(new Error('x'));
		await open();
		expect(await screen.findByText('발표자 노트를 불러오지 못했습니다.')).toBeTruthy();
	});

	it('노트 파일과 빌드의 슬라이드 수가 다르면 알린다', async () => {
		await open();
		await slides(main(), { total: 5, position: { slide: 2, click: 0 }, clicksTotal: 3 });
		const alert = await pageAlert();
		expect(alert.textContent).toContain('노트(4장)와 슬라이드(5장)의 수가 다릅니다.');
		expect(alert.textContent).toContain('템플릿으로 다시 빌드해 올려 주세요.');
	});

	it('묶음이 없으면 슬라이드 대신 안내가 보이고 넘기기 버튼이 없다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		expect(screen.getByText('올린 슬라이드가 없습니다. 채팅과 메시지·자료 보내기만 쓸 수 있습니다.')).toBeTruthy();
		expect(screen.queryByTitle('현재 슬라이드')).toBeNull();
		expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
	});

	it('묶음이 열리지 않으면 슬라이드를 열 수 없다고 알린다', async () => {
		await open(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		expect((await pageAlert()).textContent).toContain('슬라이드를 열 수 없습니다. 메시지·자료 보내기는 계속 쓸 수 있습니다.'); // 오류 동작 문구
		expect(screen.queryByTitle('현재 슬라이드')).toBeNull();
	});
});

describe('넘기기 (AC13, AC14, AC17)', () => {
	it('다음은 남은 단계, 이전은 앞 단계로 서버에 넘긴다', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect(live.goto).toHaveBeenCalledWith({ slide: 2, click: 1 });
		await waitFor(() => expect((screen.getByRole('button', { name: '다음' }) as HTMLButtonElement).disabled).toBe(false));
		await server(snapshot({ state: { ...STATE, current: { slide: 2, click: 1 } } }));
		await slides(main(), { position: { slide: 2, click: 1 }, clicksTotal: 3 });
		await fireEvent.click(screen.getByRole('button', { name: '이전' }));
		expect(live.goto).toHaveBeenLastCalledWith({ slide: 2, click: 0 });
	});

	it('마지막 단계면 다음 슬라이드의 첫 단계로 넘긴다', async () => {
		live.goto.mockResolvedValue(4);
		await open(snapshot({ state: { ...STATE, current: { slide: 2, click: 3 } } }));
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect(live.goto).toHaveBeenCalledWith({ slide: 3, click: 0 });
	});

	it('다른 탭에서 넘기면(서버 발행) 이 화면도 따라간다 (AC17)', async () => {
		await open();
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 } } }));
		expect(main().goto).toHaveBeenLastCalledWith({ slide: 4, click: 0 });
	});

	it('위치가 바뀌어도 슬라이드 다리를 다시 만들지 않는다(다시 만들면 준비 전이라 지시가 사라진다)', async () => {
		await open();
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 } } }));
		expect(decks.all).toHaveLength(2);
		expect(main().stop).not.toHaveBeenCalled();
	});

	it('처음에서는 이전이, 끝에서는 다음이 흐려진다', async () => {
		await open(snapshot({ state: { ...STATE, current: { slide: 1, click: 0 } } }));
		await slides(main(), { position: { slide: 1, click: 0 }, clicksTotal: 0 });
		expect((screen.getByRole('button', { name: '이전' }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: '다음' }) as HTMLButtonElement).disabled).toBe(false);
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 1 } } }));
		await slides(main(), { position: { slide: 4, click: 1 }, clicksTotal: 1 });
		expect((screen.getByRole('button', { name: '다음' }) as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByRole('button', { name: '이전' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('끝이면 마지막 슬라이드라고 알리고, 미리보기는 지금 위치를 보인다', async () => {
		await open(snapshot({ state: { ...STATE, current: { slide: 4, click: 1 } } }));
		await slides(main(), { position: { slide: 4, click: 1 }, clicksTotal: 1 });
		const reason = screen.getByText('마지막 슬라이드입니다.');
		expect(screen.getByRole('button', { name: '다음' }).getAttribute('aria-describedby')).toBe(reason.id);
		expect(preview().goto).toHaveBeenLastCalledWith({ slide: 4, click: 1 });
	});

	it('처음이면 첫 슬라이드라고 알린다', async () => {
		await open(snapshot({ state: { ...STATE, current: { slide: 1, click: 0 } } }));
		await slides(main(), { position: { slide: 1, click: 0 }, clicksTotal: 0 });
		const reason = screen.getByText('첫 슬라이드입니다.');
		expect(screen.getByRole('button', { name: '이전' }).getAttribute('aria-describedby')).toBe(reason.id);
	});

	it('지금 위치를 화면 낭독기에도 알린다', async () => {
		await open();
		const where = screen.getByText(/2 \/ 4 슬라이드/);
		expect(where.getAttribute('aria-live')).toBe('polite');
		expect(where.textContent).toContain('단계 0/3');
	});

	it('슬라이드가 따라오는 동안에는 이전 슬라이드의 단계 수를 보이지 않고 끝이라고도 하지 않는다', async () => {
		await open(); // 2번 슬라이드(단계 3개)를 그렸다
		await server(snapshot({ state: { ...STATE, current: { slide: 4, click: 0 } } })); // 아직 2번을 보이는 중
		expect(screen.getByText(/4 \/ 4 슬라이드/).textContent).not.toContain('단계');
		expect((screen.getByRole('button', { name: '다음' }) as HTMLButtonElement).disabled).toBe(false);
		expect(screen.queryByText('마지막 슬라이드입니다.')).toBeNull();
	});

	it('같은 슬라이드라도 단계가 다르면 아직 따라오는 중이다', async () => {
		live.goto.mockResolvedValue(5);
		await open(); // (2, 0)을 그렸다
		await server(snapshot({ state: { ...STATE, current: { slide: 2, click: 1 } } }));
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect(live.goto).not.toHaveBeenCalled();
		await slides(main(), { position: { slide: 2, click: 1 }, clicksTotal: 3 });
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect(live.goto).toHaveBeenCalledWith({ slide: 2, click: 2 });
	});

	it('이전 슬라이드로 돌아가면 그 슬라이드의 마지막 단계로 간다', async () => {
		live.goto.mockResolvedValue(5);
		await open(); // 2번 슬라이드(단계 3개)를 그렸다
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		await slides(main(), { position: { slide: 3, click: 0 }, clicksTotal: 0 });
		await fireEvent.click(screen.getByRole('button', { name: '이전' }));
		expect(live.goto).toHaveBeenCalledWith({ slide: 2, click: 3 });
	});

	it('서버 위치를 슬라이드가 아직 그리지 않았으면 넘기지 않는다(이전 슬라이드의 단계 수로 계산하지 않는다)', async () => {
		live.goto.mockResolvedValue(5);
		await open(); // 2번 슬라이드(단계 3개)
		await server(snapshot({ state: { ...STATE, current: { slide: 3, click: 0 } } }));
		const next = screen.getByRole('button', { name: '다음' }) as HTMLButtonElement;
		expect(next.getAttribute('aria-disabled')).toBe('true');
		expect(next.disabled).toBe(false); // 초점을 잃지 않게 흐리게만 한다
		await fireEvent.click(next);
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).not.toHaveBeenCalled();
		await slides(main(), { position: { slide: 3, click: 0 }, clicksTotal: 0 });
		expect(next.getAttribute('aria-disabled')).toBe('false');
		await fireEvent.click(next);
		expect(live.goto).toHaveBeenCalledWith({ slide: 4, click: 0 });
	});

	it('ack를 받기 전에는 같은 요청을 다시 보내지 않는다', async () => {
		let answer: (v: number) => void = () => {};
		live.goto.mockReturnValue(new Promise<number>((r) => (answer = r)));
		await open();
		const next = screen.getByRole('button', { name: '다음' });
		await fireEvent.click(next);
		await fireEvent.click(next);
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledTimes(1);
		expect((next as HTMLButtonElement).disabled).toBe(false); // 기다리는 동안에도 초점이 그대로 있다
		expect(next.getAttribute('aria-disabled')).toBe('true');
		const previous = screen.getByRole('button', { name: '이전' }) as HTMLButtonElement;
		expect(previous.disabled).toBe(false);
		expect(previous.getAttribute('aria-disabled')).toBe('true');
		await act(() => answer(4));
		await fireEvent.click(next);
		expect(live.goto).toHaveBeenCalledTimes(2);
	});

	it('서버가 거절하면 이유를 보인다', async () => {
		live.goto.mockRejectedValue({ reason: 'out_of_range', message: '그 위치로 넘길 수 없습니다. 슬라이드 범위를 확인해 주세요.' });
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect((await pageAlert()).textContent).toContain('그 위치로 넘길 수 없습니다.');
	});

	it('키보드 →·Space는 다음, ←는 이전이다', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenLastCalledWith({ slide: 2, click: 1 });
		await waitFor(() => expect((screen.getByRole('button', { name: '다음' }) as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.keyDown(window, { key: ' ' });
		expect(live.goto).toHaveBeenCalledTimes(2);
		await waitFor(() => expect((screen.getByRole('button', { name: '이전' }) as HTMLButtonElement).disabled).toBe(false));
		await fireEvent.keyDown(window, { key: 'ArrowLeft' });
		expect(live.goto).toHaveBeenLastCalledWith({ slide: 1, click: 0 });
	});

	it('버튼이나 링크에 초점이 있으면 Space는 그 버튼의 몫이다(화살표는 넘긴다)', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		const projector = screen.getByRole('button', { name: '프로젝터 화면 열기' });
		projector.focus();
		await fireEvent.keyDown(projector, { key: ' ' });
		const previous = screen.getByRole('button', { name: '이전' });
		await fireEvent.keyDown(previous, { key: ' ' });
		expect(live.goto).not.toHaveBeenCalled();
		await fireEvent.keyDown(projector, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledTimes(1);
	});

	it('채팅 목록에서 Space는 목록을 넘기는 것이지 슬라이드를 넘기지 않는다(←·→는 리모컨이라 넘긴다)', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		const box = screen.getByRole('log', { name: '채팅' });
		await fireEvent.keyDown(box, { key: ' ' });
		expect(live.goto).not.toHaveBeenCalled();
		await fireEvent.keyDown(box, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledTimes(1);
	});

	it('Shift+Space와 길게 눌러 반복되는 키는 넘기지 않는다', async () => {
		await open();
		await fireEvent.keyDown(window, { key: ' ', shiftKey: true });
		await fireEvent.keyDown(window, { key: 'ArrowRight', repeat: true });
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('글 입력 칸에 초점이 있거나 다른 키를 함께 누르면 키보드로 넘기지 않는다', async () => {
		await open();
		const input = document.createElement('input');
		const textarea = document.createElement('textarea');
		document.body.append(input, textarea);
		await fireEvent.keyDown(input, { key: 'ArrowRight' });
		await fireEvent.keyDown(textarea, { key: ' ' });
		await fireEvent.keyDown(window, { key: 'ArrowRight', ctrlKey: true });
		await fireEvent.keyDown(window, { key: 'ArrowLeft', metaKey: true });
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('현재 슬라이드 안에서 넘기려 한 방향(deck:intent)도 넘기기다', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		await act(() => main().onIntent?.('next'));
		expect(live.goto).toHaveBeenCalledWith({ slide: 2, click: 1 });
		expect(preview().onIntent).toBeUndefined(); // 미리보기는 넘기지 않는다
	});
});

describe('메시지·자료 보내기 탭 (AC31, C12)', () => {
	it('회차가 바뀌면 보내기 칸을 새로 시작한다', async () => {
		await open();
		await openSend();
		await fireEvent.input(screen.getByLabelText('글'), { target: { value: '1회차에 쓰던 글' } });
		await server(snapshot({ state: { ...STATE, session: { ...STATE.session, id: 6 } } }));
		expect((screen.getByLabelText('글') as HTMLTextAreaElement).value).toBe('');
	});

	it('오른쪽에 보내기 칸과 이 회차의 보낸 항목이 있다', async () => {
		await open(snapshot({ state: { ...STATE, items: [{ id: 1, body: '과제', url: null, created_at: '2026-03-04T05:01:00+00:00', retracted_at: null }] } }));
		await openSend();
		const panel = screen.getByRole('tabpanel', { name: '메시지·자료 보내기' });
		expect(panel.textContent).toContain('과제');
		expect(screen.getByRole('button', { name: '학생에게 보내기' })).toBeTruthy();
	});

	it('슬라이드가 없거나 열리지 않아도 보내기는 쓸 수 있다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		await openSend();
		expect(screen.getByRole('tabpanel', { name: '메시지·자료 보내기' })).toBeTruthy();
		cleanup();
		await open(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		await openSend();
		expect(screen.getByRole('tabpanel', { name: '메시지·자료 보내기' })).toBeTruthy();
	});

	it('연결이 끊기면 보낼 글이 있어도 보내기가 흐려진다', async () => {
		await open();
		await openSend();
		await fireEvent.input(screen.getByLabelText('글'), { target: { value: '보낼 글' } });
		await server(snapshot({ status: 'reconnecting' }));
		expect((screen.getByRole('button', { name: '학생에게 보내기' }) as HTMLButtonElement).disabled).toBe(false);
		expect(screen.getByRole('button', { name: '학생에게 보내기' }).getAttribute('aria-disabled')).toBe('true');
	});

	it('이 회차에 보내고, 보낸 뒤 상태를 다시 받는다', async () => {
		api.sendItem.mockResolvedValue({ id: 9, body: '공지', url: null, created_at: '2026-03-04T05:13:00+00:00', retracted_at: null });
		await open();
		await openSend();
		await fireEvent.input(screen.getByLabelText('글'), { target: { value: '공지' } });
		await fireEvent.click(screen.getByRole('button', { name: '학생에게 보내기' }));
		await waitFor(() => expect(live.reload).toHaveBeenCalled());
		expect(api.sendItem.mock.calls[0].slice(0, 2)).toEqual([7, 5]);
	});
});

describe('수업 화면에서 나가기 (009 AC29)', () => {
	it('이동 경로와 메뉴바 없이 관리 화면으로 링크, 수업 종료, 초대 링크 복사, 더보기가 있고, 링크는 그 회차의 회차 화면으로 간다', async () => {
		api.fetchInvite.mockResolvedValue({ token: 't', url: 'http://x/join/t' });
		await open();
		expect(screen.queryByRole('navigation', { name: '이동 경로' })).toBeNull();
		expect(screen.queryByRole('menubar')).toBeNull();
		const top = within(screen.getByRole('banner'));
		expect(top.getByRole('button', { name: '초대 링크 복사' })).toBeTruthy();
		expect(top.getByRole('button', { name: '더보기' })).toBeTruthy();
		const link = screen.getByRole('link', { name: '관리 화면으로' });
		expect(link.getAttribute('href')).toBe('/courses/7/sessions/5');
		expect(screen.getByRole('button', { name: '수업 종료' })).toBeTruthy();
	});

	it('링크를 눌러도 수업을 끝내지 않는다', async () => {
		await open();
		await fireEvent.click(screen.getByRole('link', { name: '관리 화면으로' }));
		expect(api.endSession).not.toHaveBeenCalled();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('링크는 눈에 띄는 버튼이 아니라 글 링크다', async () => {
		await open();
		expect(screen.getByRole('link', { name: '관리 화면으로' }).className).not.toMatch(/btn-(default|outline)/);
	});
});

describe('수업 종료 (AC37)', () => {
	// AC37 문구: 제목 "수업을 끝낼까요?" + 설명. 설명은 묶음의 공개 여부에 따라 다르다(2026-11-26)
	const PUBLIC = '학생은 슬라이드와 받은 자료를 계속 볼 수 있습니다.';
	const PRIVATE = '학생은 받은 자료를 계속 볼 수 있습니다. 슬라이드는 공개해야 볼 수 있습니다.';

	async function ask() {
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		return screen.findByRole('alertdialog');
	}

	it('누르면 서버를 부르기 전에 확인 문구가 나온다(비공개 묶음)', async () => {
		await open();
		const dialog = await ask();
		expect(within(dialog).getByRole('heading', { name: '수업을 끝낼까요?' })).toBeTruthy();
		expect(dialog.textContent).toContain(PRIVATE);
		expect(dialog.textContent).not.toContain(PUBLIC);
		expect(api.endSession).not.toHaveBeenCalled();
	});

	it('공개 묶음이면 슬라이드도 계속 볼 수 있다고 알린다', async () => {
		await open(snapshot({ state: { ...STATE, deck: { ...STATE.deck!, public: true } } }));
		const dialog = await ask();
		expect(dialog.textContent).toContain(PUBLIC);
		expect(dialog.textContent).not.toContain('공개해야');
	});

	it('묶음 없이 진행한 수업은 받은 자료만 계속 볼 수 있다고 알린다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		const dialog = await ask();
		expect(dialog.textContent).toContain(PRIVATE);
	});

	it('확인하면 회차를 끝내고 그 회차의 회차 화면으로 간다', async () => {
		api.endSession.mockResolvedValue({ id: 5, status: 'ended', version: 7 });
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '수업 종료' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions/5'));
		expect(api.endSession).toHaveBeenCalledWith(7, 5);
	});

	it('취소하면 그대로다', async () => {
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.endSession).not.toHaveBeenCalled();
		expect(nav.goto).not.toHaveBeenCalled();
		expect(screen.getByTitle('현재 슬라이드')).toBeTruthy();
	});

	it('끝내지 못하면 확인 창 안에 이유와 할 일을 보이고 수업 화면에 머문다', async () => {
		api.endSession.mockRejectedValue(new TypeError('Failed to fetch'));
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 종료' }));
		const alert = await within(dialog).findByRole('alert');
		expect(alert.textContent).toContain('수업을 끝내지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('서버가 거절하면 그 안내를 보인다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.endSession.mockRejectedValue(new ApiError(409, '아직 시작하지 않은 회차입니다.'));
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 종료' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('아직 시작하지 않은 회차입니다.');
	});

	it('취소하면 초점이 수업 종료 버튼으로 돌아가고 다시 열 수 있다', async () => {
		await open();
		const button = screen.getByRole('button', { name: '수업 종료' });
		await fireEvent.click(button);
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(button));
		await fireEvent.click(button);
		expect(await screen.findByRole('alertdialog')).toBeTruthy();
	});

	it('확인 창이 열린 동안에는 화살표로 슬라이드를 넘기지 않는다(발표용 리모컨)', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		await screen.findByRole('alertdialog');
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		await fireEvent.keyDown(window, { key: 'ArrowLeft' });
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('확인 창을 연 뒤 다른 탭에서 회차가 바뀌어도 연 때의 회차를 끝낸다', async () => {
		api.endSession.mockResolvedValue({ id: 5, status: 'ended', version: 7 });
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		const dialog = await screen.findByRole('alertdialog');
		// 다른 탭에서 5번을 끝내고 6번을 시작했다
		await server(snapshot({ liveSessionId: 6, state: { ...STATE, session: { ...STATE.session, id: 6, title: '다른 회차' } } }));
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 종료' }));
		await waitFor(() => expect(api.endSession).toHaveBeenCalled());
		expect(api.endSession).toHaveBeenCalledWith(7, 5);
		// 연 때의 회차(5)의 회차 화면으로 간다. 그 사이 바뀐 6번이 아니다
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions/5'));
	});

	it('끝내는 중에 화면을 떠났으면 다 끝난 뒤에 관리 페이지로 끌고 가지 않는다', async () => {
		let finish: (v: unknown) => void = () => {};
		api.endSession.mockReturnValue(new Promise((r) => (finish = r)));
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '수업 종료' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '수업 종료' }));
		cleanup();
		await act(() => finish({ id: 5, status: 'ended', version: 7 }));
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('진행 중인 수업이 없으면 수업 종료 버튼이 없다', async () => {
		await open(snapshot({ state: null, liveSessionId: null }));
		expect(screen.queryByRole('button', { name: '수업 종료' })).toBeNull();
		cleanup();
		await open(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.queryByRole('button', { name: '수업 종료' })).toBeNull();
	});
});

describe('수업 시작 취소 (AC12, AC55, AC57, T046)', () => {
	const OK = { cancellable: true, reason: null };
	const DESC = "회차가 '수업 전'으로 돌아갑니다.";
	const STUDENTS = '접속 중인 학생 34명은 대기 화면으로 돌아갑니다.';
	const KEPT = '올린 자료는 그대로 남습니다.';

	async function openMore(check: unknown = OK) {
		api.checkCancelStart.mockResolvedValue(check);
		const trigger = screen.getByRole('button', { name: '더보기' });
		await fireEvent.keyDown(trigger, { key: 'Enter' });
		await screen.findByRole('menu');
		return trigger;
	}
	async function choose() {
		const item = await screen.findByRole('menuitem', { name: '수업 시작 취소' });
		await waitFor(() => expect(item.getAttribute('aria-disabled')).not.toBe('true'));
		await fireEvent.click(item);
		return screen.findByRole('alertdialog');
	}

	it('상단 줄에 수업 종료 다음으로 더보기 버튼이 있고, 수업 중일 때만 보인다', async () => {
		await open();
		const buttons = within(screen.getByRole('banner')).getAllByRole('button').map((b) => b.textContent?.trim());
		expect(buttons.indexOf('더보기')).toBe(buttons.indexOf('수업 종료') + 1);
		expect(screen.getByRole('button', { name: '더보기' }).getAttribute('aria-haspopup')).toBe('menu');
		expect(api.checkCancelStart).not.toHaveBeenCalled();
		cleanup();
		await open(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.queryByRole('button', { name: '더보기' })).toBeNull();
	});

	it('가능하면 확인 창(제목·설명·버튼)을 보이고, 확인하면 회차 화면으로 가며 목록을 새로 받는다', async () => {
		api.cancelStart.mockResolvedValue({ id: 5, status: 'scheduled', version: 8 });
		await open();
		await openMore();
		const dialog = await choose();
		expect(within(dialog).getByRole('heading', { name: '수업 시작을 취소할까요?' })).toBeTruthy();
		expect(dialog.textContent).toContain(DESC);
		expect(dialog.textContent).toContain(STUDENTS);
		expect(dialog.textContent).toContain(KEPT);
		expect(api.cancelStart).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions/5?cancelled=1', { invalidateAll: true }));
		expect(api.cancelStart).toHaveBeenCalledWith(7, 5);
	});

	it('접속 학생이 0명이거나 모르면 학생 문장이 빠진다', async () => {
		await open(snapshot({ presence: { follow: 0, browse: 0 } }));
		await openMore();
		let dialog = await choose();
		expect(dialog.textContent).toContain(DESC);
		expect(dialog.textContent).toContain(KEPT);
		expect(dialog.textContent).not.toContain('접속 중인 학생');
		cleanup();
		await open(snapshot({ presence: null }));
		await openMore();
		dialog = await choose();
		expect(dialog.textContent).not.toContain('접속 중인 학생');
	});

	it('메뉴를 열 때마다 취소 가능 여부를 조회한다', async () => {
		await open();
		await openMore();
		await fireEvent.keyDown(await screen.findByRole('menu'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		await openMore();
		expect(api.checkCancelStart).toHaveBeenCalledTimes(2);
		expect(api.checkCancelStart).toHaveBeenCalledWith(7, 5);
	});

	it('불가능하면 항목은 aria-disabled이고 사유가 보이며 초점은 받고 고르면 아무 일도 없다', async () => {
		const reason = '보낸 항목이 있어 취소할 수 없습니다.';
		await open();
		await openMore({ cancellable: false, reason });
		const item = await screen.findByRole('menuitem', { name: '수업 시작 취소' });
		await waitFor(() => expect(screen.getByText(reason)).toBeTruthy());
		expect(item.getAttribute('aria-disabled')).toBe('true');
		expect(item.hasAttribute('data-disabled')).toBe(false); // bits-ui disabled를 쓰지 않는다
		expect(document.getElementById(item.getAttribute('aria-describedby')!)?.textContent).toContain(reason);
		(item as HTMLElement).focus();
		expect(document.activeElement).toBe(item);
		await fireEvent.click(item);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(screen.getByRole('menu')).toBeTruthy();
	});

	it('조회하는 동안은 확인하는 중…이고 항목을 고를 수 없다', async () => {
		api.checkCancelStart.mockReturnValue(new Promise(() => {}));
		await open();
		await fireEvent.keyDown(screen.getByRole('button', { name: '더보기' }), { key: 'Enter' });
		const item = await screen.findByRole('menuitem', { name: '수업 시작 취소' });
		expect(screen.getByText('확인하는 중…')).toBeTruthy();
		expect(item.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(item);
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('조회에 실패하면 항목을 쓸 수 없고 다시 열라고 알린다', async () => {
		api.checkCancelStart.mockRejectedValue(new TypeError('Failed to fetch'));
		await open();
		await fireEvent.keyDown(screen.getByRole('button', { name: '더보기' }), { key: 'Enter' });
		const item = await screen.findByRole('menuitem', { name: '수업 시작 취소' });
		await screen.findByText('취소할 수 있는지 확인하지 못했습니다. 네트워크 연결을 확인하고 메뉴를 다시 열어 주세요.');
		expect(item.getAttribute('aria-disabled')).toBe('true');
	});

	it('확인하는 사이 기록이 생겨 409면 같은 문구를 창 안에 보이고 수업은 이어진다', async () => {
		const { ApiError } = await import('#lib/api.js');
		const reason = '보낸 항목이 있어 취소할 수 없습니다.';
		api.cancelStart.mockRejectedValue(new ApiError(409, reason));
		await open();
		await openMore();
		const dialog = await choose();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain(reason);
		expect(nav.goto).not.toHaveBeenCalled();
		expect(screen.getByTitle('현재 슬라이드')).toBeTruthy();
	});

	it('네트워크 오류면 이유와 할 일을 창 안에 보인다', async () => {
		api.cancelStart.mockRejectedValue(new TypeError('Failed to fetch'));
		await open();
		await openMore();
		const dialog = await choose();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		const alert = await within(dialog).findByRole('alert');
		expect(alert.textContent).toContain('수업 시작을 취소하지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('열 때의 회차를 취소한다(다른 탭에서 회차가 바뀌어도)', async () => {
		api.cancelStart.mockResolvedValue({});
		await open();
		await openMore();
		const dialog = await choose();
		await server(snapshot({ liveSessionId: 6, state: { ...STATE, session: { ...STATE.session, id: 6, title: '다른 회차' } } }));
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		await waitFor(() => expect(api.cancelStart).toHaveBeenCalledWith(7, 5));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions/5?cancelled=1', { invalidateAll: true }));
	});

	it('서버가 먼저 scheduled를 알려도 확인 창과 결과는 그대로 남는다', async () => {
		let finish: (v: unknown) => void = () => {};
		api.cancelStart.mockReturnValue(new Promise((r) => (finish = r)));
		await open();
		await openMore();
		const dialog = await choose();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		await server(snapshot({ liveSessionId: null, state: { ...STATE, session: { ...STATE.session, status: 'scheduled' } } }));
		expect(screen.queryByRole('button', { name: '더보기' })).toBeNull();
		expect(screen.getByRole('alertdialog')).toBeTruthy();
		await act(() => finish({ id: 5, status: 'scheduled', version: 8 }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions/5?cancelled=1', { invalidateAll: true }));
	});

	it('취소를 끝내기 전에 화면을 떠났으면 이동하지 않는다', async () => {
		let finish: (v: unknown) => void = () => {};
		api.cancelStart.mockReturnValue(new Promise((r) => (finish = r)));
		await open();
		await openMore();
		const dialog = await choose();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작 취소' }));
		cleanup();
		await act(() => finish({}));
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('확인 창은 초점을 창의 취소에 두고, 창을 닫으면 더보기 버튼으로 돌려준다', async () => {
		await open();
		const trigger = await openMore();
		const dialog = await choose();
		const dismiss = within(dialog).getByRole('button', { name: '취소' });
		await waitFor(() => expect(document.activeElement).toBe(dismiss));
		await new Promise((r) => setTimeout(r, 50)); // 닫히는 메뉴가 초점을 가져가지 않는다
		expect(document.activeElement).toBe(dismiss);
		await fireEvent.click(dismiss);
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(trigger));
		expect(api.cancelStart).not.toHaveBeenCalled();
	});

	it('수업이 끝난 화면과 달리 scheduled면 수업 시작을 취소했다고 알리고 회차 화면 링크를 둔다', async () => {
		await open(snapshot({ liveSessionId: null, state: { ...STATE, session: { ...STATE.session, status: 'scheduled' } } }));
		expect(screen.getByText('수업 시작을 취소했습니다.')).toBeTruthy();
		expect(screen.queryByText('수업이 끝났습니다.')).toBeNull();
		expect(screen.getByRole('link', { name: '회차 화면으로' }).getAttribute('href')).toBe('/courses/7/sessions/5');
	});

	describe('슬라이드 키', () => {
		async function ready() {
			live.goto.mockResolvedValue(4);
			await open();
		}
		it('더보기 버튼에서 Space·화살표는 슬라이드를 넘기지 않는다', async () => {
			await ready();
			const trigger = screen.getByRole('button', { name: '더보기' });
			trigger.focus();
			for (const key of [' ', 'ArrowRight', 'ArrowLeft']) await fireEvent.keyDown(trigger, { key });
			expect(live.goto).not.toHaveBeenCalled();
		});
		it('메뉴가 열려 있거나 메뉴 항목에 초점이 있으면 Space·화살표·Enter·Esc가 슬라이드를 넘기지 않는다', async () => {
			await ready();
			await openMore();
			const item = await screen.findByRole('menuitem', { name: '수업 시작 취소' });
			for (const target of [item, document.body, window]) {
				for (const key of [' ', 'ArrowRight', 'ArrowLeft', 'Enter']) await fireEvent.keyDown(target, { key });
			}
			expect(live.goto).not.toHaveBeenCalled();
		});
		it('초대 링크 복사 실패 칸에서 키를 눌러도 슬라이드가 넘어가지 않고, 일반 버튼의 화살표는 그대로 넘긴다', async () => {
			await ready();
			Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('x')) }, configurable: true });
			await act(async () => {});
			await fireEvent.click(screen.getByRole('button', { name: '초대 링크 복사' }));
			const input = await screen.findByRole('textbox', { name: /초대 링크/ });
			for (const key of [' ', 'ArrowRight', 'ArrowLeft']) await fireEvent.keyDown(input, { key });
			for (const key of [' ', 'ArrowRight', 'ArrowLeft']) await fireEvent.keyDown(screen.getByRole('button', { name: '닫기' }), { key });
			expect(live.goto).not.toHaveBeenCalled();
			await fireEvent.keyDown(screen.getByRole('button', { name: '프로젝터 화면 열기' }), { key: 'ArrowRight' });
			expect(live.goto).toHaveBeenCalled();
		});
		it('복사 버튼에서 Space는 슬라이드를 넘기지 않는다', async () => {
			await ready();
			await fireEvent.keyDown(screen.getByRole('button', { name: '초대 링크 복사' }), { key: ' ' });
			expect(live.goto).not.toHaveBeenCalled();
		});
		it('취소 확인 창이 열린 동안에도 넘기지 않는다', async () => {
			await ready();
			await openMore();
			await choose();
			for (const key of [' ', 'ArrowRight', 'ArrowLeft']) await fireEvent.keyDown(window, { key });
			expect(live.goto).not.toHaveBeenCalled();
		});
	});
});

describe('동기화 현황 (AC15, C7)', () => {
	it('슬라이드 아래에 따라가는 중과 직접 넘겨 보는 중이 숫자로만 보인다', async () => {
		await open();
		const line = screen.getByText('따라가는 중 30명 · 직접 넘겨 보는 중 4명');
		expect(line.closest('[aria-label="슬라이드"]')).toBeTruthy();
		// 이전·다음 바로 아래, 다음 슬라이드 카드보다 위(목업 Main)
		const next = screen.getByRole('button', { name: '다음' });
		const card = screen.getByRole('heading', { name: '다음 슬라이드' });
		expect(next.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(line.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('학생이 들어오거나 바꾸면 숫자가 바뀐다', async () => {
		await open();
		await server(snapshot({ presence: { follow: 31, browse: 3 } }));
		expect(screen.getByText('따라가는 중 31명 · 직접 넘겨 보는 중 3명')).toBeTruthy();
		expect(screen.getByRole('banner').textContent).toContain('접속 34명');
	});

	it('현황을 아직 받지 못했으면 숫자를 지어내지 않는다', async () => {
		await open(snapshot({ presence: null }));
		expect(screen.queryByText(/따라가는 중 \d+명/)).toBeNull();
	});

	it('슬라이드가 없거나 열리지 않아도 현황은 보인다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		expect(screen.getByText('따라가는 중 30명 · 직접 넘겨 보는 중 4명').closest('[aria-label="슬라이드"]')).toBeTruthy();
		cleanup();
		await open(snapshot({ state: { ...STATE, deck: { id: 9, slide_count: 4, available: false, public: false } } }));
		expect(screen.getByText('따라가는 중 30명 · 직접 넘겨 보는 중 4명')).toBeTruthy();
	});
});

describe('연결 끊김 (C12)', () => {
	const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';

	it('끊기면 안내가 보이고 이전·다음이 흐려지며 누르거나 키를 눌러도 보내지 않는다', async () => {
		live.goto.mockResolvedValue(4);
		await open();
		await server(snapshot({ status: 'reconnecting' }));
		const notice = screen.getByText(OFFLINE);
		expect(notice.closest('[role="status"]')).toBeTruthy();
		for (const name of ['이전', '다음']) {
			const button = screen.getByRole('button', { name }) as HTMLButtonElement;
			expect(button.getAttribute('aria-disabled')).toBe('true');
			expect(button.getAttribute('aria-describedby')).toContain('offline-notice');
		}
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('안내 자리는 끊기기 전부터 있어서 화면 낭독기가 끊김을 읽는다', async () => {
		await open();
		const region = document.querySelector('[data-connection-notice]') as HTMLElement;
		expect(region.getAttribute('role')).toBe('status');
		expect(region.textContent?.trim()).toBe('');
		await server(snapshot({ status: 'reconnecting' }));
		expect(document.querySelector('[data-connection-notice]')).toBe(region); // 같은 자리에 글만 들어온다
		expect(region.textContent).toContain(OFFLINE);
	});

	it('끊긴 동안의 현황 숫자는 끊기기 전 것이라고 밝힌다', async () => {
		await open();
		await server(snapshot({ status: 'reconnecting' }));
		expect(screen.getByText('따라가는 중 30명 · 직접 넘겨 보는 중 4명 (연결이 끊기기 전)')).toBeTruthy();
		expect(screen.getByRole('banner').textContent).toContain('접속 34명 (연결이 끊기기 전)');
		await server(snapshot({ status: 'live', presence: { follow: 10, browse: 24 } }));
		expect(screen.getByText('따라가는 중 10명 · 직접 넘겨 보는 중 24명')).toBeTruthy();
	});

	const LOST = '연결이 끊겨 마지막 이동을 확인하지 못했습니다. 연결된 뒤 화면의 위치를 보고 다시 눌러 주세요.';
	const SLOW = '서버 응답이 늦어 마지막 이동을 확인하지 못했습니다. 화면의 위치를 보고 다시 눌러 주세요.';

	it.each([
		['offline', LOST],
		['timeout', SLOW]
	])('넘기기가 %s로 실패하면 알리고, 다시 붙어도 남아 있다가 다음 이동에서 사라진다', async (reason, text) => {
		live.goto.mockRejectedValueOnce({ reason, message: 'x' }).mockResolvedValue(4);
		await open();
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect((await pageAlert()).textContent).toContain(text);
		await server(snapshot({ status: 'reconnecting' }));
		await server(snapshot({ status: 'live' }));
		expect((await pageAlert()).textContent).toContain(text);
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		await waitFor(() => expect(pageAlerts()).toEqual([]));
	});

	it('끊겨도 마지막 슬라이드는 그대로 둔다', async () => {
		await open();
		await server(snapshot({ status: 'reconnecting' }));
		expect(screen.getByTitle('현재 슬라이드')).toBeTruthy();
		expect(main().stop).not.toHaveBeenCalled();
	});

	it('다시 붙으면 안내가 사라지고 저장된 위치에서 이어진다', async () => {
		live.goto.mockResolvedValue(6);
		await open();
		await server(snapshot({ status: 'reconnecting' }));
		await server(snapshot({ status: 'live', state: { ...STATE, current: { slide: 3, click: 0 }, session: { ...STATE.session, version: 5 } } }));
		expect(screen.queryByText(OFFLINE)).toBeNull();
		expect(main().goto).toHaveBeenLastCalledWith({ slide: 3, click: 0 });
		await slides(main(), { position: { slide: 3, click: 0 }, clicksTotal: 0 });
		expect(screen.getByRole('button', { name: '다음' }).getAttribute('aria-disabled')).toBe('false');
		await fireEvent.click(screen.getByRole('button', { name: '다음' }));
		expect(live.goto).toHaveBeenCalledWith({ slide: 4, click: 0 });
	});

	it('슬라이드가 없는 수업에서도 끊기면 알린다', async () => {
		await open(snapshot({ state: { ...STATE, deck: null } }));
		await server(snapshot({ status: 'reconnecting', state: { ...STATE, deck: null } }));
		expect(screen.getByText(OFFLINE)).toBeTruthy();
	});
});

describe('수업이 없거나 끝났을 때', () => {
	it('불러오는 동안에는 그렇게 알린다', async () => {
		render(LivePage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ status: 'connecting', state: null, liveSessionId: null, loaded: false }));
		expect(screen.getByText('수업을 불러오는 중…')).toBeTruthy();
	});

	it('연결은 됐지만 아직 상태를 받지 못했으면 수업이 없다고 하지 않는다', async () => {
		render(LivePage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ status: 'live', state: null, liveSessionId: null, loaded: false }));
		expect(screen.getByText('수업을 불러오는 중…')).toBeTruthy();
		expect(screen.queryByText('진행 중인 수업이 없습니다.')).toBeNull();
	});

	it('불러오기에 실패하면 무엇이 잘못됐는지와 할 일을 알린다', async () => {
		render(LivePage, { params: { id: '7' }, data: { me: null, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ state: null, liveSessionId: null, loaded: false, loadError: '불러오지 못했습니다 (500)' }));
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('불러오지 못했습니다 (500)');
		expect(alert.textContent).toContain('잠시 뒤 자동으로 다시 불러옵니다.');
		expect(screen.queryByText('진행 중인 수업이 없습니다.')).toBeNull();
	});

	it('진행 중인 수업이 없으면 회차 목록으로 가는 길을 알린다 (009 AC29)', async () => {
		await open(snapshot({ state: null, liveSessionId: null }));
		expect(screen.getByText('진행 중인 수업이 없습니다.')).toBeTruthy();
		expect(screen.getByRole('link', { name: '회차 목록으로' }).getAttribute('href')).toBe('/courses/7/sessions');
		expect(document.querySelector('a[href$="/admin"]')).toBeNull();
	});

	it('수업이 끝났으면 그렇게 알린다', async () => {
		await open(snapshot({ state: { ...STATE, session: { ...STATE.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.getByText('수업이 끝났습니다.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: '다음' })).toBeNull();
		// 끝난 수업 안내의 링크는 그 회차의 회차 화면으로 간다(009 AC29)
		const links = screen.getAllByRole('link', { name: '회차 화면으로' });
		expect(links.some((a) => a.getAttribute('href') === '/courses/7/sessions/5')).toBe(true);
	});

	it('권한이 없거나 없는 강좌면 안내만 보인다', () => {
		render(LivePage, { params: { id: '7' }, data: { me: null, classroom: null, notice: { status: 403, message: '이 강좌를 볼 권한이 없습니다.' } } });
		expect(screen.getByRole('alert').textContent).toContain('이 강좌를 볼 권한이 없습니다.');
		expect(decks.all).toHaveLength(0);
	});

	it('화면을 떠나면 연결을 닫는다', async () => {
		await open();
		cleanup();
		expect(live.stop).toHaveBeenCalled();
	});
});

describe('교수 수업 화면 load', () => {
	const reply = (status: number, body: unknown) => vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

	it('강좌를 받는다', async () => {
		const { load } = await import('./+page');
		const fetch = reply(200, CLASSROOM);
		expect(await load({ fetch, params: { id: '7' } } as never)).toEqual({ classroom: CLASSROOM, notice: null });
		expect((fetch.mock.calls[0] as unknown as [string])[0]).toBe('/api/classrooms/7');
	});

	it('다른 교수의 강좌나 없는 강좌는 안내로 돌려준다', async () => {
		const { load } = await import('./+page');
		expect(await load({ fetch: reply(403, { detail: '이 강좌를 볼 권한이 없습니다.' }), params: { id: '7' } } as never)).toEqual({
			classroom: null,
			notice: { status: 403, message: '이 강좌를 볼 권한이 없습니다.' }
		});
		const fetch = reply(200, {});
		expect(((await load({ fetch, params: { id: 'x' } } as never)) as { notice: { status: number } }).notice.status).toBe(404);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('서버 오류는 오류로 올린다', async () => {
		const { load } = await import('./+page');
		await expect(load({ fetch: reply(500, {}), params: { id: '7' } } as never)).rejects.toThrow();
	});
});

describe('출석코드 상자 (003 AC2, T016)', () => {
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const withWindow = (window: AttendanceWindow | null) =>
		snapshot({ state: { ...STATE, attendance: { window, present: 0, roster: 40, pending: 0 } } });

	beforeEach(() => {
		attendance.ids = [];
		attendance.onClosed = null;
		attendance.stop.mockReset();
	});

	it('출석을 받는 동안 화면 위쪽 줄에 이 회차의 출석코드 상자가 있다', async () => {
		await open(withWindow(WINDOW));
		const box = within(screen.getByRole('banner')).getByRole('region', { name: '출석코드' });
		expect(box.textContent?.replace(/\s/g, '')).toContain('482913');
		expect(attendance.ids).toEqual([[7, 5]]);
	});

	it('창이 없거나 닫혀 있으면 상자가 없다', async () => {
		await open(withWindow(null));
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		await server(withWindow({ ...WINDOW, open: false, closed_at: WINDOW.closes_at }));
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(attendance.ids).toEqual([]);
	});

	it('마감 시각이 되어 닫히면 수업 상태를 다시 받는다', async () => {
		await open(withWindow(WINDOW));
		attendance.onClosed?.();
		expect(live.reload).toHaveBeenCalled();
	});

	it('수업 연결이 끊기면 상자에도 끊김 안내가 보인다', async () => {
		await open(withWindow(WINDOW));
		await server({ ...withWindow(WINDOW), status: 'reconnecting' });
		const box = screen.getByRole('region', { name: '출석코드' });
		expect(box.textContent).toContain('연결이 끊겼습니다. 다시 연결하는 중…');
		expect(within(box).getByTestId('attendance-code').getAttribute('data-stale')).toBe('true');
	});

	it('끝난 회차에는 창이 열려 있어도 상자가 없다', async () => {
		await open({ ...withWindow(WINDOW), state: { ...withWindow(WINDOW).state!, session: { ...STATE.session, status: 'ended' } } });
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(attendance.ids).toEqual([]);
	});
});

describe('출석 자리 (003 AC4~AC6, T017)', () => {
	const OPEN: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const withAttendance = (window: AttendanceWindow | null, present = 36) =>
		snapshot({ state: { ...STATE, attendance: { window, present, roster: 42, pending: 0 } } });

	beforeEach(() => {
		attendance.ids = [];
		api.controlAttendance.mockReset();
		api.controlAttendance.mockResolvedValue({ window: OPEN, version: 4, server_now: 'x' });
	});

	it('위쪽 줄에 출석 N / M이 늘 보이고, 마감한 뒤에는 출석 다시 받기가 있다', async () => {
		await open(withAttendance(OPEN));
		const top = screen.getByRole('banner');
		expect(within(top).getByText('출석 36 / 42')).toBeTruthy();
		expect(within(top).getByRole('button', { name: '5분 연장' })).toBeTruthy();
		await server(withAttendance({ ...OPEN, open: false, closed_at: '2026-03-04T05:10:00+00:00' }, 37));
		expect(within(top).getByText('출석 마감 · 출석 37 / 42')).toBeTruthy();
		await fireEvent.click(within(top).getByRole('button', { name: '출석 다시 받기' }));
		expect(api.controlAttendance).toHaveBeenCalledWith(7, 5, 'reopen');
	});

	it('출석 마감 확인 창이 열린 동안에는 화살표 키로 넘기지 않는다', async () => {
		await open(withAttendance(OPEN));
		await fireEvent.click(screen.getByRole('button', { name: '출석 마감' }));
		await screen.findByRole('alertdialog');
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalled();
	});
});

describe('수기 출석 요청 (003 AC18, AC19, T018)', () => {
	const WINDOW: AttendanceWindow = { open: true, opened_at: '2026-03-04T05:00:00+00:00', closes_at: '2026-03-04T05:20:00+00:00', closed_at: null };
	const withPending = (pending: number) =>
		snapshot({ state: { ...STATE, attendance: { window: WINDOW, present: 3, roster: 42, pending } } });
	const REQ = { id: 11, roster_entry_id: 8, student_no: '20240001', name: '김철수', reason: '배터리', created_at: '2026-03-04T05:03:00+00:00' };

	beforeEach(() => {
		api.fetchAttendanceRequests.mockReset();
		api.decideAttendanceRequest.mockReset();
		api.fetchAttendanceRequests.mockResolvedValue([REQ]);
		api.decideAttendanceRequest.mockResolvedValue({ id: 11, decision: 'approved', status: 'manual' });
	});

	it('수업 화면에 수기 출석 요청 N이 보이고 수 알림으로 바뀐다', async () => {
		await open(withPending(1));
		expect(screen.getByRole('button', { name: /수기 출석 요청 1/ })).toBeTruthy();
		await server(withPending(2));
		expect(screen.getByRole('button', { name: /수기 출석 요청 2/ })).toBeTruthy();
	});

	it('펼쳐서 이 회차의 요청을 승인한다', async () => {
		await open(withPending(1));
		await fireEvent.click(screen.getByRole('button', { name: /수기 출석 요청/ }));
		expect(api.fetchAttendanceRequests).toHaveBeenCalledWith(7, 5);
		await fireEvent.click(await screen.findByRole('button', { name: '승인: 김철수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledWith(7, 11, 'approve');
	});

	it('이미 처리된 요청을 만나면 수업 상태를 다시 받는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(409, '이미 처리한 요청입니다.'));
		await open(withPending(1));
		await fireEvent.click(screen.getByRole('button', { name: /수기 출석 요청/ }));
		await fireEvent.click(await screen.findByRole('button', { name: '승인: 김철수' }));
		await screen.findByText('이미 처리한 요청입니다.');
		expect(live.reload).toHaveBeenCalled();
	});

	it('회차가 바뀌면 펼친 목록을 접고 새로 시작한다', async () => {
		await open(withPending(1));
		await fireEvent.click(screen.getByRole('button', { name: /수기 출석 요청/ }));
		await screen.findByRole('button', { name: '승인: 김철수' });
		const next = withPending(0);
		await server({ ...next, liveSessionId: 6, state: { ...next.state!, session: { ...STATE.session, id: 6, version: 1 } } });
		expect(screen.getByRole('button', { name: /수기 출석 요청/ }).getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('button', { name: '승인: 김철수' })).toBeNull();
	});

	it('출석 정보가 없으면 요청 자리가 없다', async () => {
		await open();
		expect(screen.queryByRole('button', { name: /수기 출석 요청/ })).toBeNull();
	});
});

// --- 004 T018: 교수 채팅 탭(AC12, AC13, AC19) --------------------------------------------------------

describe('채팅 탭 (004 AC12, AC19)', () => {
	const CHAT: LiveState = {
		...STATE,
		chat: {
			mode: 'free',
			on_projector: false,
			server_now: '2026-03-04T05:10:00+00:00',
			messages: [
				{ id: 1, author: 'student', nickname: '조용한 구름', body: '첫 질문', at: '2026-03-04T05:03:00+00:00', hidden: false },
				{ id: 2, author: 'professor', body: '교수 답', at: '2026-03-04T05:04:00+00:00' },
				{ id: 3, author: 'student', nickname: '느긋한 고래', body: '숨긴 글', at: '2026-03-04T05:05:00+00:00', hidden: true }
			]
		}
	};

	it('오른쪽 카드에 채팅 N / 퀴즈 / 메시지·자료 보내기 탭이 있고 처음은 채팅이다. N은 이 회차의 글 수다 (005 AC7)', async () => {
		await open(snapshot({ state: CHAT }));
		const tabs = within(screen.getByRole('tablist')).getAllByRole('tab');
		expect(tabs.map((t) => t.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['채팅 3', '퀴즈', '메시지·자료 보내기']);
		expect(tab('채팅').getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('log', { name: '채팅' }).textContent).toContain('첫 질문');
		expect(screen.queryByRole('tabpanel', { name: '메시지·자료 보내기' })).toBeNull(); // 탭을 눌러야 보인다
	});

	it('글 수는 새 글이 오면 늘어난다', async () => {
		await open(snapshot({ state: CHAT }));
		const more = { ...CHAT, chat: { ...CHAT.chat!, messages: [...CHAT.chat!.messages, { id: 4, author: 'professor' as const, body: '추가', at: '2026-03-04T05:06:00+00:00' }] } };
		await server(snapshot({ state: more }));
		expect(tab('채팅').textContent?.replace(/\s+/g, ' ').trim()).toBe('채팅 4');
	});

	it('메시지·자료 보내기 탭을 누르면 보내기 칸이 보이고, 채팅 목록은 새 글을 읽지 않는다', async () => {
		await open(snapshot({ state: CHAT }));
		await openSend();
		expect(screen.getByRole('tabpanel', { name: '메시지·자료 보내기' })).toBeTruthy();
		const log = document.querySelector('[role="log"][aria-label="채팅"]') as HTMLElement;
		expect(log.getAttribute('aria-live')).toBe('off');
	});

	it('탭에서 ←·→는 탭을 옮길 뿐 슬라이드를 넘기지 않는다(화살표를 제 동작으로 쓰는 요소)', async () => {
		await open(snapshot({ state: CHAT }));
		tab('채팅').focus(); // 키보드로 탭에 왔다
		await fireEvent.keyDown(tab('채팅'), { key: 'ArrowRight' });
		expect(tab('퀴즈').getAttribute('aria-selected')).toBe('true');
		await fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
		expect(tab('채팅').getAttribute('aria-selected')).toBe('true');
		const radio = document.createElement('div');
		radio.setAttribute('role', 'radiogroup');
		radio.append(Object.assign(document.createElement('span'), { tabIndex: 0 }));
		document.body.append(radio);
		(radio.firstElementChild as HTMLElement).focus();
		await fireEvent.keyDown(radio.firstElementChild!, { key: 'ArrowRight' });
		radio.remove();
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('학생 글을 숨기면 이 강좌·이 회차의 글로 숨긴다(AC15)', async () => {
		api.hideChat.mockReturnValue(new Promise(() => {}));
		await open(snapshot({ state: CHAT }));
		await fireEvent.click(screen.getByRole('button', { name: '숨김: 조용한 구름, 첫 질문' }));
		expect(api.hideChat).toHaveBeenCalledWith(7, 5, 1);
	});

	it('교수가 쓴 글은 이 강좌·이 회차로 보내고, 받은 글을 그 회차의 목록에 넣는다(AC14)', async () => {
		const message = { id: 30, author: 'professor', body: '5분 쉬겠습니다', at: '2026-03-04T05:00:00Z' };
		api.postChat.mockResolvedValue(message);
		await open(snapshot({ state: CHAT }));
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '5분 쉬겠습니다' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await act(() => Promise.resolve());
		expect(api.postChat).toHaveBeenCalledWith(7, 5, { body: '5분 쉬겠습니다', client_key: expect.any(String) });
		expect(live.putChat).toHaveBeenCalledWith(5, message);
	});

	it('응답이 오기 전에 회차가 바뀌면 보낸 글은 보낸 회차의 목록에 넣는다(새 회차에 섞이지 않게)', async () => {
		let resolve!: (m: unknown) => void;
		api.postChat.mockImplementation(() => new Promise((r) => (resolve = r)));
		await open(snapshot({ state: CHAT }));
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '공지' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await server(snapshot({ liveSessionId: 6, state: { ...CHAT, session: { ...CHAT.session, id: 6 } } }));
		const message = { id: 31, author: 'professor', body: '공지', at: '2026-03-04T05:00:00Z' };
		await act(() => resolve(message));
		expect(live.putChat).toHaveBeenCalledWith(5, message);
		expect(live.putChat).not.toHaveBeenCalledWith(6, expect.anything());
	});

	it('연결되어 있으면 채팅 보내기가 끊김 안내를 가리키지 않는다', async () => {
		await open(snapshot({ state: CHAT }));
		expect(screen.getByRole('button', { name: '보내기' }).getAttribute('aria-describedby') ?? '').not.toContain('offline-notice');
		expect(screen.getByRole('textbox', { name: '채팅 입력' }).getAttribute('aria-describedby') ?? '').not.toContain('offline-notice');
	});

	it('연결이 끊긴 동안 채팅 보내기는 맨 위의 끊김 안내를 가리킨다', async () => {
		await open(snapshot({ state: CHAT, status: 'reconnecting' }));
		const send = screen.getByRole('button', { name: '보내기' });
		expect(send.getAttribute('aria-disabled')).toBe('true');
		expect(send.getAttribute('aria-describedby')).toContain('offline-notice');
		expect(document.getElementById('offline-notice')).toBeTruthy();
	});

	it('위쪽 줄에 채팅 모드 3단(자유·승인제·읽기 전용)과 프로젝터에 채팅 표시 스위치가 있고, 이 강좌·이 회차로 바꾼다(AC9, AC20)', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		await open(snapshot({ state: CHAT }));
		const header = screen.getByRole('banner');
		const readOnly = within(header).getByRole('radio', { name: '읽기 전용' });
		const projector = within(header).getByRole('switch', { name: '프로젝터에 채팅 표시' });
		expect(projector.getAttribute('aria-checked')).toBe('false'); // 처음에는 꺼져 있다
		await fireEvent.click(readOnly);
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 5, { mode: 'read_only' });
		await fireEvent.click(projector);
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 5, { on_projector: true });
	});

	it('다른 화면에서 바뀐 설정(chat.settings)을 스위치와 모드 줄이 따른다', async () => {
		await open(snapshot({ state: CHAT }));
		await server(snapshot({ state: { ...CHAT, chat: { ...CHAT.chat!, mode: 'read_only', on_projector: true } } }));
		expect(screen.getByRole('radio', { name: '읽기 전용' }).getAttribute('aria-checked')).toBe('true');
		expect(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' }).getAttribute('aria-checked')).toBe('true');
		expect((document.querySelector('[data-chat-mode]') as HTMLElement).textContent).toContain('읽기 전용');
	});

	it('스위치를 바꾸지 못하면 위쪽 줄 밖에 이유를 보이고, 회차가 바뀌면 안내와 바꾸던 값을 새로 시작한다', async () => {
		api.saveChatSettings.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValue(new Promise(() => {}));
		await open(snapshot({ state: CHAT }));
		await fireEvent.click(screen.getByRole('radio', { name: '읽기 전용' }));
		await act(() => Promise.resolve());
		const notice = await pageAlert();
		expect(notice.textContent).toContain('채팅 모드를 바꾸지 못했습니다.');
		expect(screen.getByRole('banner').contains(notice)).toBe(false);
		await fireEvent.click(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' })); // 응답이 오지 않는다
		expect(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' }).getAttribute('aria-checked')).toBe('true');
		await server(snapshot({ liveSessionId: 6, state: { ...CHAT, session: { ...CHAT.session, id: 6 } } }));
		expect(pageAlerts()).toEqual([]);
		expect(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' }).getAttribute('aria-checked')).toBe('false');
	});

	it('위쪽 줄의 3단 모드에서 승인제를 고르면 이 강좌·이 회차로 승인제만 보내고, 모드 줄이 승인제를 따른다(007 AC1)', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		await open(snapshot({ state: CHAT }));
		const group = within(screen.getByRole('banner')).getByRole('radiogroup', { name: '채팅 모드' });
		expect(within(group).getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['자유', '승인제', '읽기 전용']);
		await fireEvent.click(within(group).getByRole('radio', { name: '승인제' }));
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 5, { mode: 'approval' });
		await server(snapshot({ state: { ...CHAT, chat: { ...CHAT.chat!, mode: 'approval' } } }));
		expect((document.querySelector('[data-chat-mode]') as HTMLElement).textContent).toContain('승인제');
	});

	it('모드 선택에서 화살표 키는 슬라이드를 넘기지 않는다(radiogroup은 화살표를 제 동작으로 쓴다)', async () => {
		await open(snapshot({ state: CHAT }));
		const free = screen.getByRole('radio', { name: '자유' });
		free.focus();
		live.goto.mockClear();
		await fireEvent.keyDown(free, { key: 'ArrowRight' });
		await fireEvent.keyDown(screen.getByRole('radio', { name: '승인제' }), { key: 'ArrowRight' });
		expect(live.goto).not.toHaveBeenCalled();
	});

	it('끝난 수업에는 채팅 스위치가 없다', async () => {
		await open(snapshot({ state: { ...CHAT, session: { ...CHAT.session, status: 'ended' } }, liveSessionId: null }));
		expect(screen.queryByRole('radiogroup', { name: '채팅 모드' })).toBeNull();
		expect(screen.queryByRole('switch', { name: '프로젝터에 채팅 표시' })).toBeNull();
	});

	it('연결이 끊긴 동안 스위치는 맨 위의 끊김 안내를 가리킨다', async () => {
		await open(snapshot({ state: CHAT, status: 'reconnecting' }));
		const readOnly = screen.getByRole('radio', { name: '읽기 전용' });
		expect(readOnly.getAttribute('aria-disabled')).toBe('true');
		expect(readOnly.getAttribute('aria-describedby')).toContain('offline-notice');
	});

	it('모드 줄과 AC19 안내가 있다', async () => {
		await open(snapshot({ state: { ...CHAT, chat: { ...CHAT.chat!, mode: 'read_only' } } }));
		expect((document.querySelector('[data-chat-mode]') as HTMLElement).textContent).toContain('읽기 전용');
		expect(screen.getByText('학생에게는 닉네임으로만 보입니다. 이 화면에도 실명은 표시되지 않으며, 신원 조회는 관리 페이지에서만 가능합니다.')).toBeTruthy();
	});

	it('채팅 정보가 없는 상태(이전 서버)에서도 탭은 보이고 채팅은 빈 목록이다', async () => {
		await open();
		expect(tab('채팅').textContent?.replace(/\s+/g, ' ').trim()).toBe('채팅 0');
		expect(screen.getByText('아직 글이 없습니다.')).toBeTruthy();
	});

	it('교수 수업 화면 어디에도 학생의 이메일·학번·이름이 보이지 않는다(받은 값에 섞여 있어도, AC19)', async () => {
		const leaky = { id: 9, author: 'student', nickname: '조용한 구름', body: '질문', at: '2026-03-04T05:07:00+00:00', hidden: false, email: 'kim@example.com', student_no: '20261234', name: '김학생' };
		const state = { ...CHAT, chat: { ...CHAT.chat!, messages: [...CHAT.chat!.messages, leaky as never] } };
		const { container } = render(LivePage, { params: { id: '7' }, data: { me: { github_id: 1, login: 'prof' }, classroom: CLASSROOM, notice: null } });
		await server(snapshot({ state }));
		expect(container.textContent).toContain('조용한 구름');
		expect(container.textContent).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
		expect(container.textContent).not.toContain('20261234');
		expect(container.textContent).not.toContain('김학생');
	});

	it('보내기 칸은 탭 패널 안에서 카드와 구역을 겹쳐 두지 않는다(제목은 문서 구조에 남는다)', async () => {
		await open(snapshot({ state: CHAT }));
		await openSend();
		const panel = screen.getByRole('tabpanel', { name: '메시지·자료 보내기' });
		expect(within(panel).queryByRole('region')).toBeNull();
		expect(panel.querySelector('.card')).toBeNull();
		expect(within(panel).getByRole('heading', { level: 2, name: '메시지·자료 보내기' })).toBeTruthy();
	});

	it('마우스로 누른 탭에 초점이 남아 있어도 리모컨의 →·←는 탭을 바꾸지 않고 슬라이드를 넘긴다', async () => {
		live.goto.mockResolvedValue(4);
		await open(snapshot({ state: CHAT }));
		const chatTab = tab('채팅');
		await fireEvent.pointerDown(chatTab); // 마우스로 눌렀다
		chatTab.focus();
		await fireEvent.keyDown(chatTab, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledWith({ slide: 2, click: 1 });
		expect(tab('채팅').getAttribute('aria-selected')).toBe('true');
	});

	it('마우스로 누른 뒤라도 Tab으로 다시 탭에 오면 →는 탭을 옮긴다', async () => {
		await open(snapshot({ state: CHAT }));
		const chatTab = tab('채팅');
		await fireEvent.pointerDown(chatTab);
		await fireEvent.keyDown(window, { key: 'Tab' });
		chatTab.focus();
		await fireEvent.keyDown(chatTab, { key: 'ArrowRight' });
		expect(tab('퀴즈').getAttribute('aria-selected')).toBe('true');
		expect(live.goto).not.toHaveBeenCalled();
	});
});

// --- 005 T017: 교수 퀴즈 탭(AC7, AC8) ------------------------------------------------------------------

describe('퀴즈 탭 (005 AC7, AC8)', () => {
	const QUIZ = (id: number, state: 'ready' | 'open' | 'closed' = 'ready') => ({
		id,
		kind: 'choice' as const,
		prompt: `문제 ${id}`,
		state,
		daily: false,
		choices: [
			{ id: id * 10 + 1, label: 'GET', correct: true },
			{ id: id * 10 + 2, label: 'POST', correct: false }
		],
		result: null
	});
	const withQuizzes = (quizzes: ReturnType<typeof QUIZ>[]): LiveState => ({ ...STATE, quiz: { quizzes, shown: null, connected: 30 } });
	async function openQuiz() {
		await fireEvent.mouseDown(tab('퀴즈'));
		await fireEvent.click(tab('퀴즈'));
	}
	beforeEach(() => {
		api.runQuiz.mockReset(); // 돌려준 값이 함수면 vitest가 정리 함수로 부르므로 중괄호로 감싼다
	});

	it('퀴즈 탭을 누르면 이 회차의 퀴즈 목록이 보인다', async () => {
		await open(snapshot({ state: withQuizzes([QUIZ(1, 'closed'), QUIZ(2)]) }));
		expect(screen.queryByRole('tabpanel', { name: '퀴즈' })).toBeNull();
		await openQuiz();
		const panel = screen.getByRole('tabpanel', { name: '퀴즈' });
		expect(panel.getAttribute('tabindex')).not.toBe('-1'); // 버튼이 없을 수 있어 패널 자체가 Tab 정지점이다
		const items = within(within(panel).getByRole('list', { name: '퀴즈 목록' })).getAllByRole('listitem');
		expect(items.map((li) => li.textContent?.includes('마감됨'))).toEqual([true, false]);
		expect(within(items[0]).getByRole('button', { name: '결과 보이기' })).toBeTruthy();
	});

	it('퀴즈가 없으면 빈 문구가 보인다', async () => {
		await open();
		await openQuiz();
		expect(within(screen.getByRole('tabpanel', { name: '퀴즈' })).getByText('이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.')).toBeTruthy();
	});

	it('관리 페이지에서 만든 퀴즈가 새로 고치지 않아도 나타난다(quiz.list)', async () => {
		await open(snapshot({ state: withQuizzes([QUIZ(1)]) }));
		await openQuiz();
		await server(snapshot({ state: withQuizzes([QUIZ(1), QUIZ(2)]) }));
		expect(within(screen.getByRole('list', { name: '퀴즈 목록' })).getAllByRole('listitem')).toHaveLength(2);
	});

	it('열기는 지금 회차의 퀴즈를 연다', async () => {
		api.runQuiz.mockResolvedValue({ shown: { id: 2, result_shown: false }, version: 4 });
		await open(snapshot({ state: withQuizzes([QUIZ(2)]) }));
		await openQuiz();
		await fireEvent.click(screen.getByRole('button', { name: '열기' }));
		expect(api.runQuiz).toHaveBeenCalledWith(7, 5, 2, 'open');
	});

	it('연결이 끊기면 열기를 쓸 수 없고 004와 같은 안내를 가리킨다', async () => {
		await open(snapshot({ state: withQuizzes([QUIZ(2)]) }));
		await openQuiz();
		await server(snapshot({ status: 'reconnecting', state: withQuizzes([QUIZ(2)]) }));
		const button = screen.getByRole('button', { name: '열기' });
		expect(button.getAttribute('aria-disabled')).toBe('true');
		expect(document.getElementById(button.getAttribute('aria-describedby')!.split(' ')[0])?.closest('[data-connection-notice]')).toBeTruthy();
		await fireEvent.click(button);
		expect(api.runQuiz).not.toHaveBeenCalled();
	});

	it('열린 퀴즈에는 응답 N명 / 접속 M명이 보이고, 마감 확인 창이 열린 동안에는 화살표로 넘기지 않는다 (005 AC9, AC10)', async () => {
		live.goto.mockResolvedValue(4);
		await open(snapshot({ state: withQuizzes([QUIZ(2, 'open')]) }));
		await openQuiz();
		expect(screen.getByRole('tabpanel', { name: '퀴즈' }).textContent?.replace(/\s+/g, ' ')).toContain('응답 0명 / 접속 30명');
		await fireEvent.click(screen.getByRole('button', { name: '마감' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.keyDown(within(dialog).getByRole('button', { name: '취소' }), { key: 'ArrowRight' });
		await fireEvent.keyDown(window, { key: ' ' });
		expect(live.goto).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledTimes(1);
	});

	it('단답 답 상자에서 Space는 상자를 넘기는 것이지 슬라이드를 넘기지 않는다(←·→는 리모컨이라 넘긴다)', async () => {
		live.goto.mockResolvedValue(4);
		const short = { ...QUIZ(2, 'open'), kind: 'short' as const, choices: [], result: { total: 1, groups: [{ text: '서울', count: 1 }] } };
		await open(snapshot({ state: { ...STATE, quiz: { quizzes: [short], shown: null, connected: 30 } } }));
		await openQuiz();
		const box = screen.getByRole('group', { name: '들어온 답' });
		await fireEvent.keyDown(box, { key: ' ' });
		expect(live.goto).not.toHaveBeenCalled();
		await fireEvent.keyDown(box, { key: 'ArrowRight' });
		expect(live.goto).toHaveBeenCalledTimes(1);
	});

	it('서버가 거절하면 수업 상태를 다시 받는다', async () => {
		const { ApiError } = await import('#lib/api.js');
		api.runQuiz.mockImplementation(async () => {
			throw new ApiError(409, '진행 중인 수업에서만 퀴즈를 열 수 있습니다.');
		});
		await open(snapshot({ state: withQuizzes([QUIZ(2)]) }));
		await openQuiz();
		await fireEvent.click(screen.getByRole('button', { name: '열기' }));
		await waitFor(() => expect(live.reload).toHaveBeenCalled());
	});
});

// --- 007 T011: 다른 탭을 볼 때 채팅 탭 옆 `대기 N` 배지(AC11, AC31) ----------------------------------------

describe('대기 N 배지 (007 AC11, AC31)', () => {
	const NOW = Date.parse('2026-03-04T05:10:00+00:00');
	const student = (id: number, over: Record<string, unknown> = {}) => ({
		id,
		seq: id,
		author: 'student' as const,
		nickname: '조용한 구름',
		body: `글${id}`,
		at: '2026-03-04T05:03:00+00:00',
		hidden: false,
		...over
	});
	const withMessages = (messages: unknown[], mode: 'free' | 'approval' | 'read_only' = 'approval'): LiveState =>
		({ ...STATE, chat: { mode, on_projector: false, server_now: '2026-03-04T05:10:00+00:00', messages } }) as unknown as LiveState;
	const chatTab = () => tab('채팅');
	const badge = () => chatTab().querySelector('[data-pending-badge]');
	const notice = () => document.querySelector('[data-pending-notice]') as HTMLElement;
	const openQuiz = async () => {
		await fireEvent.mouseDown(tab('퀴즈'));
		await fireEvent.click(tab('퀴즈'));
	};

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		vi.setSystemTime(NOW);
	});
	afterEach(() => vi.useRealTimers());

	it('채팅 탭을 보는 동안에는 대기 글이 있어도 배지가 없다', async () => {
		await open(snapshot({ state: withMessages([student(1, { review: 'pending' })]) }));
		expect(badge()).toBeNull();
	});

	it('퀴즈 탭을 보면 채팅 탭 옆에 "대기 N"이 아이콘과 글로 보인다(승인 대기 + 공개 전 자유 글, 숨긴 글·공개된 글은 세지 않는다)', async () => {
		const messages = [
			student(1, { review: 'pending' }),
			student(2, { pending_until: '2026-03-04T05:10:03+00:00' }),
			student(3, { review: 'pending', hidden: true }),
			student(4, { review: 'approved' }),
			student(5)
		];
		await open(snapshot({ state: withMessages(messages) }));
		await openQuiz();
		expect(badge()?.textContent?.replace(/\s+/g, ' ').trim()).toBe('대기 2');
		expect(badge()?.querySelector('svg')).toBeTruthy();
		expect(chatTab().textContent?.replace(/\s+/g, ' ').trim()).toBe('채팅 5 대기 2');
	});

	it('대기 글이 0건이면 배지가 없다. 채팅 탭으로 돌아오면 사라진다', async () => {
		await open(snapshot({ state: withMessages([student(1), student(2, { review: 'approved' })]) }));
		await openQuiz();
		expect(badge()).toBeNull();
		await server(snapshot({ state: withMessages([student(1, { review: 'pending' })]) }));
		expect(badge()?.textContent).toContain('대기 1');
		await fireEvent.mouseDown(chatTab());
		await fireEvent.click(chatTab());
		expect(badge()).toBeNull();
	});

	it('승인제에서 자유로 바꾼 뒤 남은 미승인 글(chat.settings 뒤 review 유지)도 센다', async () => {
		await open(snapshot({ state: withMessages([student(1, { review: 'pending' })], 'free') }));
		await openQuiz();
		expect(badge()?.textContent).toContain('대기 1');
	});

	it('공개 시각이 지나면 시각 신호만으로 줄어든다(다시 받지 않는다)', async () => {
		await open(snapshot({ state: withMessages([student(1, { pending_until: '2026-03-04T05:10:03+00:00' })], 'free') }));
		await openQuiz();
		expect(badge()?.textContent).toContain('대기 1');
		await act(() => vi.advanceTimersByTime(2_000));
		expect(badge()?.textContent).toContain('대기 1');
		await act(() => vi.advanceTimersByTime(1_500));
		expect(badge()).toBeNull();
	});

	it('배지 자체는 낭독 알림 자리가 아니다(aria-live 끔)', async () => {
		await open(snapshot({ state: withMessages([student(1, { review: 'pending' })]) }));
		await openQuiz();
		const el = badge() as HTMLElement;
		expect(el.closest('[aria-live]:not([aria-live="off"])')).toBeNull();
		expect(el.getAttribute('aria-live')).toBe('off');
		expect(el.closest('[role="status"], [role="alert"], [role="log"]')).toBeNull();
	});

	it('별도 상태 영역은 0건에서 1건 이상이 될 때 한 번만 알리고, 그 뒤 숫자가 바뀌어도 다시 알리지 않는다', async () => {
		await open(snapshot({ state: withMessages([student(1)]) }));
		await openQuiz();
		const status = () => document.querySelector('[data-pending-notice]') as HTMLElement;
		expect(status().getAttribute('role')).toBe('status');
		expect(status().textContent?.trim()).toBe('');
		await server(snapshot({ state: withMessages([student(1), student(2, { review: 'pending' })]) }));
		expect(status().textContent).toContain('대기 중인 글이 1건 있습니다.');
		await server(snapshot({ state: withMessages([student(1), student(2, { review: 'pending' }), student(3, { review: 'pending' })]) }));
		expect(status().textContent).toContain('대기 중인 글이 1건 있습니다.'); // 같은 글 그대로(2건이 됐다고 다시 읽지 않는다)
		await server(snapshot({ state: withMessages([student(1)]) }));
		expect(status().textContent?.trim()).toBe('');
	});
});
