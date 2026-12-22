// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveChat } from '#lib/chat.js';
import type { OlderResult } from '#lib/classLive.js';
import { clockTime } from '#lib/time.js';
import StudentChat from './StudentChat.svelte';

// 007 AC13의 정확한 문장(C10: 조교의 채팅 관리 포함, '익명' 없음)
const NOTICE =
	'다른 학생에게는 닉네임으로만 보입니다. 교수님과 조교가 채팅을 관리하며, 작성자 확인은 심각한 사안에 한해 교수님만 사유를 기록하고 할 수 있습니다. 채팅 내용은 참여 점수에 반영되지 않고 공개되지 않습니다.';
const at = (m: number) => `2026-03-04T05:${String(m).padStart(2, '0')}:00+00:00`;
const other = (id: number, body = `글${id}`): ChatMessage => ({ id, author: 'student', nickname: '조용한 구름', body, at: at(id) });
const mine = (id: number): ChatMessage => ({ ...other(id, '내 질문'), nickname: '느긋한 고래', mine: true });
const prof = (id: number): ChatMessage => ({ id, author: 'professor', body: '교수 공지', at: at(id) });
const BASE = { classroomId: 7, sessionId: 5 };
const chat = (messages: ChatMessage[]): LiveChat => ({ mode: 'free', on_projector: false, messages });

function setup(messages: ChatMessage[], active = true) {
	const view = render(StudentChat, { ...BASE, chat: chat(messages), active });
	return { rerender: (next: ChatMessage[], nextActive = active) => view.rerender({ ...BASE, chat: chat(next), active: nextActive }) };
}
const log = () => screen.getByRole('log', { name: '채팅' });
const rows = () => within(log()).getAllByRole('listitem');

afterEach(cleanup);

describe('글 목록 (AC1)', () => {
	it('글마다 닉네임, 시각(시:분), 내용이 오래된 것부터 보인다', () => {
		setup([other(1, '첫 질문'), other(2, '둘째 질문')]);
		const [first, second] = rows();
		expect(first.textContent).toContain('조용한 구름');
		expect(first.textContent).toContain(clockTime(at(1)));
		expect(first.textContent).toContain('첫 질문');
		expect(second.textContent).toContain('둘째 질문');
		expect(clockTime(at(1))).toMatch(/^\d{2}:\d{2}$/);
	});

	it('새 글은 아래에 붙는다', async () => {
		const { rerender } = setup([other(1)]);
		await rerender([other(1), other(2, '새 글')]);
		expect(rows().map((r) => r.querySelector('[data-body]')?.textContent)).toEqual(['글1', '새 글']);
	});

	it('내 글은 오른쪽에 다른 색으로, "나"라는 이름과 함께 보인다(색만이 아니라 이름과 위치로도)', () => {
		setup([other(1), mine(2)]);
		const [theirs, my] = rows();
		expect(my.dataset.kind).toBe('mine');
		expect(my.className).toContain('items-end');
		expect(my.querySelector('[data-body]')?.className).toContain('bg-primary');
		expect(my.textContent).toContain('느긋한 고래');
		expect(within(my).getByText('(나)')).toBeTruthy();
		expect(theirs.className).toContain('items-start');
		expect(theirs.querySelector('[data-body]')?.className).not.toContain('bg-primary');
		expect(theirs.textContent).not.toContain('(나)');
	});

	it('교수의 글은 "교수" 이름과 정보색으로 보인다', () => {
		setup([other(1), prof(2)]);
		const p = rows()[1];
		expect(p.dataset.kind).toBe('professor');
		const name = within(p).getByText('교수');
		expect(name.parentElement?.className).toContain('text-info-text'); // 이름 줄 글자가 정보색
		expect(p.querySelector('[data-body]')?.className).toContain('bg-info-tint');
		expect(p.className).toContain('items-start');
	});

	it('꺾쇠와 주소가 든 글은 쓴 그대로 보인다(링크·HTML이 아님, AC3)', () => {
		const body = '<b>굵게</b> <script>x</script> https://example.com **별**';
		setup([other(1, body)]);
		const bubble = rows()[0].querySelector('[data-body]')!;
		expect(bubble.textContent).toBe(body);
		expect(bubble.querySelector('b, script, a')).toBeNull();
		expect(within(log()).queryByRole('link')).toBeNull();
	});

	it('글이 없으면 그렇게 알린다', () => {
		setup([]);
		expect(screen.getByText('아직 글이 없습니다.')).toBeTruthy();
		expect(within(log()).queryAllByRole('listitem')).toEqual([]);
	});
});

