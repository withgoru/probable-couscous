// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, LiveChat } from '#lib/chat.js';

// 글 목록 컴포넌트가 부르는 API는 이 시험에서 쓰지 않는다
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), approveChat: vi.fn(), hideChat: vi.fn(), restoreChat: vi.fn(), postChat: vi.fn() }));

import AssistantBadge from './AssistantBadge.svelte';
import ProfessorChat from './ProfessorChat.svelte';
import ProjectorChat from './ProjectorChat.svelte';
import StudentChat from './StudentChat.svelte';

// 007 T023(AC27, AC31): 조교가 쓴 글은 "조교" 이름과 아이콘 배지로 보인다. 색만이 아니고, 조교가 여럿이어도 모두 "조교"다.
const at = (m: number) => `2026-03-04T05:${String(m).padStart(2, '0')}:00+00:00`;
const ta = (id: number, body = '조교 안내'): ChatMessage => ({ id, seq: id, author: 'assistant', body, at: at(id) });
const kid = (id: number, body = '학생 글'): ChatMessage => ({ id, seq: id, author: 'student', nickname: '조용한 구름', body, at: at(id), hidden: false });
const boss = (id: number): ChatMessage => ({ id, seq: id, author: 'professor', body: '교수 공지', at: at(id) });
const chat = (messages: ChatMessage[]): LiveChat => ({ mode: 'free', on_projector: true, messages, server_now: at(59) });
afterEach(cleanup);

describe('AssistantBadge', () => {
	it('"조교" 글자와 아이콘을 함께 그린다(색만으로 전하지 않는다)', () => {
		const { container } = render(AssistantBadge);
		const badge = container.querySelector('[data-assistant-badge]') as HTMLElement;
		expect(badge.textContent?.trim()).toBe('조교');
		expect(badge.querySelector('svg')).not.toBeNull();
		expect(badge.className).toContain('badge-success');
	});
});

describe('학생 채팅(StudentChat)', () => {
	const setup = (messages: ChatMessage[], replay = false) => render(StudentChat, { classroomId: 7, sessionId: 5, chat: chat(messages), active: true, replay });
	const rows = () => within(screen.getByRole('log', { name: '채팅' })).getAllByRole('listitem');

	it('조교 글은 "조교" 배지로, 교수·학생 글과 다르게 보인다(닉네임·번호 없음)', () => {
		setup([kid(1), ta(2), boss(3)]);
		const [student, assistant, professor] = rows();
		expect(assistant.getAttribute('data-kind')).toBe('assistant');
		expect(assistant.querySelector('[data-assistant-badge]')?.textContent?.trim()).toBe('조교');
		expect(assistant.textContent).toContain('조교 안내');
		expect(assistant.textContent).not.toContain('조용한 구름');
		expect(student.getAttribute('data-kind')).toBe('other');
		expect(student.querySelector('[data-assistant-badge]')).toBeNull();
		expect(professor.getAttribute('data-kind')).toBe('professor');
		expect(professor.querySelector('[data-assistant-badge]')).toBeNull();
		const bubble = (row: HTMLElement) => row.querySelector('[data-body]')?.className;
		expect(new Set([bubble(student), bubble(assistant), bubble(professor)]).size).toBe(3); // 말풍선 모양도 셋이 다르다
	});

	it('조교가 여럿이어도 모두 같은 "조교"다', () => {
		setup([ta(1, '하나'), ta(2, '둘')]);
		expect(rows().map((r) => r.querySelector('[data-assistant-badge]')?.textContent?.trim())).toEqual(['조교', '조교']);
	});

	it('끝난 회차 다시 보기에서도 같다', () => {
		setup([ta(1)], true);
		const [row] = screen.getAllByRole('listitem');
		expect(row.querySelector('[data-assistant-badge]')).not.toBeNull();
	});

	it('시각은 그대로 보인다', () => {
		setup([ta(2)]);
		expect(rows()[0].querySelector('time')?.getAttribute('datetime')).toBe(at(2));
	});
});

describe('프로젝터 채팅(ProjectorChat)', () => {
	it('조교 글은 "조교" 배지와 성공색 카드로 보인다', () => {
		const { container } = render(ProjectorChat, { chat: chat([kid(1), ta(2)]) });
		const cards = [...container.querySelectorAll('li')];
		expect(cards.map((c) => c.getAttribute('data-kind'))).toEqual(['student', 'assistant']);
		expect(cards[1].querySelector('[data-assistant-badge]')?.textContent?.trim()).toBe('조교');
		expect(cards[1].className).toContain('border-success/40');
		expect(cards[1].textContent).toContain('조교 안내');
		expect(cards[0].querySelector('[data-assistant-badge]')).toBeNull();
	});
});

describe('교수·조교 운영 채팅(ProfessorChat)', () => {
	const setup = (messages: ChatMessage[]) =>
		render(ProfessorChat, { chat: chat(messages), active: true, classroomId: 7, sessionId: 3, onPosted: vi.fn(), offline: false, offlineNotice: 'x' });

	it('조교 글은 "조교" 배지로 보이고 숨김·승인 단추가 없다(조교 글은 숨길 수 없다)', () => {
		setup([kid(1), ta(2)]);
		const rows = within(screen.getByRole('log', { name: '채팅' })).getAllByRole('listitem');
		expect(rows[1].getAttribute('data-kind')).toBe('assistant');
		expect(rows[1].querySelector('[data-assistant-badge]')?.textContent?.trim()).toBe('조교');
		expect(rows[1].querySelector('[data-moderate]')).toBeNull();
		expect(rows[1].querySelector('[data-approve]')).toBeNull();
		expect(rows[0].querySelector('[data-moderate]')).not.toBeNull(); // 학생 글은 그대로 숨길 수 있다
	});
});
