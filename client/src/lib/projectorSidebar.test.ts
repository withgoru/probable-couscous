import { describe, expect, it } from 'vitest';
import type { LiveState } from '#lib/classLive.js';
import { INITIAL_SIDEBAR, nextSidebar, sidebarInput, toggleSidebar, type SidebarInput } from './projectorSidebar.js';

const NONE: SidebarInput = { quiz: null, chat: false };
const Q1: SidebarInput = { quiz: '1:false', chat: false };
const Q1_CLOSED_SAME: SidebarInput = { quiz: '1:false', chat: false };
const Q1_RESULT: SidebarInput = { quiz: '1:true', chat: false };
const Q2: SidebarInput = { quiz: '2:false', chat: false };
const CHAT: SidebarInput = { quiz: null, chat: true };

const run = (...inputs: SidebarInput[]) => inputs.reduce(nextSidebar, INITIAL_SIDEBAR);

describe('사이드바 나타남과 숨음 (AC6, AC7)', () => {
	it('처음에는 숨어 있다', () => {
		expect(INITIAL_SIDEBAR.visible).toBe(false);
		expect(run(NONE).visible).toBe(false);
	});
	it('내용이 생기면 나타나고 모두 없어지면 다시 숨는다', () => {
		expect(run(NONE, Q1).visible).toBe(true);
		expect(run(NONE, Q1, NONE).visible).toBe(false);
		expect(run(NONE, CHAT).visible).toBe(true);
		expect(run(NONE, CHAT, NONE).visible).toBe(false);
	});
	it('퀴즈와 채팅이 함께 있으면 하나가 없어져도 보인다', () => {
		const both: SidebarInput = { quiz: '1:false', chat: true };
		expect(run(NONE, both, CHAT).visible).toBe(true);
		expect(run(NONE, both, Q1).visible).toBe(true);
	});
	it('출석은 입력이 아니다: 퀴즈·채팅이 없으면 출석을 받아도 숨어 있다 (AC4)', () => {
		const live = { attendance: { window: { open: true } } } as unknown as LiveState;
		expect(sidebarInput(live)).toEqual(NONE);
	});
});

describe('액션 판정 (AC6, AC8)', () => {
	it('마감(open→closed)은 액션이 아니다: 직접 숨긴 뒤 마감해도 나타나지 않는다', () => {
		const s = toggleSidebar(run(NONE, Q1));
		expect(s.visible).toBe(false);
		expect(nextSidebar(s, Q1_CLOSED_SAME).visible).toBe(false);
	});
	it('결과 보이기((id, result_shown)이 바뀜)와 다른 퀴즈 열기는 액션이다', () => {
		const hidden = toggleSidebar(run(NONE, Q1));
		expect(nextSidebar(hidden, Q1_RESULT).visible).toBe(true);
		expect(nextSidebar(hidden, Q2).visible).toBe(true);
	});
	it('채팅 표시 꺼짐→켜짐은 액션이다', () => {
		const hidden = toggleSidebar(run(NONE, CHAT));
		expect(nextSidebar(hidden, NONE).visible).toBe(false);
		expect(nextSidebar(nextSidebar(hidden, NONE), CHAT).visible).toBe(true);
	});
	it('채팅이 켜진 채 새 글이 와도(같은 입력) 액션이 아니다', () => {
		const hidden = toggleSidebar(run(NONE, CHAT));
		expect(nextSidebar(hidden, CHAT).visible).toBe(false);
		expect(nextSidebar(hidden, CHAT)).toEqual(hidden);
	});
	it('채팅이 켜진 채 퀴즈가 열리면 액션이다', () => {
		const hidden = toggleSidebar(run(NONE, CHAT));
		expect(nextSidebar(hidden, { quiz: '1:false', chat: true }).visible).toBe(true);
	});
	it('채팅이 켜진 채 퀴즈를 내리면 액션이 아니다', () => {
		const both = run(NONE, { quiz: '1:false', chat: true });
		const hidden = toggleSidebar(both);
		expect(nextSidebar(hidden, CHAT).visible).toBe(false);
	});
});

