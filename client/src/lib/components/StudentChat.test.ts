// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChatMessage, LiveChat } from '#lib/chat.js';
import { clockTime } from '#lib/time.js';
import StudentChat from './StudentChat.svelte';

const NOTICE =
	'다른 학생에게는 닉네임으로만 보입니다. 교수님은 심각한 사안에 한해 사유를 기록하고 작성자를 확인할 수 있습니다. 채팅 내용은 참여 점수에 반영되지 않고 공개되지 않습니다.';
const at = (m: number) => `2026-03-04T05:${String(m).padStart(2, '0')}:00+00:00`;
const other = (id: number, body = `글${id}`): ChatMessage => ({ id, author: 'student', nickname: '조용한 구름', body, at: at(id) });
const mine = (id: number): ChatMessage => ({ ...other(id, '내 질문'), nickname: '느긋한 고래', mine: true });
const prof = (id: number): ChatMessage => ({ id, author: 'professor', body: '교수 공지', at: at(id) });
const BASE = { classroomId: 7, sessionId: 5 };
const chat = (messages: ChatMessage[]): LiveChat => ({ read_only: false, on_projector: false, messages });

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

	it('내용 없는 항목(숨긴 내 글)은 이 화면에서 그리지 않는다(T017에서 안내)', () => {
		setup([other(1), { id: 2, hidden: true, mine: true }]);
		expect(rows()).toHaveLength(1);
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