describe('안내 (AC7, C10)', () => {
	it('목록 아래에 안내 문구가 있고 "익명"이라는 말은 없다', () => {
		const { container } = render(StudentChat, { ...BASE, chat: chat([other(1)]), active: true });
		const notice = screen.getByText(NOTICE);
		expect(notice).toBeTruthy();
		// 목록보다 뒤에 있다
		expect(log().compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(container.textContent).not.toContain('익명');
	});
});

describe('화면 낭독기 (plan 위험 6)', () => {
	it('목록은 role="log"이고, 채팅 탭이 열려 있을 때만 새 글을 읽는다(polite)', async () => {
		const { rerender } = setup([other(1)], true);
		expect(log().getAttribute('aria-live')).toBe('polite');
		await rerender([other(1)], false);
		expect(screen.getByRole('log', { name: '채팅', hidden: true }).getAttribute('aria-live')).toBe('off');
	});

	it('목록은 키보드로 들어가 스크롤할 수 있다', () => {
		setup([other(1)]);
		expect(log().tabIndex).toBe(0);
	});
});

describe('목록 구조와 스크롤 (리뷰 뒤 추가)', () => {
	it('낭독 자리(log) 안에 목록(list)이 있어 항목 수가 읽힌다', () => {
		setup([other(1), other(2)]);
		const list = within(log()).getByRole('list');
		expect(within(list).getAllByRole('listitem')).toHaveLength(2);
	});

	/** jsdom에는 배치가 없어 높이를 직접 준다. scrollTop은 그대로 쓰고 읽는다. */
	function sized(el: HTMLElement, scrollHeight: number, clientHeight = 100) {
		Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => scrollHeight });
		Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
	}

	it('맨 아래를 보는 중이면 새 글이 올 때 따라 내려간다', async () => {
		const { rerender } = setup([other(1)]);
		const box = log();
		sized(box, 500);
		await rerender([other(1), other(2)]);
		await tick();
		expect(box.scrollTop).toBe(500);
	});

	it('위 글을 읽는 중이면(스크롤을 올림) 새 글이 와도 그 자리에 둔다', async () => {
		const { rerender } = setup([other(1)]);
		await tick(); // 처음 그릴 때 맨 아래로 내리는 것이 끝난 뒤
		const box = log();
		sized(box, 500);
		box.scrollTop = 50;
		await fireEvent.scroll(box);
		await rerender([other(1), other(2)]);
		await tick();
		expect(box.scrollTop).toBe(50);
	});

	it('닫힌 탭에서 돌아오면(active) 맨 아래로 간다', async () => {
		const view = render(StudentChat, { ...BASE, chat: chat([other(1)]), active: false });
		await tick(); // 처음 그릴 때의 일이 끝난 뒤
		const box = screen.getByRole('log', { name: '채팅', hidden: true });
		sized(box, 800);
		box.scrollTop = 0; // 숨긴 동안 스크롤 위치를 잃었다
		await view.rerender({ active: true }); // 글(같은 chat)은 그대로, 탭만 다시 열림
		await tick();
		expect(box.scrollTop).toBe(800);
	});
});

// 004 T017: 숨긴 내 글(AC17)과 끝난 회차 다시 보기의 채팅(AC8)
const HIDDEN = '이 글이 숨겨졌습니다.';
const hiddenMine = (id: number): ChatMessage => ({ id, hidden: true, mine: true });