describe('직접 숨김과 보이기 (AC9, AC10)', () => {
	it('직접 숨긴 뒤에는 내용이 모두 없어질 때까지 다시 나타나지 않는다', () => {
		const s = toggleSidebar(run(NONE, Q1));
		expect(s.visible).toBe(false);
		expect(nextSidebar(s, Q1).visible).toBe(false);
	});
	it('내용이 모두 없어지면 직접 숨김이 풀려 다음 내용이 나타난다', () => {
		const s = run(NONE, Q1);
		const after = nextSidebar(nextSidebar(toggleSidebar(s), NONE), Q1);
		expect(after.visible).toBe(true);
	});
	it('직접 보이기는 내용이 있을 때 된다', () => {
		const hidden = toggleSidebar(run(NONE, Q1));
		const shown = toggleSidebar(hidden);
		expect(shown.visible).toBe(true);
		expect(toggleSidebar(shown).visible).toBe(false);
	});
	it('보이기 뒤 다시 숨기면 같은 내용으로는 나타나지 않는다', () => {
		const s = toggleSidebar(toggleSidebar(toggleSidebar(run(NONE, Q1))));
		expect(nextSidebar(s, Q1).visible).toBe(false);
	});
	it('내용이 없으면 조작이 무시된다(상태가 바뀌지 않는다)', () => {
		const s = run(NONE);
		expect(toggleSidebar(s)).toBe(s);
		const gone = run(NONE, Q1, NONE);
		expect(toggleSidebar(gone)).toBe(gone);
	});
	it('내용이 없을 때 눌러도 다음 내용은 나타난다', () => {
		expect(nextSidebar(toggleSidebar(run(NONE)), Q1).visible).toBe(true);
	});
});

describe('처음 불러옴과 재연결 (AC12, AC14)', () => {
	it('처음 불러온 상태에 내용이 있으면 나타난다', () => {
		expect(run(Q1).visible).toBe(true);
		expect(run(CHAT).visible).toBe(true);
	});
	it('재연결 때 같은 내용이면 직접 숨김이 유지된다', () => {
		const hidden = toggleSidebar(run(Q1));
		expect(nextSidebar(hidden, Q1).visible).toBe(false);
	});
	it('재연결 때 보이던 사이드바는 그대로 보인다', () => {
		const s = run(Q1);
		expect(nextSidebar(s, Q1)).toEqual(s);
	});
	it('재연결 때 내용이 달라졌으면 새 액션으로 나타난다', () => {
		const hidden = toggleSidebar(run(Q1));
		expect(nextSidebar(hidden, Q2).visible).toBe(true);
	});
});

describe('sidebarInput: 수업 상태에서 입력을 뽑는다', () => {
	const live = (extra: Partial<LiveState>) => extra as LiveState;
	it('상태가 없거나 퀴즈·채팅이 없으면 비어 있다', () => {
		expect(sidebarInput(null)).toEqual(NONE);
		expect(sidebarInput(live({}))).toEqual(NONE);
	});
	it('프로젝터가 받는 퀴즈 shown과 채팅 표시를 읽는다', () => {
		const state = live({
			quiz: { shown: { id: 3, result_shown: true } as never },
			chat: { read_only: false, on_projector: true, messages: [] }
		});
		expect(sidebarInput(state)).toEqual({ quiz: '3:true', chat: true });
	});
	it('채팅 표시가 꺼져 있으면 채팅은 내용이 아니다(글이 있어도)', () => {
		const state = live({ chat: { read_only: false, on_projector: false, messages: [{ id: 1 }] as never } });
		expect(sidebarInput(state).chat).toBe(false);
	});
	it('채팅을 켠 동안은 글이 없어도 내용이다 (AC7)', () => {
		const state = live({ chat: { read_only: false, on_projector: true, messages: [] } });
		expect(sidebarInput(state).chat).toBe(true);
	});
	it('교수 모양의 퀴즈 상태(quizzes)는 shown을 같은 방식으로 읽는다', () => {
		const state = live({ quiz: { quizzes: [], shown: { id: 4, result_shown: false }, connected: 0 } });
		expect(sidebarInput(state).quiz).toBe('4:false');
	});
	it('응답 인원 변화는 입력을 바꾸지 않는다', () => {
		const a = live({ quiz: { shown: { id: 3, result_shown: false, count: 1 } as never } });
		const b = live({ quiz: { shown: { id: 3, result_shown: false, count: 9 } as never } });
		expect(sidebarInput(a)).toEqual(sidebarInput(b));
	});
});
