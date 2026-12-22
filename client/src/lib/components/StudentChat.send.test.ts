// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveChat } from '#lib/chat.js';

const api = vi.hoisted(() => ({ postChat: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), postChat: api.postChat }));
import { ApiError } from '#lib/api.js';
import StudentChat from './StudentChat.svelte';

// 004 T016: 학생 입력 줄. 보내기(AC2), 길이(AC3), 보내기 간격(AC4), 읽기 전용(AC9, AC10), 연결 끊김(오류 표)
const RANGE = '글은 1~200자로 써 주세요.';
const SLOW = '잠시 뒤에 보내 주세요.';
const READ_ONLY = '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.';
const NOT_SENT = '글을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';
const OFFLINE = '연결이 끊겼습니다. 다시 연결하는 중…';
const SOON = '곧 모두에게 보입니다';

const NOW = Date.parse('2026-03-04T05:00:00+00:00');
const iso = (ms: number) => new Date(ms).toISOString();
const chat = (over: Partial<LiveChat> = {}): LiveChat => ({
	mode: 'free',
	on_projector: false,
	messages: [],
	server_now: iso(NOW),
	...over
});
const posted = (id: number, body: string, pendingMs = 5_000): ChatMessage => ({
	id,
	author: 'student',
	nickname: '느긋한 고래',
	body,
	at: iso(NOW),
	mine: true,
	pending_until: iso(NOW + pendingMs)
});

function setup(over: { chat?: LiveChat; offline?: boolean; clockSync?: { serverNow: string | null; offset: number } } = {}) {
	const onPosted = vi.fn();
	const onRefused = vi.fn();
	const props = {
		chat: over.chat ?? chat(),
		active: true,
		classroomId: 7,
		sessionId: 5,
		offline: over.offline ?? false,
		onPosted,
		onRefused,
		offlineNotice: undefined as string | undefined,
		...(over.clockSync ? { clockSync: over.clockSync } : {})
	};
	const view = render(StudentChat, props);
	return {
		onPosted,
		onRefused,
		unmount: view.unmount,
		rerender: (next: Partial<typeof props>) => view.rerender({ ...props, ...next })
	};
}
const input = () => screen.getByRole('textbox', { name: '채팅 입력' }) as HTMLInputElement;
const send = () => screen.getByRole('button', { name: '보내기' });
async function type(text: string) {
	await fireEvent.input(input(), { target: { value: text } });
}
async function press() {
	await fireEvent.click(send());
	await act(() => Promise.resolve());
}
const keyOf = (call: number) => (api.postChat.mock.calls[call][2] as { client_key: string }).client_key;