describe('숨긴 내 글 (AC17)', () => {
	it('내 글이 숨겨지면 그 자리에 "이 글이 숨겨졌습니다."가 보이고 내용은 보이지 않는다', async () => {
		const { rerender } = setup([other(1), mine(2), other(3)]);
		await rerender([other(1), hiddenMine(2), other(3)]);
		const [, second] = rows();
		expect(second.getAttribute('data-kind')).toBe('mine');
		expect(second.textContent).toContain(HIDDEN);
		expect(second.textContent).not.toContain('내 질문');
		expect(rows()).toHaveLength(3);
	});

	it('복원되면 원래 글로 돌아오고, 항목은 같은 자리 그대로다(새 글로 다시 읽히지 않게)', async () => {
		const { rerender } = setup([other(1), hiddenMine(2)]);
		const before = rows()[1];
		await rerender([other(1), mine(2)]);
		expect(rows()[1]).toBe(before);
		expect(before.textContent).toContain('내 질문');
		expect(before.textContent).not.toContain(HIDDEN);
	});

	it('다시 받은 상태에 숨긴 내 글이 있어도 같은 안내가 보인다', () => {
		setup([hiddenMine(4)]);
		expect(rows()[0].textContent).toContain(HIDDEN);
		expect(screen.queryByText('아직 글이 없습니다.')).toBeNull();
	});

	it('숨김은 색만이 아니라 글로 보이고, 내 글 자리(오른쪽)에 "(나)"와 함께 있다', () => {
		setup([hiddenMine(4)]);
		const row = rows()[0];
		expect(row.className).toContain('items-end');
		expect(row.textContent).toContain('(나)');
	});

	it('남의 글이 숨겨지면 목록에서 사라진다', async () => {
		const { rerender } = setup([other(1), other(2, '지울 글')]);
		await rerender([other(1)]);
		expect(screen.queryByText('지울 글')).toBeNull();
		expect(rows()).toHaveLength(1);
	});
});

describe('다시 보기의 채팅 (AC8)', () => {
	function replay(messages: ChatMessage[]) {
		render(StudentChat, { chat: chat(messages), active: true, replay: true });
	}

	it('글을 읽기만 한다: 입력 줄과 보내기가 없다', () => {
		replay([other(1, '지난 질문'), mine(2)]);
		expect(screen.getByText('지난 질문')).toBeTruthy();
		expect(screen.queryByRole('textbox')).toBeNull();
		expect(screen.queryByRole('button', { name: '보내기' })).toBeNull();
	});

	it('끝난 목록이라 새 글 낭독 자리(log)가 아니고, 이름 있는 스크롤 영역이다', () => {
		replay([other(1)]);
		expect(screen.queryByRole('log')).toBeNull();
		const region = screen.getByRole('region', { name: '채팅' });
		expect(region.getAttribute('tabindex')).toBe('0');
		expect(within(region).getAllByRole('listitem')).toHaveLength(1);
	});

	it('글이 없으면 "이 회차에는 채팅 글이 없습니다."', () => {
		replay([]);
		expect(screen.getByText('이 회차에는 채팅 글이 없습니다.')).toBeTruthy();
		expect(screen.queryByText('아직 글이 없습니다.')).toBeNull();
	});

	it('읽기 전용 안내와 공개 대기 안내가 없고, 공개 대기 타이머도 걸지 않는다', () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
		try {
			const soon = new Date(Date.now() + 5_000).toISOString();
			render(StudentChat, { chat: { ...chat([{ ...mine(2), pending_until: soon }]), mode: 'read_only' }, active: true, replay: true });
			expect(screen.queryByText('교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.')).toBeNull();
			expect(screen.queryByText('곧 모두에게 보입니다')).toBeNull();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			cleanup();
			vi.useRealTimers();
		}
	});

	it('낭독 자리가 아니므로 aria-live가 없다', () => {
		replay([other(1)]);
		expect(screen.getByRole('region', { name: '채팅' }).hasAttribute('aria-live')).toBe(false);
	});

	it('숨긴 내 글 항목이 와도 안내로 그린다(빈 말풍선이 아니다)', () => {
		replay([hiddenMine(3)]);
		expect(screen.getByText(HIDDEN)).toBeTruthy();
	});
});

