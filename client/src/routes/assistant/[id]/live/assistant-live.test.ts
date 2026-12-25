// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '#lib/chat.js';
import { createFakeRoom, liveStateOf, snapshotOf } from '#lib/testing/fakeRoom.svelte.js';

const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()) }));
vi.mock('$app/navigation', () => nav);

import Page from './+page.svelte';

// 007 AC24~AC25, AC30~AC31, T026: 조교 수업 화면(/assistant/[id]/live)
const NOW = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();
const student = (id: number, body: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
	id,
	author: 'student',
	nickname: '조용한 구름',
	body,
	at: iso(NOW),
	hidden: false,
	...over
});
const openAttendance = { window: { open: true, opened_at: iso(NOW), closes_at: iso(NOW + 600_000), closed_at: null }, present: 36, roster: 42, pending: 2 };
const running = (over: Record<string, unknown> = {}) => snapshotOf({ liveSessionId: 5, state: liveStateOf({ attendance: openAttendance, ...over }) });
const show = (fake: ReturnType<typeof createFakeRoom>) => render(Page, { context: fake.context } as never);
const fetchSpy = vi.fn();

beforeEach(() => {
	nav.goto.mockClear();
	fetchSpy.mockReset();
	fetchSpy.mockRejectedValue(new Error('시험 중 요청 금지'));
	vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('수업 화면 구성 (AC25)', () => {
	it('회차 이름·"조교 화면" 표시와 출석 N / M·5분 연장·출석 마감이 있다. 출석코드 상자는 없다', () => {
		show(createFakeRoom(7, running()));
		expect(screen.getByRole('heading', { level: 1, name: '12주차' })).toBeTruthy();
		expect(screen.getByText('조교 화면')).toBeTruthy();
		expect(screen.getByText('출석 36 / 42')).toBeTruthy();
		expect(screen.getByRole('button', { name: '5분 연장' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '출석 마감' })).toBeTruthy();
		expect(screen.queryByRole('region', { name: '출석코드' })).toBeNull();
		expect(screen.queryByTestId('attendance-code')).toBeNull();
	});

	it('출석을 마감한 회차에는 출석 다시 받기가 있다', () => {
		show(createFakeRoom(7, running({ attendance: { ...openAttendance, window: { ...openAttendance.window, open: false, closed_at: iso(NOW) } } })));
		expect(screen.getByText('출석 마감 · 출석 36 / 42')).toBeTruthy();
		expect(screen.getByRole('button', { name: '출석 다시 받기' })).toBeTruthy();
	});

	it('채팅 모드 3단과 프로젝터에 채팅 표시 스위치가 있다', () => {
		show(createFakeRoom(7, running()));
		const group = screen.getByRole('radiogroup', { name: '채팅 모드' });
		expect(within(group).getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual(['자유', '승인제', '읽기 전용']);
		expect(screen.getByRole('switch', { name: '프로젝터에 채팅 표시' })).toBeTruthy();
	});

	it('수기 출석 요청 N이 있고 지난·진행 중 회차의 출석 현황 링크가 있다', () => {
		show(createFakeRoom(7, running()));
		expect(screen.getByRole('button', { name: /수기 출석 요청 2/ })).toBeTruthy();
		expect(screen.getByRole('link', { name: '출석 현황' }).getAttribute('href')).toBe('/assistant/7/sessions/5');
	});

	it('탭은 채팅 N · 퀴즈 · 메시지·자료 보내기이고 처음은 채팅이며 "조교" 글쓰기 입력이 있다', () => {
		show(createFakeRoom(7, running({ chat: { mode: 'free', on_projector: false, server_now: iso(NOW), messages: [student(1, '질문')] } })));
		const tabs = screen.getAllByRole('tab').map((t) => t.textContent?.replace(/\s+/g, ' ').trim());
		expect(tabs).toEqual(['채팅 1', '퀴즈', '메시지·자료 보내기']);
		expect(screen.getByRole('tab', { name: /^채팅/ }).getAttribute('aria-selected')).toBe('true');
		expect(screen.getByRole('textbox', { name: '채팅 입력' })).toBeTruthy();
	});

	it('퀴즈 탭: 준비된 퀴즈를 열 수 있고 만들기·고치기는 없다', async () => {
		const quizzes = [{ id: 1, kind: 'short', prompt: '무엇인가', state: 'ready', choices: null, result: null }];
		show(createFakeRoom(7, running({ quiz: { quizzes, shown: null, connected: 3 } })));
		await fireEvent.click(screen.getByRole('tab', { name: '퀴즈' }));
		expect(await screen.findByRole('button', { name: '열기' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: /만들기|고치기|수정|삭제/ })).toBeNull();
	});

	it('자료 탭: 보내기 칸이 있다', async () => {
		show(createFakeRoom(7, running()));
		await fireEvent.click(screen.getByRole('tab', { name: '메시지·자료 보내기' }));
		expect(await screen.findByRole('button', { name: '학생에게 보내기' })).toBeTruthy();
	});
});

describe('교수 전용은 어디에도 없다 (AC28, C9, C16)', () => {
	it('슬라이드·수업 시작/종료·프로젝터 열기·초대 링크·작성자 확인·로그아웃이 없다', () => {
		const { container } = show(createFakeRoom(7, running()));
		for (const name of [/수업 종료/, /수업 시작/, /프로젝터 화면 열기/, /초대/, /작성자 확인|신원 조회/, /로그아웃|나가기/, /더보기/, /다음|이전/])
			expect(screen.queryByRole('button', { name }), String(name)).toBeNull();
		expect(container.querySelector('iframe')).toBeNull();
		expect(container.textContent).not.toMatch(/관리 페이지|발표자 노트|슬라이드/);
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
		for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^\/assistant\//);
	});

	it('화면을 열기만 해서는 서버에 아무것도 부르지 않는다(연결은 레이아웃이 한다)', async () => {
		show(createFakeRoom(7, running()));
		await act(() => Promise.resolve());
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('교수 키보드(슬라이드 넘기기 화살표·Space)에 반응하지 않는다', async () => {
		show(createFakeRoom(7, running()));
		await fireEvent.keyDown(window, { key: 'ArrowRight' });
		await fireEvent.keyDown(window, { key: ' ' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('수업 시작·종료에 따른 이동 (AC24)', () => {
	it('아직 불러오지 못했으면 이동하지도 않고 "불러오는 중"을 보인다', () => {
		show(createFakeRoom(7, snapshotOf({ loaded: false })));
		expect(screen.getByText('수업을 불러오는 중…')).toBeTruthy();
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('진행 중인 수업이 없으면 대기 화면으로 돌아간다', async () => {
		show(createFakeRoom(7, snapshotOf()));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7', { replaceState: true }));
	});

	it('수업이 끝나면 운영 조작이 사라지고 대기 화면으로 돌아간다', async () => {
		const fake = createFakeRoom(7, running());
		show(fake);
		expect(nav.goto).not.toHaveBeenCalled();
		fake.set(snapshotOf({ endedSessionIds: [5] }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7', { replaceState: true }));
		expect(screen.queryByRole('button', { name: '출석 마감' })).toBeNull();
	});

	it('불러오기에 실패하면 이유와 자동 재시도를 알린다', () => {
		show(createFakeRoom(7, snapshotOf({ loaded: false, loadError: '불러오지 못했습니다.' })));
		expect(screen.getByRole('alert').textContent).toContain('불러오지 못했습니다.');
	});
});

describe('연결이 끊긴 동안 (C12)', () => {
	it('안내가 보이고 조작은 흐려진다', () => {
		show(createFakeRoom(7, { ...running(), status: 'reconnecting' }));
		expect(screen.getByText('연결이 끊겼습니다. 다시 연결하는 중…')).toBeTruthy();
		expect((screen.getByRole('button', { name: '5분 연장' }) as HTMLButtonElement).disabled).toBe(true);
	});
});

describe('대기 N 배지 (AC11, AC31)', () => {
	const pending = (n: number) => Array.from({ length: n }, (_, i) => student(i + 1, `글${i + 1}`, { review: 'pending' }));
	const chatOf = (messages: ChatMessage[]) => ({ chat: { mode: 'approval', on_projector: false, server_now: iso(NOW), messages } });
	const badge = () => document.querySelector('[data-pending-badge]');
	const notice = () => document.querySelector('[data-pending-notice]')!.textContent;
	const goAway = () => fireEvent.click(screen.getByRole('tab', { name: '퀴즈' }));

	it('채팅 탭을 보는 동안에는 배지가 없고, 다른 탭을 보면 대기 글 수가 아이콘과 글로 보인다', async () => {
		show(createFakeRoom(7, running(chatOf(pending(2)))));
		expect(badge()).toBeNull();
		await goAway();
		expect(badge()?.textContent?.replace(/\s+/g, ' ').trim()).toBe('대기 2');
		expect(badge()?.querySelector('svg')).toBeTruthy();
		expect(badge()?.getAttribute('aria-live')).toBe('off');
	});

	it('대기 글이 0건이면 배지가 없다. 숨긴 대기 글은 세지 않는다', async () => {
		show(createFakeRoom(7, running(chatOf([student(1, '숨김', { review: 'pending', hidden: true }), student(2, '공개', { review: 'approved' })]))));
		await goAway();
		expect(badge()).toBeNull();
	});

	it('0건에서 1건 이상이 될 때 한 번만 알리고, 숫자가 바뀌어도 다시 읽지 않으며, 0건이 되면 비운다', async () => {
		const fake = createFakeRoom(7, running(chatOf([])));
		show(fake);
		await goAway();
		expect(notice()).toBe('');
		fake.set(running(chatOf(pending(1))));
		await waitFor(() => expect(notice()).toBe('대기 중인 글이 1건 있습니다.'));
		fake.set(running(chatOf(pending(3))));
		await waitFor(() => expect(badge()?.textContent).toContain('3'));
		expect(notice()).toBe('대기 중인 글이 1건 있습니다.'); // 3건으로 바뀌어도 다시 읽지 않는다
		fake.set(running(chatOf([])));
		await waitFor(() => expect(notice()).toBe(''));
		fake.set(running(chatOf(pending(2))));
		await waitFor(() => expect(notice()).toBe('대기 중인 글이 2건 있습니다.')); // 0을 거쳤으니 다시 한 번
	});

	it('배지에는 카운트다운이 없어 매초 바뀌지 않는다', async () => {
		show(createFakeRoom(7, running(chatOf([student(1, '자유 글', { pending_until: iso(NOW + 60_000) })]))));
		await goAway();
		expect(badge()?.textContent).not.toMatch(/\d+초/);
	});
});