beforeEach(() => {
	api.postChat.mockReset();
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
	vi.setSystemTime(NOW);
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('보내기 (AC2)', () => {
	it('보내기를 누르면 글과 누름 번호를 보내고, 받은 글을 목록에 넣게 알리며 입력 줄을 비운다', async () => {
		const message = posted(9, '질문 있습니다');
		api.postChat.mockResolvedValue(message);
		const { onPosted } = setup();
		await type('질문 있습니다');
		await press();
		expect(api.postChat).toHaveBeenCalledWith(7, 5, { body: '질문 있습니다', client_key: expect.any(String) });
		expect(keyOf(0).length).toBeGreaterThan(0);
		expect(onPosted).toHaveBeenCalledWith(message, 5);
		expect(input().value).toBe('');
	});

	it('Enter로도 보낸다', async () => {
		api.postChat.mockResolvedValue(posted(9, '엔터'));
		setup();
		await type('엔터');
		await fireEvent.submit(input().form!);
		await act(() => Promise.resolve());
		expect(api.postChat).toHaveBeenCalledTimes(1);
	});

	it('한글 조합 중의 Enter로는 보내지 않는다', async () => {
		setup();
		await type('질문');
		const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, isComposing: true });
		input().dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
		expect(api.postChat).not.toHaveBeenCalled();
	});

	it('보내는 중에 다시 눌러도 한 번만 보낸다', async () => {
		let resolve!: (m: ChatMessage) => void;
		api.postChat.mockImplementation(() => new Promise((r) => (resolve = r)));
		setup();
		await type('한 번');
		await fireEvent.click(send());
		await fireEvent.click(send());
		expect(api.postChat).toHaveBeenCalledTimes(1);
		await act(() => resolve(posted(9, '한 번')));
	});

	it('내 글이 아직 공개 전이면 그 아래 "곧 모두에게 보입니다"가 보이고 5초 뒤 사라진다', async () => {
		const { rerender } = setup();
		await rerender({ chat: chat({ messages: [posted(9, '내 질문')] }) });
		expect(screen.getByText(SOON)).toBeTruthy();
		await act(() => vi.advanceTimersByTime(4_900));
		expect(screen.getByText(SOON)).toBeTruthy();
		await act(() => vi.advanceTimersByTime(200));
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('공개 알림이 먼저 오면(공개 시각이 없어짐) 바로 사라진다', async () => {
		const { rerender } = setup({ chat: chat({ messages: [posted(9, '내 질문')] }) });
		expect(screen.getByText(SOON)).toBeTruthy();
		const { pending_until: _, ...released } = posted(9, '내 질문');
		await rerender({ chat: chat({ messages: [released] }) });
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('공개까지 남은 시간은 서버 시각으로 센다(기기 시계가 늦어도)', async () => {
		vi.setSystemTime(NOW - 60_000); // 기기 시계가 1분 늦다. 서버 시각은 server_now로 안다
		setup({ chat: chat({ messages: [posted(9, '내 질문')] }) });
		expect(screen.getByText(SOON)).toBeTruthy();
		await act(() => vi.advanceTimersByTime(5_100));
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('다른 학생 글과 교수 글에는 공개 대기 안내가 없다', () => {
		const { mine: _m, ...theirs } = posted(9, '남의 글');
		setup({ chat: chat({ messages: [theirs] }) });
		expect(screen.queryByText(SOON)).toBeNull();
	});
});

describe('글자 수 (AC3)', () => {
	it('남은 글자 수가 보이고, 서버와 같이 센다(앞뒤 공백 빼고, 조합형·이모지는 한 글자)', async () => {
		setup();
		expect(screen.getByText('0/200')).toBeTruthy();
		expect(count()?.textContent).toContain('200자 중 0자'); // 화면 낭독기에는 말로 읽힌다
		await type('  각😀 ');
		expect(screen.getByText('2/200')).toBeTruthy();
	});

	it('넘치면 넘은 수를 보인다', async () => {
		setup();
		await type('가'.repeat(203));
		expect(screen.getByText('203/200')).toBeTruthy();
		expect(count()?.textContent).toContain('200자 중 203자');
		expect(count()?.className).toContain('text-destructive-strong');
	});

	it('비었거나 넘치면 보내지 않고 안내를 보이며 글은 남는다', async () => {
		setup();
		await type('   ');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(RANGE);
		await type('가'.repeat(201));
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
		expect(input().value).toBe('가'.repeat(201));
		expect(input().getAttribute('aria-invalid')).toBe('true');
	});

	it('서버가 길이로 거절하면(422) 그 안내를 보이고 글은 남는다', async () => {
		api.postChat.mockRejectedValue(new ApiError(422, RANGE));
		setup();
		await type('짝 없는 \ud800');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(RANGE);
		expect(input().value).toBe('짝 없는 \ud800');
	});

	it('다시 쓰기 시작하면 안내를 지운다', async () => {
		setup();
		await press();
		expect(screen.getByRole('alert').textContent).toContain(RANGE);
		await type('가');
		expect(screen.getByRole('alert').textContent?.trim()).toBe('');
	});
});

describe('보내기 간격과 실패 (AC4, 오류 표)', () => {
	it('3초 안에 다시 보내면(429) "잠시 뒤에 보내 주세요."가 보이고 글은 남는다', async () => {
		api.postChat.mockRejectedValue(new ApiError(429, SLOW, undefined, { retry_after: 2 }));
		const { onPosted } = setup();
		await type('빠른 글');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(SLOW);
		expect(input().value).toBe('빠른 글');
		expect(onPosted).not.toHaveBeenCalled();
	});

	it('승인 대기 5개를 채웠으면(429, 재시도 시각 없음) 안내가 보이고 글은 입력 줄에 남는다. 거절 처리(onRefused)도 3초 대기도 없다(007 AC3)', async () => {
		const FULL = '승인 대기 중인 글이 많습니다. 잠시 뒤에 보내 주세요.';
		api.postChat.mockRejectedValue(new ApiError(429, FULL));
		const { onPosted, onRefused } = setup({ chat: chat({ mode: 'approval' }) });
		await type('여섯 번째 글');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(FULL);
		expect(input().value).toBe('여섯 번째 글');
		expect(onPosted).not.toHaveBeenCalled();
		expect(onRefused).not.toHaveBeenCalled();
		api.postChat.mockResolvedValueOnce(posted(9, '여섯 번째 글'));
		await press(); // 3초를 기다리지 않아도 다시 눌러 볼 수 있다(서버가 판단한다)
		expect(api.postChat).toHaveBeenCalledTimes(2);
		expect(onPosted).toHaveBeenCalledTimes(1);
	});

	it('금칙어가 들어 있으면(422) 서버 문구가 보이고 글은 입력 줄에 남으며, 거절 처리(onRefused)도 3초 대기도 없다(007 AC16)', async () => {
		const REFUSED = "보낼 수 없는 표현('바보')이 들어 있습니다. 내용을 고쳐 다시 보내 주세요.";
		api.postChat.mockRejectedValueOnce(new ApiError(422, REFUSED)).mockResolvedValueOnce(posted(9, '고친 글'));
		const { onPosted, onRefused } = setup();
		await type('바보 같아요');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(REFUSED);
		expect(input().value).toBe('바보 같아요');
		expect(input().getAttribute('aria-invalid')).toBe('true');
		expect(onPosted).not.toHaveBeenCalled();
		expect(onRefused).not.toHaveBeenCalled();
		await type('고친 글'); // 고치면 안내가 사라지고 바로 다시 보낼 수 있다
		expect(screen.getByRole('alert').textContent?.trim()).toBe('');
		await press();
		expect(onPosted).toHaveBeenCalledTimes(1);
		expect(keyOf(1)).not.toBe(keyOf(0)); // 고친 글은 새 누름 번호다
	});

	it('연결 문제로 보내지 못하면 안내를 보이고 글은 남으며, 다시 누르면 같은 누름 번호로 보낸다', async () => {
		api.postChat.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(posted(9, '다시'));
		const { onPosted } = setup();
		await type('다시');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(NOT_SENT);
		expect(input().value).toBe('다시');
		expect(onPosted).not.toHaveBeenCalled();
		await press();
		expect(keyOf(1)).toBe(keyOf(0)); // 두 번 기록되지 않는다(서버가 처음 글을 돌려준다)
		expect(onPosted).toHaveBeenCalledTimes(1);
	});

	it('글을 고치거나 보낸 뒤에는 새 누름 번호다', async () => {
		api.postChat
			.mockRejectedValueOnce(new TypeError('network'))
			.mockResolvedValueOnce(posted(9, '고친 글'))
			.mockResolvedValueOnce(posted(10, '다음 글'));
		setup();
		await type('처음 글');
		await press();
		await type('고친 글');
		await press();
		expect(keyOf(1)).not.toBe(keyOf(0));
		await type('다음 글');
		await press();
		expect(keyOf(2)).not.toBe(keyOf(1));
	});

	it('서버가 안내와 함께 거절하면(403 등) 그 안내를 보인다', async () => {
		const detail = '이 강좌에 입장한 학생만 글을 쓸 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요.';
		api.postChat.mockRejectedValue(new ApiError(403, detail));
		setup();
		await type('글');
		await press();
		expect(screen.getByRole('alert').textContent).toContain(detail);
	});
});

describe('읽기 전용 (AC9, AC10)', () => {
	it('읽기 전용이면 채팅 위에 안내가 보이고 입력과 보내기를 쓸 수 없다', async () => {
		setup({ chat: chat({ mode: 'read_only' }) });
		const notice = screen.getByText(READ_ONLY);
		expect(notice.compareDocumentPosition(screen.getByRole('log', { name: '채팅' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(input().readOnly).toBe(true);
		expect(send().getAttribute('aria-disabled')).toBe('true');
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
	});

	it('읽기 전용이 풀리면 안내가 사라지고 다시 쓸 수 있다', async () => {
		const { rerender } = setup({ chat: chat({ mode: 'read_only' }) });
		await rerender({ chat: chat({ mode: 'free' }) });
		expect(screen.queryByText(READ_ONLY)).toBeNull();
		expect(input().readOnly).toBe(false);
		expect(send().getAttribute('aria-disabled')).toBe('false');
	});

	it('바뀌기 직전에 보내 읽기 전용으로 거절되면(409) 위 안내가 보이고 글은 남는다', async () => {
		api.postChat.mockRejectedValue(new ApiError(409, READ_ONLY));
		setup();
		await type('막 보낸 글');
		await press();
		expect(screen.getByText(READ_ONLY)).toBeTruthy();
		expect(input().value).toBe('막 보낸 글');
	});

	it('읽기 전용 안내는 입력 줄의 오류 자리에 다시 쓰지 않는다(한 곳에만)', async () => {
		api.postChat.mockRejectedValue(new ApiError(409, READ_ONLY));
		setup();
		await type('막 보낸 글');
		await press();
		expect(screen.getAllByText(READ_ONLY)).toHaveLength(1);
	});
});

describe('연결이 끊김 (오류 표, C12)', () => {
	// 안내는 수업 화면 맨 위 한 곳에만 있다(StudentClass, 사용자 결정 2026-12-03). 채팅은 보내기를 막고 그 안내를 가리킨다
	it('보내기를 쓸 수 없고 채팅 안에 안내를 다시 그리지 않는다. 쓰던 글은 그대로 쓸 수 있다', async () => {
		setup({ offline: true });
		expect(screen.queryByText(OFFLINE)).toBeNull();
		expect(send().getAttribute('aria-disabled')).toBe('true');
		expect(input().readOnly).toBe(false);
		await type('끊긴 동안 쓴 글');
		await press();
		expect(api.postChat).not.toHaveBeenCalled();
		expect(input().value).toBe('끊긴 동안 쓴 글');
	});

	it('다시 연결되면 보낼 수 있다', async () => {
		const { rerender } = setup({ offline: true });
		await rerender({ offline: false });
		expect(send().getAttribute('aria-disabled')).toBe('false');
	});
});

// 리뷰·변형 검사로 더한 것
const mineAt = (id: number, at: number, pendingMs = 5_000): ChatMessage => ({ ...posted(id, '내 질문'), at: iso(at), pending_until: iso(at + pendingMs) });
const count = () => document.querySelector('[data-count]');
const alertText = () => screen.getByRole('alert').textContent?.trim() ?? '';

describe('공개 대기 시계 (리뷰)', () => {
	it('들어오고 한참 뒤에 보낸 글도 5초 뒤 안내가 사라진다', async () => {
		const { rerender } = setup();
		await act(() => vi.advanceTimersByTime(60_000));
		await rerender({ chat: chat({ messages: [mineAt(9, NOW + 60_000)] }) });
		expect(screen.getByText(SOON)).toBeTruthy();
		await act(() => vi.advanceTimersByTime(5_100));
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('출석 창 등으로 다시 그려져도 처음 받은 server_now 기준의 차이를 지킨다', async () => {
		const clockSync = { serverNow: null, offset: 0 }; // 부모(StudentClass)가 들고 있다
		const first = setup({ clockSync });
		await act(() => vi.advanceTimersByTime(60_000));
		first.unmount();
		setup({ clockSync, chat: chat({ messages: [mineAt(9, NOW + 60_000)] }) }); // server_now는 그대로 NOW
		expect(screen.getByText(SOON)).toBeTruthy();
		await act(() => vi.advanceTimersByTime(5_100));
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('server_now가 새로 오면 차이를 다시 잰다', async () => {
		const { rerender } = setup();
		// 서버 시각이 기기보다 60초 앞이라고 새로 알려 온다. 30초 뒤 공개인 글은 서버 기준으로 이미 공개됐다
		await rerender({ chat: chat({ server_now: iso(NOW + 60_000), messages: [mineAt(9, NOW, 30_000)] }) });
		expect(screen.queryByText(SOON)).toBeNull();
	});

	it('공개 대기 글이 없으면 깨우기 타이머를 걸지 않는다', () => {
		setup({ chat: chat({ messages: [{ ...posted(9, '공개됨'), pending_until: undefined }] }) });
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('입력 줄 세부 (변형 검사)', () => {
	it('정확히 200자는 "200/200"이고 보낼 수 있다', async () => {
		api.postChat.mockResolvedValue(posted(9, '가'));
		setup();
		await type('가'.repeat(200));
		expect(screen.getByText('200/200')).toBeTruthy();
		expect(count()?.className).not.toContain('text-destructive-strong');
		expect(input().getAttribute('aria-invalid')).toBeNull();
		await press();
		expect(api.postChat).toHaveBeenCalledTimes(1);
	});

	it('aria-invalid는 넘치거나 길이로 거절됐을 때만 참이고, 다시 쓰면 풀린다', async () => {
		setup();
		await press(); // 빈 글
		expect(input().getAttribute('aria-invalid')).toBe('true');
		await type('가');
		expect(input().getAttribute('aria-invalid')).toBeNull();
		await type('가'.repeat(201)); // 누르기 전에도
		expect(input().getAttribute('aria-invalid')).toBe('true');
	});

	it('422는 aria-invalid, 429는 아니다', async () => {
		api.postChat.mockRejectedValueOnce(new ApiError(422, RANGE)).mockRejectedValueOnce(new ApiError(429, SLOW));
		setup();
		await type('글');
		await press();
		expect(input().getAttribute('aria-invalid')).toBe('true');
		await type('글 ');
		await press();
		expect(input().getAttribute('aria-invalid')).toBeNull();
	});

	it('보내는 동안 새로 쓴 글은 지우지 않는다', async () => {
		let resolve!: (m: ChatMessage) => void;
		api.postChat.mockImplementation(() => new Promise((r) => (resolve = r)));
		setup();
		await type('첫 글');
		await fireEvent.click(send());
		await type('새 글');
		await act(() => resolve(posted(9, '첫 글')));
		expect(input().value).toBe('새 글');
	});

	it('실패 뒤 다시 눌러 보내면 안내를 지운다', async () => {
		api.postChat.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(posted(9, '다시'));
		setup();
		await type('다시');
		await press();
		await press();
		expect(alertText()).toBe('');
	});

	it('서버가 답한 거절(429) 뒤 다시 누르면 새 누름 번호다', async () => {
		api.postChat.mockRejectedValue(new ApiError(429, SLOW));
		setup();
		await type('빠른 글');
		await press();
		await press();
		expect(keyOf(1)).not.toBe(keyOf(0));
	});

	it('프록시의 5xx는 연결 문제처럼 다룬다: 같은 누름 번호, 오류 표 문구', async () => {
		api.postChat.mockRejectedValueOnce(new ApiError(504, '요청을 처리하지 못했습니다 (504)')).mockResolvedValueOnce(posted(9, '다시'));
		setup();
		await type('다시');
		await press();
		expect(alertText()).toBe(NOT_SENT);
		await press();
		expect(keyOf(1)).toBe(keyOf(0));
	});

	it('같은 오류가 다시 나도 알림 자리를 다시 채워 읽게 한다', async () => {
		api.postChat.mockRejectedValue(new ApiError(429, SLOW));
		setup();
		await type('빠른 글');
		await press();
		const seen: string[] = [];
		const observer = new MutationObserver(() => seen.push(alertText()));
		observer.observe(screen.getByRole('alert'), { childList: true, characterData: true, subtree: true });
		await press();
		await act(() => Promise.resolve());
		observer.disconnect();
		expect(seen).toContain('');
		expect(alertText()).toBe(SLOW);
	});

	it('조합 표시(keyCode 229)만 있는 Enter도 막는다', async () => {
		setup();
		const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, bubbles: true, cancelable: true });
		input().dispatchEvent(event);
		expect(event.defaultPrevented).toBe(true);
	});

	it('폼 제출은 페이지를 다시 읽지 않는다(기본 동작을 막는다)', async () => {
		setup({ offline: true });
		expect(await fireEvent.submit(input().form!)).toBe(false);
	});
});

describe('읽기 전용 거절 세부 (변형 검사, 리뷰)', () => {
	it('409 읽기 전용이면 안내는 status 자리에만, 입력과 보내기는 막히고 상태를 다시 받게 알린다', async () => {
		api.postChat.mockRejectedValue(new ApiError(409, READ_ONLY));
		const { onRefused } = setup();
		await type('막 보낸 글');
		await press();
		expect(screen.getByRole('status').textContent).toContain(READ_ONLY);
		expect(alertText()).toBe('');
		expect(input().readOnly).toBe(true);
		expect(send().getAttribute('aria-disabled')).toBe('true');
		expect(onRefused).toHaveBeenCalledTimes(1);
	});

	it('다른 409(진행 중이 아님)는 그 문구를 알림 자리에 보이고 읽기 전용으로 만들지 않는다', async () => {
		const notLive = '진행 중인 수업에서만 쓸 수 있습니다.';
		api.postChat.mockRejectedValue(new ApiError(409, notLive));
		setup();
		await type('글');
		await press();
		expect(alertText()).toBe(notLive);
		expect(screen.queryByText(READ_ONLY)).toBeNull();
		expect(send().getAttribute('aria-disabled')).toBe('false');
	});

	it('거절 뒤 받은 채팅 상태가 읽기 전용이 아니면(켰다 바로 끔) 다시 쓸 수 있다', async () => {
		api.postChat.mockRejectedValue(new ApiError(409, READ_ONLY));
		const { rerender } = setup();
		await type('글');
		await press();
		await rerender({ chat: chat({ mode: 'free' }) }); // 다시 받은 상태
		expect(screen.queryByText(READ_ONLY)).toBeNull();
		expect(input().readOnly).toBe(false);
		expect(send().getAttribute('aria-disabled')).toBe('false');
	});

	it('읽기 전용이 켜졌다 꺼지면 거절 표시도 풀린다', async () => {
		api.postChat.mockRejectedValue(new ApiError(409, READ_ONLY));
		const { rerender } = setup();
		await type('글');
		await press();
		await rerender({ chat: chat({ mode: 'read_only' }) });
		await rerender({ chat: chat({ mode: 'free' }) });
		expect(screen.queryByText(READ_ONLY)).toBeNull();
	});

	it('보내기와 입력은 막힌 이유(읽기 전용, 연결 끊김) 안내를 설명으로 가리킨다', async () => {
		const describedText = (el: Element) =>
			(el.getAttribute('aria-describedby') ?? '')
				.split(' ')
				.map((id) => document.getElementById(id)?.textContent ?? '')
				.join(' ');
		const { rerender } = setup({ chat: chat({ mode: 'read_only' }) });
		expect(describedText(send())).toContain(READ_ONLY);
		expect(describedText(input())).toContain(READ_ONLY);
		// 끊김 안내는 부모(맨 위)에 있다. 그 id를 받아 가리킨다
		const banner = document.body.appendChild(Object.assign(document.createElement('p'), { id: 'class-offline', textContent: OFFLINE }));
		await rerender({ chat: chat(), offline: true, offlineNotice: 'class-offline' });
		expect(describedText(send())).toContain(OFFLINE);
		expect(describedText(input())).toContain(OFFLINE);
		await rerender({ chat: chat(), offline: false, offlineNotice: 'class-offline' });
		expect(describedText(send())).not.toContain(OFFLINE);
		banner.remove();
	});
});