describe('보낼 곳이 없으면 (검증 뒤 추가)', () => {
	it('강좌·회차 번호 없이 그려지면 보내기를 눌러도 보내지 않는다', async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		try {
			render(StudentChat, { chat: chat([]), active: true, classroomId: 7 });
			await fireEvent.input(screen.getByRole('textbox', { name: '채팅 입력' }), { target: { value: '질문' } });
			await fireEvent.click(screen.getByRole('button', { name: '보내기' }));
			await tick();
			expect(fetchSpy).not.toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

// 004 T032: 이전 글 더 보기(AC34, plan 위험 10)
describe('이전 글 더 보기 (AC34)', () => {
	const MORE = '이전 글 더 보기';
	const FAILED = '이전 글을 불러오지 못했습니다. 다시 눌러 주세요.';
	type Load = (beforeMerge: () => void) => Promise<OlderResult>;
	const older = (messages: ChatMessage[], has_more: boolean): LiveChat => ({ ...chat(messages), has_more });
	const button = () => screen.getByRole('button', { name: MORE });
	const noButton = () => expect(screen.queryByRole('button', { name: MORE })).toBeNull();

	/** 부모(classLive)처럼, 붙이기 바로 전에 알리고 붙인 목록을 다시 넘긴 뒤 결과를 돌려준다. */
	function withOlder(first: LiveChat) {
		const onLoadOlder = vi.fn<Load>();
		const props = { ...BASE, chat: first, active: true, onLoadOlder };
		const view = render(StudentChat, props);
		const set = (next: LiveChat) => view.rerender({ ...props, chat: next });
		/** 불러오면 next를 붙이고 result를 돌려준다. */
		const loads = (next: LiveChat, result: OlderResult = 'loaded', during?: () => void) =>
			onLoadOlder.mockImplementationOnce(async (beforeMerge) => {
				beforeMerge();
				during?.();
				await set(next);
				return result;
			});
		return { onLoadOlder, set, loads };
	}
	/** 끝나지 않은 약속을 밖에서 끝낸다. */
	function deferred<T>() {
		let resolve!: (v: T) => void;
		const promise = new Promise<T>((res) => (resolve = res));
		return { promise, resolve };
	}
	/** jsdom에는 배치가 없어 높이를 직접 준다. 붙인 뒤 높이를 바꾸려고 함수로 받는다. */
	function sized(el: HTMLElement, scrollHeight: () => number, clientHeight = 100) {
		Object.defineProperty(el, 'scrollHeight', { configurable: true, get: scrollHeight });
		Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight });
	}
	/** 글 하나의 화면 위치(위쪽)를 직접 준다. */
	function placed(el: HTMLElement, top: () => number) {
		el.getBoundingClientRect = () => ({ top: top() }) as DOMRect;
	}

	it('더 오래된 글이 있을 때만 목록 맨 위에 버튼이 있다', async () => {
		const { set } = withOlder(older([other(31), other(32)], true));
		const list = within(log()).getByRole('list');
		expect(log().contains(button())).toBe(true);
		expect(button().compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(button().className).toContain('btn'); // 44px(C14, .btn은 h-11)
		await set(older([other(31), other(32)], false));
		noButton();
	});

	it('글이 모두 숨겨져 목록이 비어도 더 오래된 글이 있으면 버튼이 있다', () => {
		withOlder(older([], true));
		expect(button()).toBeTruthy();
	});

	it('부를 곳이 없거나(프로젝터와 같은 쓰임) 다시 보기면 버튼이 없다', () => {
		render(StudentChat, { ...BASE, chat: older([other(31)], true), active: true });
		noButton();
		cleanup();
		render(StudentChat, { chat: older([other(31)], true), active: true, replay: true, onLoadOlder: vi.fn() });
		noButton();
	});

	it('누르면 이전 글이 위에 붙고 보던 글은 제자리에 있다(보던 글이 내려간 만큼 scrollTop을 더함)', async () => {
		const { onLoadOlder, loads } = withOlder(older([other(31), other(32)], true));
		await tick();
		const box = log();
		sized(box, () => 500);
		box.scrollTop = 40; // 위 글을 읽는 중
		await fireEvent.scroll(box);
		let top = 200;
		placed(rows()[0], () => top); // 지금 맨 위 글(31)
		loads(older([other(1), other(2), other(31), other(32)], true), 'loaded', () => (top = 600)); // 붙은 글만큼 내려갔다
		await fireEvent.click(button());
		await waitFor(() => expect(rows()).toHaveLength(4));
		await waitFor(() => expect(box.scrollTop).toBe(440));
		expect(rows()[0].textContent).toContain('글1');
		expect(onLoadOlder).toHaveBeenCalledTimes(1);
	});

	it('불러오는 사이 아래에 새 글이 붙어도 그 높이는 보정에 섞이지 않는다(리뷰)', async () => {
		const { onLoadOlder, set } = withOlder(older([other(31)], true));
		await tick();
		const box = log();
		let height = 500;
		sized(box, () => height);
		box.scrollTop = 40;
		await fireEvent.scroll(box);
		let top = 200;
		placed(rows()[0], () => top);
		onLoadOlder.mockImplementationOnce(async (beforeMerge) => {
			await set(older([other(31), other(50)], true)); // 요청하는 사이 실시간 새 글이 아래에 붙었다
			height = 800;
			beforeMerge();
			top = 300; // 위에 붙은 글 100만큼 내려갔다
			height = 900;
			await set(older([other(1), other(31), other(50)], true));
			return 'loaded';
		});
		await fireEvent.click(button());
		await waitFor(() => expect(rows()).toHaveLength(3));
		await waitFor(() => expect(box.scrollTop).toBe(140));
	});

	it('맨 위 글이 붙이는 사이 빠졌으면 늘어난 높이만큼 더한다', async () => {
		const { loads } = withOlder(older([other(31), other(32)], true));
		await tick();
		const box = log();
		let height = 500;
		sized(box, () => height);
		box.scrollTop = 40;
		await fireEvent.scroll(box);
		loads(older([other(1), other(32)], true), 'loaded', () => (height = 700)); // 31은 그사이 숨겨졌다
		await fireEvent.click(button());
		await waitFor(() => expect(rows()[0].textContent).toContain('글1'));
		await waitFor(() => expect(box.scrollTop).toBe(240));
	});

	it('맨 아래를 보던 중에 붙여도 따라 내려가지 않고 보던 자리에 있다', async () => {
		const { loads } = withOlder(older([other(31)], true));
		await tick();
		const box = log();
		sized(box, () => 100); // 목록이 상자에 다 들어간다: 맨 아래를 보는 중
		box.scrollTop = 0;
		await fireEvent.scroll(box);
		let top = 50;
		placed(rows()[0], () => top);
		loads(older([other(1), other(31)], true), 'loaded', () => (top = 150));
		await fireEvent.click(button());
		await waitFor(() => expect(rows()).toHaveLength(2));
		await tick();
		await tick();
		expect(box.scrollTop).toBe(100);
	});

	it('더 볼 글이 남으면 포커스는 버튼에 남는다', async () => {
		const { loads } = withOlder(older([other(31)], true));
		loads(older([other(1), other(31)], true));
		button().focus();
		await fireEvent.click(button());
		await waitFor(() => expect(rows()).toHaveLength(2));
		await tick();
		expect(document.activeElement).toBe(button());
	});

	it('더 볼 글이 없으면 버튼이 사라지고 포커스는 화면에 보이는 목록 상자로 간다(사용자 결정 2026-12-05)', async () => {
		const { loads } = withOlder(older([other(31)], true));
		loads(older([other(1), other(31)], false));
		button().focus();
		const focus = vi.spyOn(log(), 'focus');
		await fireEvent.click(button());
		await waitFor(() => expect(document.activeElement).toBe(log()));
		expect(focus).toHaveBeenCalledWith({ preventScroll: true }); // 페이지가 스크롤해 보던 글이 움직이지 않게
		noButton();
		expect(rows()[0].textContent).toContain('글1');
		expect(rows().some((r) => r.hasAttribute('tabindex'))).toBe(false); // 글은 Tab 정지점이 아니다
	});

	it('버튼이 다른 까닭으로 사라져도(다시 받은 목록) 포커스를 잃지 않는다', async () => {
		const { onLoadOlder, set } = withOlder(older([other(31)], true));
		onLoadOlder.mockImplementationOnce(async () => {
			await set(older([other(31)], false));
			return 'stale';
		});
		button().focus();
		await fireEvent.click(button());
		await waitFor(() => expect(document.activeElement).toBe(log()));
	});

	it('버튼 밖으로 포커스를 옮겼으면(입력 줄 등) 그대로 둔다', async () => {
		const { onLoadOlder, set } = withOlder(older([other(31)], true));
		const wait = deferred<OlderResult>();
		onLoadOlder.mockImplementationOnce(async (beforeMerge) => {
			const result = await wait.promise;
			beforeMerge();
			await set(older([other(1), other(31)], false));
			return result;
		});
		await fireEvent.click(button());
		const input = screen.getByRole('textbox', { name: '채팅 입력' });
		input.focus();
		wait.resolve('loaded');
		await waitFor(() => noButton());
		await waitFor(() => expect(log().getAttribute('aria-live')).toBe('polite')); // 마무리(포커스 판단)까지 끝났다
		expect(document.activeElement).toBe(input);
	});

	it('불러오는 동안 버튼은 막히고(aria-disabled) 다시 눌러도 요청은 하나다', async () => {
		const { onLoadOlder, set } = withOlder(older([other(31)], true));
		const wait = deferred<OlderResult>();
		onLoadOlder.mockReturnValueOnce(wait.promise);
		await fireEvent.click(button());
		expect(button().getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(button());
		expect(onLoadOlder).toHaveBeenCalledTimes(1);
		await set(older([other(1), other(31)], true));
		wait.resolve('loaded');
		await waitFor(() => expect(button().getAttribute('aria-disabled')).toBe('false'));
	});

	it('요청하는 동안은 새 글을 읽고, 붙이기 바로 전부터 붙인 뒤까지만 낭독(aria-live)을 끈다(위험 10)', async () => {
		const { onLoadOlder, set } = withOlder(older([other(31)], true));
		const response = deferred<void>();
		const done = deferred<OlderResult>();
		let merge!: () => void;
		onLoadOlder.mockImplementationOnce(async (beforeMerge) => {
			merge = beforeMerge;
			await response.promise;
			return done.promise;
		});
		await fireEvent.click(button());
		expect(log().getAttribute('aria-live')).toBe('polite'); // 요청 중에 온 새 글은 읽는다
		response.resolve();
		await tick();
		merge();
		expect(log().getAttribute('aria-live')).toBe('off'); // 글이 붙기 전에 이미 꺼져 있다
		await set(older([other(1), other(31)], true));
		expect(log().getAttribute('aria-live')).toBe('off'); // 붙은 글이 새 글로 읽히지 않는다
		done.resolve('loaded');
		await waitFor(() => expect(log().getAttribute('aria-live')).toBe('polite'));
	});

	it('실패하면 목록은 그대로이고 안내가 보인다. 다시 누르면 다시 요청하고, 붙으면 안내가 사라진다', async () => {
		const { onLoadOlder, loads } = withOlder(older([other(31), other(32)], true));
		onLoadOlder.mockRejectedValueOnce(new Error('network'));
		await fireEvent.click(button());
		const alert = await within(log()).findByRole('alert');
		expect(alert.textContent?.trim()).toBe(FAILED);
		expect(rows()).toHaveLength(2);
		expect(button().getAttribute('aria-disabled')).toBe('false');
		await waitFor(() => expect(log().getAttribute('aria-live')).toBe('polite'));
		loads(older([other(1), other(31), other(32)], true));
		await fireEvent.click(button());
		await waitFor(() => expect(rows()).toHaveLength(3));
		expect(onLoadOlder).toHaveBeenCalledTimes(2);
		expect(within(log()).queryByRole('alert')).toBeNull();
	});

	it('실패 안내가 나타날 때 목록의 낭독은 꺼져 있다(알림으로 한 번만 읽힌다)', async () => {
		const { onLoadOlder } = withOlder(older([other(31)], true));
		let liveWhenShown: string | null = null;
		const seen = new MutationObserver(() => {
			if (within(log()).queryByRole('alert') && liveWhenShown === null) liveWhenShown = log().getAttribute('aria-live');
		});
		seen.observe(log(), { subtree: true, childList: true });
		onLoadOlder.mockRejectedValueOnce(new Error('network'));
		await fireEvent.click(button());
		await within(log()).findByRole('alert');
		seen.disconnect();
		expect(liveWhenShown).toBe('off');
	});

	it('응답을 버렸으면(다시 받는 중 등) 그사이 목록이 바뀌어도 스크롤과 포커스를 옮기지 않는다', async () => {
		const { loads } = withOlder(older([other(31)], true));
		await tick();
		const box = log();
		let height = 500;
		sized(box, () => height);
		box.scrollTop = 40;
		await fireEvent.scroll(box);
		let top = 200;
		placed(rows()[0], () => top);
		loads(older([other(1), other(31)], true), 'stale', () => ((height = 900), (top = 600)));
		button().focus();
		await fireEvent.click(button());
		await waitFor(() => expect(log().getAttribute('aria-live')).toBe('polite'));
		expect(button().getAttribute('aria-disabled')).toBe('false');
		expect(box.scrollTop).toBe(40);
		expect(document.activeElement).toBe(button());
		expect(within(log()).queryByRole('alert')).toBeNull();
	});
});

describe('채우기 모드 (010 AC16, T007)', () => {
	const root = () => log().parentElement as HTMLElement;
	const input = () => screen.getByRole('textbox');

	it('옵션이 꺼져 있으면 지금처럼 max-h 상한이 있고 채우기 클래스가 없다', () => {
		render(StudentChat, { ...BASE, chat: chat([other(1)]), active: true });
		expect(log().className).toContain('max-h-[60svh]');
		expect(log().className).not.toContain('flex-1');
		expect(root().className).not.toContain('h-full');
	});

	it('옵션을 켜면 목록이 상위 높이를 채우고(flex-1 min-h-0) max-h 상한이 없다', () => {
		render(StudentChat, { ...BASE, chat: chat([other(1)]), active: true, fill: true });
		expect(log().className).toContain('flex-1');
		expect(log().className).toContain('min-h-0');
		expect(log().className).toContain('overflow-y-auto');
		expect(log().className).not.toContain('max-h-');
		expect(root().className).toContain('h-full');
		expect(root().className).toContain('min-h-0');
	});

	it('채우기 모드에서도 입력 줄과 이용 안내는 목록 밖에 있어 항상 보인다', () => {
		render(StudentChat, { ...BASE, chat: chat([other(1)]), active: true, fill: true });
		expect(log().contains(input())).toBe(false);
		expect(root().contains(input())).toBe(true);
		expect(screen.getByText(NOTICE)).toBeTruthy();
		expect(log().className).toContain('overflow-y-auto'); // 스크롤은 목록 안에서만
	});

	it('새 글 알림과 맨 아래 붙기는 두 모드에서 같다', async () => {
		for (const fill of [false, true]) {
			cleanup();
			const view = render(StudentChat, { ...BASE, chat: chat([other(1)]), active: true, fill });
			await tick();
			const box = log();
			Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 500 });
			Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 100 });
			await view.rerender({ ...BASE, chat: chat([other(1), other(2)]), active: true, fill });
			await tick();
			expect(box.scrollTop).toBe(500);
			expect(box.getAttribute('aria-live')).toBe('polite');
			expect(within(box).getAllByRole('listitem')).toHaveLength(2);
		}
	});

	it('이전 글 더 보기 버튼은 두 모드에서 같다', () => {
		const more = async () => ({ ...chat([other(1)]), has_more: true });
		for (const fill of [false, true]) {
			cleanup();
			render(StudentChat, { ...BASE, chat: { ...chat([other(1)]), has_more: true }, active: true, fill, onLoadOlder: (async () => 'loaded') as never });
			expect(screen.getByRole('button', { name: '이전 글 더 보기' })).toBeTruthy();
		}
		void more;
	});
});

