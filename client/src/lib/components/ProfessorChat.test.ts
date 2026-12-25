// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '#lib/api.js';
import type { ChatMessage, LiveChat } from '#lib/chat.js';
import { clockTime } from '#lib/time.js';
import ProfessorChat from './ProfessorChat.svelte';

const api = vi.hoisted(() => ({ hideChat: vi.fn(), restoreChat: vi.fn(), approveChat: vi.fn(), postChat: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	hideChat: api.hideChat,
	restoreChat: api.restoreChat,
	approveChat: api.approveChat,
	postChat: api.postChat
}));

// 004 T018: 교수 수업 화면의 채팅 탭. 글 목록(AC12), 공개 대기 남은 초(AC13), 모드 줄(AC12), 안내(AC19)
const NOTICE = '학생에게는 닉네임으로만 보입니다. 이 화면에도 실명은 표시되지 않으며, 신원 조회는 관리 페이지에서만 가능합니다.';
const NOW = Date.parse('2026-03-04T05:00:00+00:00');
const iso = (ms: number) => new Date(ms).toISOString();
const student = (id: number, body = `글${id}`, over: Partial<ChatMessage> = {}): ChatMessage => ({
	id,
	author: 'student',
	nickname: '조용한 구름',
	body,
	at: iso(NOW - 60_000 + id * 1_000),
	hidden: false,
	...over
});
const professor = (id: number, body = '교수 공지', over: Partial<ChatMessage> = {}): ChatMessage => ({ id, author: 'professor', body, at: iso(NOW), ...over });
const chat = (messages: ChatMessage[], over: Partial<LiveChat> = {}): LiveChat => ({
	mode: 'free',
	on_projector: false,
	messages,
	server_now: iso(NOW),
	...over
});

function setup(c: LiveChat, active = true, over: { offline?: boolean } = {}) {
	const onPosted = vi.fn();
	const props = { chat: c, active, classroomId: 7, sessionId: 3, onPosted, offline: over.offline ?? false, offlineNotice: 'offline-notice' };
	const view = render(ProfessorChat, props);
	return {
		onPosted,
		rerender: (next: LiveChat, nextActive = active) => view.rerender({ ...props, chat: next, active: nextActive }),
		setOffline: (offline: boolean) => view.rerender({ ...props, offline })
	};
}
const log = () => screen.getByRole('log', { name: '채팅' });
const rows = () => within(log()).getAllByRole('listitem');

