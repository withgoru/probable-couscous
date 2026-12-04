// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveChat } from '#lib/chat.js';
import { clockTime } from '#lib/time.js';
import ProfessorChat from './ProfessorChat.svelte';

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
	read_only: false,
	on_projector: false,
	messages,
	server_now: iso(NOW),
	...over
});

function setup(c: LiveChat, active = true) {
	const view = render(ProfessorChat, { chat: c, active });
	return { rerender: (next: LiveChat, nextActive = active) => view.rerender({ chat: next, active: nextActive }) };
}
const log = () => screen.getByRole('log', { name: '채팅' });
const rows = () => within(log()).getAllByRole('listitem');

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('글 목록 (AC12)', () => {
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
		setup(chat([], { read_only: true }));
		const mode = document.querySelector('[data-chat-mode]') as HTMLElement;
		expect(mode.className).toContain('alert-warning');
		expect(mode.textContent).toContain('읽기 전용');
		expect(mode.textContent).toContain('학생은 새 글을 쓸 수 없고 기존 글만 볼 수 있습니다');
		expect(mode.querySelector('svg')).toBeTruthy();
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
		const { container } = render(ProfessorChat, { chat: chat([leaky]), active: true });
		expect(container.textContent).not.toContain('kim@example.com');
		expect(container.textContent).not.toContain('20261234');
		expect(container.textContent).not.toContain('김학생');
	});
});