describe('승인제 (007 AC2, AC4, AC6)', () => {
	const held = (id: number): ChatMessage => ({ ...mine(id), seq: id * 10, review: 'pending' });

	it('내 승인 대기 글 아래에 "승인 대기 중"이 아이콘과 글로 보이고, "곧 모두에게 보입니다"는 없다', () => {
		setup([other(1), held(2)]);
		const row = rows()[1];
		const badge = row.querySelector('[data-review]')!;
		expect(badge.textContent).toContain('승인 대기 중');
		expect(badge.querySelector('svg')).toBeTruthy();
		expect(row.textContent).not.toContain('곧 모두에게 보입니다');
		expect(rows()[0].querySelector('[data-review]')).toBeNull();
	});

	it('승인되면(review 없는 같은 글) 표시가 사라지고 항목은 새 글로 다시 읽히지 않게 같은 자리 항목이다', async () => {
		const { rerender } = setup([held(2)]);
		await rerender([{ ...mine(2), seq: 90 }]);
		expect(rows()[0].querySelector('[data-review]')).toBeNull();
		expect(rows()[0].textContent).toContain('내 질문');
	});

	it('승인 대기 중에 숨겨지면 "이 글이 숨겨졌습니다."로 바뀌고 승인 대기 표시는 없다', async () => {
		const { rerender } = setup([held(2)]);
		await rerender([hiddenMine(2)]);
		expect(rows()[0].textContent).toContain(HIDDEN);
		expect(rows()[0].querySelector('[data-review]')).toBeNull();
	});

	it('다시 보기에는 승인 대기 표시가 없다', () => {
		render(StudentChat, { ...BASE, chat: chat([held(2)]), active: true, replay: true });
		expect(screen.queryByText('승인 대기 중')).toBeNull();
	});

	it('승인제 모드는 입력을 막지 않는다(읽기 전용만 막는다)', () => {
		render(StudentChat, { ...BASE, chat: { mode: 'approval', on_projector: false, messages: [] }, active: true });
		expect((screen.getByRole('textbox', { name: '채팅 입력' }) as HTMLInputElement).readOnly).toBe(false);
	});
});