beforeEach(() => {
	api.hideChat.mockReset();
	api.restoreChat.mockReset();
	api.approveChat.mockReset();
	api.postChat.mockReset();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('글 목록 (AC12)', () => {
	it('교수 화면에는 이전 글 더 보기가 없다(모든 글을 받는다, AC12, T032)', () => {
		setup(chat([student(1)], { has_more: true }));
		expect(screen.queryByRole('button', { name: '이전 글 더 보기' })).toBeNull();
	});

	it('학생 화면과 같은 글 목록이다: 글마다 닉네임, 시각, 내용이 오래된 것부터 보인다', () => {
		setup(chat([student(1, '첫 질문'), student(2, '둘째 질문')]));
		const [first, second] = rows();
		expect(first.textContent).toContain('조용한 구름');
		expect(first.textContent).toContain(clockTime(iso(NOW - 59_000)));
		expect(first.textContent).toContain('첫 질문');
		expect(second.textContent).toContain('둘째 질문');
	});

	it('교수 글은 "교수" 이름과 정보색으로 구분한다', () => {
		setup(chat([student(1), professor(2)]));
		const row = rows()[1];
		expect(row.getAttribute('data-kind')).toBe('professor');
		expect(row.textContent).toContain('교수');
		expect(row.querySelector('[data-body]')?.className).toContain('bg-info-tint');
	});

	it('글은 쓴 그대로 보인다(꺾쇠·주소가 HTML이나 링크가 되지 않는다)', () => {
		setup(chat([student(1, '<b>굵게</b> https://example.com')]));
		expect(rows()[0].querySelector('b')).toBeNull();
		expect(rows()[0].querySelector('a')).toBeNull();
		expect(rows()[0].textContent).toContain('<b>굵게</b> https://example.com');
	});

	it('목록은 낭독 자리(log)이고 채팅 탭이 열려 있을 때만 새 글을 읽는다', async () => {
		const { rerender } = setup(chat([student(1)]));
		expect(log().getAttribute('aria-live')).toBe('polite');
		await rerender(chat([student(1)]), false);
		expect(log().getAttribute('aria-live')).toBe('off');
	});

	it('글이 없으면 그렇게 알린다', () => {
		setup(chat([]));
		expect(screen.getByText('아직 글이 없습니다.')).toBeTruthy();
	});

	it('글마다 머리글자 동그라미가 있다(학생은 닉네임 첫 글자, 교수는 "교"). 낭독하지 않는다', () => {
		setup(chat([student(1), professor(2)]));
		const [s, p] = rows().map((r) => r.querySelector('span[aria-hidden="true"]')?.textContent?.trim());
		expect(s).toBe('조');
		expect(p).toBe('교');
	});

	it('새 글은 아래에 붙는다', async () => {
		const { rerender } = setup(chat([student(1)]));
		await rerender(chat([student(1), student(2, '새 글')]));
		expect(rows().at(-1)?.textContent).toContain('새 글');
	});
});

describe('공개 대기 (AC13)', () => {
	it('저장된 학생 글에 "N초 뒤 공개"가 보이고 1초마다 줄어들다 5초 뒤 사라진다', async () => {
		setup(chat([student(1, '방금 쓴 글', { pending_until: iso(NOW + 5_000) })]));
		expect(rows()[0].textContent).toContain('방금 쓴 글');
		expect(screen.getByText('5초 뒤 공개')).toBeTruthy();
		await act(() => vi.advanceTimersByTime(1_000));
		expect(screen.getByText('4초 뒤 공개')).toBeTruthy();
		await act(() => vi.advanceTimersByTime(3_500));
		expect(screen.getByText('1초 뒤 공개')).toBeTruthy();
		await act(() => vi.advanceTimersByTime(600));
		expect(screen.queryByText(/초 뒤 공개/)).toBeNull();
	});

	it('남은 초는 낭독 자리 밖이다(1초마다 읽지 않는다). 대기 중이라는 것은 글로 한 번 읽힌다', () => {
		setup(chat([student(1, '방금 쓴 글', { pending_until: iso(NOW + 5_000) })]));
		const countdown = screen.getByText('5초 뒤 공개');
		expect(countdown.closest('[aria-hidden="true"]')).toBeTruthy();
		expect(rows()[0].textContent).toContain('공개 대기');
	});

	it('대기 표시는 색만이 아니라 아이콘과 글로 보인다', () => {
		setup(chat([student(1, '방금 쓴 글', { pending_until: iso(NOW + 5_000) })]));
		const countdown = screen.getByText('5초 뒤 공개');
		expect(countdown.closest('[data-pending]')?.querySelector('svg, [aria-hidden="true"] svg')).toBeTruthy();
	});

	it('공개 시각이 지난 글에는 표시가 없다', () => {
		setup(chat([student(1, '공개된 글', { pending_until: iso(NOW - 1_000) })]));
		expect(screen.queryByText(/초 뒤 공개/)).toBeNull();
		expect(rows()[0].textContent).not.toContain('공개 대기');
	});

	it('남은 초는 서버 시각으로 센다(기기 시계가 늦어도)', async () => {
		vi.setSystemTime(NOW - 60_000); // 기기 시계가 1분 늦다
		setup(chat([student(1, '글', { pending_until: iso(NOW + 3_000) })]));
		expect(screen.getByText('3초 뒤 공개')).toBeTruthy();
		await act(() => vi.advanceTimersByTime(3_100));
		expect(screen.queryByText(/초 뒤 공개/)).toBeNull();
	});

	it('들어오고 한참 뒤에 온 글도 5초부터 센다', async () => {
		const { rerender } = setup(chat([]));
		await act(() => vi.advanceTimersByTime(60_000));
		await rerender(chat([student(1, '늦게 온 글', { pending_until: iso(NOW + 65_000) })]));
		expect(screen.getByText('5초 뒤 공개')).toBeTruthy();
	});

	it('남은 초는 초가 바뀌는 때에 맞춰 바뀐다(4.5초 남은 글은 0.5초 뒤 4초)', async () => {
		setup(chat([student(1, '글', { pending_until: iso(NOW + 4_500) })]));
		expect(screen.getByText('5초 뒤 공개')).toBeTruthy();
		await act(() => vi.advanceTimersByTime(500));
		expect(screen.getByText('4초 뒤 공개')).toBeTruthy();
	});

	it('교수 글에는 공개 대기가 없다(값이 와도 그리지 않는다)', () => {
		setup(chat([professor(1, '공지', { pending_until: iso(NOW + 5_000) })]));
		expect(screen.queryByText(/초 뒤 공개/)).toBeNull();
		expect(rows()[0].textContent).not.toContain('공개 대기');
	});

	it('대기 글이 없으면 타이머를 걸지 않는다', () => {
		setup(chat([student(1)]));
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('스크롤 (StudentChat과 같다)', () => {
	/** jsdom에는 배치가 없어 높이를 직접 준다. scrollTop은 그대로 쓰고 읽는다. */
	function sized(el: HTMLElement, scrollHeight: number, clientHeight = 100) {
		Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
		Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
	}

	it('맨 아래를 보는 중이면 새 글이 올 때 따라 내려간다', async () => {
		const { rerender } = setup(chat([student(1)]));
		await tick();
		const box = log();
		sized(box, 500);
		await rerender(chat([student(1), student(2)]));
		await tick();
		expect(box.scrollTop).toBe(500);
	});

	it('맨 아래에서 48px 안쪽이면 맨 아래로 본다', async () => {
		const { rerender } = setup(chat([student(1)]));
		await tick();
		const box = log();
		sized(box, 500);
		box.scrollTop = 360; // 500 - 360 - 100 = 40px 위
		await fireEvent.scroll(box);
		await rerender(chat([student(1), student(2)]));
		await tick();
		expect(box.scrollTop).toBe(500);
	});

	it('위 글을 읽는 중이면 새 글이 와도 그 자리에 둔다', async () => {
		const { rerender } = setup(chat([student(1)]));
		await tick();
		const box = log();
		sized(box, 500);
		box.scrollTop = 50;
		await fireEvent.scroll(box);
		await rerender(chat([student(1), student(2)]));
		await tick();
		expect(box.scrollTop).toBe(50);
	});

	it('탭이 닫혀 있으면 내리지 않고, 다시 열면 맨 아래로 간다', async () => {
		const { rerender } = setup(chat([student(1)]), false);
		await tick();
		const box = log();
		sized(box, 800);
		box.scrollTop = 0;
		await rerender(chat([student(1), student(2)]), false);
		await tick();
		expect(box.scrollTop).toBe(0);
		await rerender(chat([student(1), student(2)]), true);
		await tick();
		expect(box.scrollTop).toBe(800);
	});
});

describe('모드 줄 (AC12)', () => {
	it('자유 모드는 정보색, 아이콘과 글', () => {
		setup(chat([]));
		const mode = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(mode.className).toContain('alert-info');
		expect(mode.textContent).toContain('자유 모드');
		expect(mode.textContent).toContain('학생이 닉네임으로 자유롭게 씁니다');
		expect(mode.querySelector('svg')).toBeTruthy();
	});

	it('읽기 전용은 경고색, 아이콘과 글', () => {
		setup(chat([], { mode: 'read_only' }));
		const mode = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(mode.className).toContain('alert-warning');
		expect(mode.textContent).toContain('읽기 전용');
		expect(mode.textContent).toContain('학생은 새 글을 쓸 수 없고 기존 글만 볼 수 있습니다');
		expect(mode.querySelector('svg')).toBeTruthy();
	});

	it('승인제는 경고색, 자유·읽기 전용과 다른 아이콘과 글', () => {
		setup(chat([], { mode: 'approval' }));
		const mode = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(mode.className).toContain('alert-warning');
		expect(mode.textContent).toContain('승인제');
		expect(mode.textContent).toContain('승인한 글만 다른 학생과 프로젝터에 보입니다');
		expect(mode.querySelector('svg')).toBeTruthy();
		cleanup();
		setup(chat([], { mode: 'read_only' }));
		const readOnly = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(readOnly.querySelector('svg')!.outerHTML).not.toBe(mode.querySelector('svg')!.outerHTML); // 아이콘으로도 구분
	});

	it('모드 줄은 목록 위에 있다', () => {
		setup(chat([student(1)]));
		const mode = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(mode.compareDocumentPosition(log()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});
});

describe('안내 (AC19, C7)', () => {
	it('목록 아래에 AC19 안내가 있다', () => {
		setup(chat([student(1)]));
		const notice = screen.getByText(NOTICE);
		expect(log().compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('닉네임만 보이고 학번·이름·이메일 칸이 없다(받은 값에 있어도 그리지 않는다)', () => {
		const leaky = { ...student(1, '질문'), email: 'kim@example.com', student_no: '20261234', name: '김학생' } as ChatMessage;
		const { container } = render(ProfessorChat, { chat: chat([leaky]), active: true, classroomId: 7, sessionId: 3 });
		expect(container.textContent).not.toContain('kim@example.com');
		expect(container.textContent).not.toContain('20261234');
		expect(container.textContent).not.toContain('김학생');
	});
});

describe('숨김·복원 (AC15, AC16, AC18, C14)', () => {
	const HIDDEN_TITLE = '숨김 처리됨 · 조용한 구름';
	const HIDDEN_HINT = '학생에게 보이지 않습니다. 원문은 보존됩니다.';
	const button = (name: string | RegExp) => screen.getByRole('button', { name });

	it('학생 글마다 숨김 버튼(아이콘과 이름)이 있고, 교수 글에는 없다', () => {
		setup(chat([student(1, '첫 질문'), professor(2, '공지')]));
		const hide = within(rows()[0]).getByRole('button', { name: /^숨김/ });
		expect(hide.textContent).toContain('숨김');
		expect(hide.querySelector('svg')).toBeTruthy();
		expect(hide.getAttribute('aria-label')).toBe('숨김: 조용한 구름, 첫 질문');
		expect(within(rows()[1]).queryByRole('button')).toBeNull();
	});

	it('숨김을 누르면 확인 없이 바로 숨겨지고, 그 자리에 AC15 문구와 복원이 보이며 초점이 복원으로 간다', async () => {
		api.hideChat.mockReturnValue(new Promise(() => {})); // 응답을 기다리는 동안에도 바로 바뀐다
		setup(chat([student(1, '첫 질문'), student(2, '둘째')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await tick();
		expect(api.hideChat).toHaveBeenCalledWith(7, 3, 1);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		const first = rows()[0];
		expect(first.textContent).toContain(HIDDEN_TITLE);
		expect(first.textContent).toContain(HIDDEN_HINT);
		expect(first.querySelector('[data-body]')).toBeNull(); // 원문은 접혀 있다
		const restore = within(first).getByRole('button', { name: '복원: 조용한 구름, 첫 질문' });
		expect(document.activeElement).toBe(restore);
		expect(rows()).toHaveLength(2); // 같은 자리
	});

	it('숨김 표시는 색만이 아니라 아이콘과 글로 보인다', () => {
		setup(chat([student(1, '숨긴 글', { hidden: true })]));
		const hidden = rows()[0].querySelector('[data-hidden]') as HTMLElement;
		expect(hidden.textContent).toContain(HIDDEN_TITLE);
		expect(hidden.querySelector('svg')).toBeTruthy();
	});

	it('숨긴 글의 원문은 펼쳐 볼 수 있다', async () => {
		setup(chat([student(1, '숨긴 원문', { hidden: true })]));
		const toggle = within(rows()[0]).getByRole('button', { name: '원문 보기' });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		const body = document.getElementById(toggle.getAttribute('aria-controls')!) as HTMLElement;
		expect(body.textContent).toContain('숨긴 원문');
		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(rows()[0].textContent).not.toContain('숨긴 원문');
	});

	it('서버가 숨김을 알려 오면(다른 창에서 숨김) 숨김 표시가 되고, 내가 누른 숨김은 알림이 와도 그대로다', async () => {
		api.hideChat.mockResolvedValue({ ...student(1, '첫 질문'), hidden: true });
		const { rerender } = setup(chat([student(1, '첫 질문'), student(2, '둘째')]));
		await rerender(chat([student(1, '첫 질문'), student(2, '둘째', { hidden: true })]));
		expect(rows()[1].textContent).toContain('숨김 처리됨');
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await rerender(chat([student(1, '첫 질문', { hidden: true }), student(2, '둘째', { hidden: true })]));
		expect(rows()[0].textContent).toContain(HIDDEN_TITLE);
	});

	it('숨긴 뒤 다른 창에서 복원하면(알림) 원래 글로 돌아온다(내가 바꿔 보인 값이 서버 상태를 덮지 않는다)', async () => {
		api.hideChat.mockResolvedValue({ ...student(1, '첫 질문'), hidden: true });
		const { rerender } = setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await act(async () => {});
		await rerender(chat([student(1, '첫 질문', { hidden: true })])); // chat.hidden
		await rerender(chat([student(1, '첫 질문', { hidden: false })])); // 다른 창의 복원(chat.message)
		expect(rows()[0].textContent).not.toContain('숨김 처리됨');
		expect(rows()[0].querySelector('[data-body]')?.textContent).toBe('첫 질문');
	});

	it('이미 숨겨져 알림이 오지 않아도, 그 뒤 서버 상태가 바뀌면 그것을 따른다', async () => {
		api.hideChat.mockResolvedValue({ ...student(1, '첫 질문'), hidden: true }); // 다른 창이 먼저 숨겨 바뀐 것이 없다
		const { rerender } = setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await act(async () => {});
		expect(rows()[0].textContent).toContain('숨김 처리됨');
		await rerender(chat([student(1, '첫 질문', { hidden: false })])); // 그 글이 새로 왔다(다른 창의 복원)
		expect(rows()[0].textContent).not.toContain('숨김 처리됨');
	});

	it('처음부터 숨긴 상태로 온 글은 원문을 접어 둔다', () => {
		setup(chat([student(1, '숨긴 원문', { hidden: true })]));
		expect(rows()[0].querySelector('[data-body]')).toBeNull();
		expect(rows()[0].textContent).not.toContain('숨긴 원문');
	});

	it('원문을 펼친 채 복원했다 다시 숨기면 원문은 접혀 있다', async () => {
		api.restoreChat.mockResolvedValue({ ...student(1, '원문'), hidden: false });
		api.hideChat.mockResolvedValue({ ...student(1, '원문'), hidden: true });
		setup(chat([student(1, '원문', { hidden: true })]));
		await fireEvent.click(within(rows()[0]).getByRole('button', { name: '원문 보기' }));
		await fireEvent.click(button('복원: 조용한 구름, 원문'));
		await act(async () => {});
		await fireEvent.click(button('숨김: 조용한 구름, 원문'));
		await act(async () => {});
		expect(within(rows()[0]).getByRole('button', { name: '원문 보기' }).getAttribute('aria-expanded')).toBe('false');
	});

	it('목록은 새 글만 읽는다(숨김·복원으로 바뀐 줄을 다시 읽지 않는다. 바뀐 뒤 초점이 간 버튼이 알린다)', () => {
		setup(chat([student(1)]));
		expect(log().getAttribute('aria-relevant')).toBe('additions');
	});

	it('요청 중인 버튼은 누를 수 없어 보인다', async () => {
		api.hideChat.mockReturnValue(new Promise(() => {}));
		setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await tick();
		expect(button('복원: 조용한 구름, 첫 질문').className).toContain('aria-disabled:opacity-60');
	});

	it('복원하면 원래 자리의 글로 돌아오고 초점이 숨김으로 간다', async () => {
		api.restoreChat.mockReturnValue(new Promise(() => {}));
		setup(chat([student(1, '첫 질문', { hidden: true }), student(2, '둘째')]));
		await fireEvent.click(button('복원: 조용한 구름, 첫 질문'));
		await tick();
		expect(api.restoreChat).toHaveBeenCalledWith(7, 3, 1);
		const first = rows()[0];
		expect(first.textContent).not.toContain('숨김 처리됨');
		expect(first.querySelector('[data-body]')?.textContent).toBe('첫 질문');
		expect(document.activeElement).toBe(within(first).getByRole('button', { name: '숨김: 조용한 구름, 첫 질문' }));
	});

	it('숨기지 못하면 이유를 보이고 원래대로 되돌리며 초점은 숨김에 둔다', async () => {
		api.hideChat.mockRejectedValue(new ApiError(404, '찾을 수 없는 글입니다.'));
		setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await act(async () => {});
		const first = rows()[0];
		expect(first.textContent).not.toContain('숨김 처리됨');
		expect(within(first).getByRole('alert').textContent).toContain('찾을 수 없는 글입니다.');
		expect(document.activeElement).toBe(within(first).getByRole('button', { name: '숨김: 조용한 구름, 첫 질문' }));
	});

	it('실패가 늦게 와 그사이 다른 곳으로 초점을 옮겼으면 초점을 가져오지 않는다', async () => {
		let fail: (e: unknown) => void = () => {};
		api.hideChat.mockReturnValue(new Promise((_, r) => (fail = r)));
		setup(chat([student(1, '첫 질문')]));
		const elsewhere = document.body.appendChild(document.createElement('button'));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await tick();
		elsewhere.focus();
		await act(async () => fail(new ApiError(404, '찾을 수 없는 글입니다.')));
		await tick();
		await tick();
		expect(document.activeElement).toBe(elsewhere);
		expect(within(rows()[0]).getByRole('alert')).toBeTruthy();
		elsewhere.remove();
	});

	it('원문 보기는 어느 글의 것인지 숨김 표시 줄로 설명한다', () => {
		setup(chat([student(1, '가', { hidden: true }), student(2, '나', { hidden: true, nickname: '느긋한 고래' })]));
		const toggle = within(rows()[1]).getByRole('button', { name: '원문 보기' });
		const desc = document.getElementById(toggle.getAttribute('aria-describedby')!) as HTMLElement;
		expect(desc.textContent).toBe('숨김 처리됨 · 느긋한 고래');
	});

	it('연결 문제로 복원하지 못하면 어떻게 할지 알리고 숨김 표시로 되돌린다', async () => {
		api.restoreChat.mockRejectedValue(new TypeError('Failed to fetch'));
		setup(chat([student(1, '첫 질문', { hidden: true })]));
		await fireEvent.click(button('복원: 조용한 구름, 첫 질문'));
		await act(async () => {});
		const first = rows()[0];
		expect(first.textContent).toContain('숨김 처리됨');
		const alert = within(first).getByRole('alert');
		expect(alert.textContent).toContain('복원하지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
		expect(document.activeElement).toBe(within(first).getByRole('button', { name: '복원: 조용한 구름, 첫 질문' }));
	});

	it('서버 오류(5xx)도 연결 문제처럼 안내한다', async () => {
		api.hideChat.mockRejectedValue(new ApiError(503, 'Service Unavailable'));
		setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await act(async () => {});
		expect(within(rows()[0]).getByRole('alert').textContent).toContain('숨기지 못했습니다.');
	});

	it('다시 누르면 지난 오류 안내를 지운다', async () => {
		api.hideChat.mockRejectedValueOnce(new ApiError(404, '찾을 수 없는 글입니다.')).mockReturnValueOnce(new Promise(() => {}));
		setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await act(async () => {});
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await tick();
		expect(within(rows()[0]).queryByRole('alert')).toBeNull();
	});

	it('요청이 끝나기 전에는 같은 글을 다시 보내지 않는다(누름이 겹치지 않는다)', async () => {
		let done: (m: ChatMessage) => void = () => {};
		api.hideChat.mockReturnValue(new Promise((r) => (done = r)));
		setup(chat([student(1, '첫 질문')]));
		await fireEvent.click(button('숨김: 조용한 구름, 첫 질문'));
		await tick();
		const restore = button('복원: 조용한 구름, 첫 질문');
		expect(restore.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(restore);
		expect(api.restoreChat).not.toHaveBeenCalled();
		await act(async () => done({ ...student(1, '첫 질문'), hidden: true }));
		expect(button('복원: 조용한 구름, 첫 질문').getAttribute('aria-disabled')).toBeNull();
	});

	it('공개 대기 중에 숨긴 글에는 남은 초를 보이지 않는다(공개되지 않는다, AC16)', () => {
		setup(chat([student(1, '대기 글', { pending_until: iso(NOW + 4_000), hidden: true })]));
		expect(screen.queryByText(/초 뒤 공개/)).toBeNull();
		expect(rows()[0].textContent).not.toContain('공개 대기');
		expect(vi.getTimerCount()).toBe(0);
	});

	it('대기 중에 숨겼다 복원하면 남은 초가 다시 보인다(그때 공개된다)', async () => {
		api.restoreChat.mockReturnValue(new Promise(() => {}));
		setup(chat([student(1, '대기 글', { pending_until: iso(NOW + 4_000), hidden: true })]));
		await fireEvent.click(button('복원: 조용한 구름, 대기 글'));
		await tick();
		expect(screen.getByText('4초 뒤 공개')).toBeTruthy();
	});

	it('같은 글이라도 쓴 사람이 다르면 버튼의 읽는 이름이 다르다(닉네임을 넣는다, 사용자 결정)', () => {
		setup(chat([student(1, '질문 있어요'), student(2, '질문 있어요', { nickname: '느긋한 고래' })]));
		expect(screen.getByRole('button', { name: '숨김: 조용한 구름, 질문 있어요' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '숨김: 느긋한 고래, 질문 있어요' })).toBeTruthy();
	});

	it('숨김 버튼의 읽는 이름은 닉네임과 글 앞부분만 쓴다', () => {
		setup(chat([student(1, '가'.repeat(60))]));
		expect(within(rows()[0]).getByRole('button', { name: /^숨김/ }).getAttribute('aria-label')).toBe(`숨김: 조용한 구름, ${'가'.repeat(40)}…`);
	});
});

// 004 T020: 교수 입력 줄(AC14). 학생과 같은 입력 줄이다. 교수 글은 "교수"로 공개 대기 없이 바로 나가고,
// 길이 규칙(1~200자)은 같고, 속도 제한은 없고, 읽기 전용에서도 쓸 수 있다. 실패하면 글을 남기고 이유를 보인다(C12)
describe('입력 줄 (AC14)', () => {
	const RANGE = '글은 1~200자로 써 주세요.';
	const NOT_SENT = '글을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';
	const mine = (id: number, body: string): ChatMessage => ({ id, author: 'professor', body, at: iso(NOW) });
	const input = () => screen.getByRole('textbox', { name: '채팅 입력' }) as HTMLInputElement;
	const send = () => screen.getByRole('button', { name: '보내기' });
	const alert = () => screen.queryAllByRole('alert').map((el) => el.textContent?.trim()).filter(Boolean);
	async function type(text: string) {
		await fireEvent.input(input(), { target: { value: text } });
	}
	async function press() {
		await fireEvent.click(send());
		await act(() => Promise.resolve());
	}
	const keyOf = (call: number) => (api.postChat.mock.calls[call][2] as { client_key: string }).client_key;

	it('채팅 탭 목록 아래에 입력 줄과 보내기가 있다', () => {
		setup(chat([]));
		const field = input();
		expect(field.className).toContain('h-11');
		expect(send().className).toContain('h-11');
		// 목록 다음, 안내 앞
		expect(log().compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		const notice = screen.getByText(NOTICE);
		expect(field.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('보내면 이 강좌·이 회차로 글과 누름 번호를 보내고, 받은 글을 넘기며 입력 줄을 비운다', async () => {
		const message = mine(9, '5분 쉬겠습니다');
		api.postChat.mockResolvedValue(message);
		const { onPosted } = setup(chat([]));
		await type('5분 쉬겠습니다');
		await press();
		expect(api.postChat).toHaveBeenCalledWith(7, 3, { body: '5분 쉬겠습니다', client_key: expect.any(String) });
		expect(keyOf(0).length).toBeGreaterThan(0);
		expect(onPosted).toHaveBeenCalledWith(message, 3);
		expect(input().value).toBe('');
		expect(alert()).toEqual([]);
	});

	it('보낸 글이 목록에 들어오면 "교수"로 그리고 공개 대기 표시가 없다(공개 시각 값이 와도)', async () => {
		api.postChat.mockResolvedValue(mine(9, '공지'));
		const { rerender } = setup(chat([student(1, '질문')]));
		await type('공지');
		await press();
		await rerender(chat([student(1, '질문'), { ...mine(9, '공지'), pending_until: iso(NOW + 5_000) }]));
		const row = rows()[1];
		expect(row.getAttribute('data-kind')).toBe('professor');
		expect(row.textContent).toContain('교수');
		expect(row.textContent).toContain('공지');
		expect(row.querySelector('[data-pending]')).toBeNull();
		expect(row.textContent).not.toContain('공개 대기');
	});

	it('Enter로도 보내고, 한글 조합 중의 Enter로는 보내지 않는다', async () => {
		api.postChat.mockResolvedValue(mine(9, '엔터'));
		setup(chat([]));
		await type('엔터');
		const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
		input().dispatchEvent(composing);
		expect(composing.defaultPrevented).toBe(true);
		await fireEvent.submit(input().form!);
		await act(() => Promise.resolve());
		expect(api.postChat).toHaveBeenCalledTimes(1);
	});

	it('길이 규칙은 학생과 같다: 비었거나 공백뿐이면 보내지 않고 1~200자 안내를 보인다', async () => {
		setup(chat([]));
		await press();
		await type('   ');
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
		expect(alert()).toEqual([RANGE]);
		expect(input().getAttribute('aria-invalid')).toBe('true');
	});

	it('200자는 보내고, 201자는 글자 수를 파괴색으로 보이며 보내지 않는다', async () => {
		api.postChat.mockResolvedValue(mine(9, '가'.repeat(200)));
		setup(chat([]));
		await type('가'.repeat(201));
		const count = document.querySelector('[data-count]') as HTMLElement;
		expect(count.textContent).toContain('201/200');
		expect(count.className).toContain('text-destructive-strong');
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
		expect(alert()).toEqual([RANGE]);
		await type('가'.repeat(200));
		expect(count.textContent).toContain('200/200');
		await press();
		expect(api.postChat).toHaveBeenCalledTimes(1);
	});

	it('바로 이어 보내도 입력 줄이 막지 않는다(속도 제한은 서버가 교수에게 걸지 않는다, test_chat_post)', async () => {
		api.postChat.mockResolvedValueOnce(mine(9, '하나')).mockResolvedValueOnce(mine(10, '둘'));
		setup(chat([]));
		await type('하나');
		await press();
		await type('둘');
		await press();
		expect(api.postChat).toHaveBeenCalledTimes(2);
		expect(send().getAttribute('aria-disabled')).toBe('false');
		expect(alert()).toEqual([]);
		expect(document.body.textContent).not.toContain('잠시 뒤');
	});

	it('보내는 중에 다시 눌러도 한 번만 보낸다', async () => {
		let resolve!: (m: ChatMessage) => void;
		api.postChat.mockImplementation(() => new Promise((r) => (resolve = r)));
		setup(chat([]));
		await type('한 번');
		await fireEvent.click(send());
		await fireEvent.click(send());
		expect(api.postChat).toHaveBeenCalledTimes(1);
		await act(() => resolve(mine(9, '한 번')));
	});

	it('읽기 전용에서도 쓸 수 있다(입력 줄이 막히지 않는다)', async () => {
		api.postChat.mockResolvedValue(mine(9, '읽기 전용 중 공지'));
		const { onPosted } = setup(chat([], { mode: 'read_only' }));
		expect(input().readOnly).toBe(false);
		expect(send().getAttribute('aria-disabled')).toBe('false');
		await type('읽기 전용 중 공지');
		await press();
		expect(api.postChat).toHaveBeenCalledTimes(1);
		expect(onPosted).toHaveBeenCalled();
	});

	it('연결 문제로 보내지 못하면 글을 남기고 이유를 보이며, 다시 누르면 같은 누름 번호로 보낸다', async () => {
		api.postChat.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(mine(9, '다시'));
		const { onPosted } = setup(chat([]));
		await type('다시');
		await press();
		expect(input().value).toBe('다시');
		expect(alert()).toEqual([NOT_SENT]);
		expect(onPosted).not.toHaveBeenCalled();
		await press();
		expect(keyOf(1)).toBe(keyOf(0));
		expect(onPosted).toHaveBeenCalledWith(mine(9, '다시'), 3);
		expect(input().value).toBe('');
		expect(alert()).toEqual([]);
	});

	it('서버 오류(5xx)도 글을 남기고 연결 문제처럼 안내한다', async () => {
		api.postChat.mockRejectedValue(new ApiError(502, 'Bad Gateway'));
		setup(chat([]));
		await type('공지');
		await press();
		expect(input().value).toBe('공지');
		expect(alert()).toEqual([NOT_SENT]);
	});

	it('서버가 거절하면(수업이 끝남 등) 글을 남기고 서버의 이유를 보인다. 글을 고치면 새 누름 번호다', async () => {
		api.postChat.mockRejectedValueOnce(new ApiError(409, '진행 중인 수업이 아닙니다.')).mockResolvedValueOnce(mine(9, '공지!'));
		setup(chat([]));
		await type('공지');
		await press();
		expect(input().value).toBe('공지');
		expect(alert()).toEqual(['진행 중인 수업이 아닙니다.']);
		await type('공지!');
		expect(alert()).toEqual([]);
		await press();
		expect(keyOf(1)).not.toBe(keyOf(0));
	});

	it('연결이 끊긴 동안에는 보내지 않고, 보내기가 수업 화면 맨 위의 끊김 안내를 가리킨다', async () => {
		api.postChat.mockResolvedValue(mine(9, '공지'));
		const { setOffline } = setup(chat([]), true, { offline: true });
		await type('공지');
		expect(send().getAttribute('aria-disabled')).toBe('true');
		expect(send().getAttribute('aria-describedby')).toContain('offline-notice');
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
		expect(input().value).toBe('공지');
		await setOffline(false);
		expect(send().getAttribute('aria-disabled')).toBe('false');
		await press();
		expect(api.postChat).toHaveBeenCalledTimes(1);
	});
});

describe('입력 줄: 보낸 회차 (리뷰)', () => {
	it('응답이 오기 전에 회차가 바뀌어도 보낸 회차로 넘긴다', async () => {
		let resolve!: (m: ChatMessage) => void;
		api.postChat.mockImplementation(() => new Promise((r) => (resolve = r)));
		const onPosted = vi.fn();
		const props = { chat: chat([]), active: true, classroomId: 7, sessionId: 3, onPosted };
		const view = render(ProfessorChat, props);
		await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '공지' } });
		await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
		await view.rerender({ ...props, sessionId: 4 });
		await act(() => resolve({ id: 9, author: 'professor', body: '공지', at: iso(NOW) }));
		expect(onPosted).toHaveBeenCalledWith(expect.objectContaining({ id: 9 }), 3);
	});

});

describe('승인 대기와 승인 (007 AC2, AC4, AC5, AC7)', () => {
	const held = (id: number, over: Partial<ChatMessage> = {}) => student(id, `글${id}`, { seq: id * 10, review: 'pending', ...over });
	const approveButton = (id: number) => within(rows()[id]).queryByRole('button', { name: /^승인:/ });

	it('승인 대기 글에 "승인 대기" 표시(아이콘과 글)와 승인·숨김 버튼이 함께 보인다', () => {
		setup(chat([held(1)], { mode: 'approval' }));
		const row = rows()[0];
		const label = row.querySelector('[data-review]') as HTMLElement;
		expect(label.textContent).toContain('승인 대기');
		expect(label.querySelector('svg')).toBeTruthy();
		const approve = within(row).getByRole('button', { name: '승인: 조용한 구름, 글1' });
		expect(approve.textContent).toContain('승인');
		expect(approve.querySelector('svg')).toBeTruthy();
		expect(within(row).getByRole('button', { name: /^숨김:/ })).toBeTruthy();
		expect(row.textContent).not.toContain('초 뒤 공개');
	});

	it('승인된 글·공개 전 자유 글·교수 글에는 승인 버튼이 없다', () => {
		setup(chat([student(1, '글1', { review: 'approved' }), student(2, '글2', { pending_until: iso(NOW + 3_000) }), professor(3)]));
		expect(approveButton(0)).toBeNull();
		expect(approveButton(1)).toBeNull();
		expect(approveButton(2)).toBeNull();
		expect(screen.queryByText('승인 대기')).toBeNull();
	});

	it('승인을 누르면 확인 없이 바로 요청하고 승인 대기·승인 버튼이 사라진다. 초점은 같은 줄의 숨김으로 간다', async () => {
		api.approveChat.mockReturnValue(new Promise(() => {}));
		setup(chat([held(1)], { mode: 'approval' }));
		await fireEvent.click(screen.getByRole('button', { name: '승인: 조용한 구름, 글1' }));
		await tick();
		expect(api.approveChat).toHaveBeenCalledWith(7, 3, 1);
		expect(screen.queryByRole('alertdialog')).toBeNull();
		const row = rows()[0];
		expect(row.querySelector('[data-review]')).toBeNull();
		expect(within(row).queryByRole('button', { name: /^승인:/ })).toBeNull();
		expect(document.activeElement).toBe(within(row).getByRole('button', { name: /^숨김:/ }));
	});

	it('승인 요청이 실패하면 승인 대기로 되돌리고 이유를 보인다(C12)', async () => {
		api.approveChat.mockRejectedValue(new ApiError(409, '진행 중인 수업에서만 승인할 수 있습니다.'));
		setup(chat([held(1)], { mode: 'approval' }));
		await fireEvent.click(screen.getByRole('button', { name: '승인: 조용한 구름, 글1' }));
		await tick();
		await tick();
		expect(rows()[0].textContent).toContain('진행 중인 수업에서만 승인할 수 있습니다.');
		expect(rows()[0].querySelector('[data-review]')).toBeTruthy();
		expect(screen.getByRole('button', { name: '승인: 조용한 구름, 글1' })).toBeTruthy();
	});

	it('서버가 승인을 알려 오면(chat.created, 새 seq) 같은 번호 글이 맨 아래로 가고 표시가 없다', async () => {
		const { rerender } = setup(chat([held(1), held(2)], { mode: 'approval' }));
		await rerender(chat([held(2), student(1, '글1', { seq: 90, review: 'approved' })], { mode: 'approval' }));
		expect(rows().map((r) => r.textContent)).toEqual([expect.stringContaining('글2'), expect.stringContaining('글1')]);
		expect(rows()[1].querySelector('[data-review]')).toBeNull();
		expect(within(rows()[1]).queryByRole('button', { name: /^승인:/ })).toBeNull();
	});

	it('승인 대기 글을 숨기면 숨김 문구와 복원이 보이고 승인 버튼은 없다', async () => {
		api.hideChat.mockReturnValue(new Promise(() => {}));
		setup(chat([held(1)], { mode: 'approval' }));
		await fireEvent.click(screen.getByRole('button', { name: '숨김: 조용한 구름, 글1' }));
		await tick();
		const row = rows()[0];
		expect(row.textContent).toContain('숨김 처리됨 · 조용한 구름');
		expect(row.textContent).toContain('학생에게 보이지 않습니다. 원문은 보존됩니다.');
		expect(within(row).getByRole('button', { name: /^복원:/ })).toBeTruthy();
		expect(within(row).queryByRole('button', { name: /^승인:/ })).toBeNull();
	});

	it('승인 대기 상태에서 숨긴 글을 복원하면 승인 대기·승인 버튼이 다시 보인다(AC7)', async () => {
		const { rerender } = setup(chat([held(1, { hidden: true })], { mode: 'free' }));
		expect(rows()[0].querySelector('[data-review]')).toBeNull();
		await rerender(chat([held(1, { hidden: false })], { mode: 'free' }));
		expect(rows()[0].querySelector('[data-review]')).toBeTruthy();
		expect(within(rows()[0]).getByRole('button', { name: /^승인:/ })).toBeTruthy();
	});

	it('승인 대기 글 승인 버튼도 44px 이상이다(C14)', () => {
		setup(chat([held(1)]));
		expect(screen.getByRole('button', { name: /^승인:/ }).className).toMatch(/\bbtn\b/);
	});
});

// 007 T026: 조교 모드. 같은 목록과 승인·숨김·복원이지만, 교수에게만 있는 일(관리 페이지의 신원 조회)을 안내하지 않는다(AC28, C9)
describe('조교 모드 (007 AC25, AC28)', () => {
	const ASSISTANT_NOTICE = '학생에게는 닉네임으로만 보입니다. 이 화면에는 실명이 표시되지 않습니다.';
	const asAssistant = (c: LiveChat) => render(ProfessorChat, { chat: c, active: true, classroomId: 7, sessionId: 3, assistant: true });

	it('안내가 신원 조회·관리 페이지를 말하지 않는다', () => {
		asAssistant(chat([student(1)]));
		expect(screen.getByText(ASSISTANT_NOTICE)).toBeTruthy();
		expect(screen.queryByText(/신원 조회|관리 페이지/)).toBeNull();
	});

	it('교수 모드의 안내는 그대로다(대조)', () => {
		setup(chat([student(1)]));
		expect(screen.getByText(NOTICE)).toBeTruthy();
	});

	it('승인·숨김 단추가 있고 조교 글에는 없다', () => {
		asAssistant(chat([student(1, '질문', { review: 'pending' }), { id: 2, author: 'assistant', body: '안내', at: iso(NOW) }]));
		const [question, mine] = rows();
		expect(within(question).getByRole('button', { name: /승인/ })).toBeTruthy();
		expect(within(question).getByRole('button', { name: /숨김|숨기기/ })).toBeTruthy();
		expect(within(mine).queryByRole('button')).toBeNull();
	});

	it('관리 페이지로 가는 링크가 없다', () => {
		const { container } = asAssistant(chat([student(1)]));
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
	});
});
