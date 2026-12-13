// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ unarchiveClassroom: vi.fn() }));
const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()) }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), unarchiveClassroom: api.unarchiveClassroom }));
vi.mock('$app/navigation', () => nav);

import { ApiError, type Classroom } from '#lib/api.js';
import ArchivedBanner from './ArchivedBanner.svelte';

const COURSE: Classroom = { id: 7, name: '자료구조', section_name: 'A분반', status: 'archived', student_count: 3, session_count: 1, created_at: '', can_unarchive: true };
const CONFIRM = '다시 열면 학생이 같은 초대 링크로 다시 입장할 수 있습니다. 로그인 유지는 되살아나지 않아 학생은 이메일 인증부터 다시 합니다.';

beforeEach(() => api.unarchiveClassroom.mockReset());
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('보관 배너 (AC17)', () => {
	it('진행 중인 강좌에는 아무것도 그리지 않는다', () => {
		const { container } = render(ArchivedBanner, { classroom: { ...COURSE, status: 'active' } });
		expect(container.textContent?.trim()).toBe('');
	});

	it('보관된 강좌에는 안내 문구와 44px 이상의 다시 열기 버튼이 보인다', () => {
		render(ArchivedBanner, { classroom: COURSE });
		const status = screen.getByRole('status');
		expect(status.textContent).toContain('보관된 강좌입니다. 기록만 볼 수 있습니다.');
		const button = screen.getByRole('button', { name: '다시 열기' });
		expect(button.className).toContain('btn');
	});

	it('6개월이 지났으면(can_unarchive가 false) 버튼 대신 이유를 보인다', () => {
		render(ArchivedBanner, { classroom: { ...COURSE, can_unarchive: false } });
		expect(screen.queryByRole('button', { name: '다시 열기' })).toBeNull();
		expect(screen.getByRole('status').textContent).toContain('보관 후 6개월이 지나 다시 열 수 없습니다.');
	});

	it('다시 열기를 누르면 확인 문구가 나오고 초점은 취소에 있다', async () => {
		render(ArchivedBanner, { classroom: COURSE });
		await fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
		expect(await screen.findByText(CONFIRM)).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '취소' })));
		expect(api.unarchiveClassroom).not.toHaveBeenCalled();
	});

	it('확인하면 다시 열고 강좌 정보를 다시 받는다', async () => {
		api.unarchiveClassroom.mockResolvedValue({ ...COURSE, status: 'active' });
		render(ArchivedBanner, { classroom: COURSE });
		await fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
		await screen.findByText(CONFIRM);
		await fireEvent.click(screen.getAllByRole('button', { name: '다시 열기' }).at(-1)!);
		await waitFor(() => expect(api.unarchiveClassroom).toHaveBeenCalledWith(7));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
	});

	it('취소하면 아무것도 바뀌지 않고 다시 열기 버튼으로 초점이 돌아온다', async () => {
		render(ArchivedBanner, { classroom: COURSE });
		const open = screen.getByRole('button', { name: '다시 열기' });
		await fireEvent.click(open);
		await fireEvent.click(await screen.findByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByText(CONFIRM)).toBeNull());
		expect(api.unarchiveClassroom).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(open));
	});

	it('서버가 거절하면 서버 문구를 창 안에 그대로 보이고 창은 닫지 않는다', async () => {
		api.unarchiveClassroom.mockRejectedValueOnce(new ApiError(409, '보관 후 6개월이 지나 다시 열 수 없습니다.'));
		render(ArchivedBanner, { classroom: COURSE });
		await fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
		await screen.findByText(CONFIRM);
		const confirmButtons = screen.getAllByRole('button', { name: '다시 열기' });
		await fireEvent.click(confirmButtons.at(-1)!);
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('보관 후 6개월이 지나 다시 열 수 없습니다.'));
		expect(screen.getByText(CONFIRM)).toBeTruthy();
		expect(nav.invalidate).not.toHaveBeenCalled();
	});

	it('네트워크 오류면 무엇을 하면 되는지 알린다', async () => {
		api.unarchiveClassroom.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		render(ArchivedBanner, { classroom: COURSE });
		await fireEvent.click(screen.getByRole('button', { name: '다시 열기' }));
		await screen.findByText(CONFIRM);
		await fireEvent.click(screen.getAllByRole('button', { name: '다시 열기' }).at(-1)!);
		await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.'));
	});
});
