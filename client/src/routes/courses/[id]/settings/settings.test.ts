// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	saveAttendanceMinutes: vi.fn(),
	saveChatStartMode: vi.fn(),
	archiveClassroom: vi.fn(),
	cloneClassroom: vi.fn()
}));
const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), beforeNavigate: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('$app/navigation', () => nav);
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/courses/7/settings') } }));

import { ApiError, type Classroom } from '#lib/api.js';
import Page from './+page.svelte';

const COURSE: Classroom = {
	id: 7, name: '자료구조', section_name: 'A분반', status: 'active', student_count: 3, session_count: 1, created_at: '',
	attendance_minutes: 15, chat_start_read_only: true
};
const data = (over: Partial<Classroom> = {}) => ({ me: { id: 1, name: '교수' }, classroom: { ...COURSE, ...over }, sessions: [], sessionsFailed: false, notice: null });
const show = (over: Partial<Classroom> = {}) => render(Page, { data: data(over) } as never);

beforeEach(() => {
	for (const f of Object.values(api)) f.mockReset();
	api.saveAttendanceMinutes.mockImplementation(async (_c: number, m: number) => m);
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('설정 탭 (AC16)', () => {
	it('화면 대표 제목(h1)이 설정이다', () => {
		show();
		expect(screen.getByRole('heading', { level: 1, name: '설정' })).toBeTruthy();
	});

	it('출석 받는 시간과 채팅 시작 방식이 지금 값으로 보이고 기존처럼 저장한다', async () => {
		show();
		expect((screen.getByRole('radio', { name: '15분' }) as HTMLInputElement).checked).toBe(true);
		expect((screen.getByRole('radio', { name: '읽기 전용' }) as HTMLInputElement).checked).toBe(true);
		await fireEvent.click(screen.getByRole('radio', { name: '5분' }));
		expect(api.saveAttendanceMinutes).toHaveBeenCalledWith(7, 5);
	});

	it('보관, 분반 만들기가 있다(진행 중 강좌)', () => {
		show();
		expect(screen.getByRole('button', { name: '보관' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '분반 만들기' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '새 학기로 복제' })).toBeNull();
	});

	it('보관을 누르면 확인 창이 열리고 확인하면 보관한 뒤 강좌 정보를 다시 받는다', async () => {
		api.archiveClassroom.mockResolvedValue({ ...COURSE, status: 'archived' });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '보관' }));
		expect(await screen.findByText('자료구조 (A분반) 강좌를 보관할까요?')).toBeTruthy();
		expect(api.archiveClassroom).not.toHaveBeenCalled();
		const buttons = screen.getAllByRole('button', { name: '보관' });
		await fireEvent.click(buttons.at(-1)!);
		await waitFor(() => expect(api.archiveClassroom).toHaveBeenCalledWith(7));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
	});

	it('수업 중이라 보관이 거절되면 이유와 수업 화면으로 가는 길을 보인다', async () => {
		api.archiveClassroom.mockRejectedValue(new ApiError(409, '수업 중에는 보관할 수 없습니다.', null, { live_session_id: 3 }));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '보관' }));
		await screen.findByText('자료구조 (A분반) 강좌를 보관할까요?');
		await fireEvent.click(screen.getAllByRole('button', { name: '보관' }).at(-1)!);
		expect((await screen.findByRole('alert')).textContent).toContain('수업 중에는 보관할 수 없습니다.');
		expect(screen.getByRole('link', { name: '수업 화면으로' }).getAttribute('href')).toBe('/courses/7/live');
	});

	it('분반 만들기는 이름과 분반을 채운 폼을 열고 만들면 새 강좌를 열 수 있는 링크를 알린다', async () => {
		api.cloneClassroom.mockResolvedValue({ ...COURSE, id: 8, section_name: 'B분반' });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '분반 만들기' }));
		const name = (await screen.findByLabelText(/강좌 이름/)) as HTMLInputElement;
		expect(name.value).toBe('자료구조');
		const section = screen.getByLabelText(/분반/, { selector: 'input' }) as HTMLInputElement;
		await fireEvent.input(section, { target: { value: 'B분반' } });
		await fireEvent.click(screen.getByRole('button', { name: /^만들기|^저장/ }));
		await waitFor(() => expect(api.cloneClassroom).toHaveBeenCalledWith(7, { name: '자료구조', section_name: 'B분반' }));
		const done = await screen.findByText('강좌를 만들었습니다: 자료구조 (B분반)');
		expect(done.closest('[role="status"]')).not.toBeNull();
		expect(screen.getByRole('link', { name: '새 강좌 열기' }).getAttribute('href')).toBe('/courses/8/sessions');
	});

	it('폼을 취소하면 닫히고 열었던 버튼으로 초점이 돌아온다', async () => {
		show();
		const open = screen.getByRole('button', { name: '분반 만들기' });
		await fireEvent.click(open);
		await fireEvent.click(await screen.findByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement).toBe(open));
	});
});

describe('보관된 강좌의 설정 탭 (AC17)', () => {
	it('보관 버튼은 없고 새 학기로 복제가 있다', () => {
		show({ status: 'archived' });
		expect(screen.queryByRole('button', { name: '보관' })).toBeNull();
		expect(screen.getByRole('button', { name: '새 학기로 복제' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '분반 만들기' })).toBeNull();
	});
});
