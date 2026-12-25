// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeRoom, snapshotOf } from '#lib/testing/fakeRoom.svelte.js';

const api = vi.hoisted(() => ({ fetchClassSessions: vi.fn(), fetchAttendanceTable: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('$app/navigation', () => ({ goto: vi.fn(() => Promise.resolve()) }));

import Page from './+page.svelte';
import { load } from './+page';

// 007 AC26, AC28, AC31, T027: 조교 회차별 출석 화면. 출석 현황·수기 보정·수기 요청만 있다
const TABLE = {
	started: true as const,
	present: 1,
	roster: 2,
	pending: 1,
	students: [
		{ roster_entry_id: 11, student_no: '20240001', name: '김철수', status: 'present' as const, at: '2026-03-04T05:00:00+00:00', source: 'code' as const },
		{ roster_entry_id: 12, student_no: '20240002', name: '이영희', status: 'absent' as const, at: null, source: null }
	],
	requests: [{ id: 5, roster_entry_id: 12, student_no: '20240002', name: '이영희', reason: '늦었습니다', created_at: '2026-03-04T05:03:00+00:00' }]
};
const sessions = (...items: { id: number; title: string; status: string }[]) => ({
	items: items.map((i) => ({ started_at: null, ended_at: null, ...i })),
	live_session_id: items.find((i) => i.status === 'live')?.id ?? null
});
const show = (sessionId: number | null = 11, fake = createFakeRoom(7, snapshotOf({ endedSessionIds: [11] }))) =>
	render(Page, { context: fake.context, props: { data: { sessionId } } } as never);

beforeEach(() => {
	api.fetchClassSessions.mockReset();
	api.fetchAttendanceTable.mockReset();
	api.fetchClassSessions.mockResolvedValue(sessions({ id: 11, title: '10주차', status: 'ended' }, { id: 12, title: '11주차', status: 'live' }));
	api.fetchAttendanceTable.mockResolvedValue(TABLE);
});
afterEach(cleanup);

describe('load', () => {
	it('주소의 회차 번호를 읽는다. 숫자가 아니면 null', () => {
		expect(load({ params: { sessionId: '11' } } as never)).toEqual({ sessionId: 11 });
		for (const sessionId of ['abc', '1x', '-3', '']) expect(load({ params: { sessionId } } as never)).toEqual({ sessionId: null });
	});
});

describe('회차별 출석 화면 (AC26)', () => {
	it('회차 이름과 상태, 출석 현황 표(학번·이름·상태)와 수기 요청이 보인다', async () => {
		show(11);
		expect(await screen.findByRole('heading', { level: 1, name: '10주차' })).toBeTruthy();
		expect(screen.getByText('수업 종료')).toBeTruthy();
		expect(await screen.findByRole('heading', { level: 2, name: '출석 현황' })).toBeTruthy();
		const table = await screen.findByRole('table', { name: '출석 현황' });
		expect(within(table).getByText('20240001')).toBeTruthy();
		expect(within(table).getByText('이영희')).toBeTruthy();
		expect(screen.getByRole('list', { name: '대기 중인 수기 출석 요청' })).toBeTruthy();
		expect(api.fetchAttendanceTable).toHaveBeenCalledWith(7, 11);
	});

	it('진행 중인 회차도 열람할 수 있고 수업 중으로 보인다', async () => {
		show(12);
		expect(await screen.findByRole('heading', { level: 1, name: '11주차' })).toBeTruthy();
		expect(screen.getByText('수업 중')).toBeTruthy();
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledWith(7, 12));
	});

	it('수기 보정과 요청 승인·거절 단추가 있다', async () => {
		show(11);
		expect(await screen.findByRole('button', { name: '출석으로 바꾸기: 이영희' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '승인: 이영희' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '거절: 이영희' })).toBeTruthy();
	});
});

describe('교수 전용은 어디에도 없다 (AC28, C9, C16)', () => {
	it('작성자 확인·조회 기록·채팅 기록·공개·퀴즈·자료·로그아웃이 없다', async () => {
		const { container } = show(11);
		await screen.findByRole('table', { name: '출석 현황' });
		expect(container.textContent).not.toMatch(/작성자 확인|조회 기록|신원 조회|채팅 기록|수업 후 공개|공개하기|퀴즈|자료|로그아웃|내려받기|CSV/);
		expect(screen.queryByRole('button', { name: /로그아웃|나가기|공개|내려받기/ })).toBeNull();
		expect(container.querySelector('a[href^="/courses"]')).toBeNull();
		for (const a of container.querySelectorAll('a')) expect(a.getAttribute('href')).toMatch(/^\/assistant\//);
	});

	it('부른 서버 주소는 회차 목록과 출석 현황 표뿐이다', async () => {
		show(11);
		await screen.findByRole('table', { name: '출석 현황' });
		expect(api.fetchClassSessions).toHaveBeenCalledTimes(1);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1);
	});
});

describe('없는 회차', () => {
	it('주소가 숫자가 아니면 안내만 보이고 출석 현황을 부르지 않는다', async () => {
		show(null);
		expect(await screen.findByRole('heading', { level: 1, name: '찾을 수 없는 회차입니다' })).toBeTruthy();
		expect(api.fetchAttendanceTable).not.toHaveBeenCalled();
		expect(api.fetchClassSessions).not.toHaveBeenCalled();
	});

	it('조교 목록에 없는 회차(예정·다른 강좌·없는 번호)는 안내만 보이고 출석 현황을 부르지 않는다', async () => {
		show(99);
		expect(await screen.findByRole('heading', { level: 1, name: '찾을 수 없는 회차입니다' })).toBeTruthy();
		expect(api.fetchAttendanceTable).not.toHaveBeenCalled();
		expect(screen.getByRole('link', { name: '대기 화면으로' }).getAttribute('href')).toBe('/assistant/7');
	});

	it('회차 목록을 받지 못하면 이유와 다시 불러오기를 보이고, 다시 받으면 이어진다', async () => {
		api.fetchClassSessions.mockRejectedValueOnce(new Error('x'));
		show(11);
		expect((await screen.findByRole('alert')).textContent).toContain('회차 정보를 불러오지 못했습니다.');
		expect(api.fetchAttendanceTable).not.toHaveBeenCalled();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByRole('heading', { level: 1, name: '10주차' })).toBeTruthy();
	});
});

describe('이동과 접근성', () => {
	it('대기 화면으로 돌아가는 링크가 있다(44px 이상)', async () => {
		show(11);
		const back = await screen.findByRole('link', { name: '조교 화면으로' });
		expect(back.getAttribute('href')).toBe('/assistant/7');
		expect(back.className).toMatch(/min-h-11/);
	});

	it('회차 상태가 바뀌면(수업 종료) 회차 정보를 다시 받는다', async () => {
		const fake = createFakeRoom(7, snapshotOf({ liveSessionId: 12 }));
		show(12, fake);
		await screen.findByText('수업 중');
		api.fetchClassSessions.mockResolvedValue(sessions({ id: 11, title: '10주차', status: 'ended' }, { id: 12, title: '11주차', status: 'ended' }));
		fake.set(snapshotOf({ liveSessionId: null, endedSessionIds: [11, 12] }));
		await waitFor(() => expect(screen.getByText('수업 종료')).toBeTruthy());
	});
});
