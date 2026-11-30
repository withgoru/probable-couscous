// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ saveAttendanceMinutes: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	saveAttendanceMinutes: api.saveAttendanceMinutes
}));

import { ApiError } from '#lib/api.js';
import AttendanceSettings from './AttendanceSettings.svelte';

function setup(minutes: number | undefined = 10, archived = false) {
	return render(AttendanceSettings, { classroomId: 7, minutes, archived });
}
const group = () => screen.getByRole('radiogroup', { name: '출석 받는 시간' });
const option = (n: number) => screen.getByRole('radio', { name: `${n}분` }) as HTMLInputElement;

beforeEach(() => {
	api.saveAttendanceMinutes.mockReset();
	api.saveAttendanceMinutes.mockImplementation(async (_c: number, m: number) => m);
});
afterEach(cleanup);

describe('출석 받는 시간 (AC1)', () => {
	it('5분·10분·15분 중에서 고르고 지금 값이 골라져 있다', () => {
		setup(15);
		expect(group()).toBeTruthy();
		expect([5, 10, 15].map((n) => option(n).checked)).toEqual([false, false, true]);
		expect(document.body.textContent).toContain('다음에 시작하는 수업부터 쓰입니다.');
	});

	it('값이 없으면(처음) 10분이다', () => {
		render(AttendanceSettings, { classroomId: 7, minutes: undefined }); // setup의 기본값(10)을 거치지 않는다
		expect(option(10).checked).toBe(true);
	});

	it('바꾸면 저장하고 "저장했습니다."가 보인다', async () => {
		setup(10);
		await fireEvent.click(option(5));
		expect(api.saveAttendanceMinutes).toHaveBeenCalledWith(7, 5);
		const done = await screen.findByText('저장했습니다.');
		expect(done.closest('[role="status"]')).not.toBeNull();
		expect(option(5).checked).toBe(true);
	});

	it('저장하는 동안에는 다른 값을 고를 수 없고, 다시 고르면 지난 안내를 지운다', async () => {
		let finish: (v: number) => void = () => {};
		api.saveAttendanceMinutes.mockReturnValueOnce(new Promise((r) => (finish = r)));
		setup(10);
		await fireEvent.click(option(5));
		expect(option(15).disabled).toBe(true);
		expect(option(5).disabled).toBe(false); // 고른 것은 남겨 초점을 잃지 않는다
		expect(group().getAttribute('aria-busy')).toBe('true');
		expect(screen.getByText('저장하는 중…')).toBeTruthy();
		finish(5);
		await screen.findByText('저장했습니다.');
		await fireEvent.click(option(15));
		await waitFor(() => expect(api.saveAttendanceMinutes).toHaveBeenLastCalledWith(7, 15));
	});

	it('저장하지 못하면 원래 값으로 돌아가고 서버의 안내를 보인다', async () => {
		api.saveAttendanceMinutes.mockRejectedValue(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		setup(10);
		await fireEvent.click(option(15));
		const error = await screen.findByText('이 강좌에 대한 권한이 없습니다.');
		expect(error.closest('[role="status"], [role="alert"]')).not.toBeNull();
		expect(option(10).checked).toBe(true);
		expect(screen.queryByText('저장했습니다.')).toBeNull();
	});

	it('연결이 끊겨 실패하면 무엇을 하면 되는지 보인다', async () => {
		api.saveAttendanceMinutes.mockRejectedValue(new TypeError('Failed to fetch'));
		setup(10);
		await fireEvent.click(option(5));
		expect(await screen.findByText('저장하지 못했습니다. 네트워크 연결을 확인하고 다시 골라 주세요.')).toBeTruthy();
		expect(option(10).checked).toBe(true);
	});

	it('같은 값이 바뀜으로 오면 보내지 않는다', async () => {
		setup(10);
		await fireEvent.change(option(10));
		expect(api.saveAttendanceMinutes).not.toHaveBeenCalled();
	});

	it('저장하는 동안 다른 바뀜이 와도 다시 보내지 않는다', async () => {
		api.saveAttendanceMinutes.mockReturnValueOnce(new Promise(() => {}));
		setup(10);
		await fireEvent.click(option(5));
		await fireEvent.change(option(15));
		expect(api.saveAttendanceMinutes).toHaveBeenCalledTimes(1);
	});

	it('서버가 돌려준 값을 저장된 값으로 쓴다', async () => {
		api.saveAttendanceMinutes.mockResolvedValueOnce(15);
		setup(10);
		await fireEvent.click(option(5));
		await screen.findByText('저장했습니다.');
		expect(option(15).checked).toBe(true);
	});
});

describe('강좌 정보가 다시 올 때 (리뷰)', () => {
	beforeEach(() => {
		api.saveAttendanceMinutes.mockReset();
		api.saveAttendanceMinutes.mockImplementation(async (_c: number, m: number) => m);
	});

	it('저장한 뒤 예전 값(같은 값)이 다시 와도 방금 저장한 값을 덮지 않는다', async () => {
		const view = setup(10);
		await fireEvent.click(option(5));
		await screen.findByText('저장했습니다.');
		await view.rerender({ classroomId: 7, minutes: 10 });
		expect(option(5).checked).toBe(true);
	});

	it('저장하는 동안 온 값은 덮지 않는다', async () => {
		let finish: (v: number) => void = () => {};
		api.saveAttendanceMinutes.mockReturnValueOnce(new Promise((r) => (finish = r)));
		const view = setup(10);
		await fireEvent.click(option(5));
		await view.rerender({ classroomId: 7, minutes: 15 });
		expect(option(5).checked).toBe(true);
		finish(5);
		await screen.findByText('저장했습니다.');
		expect(option(5).checked).toBe(true);
	});

	it('저장 중이 아닐 때 다른 값이 오면(다른 탭에서 바꿈) 그 값을 따른다', async () => {
		const view = setup(10);
		await view.rerender({ classroomId: 7, minutes: 15 });
		expect(option(15).checked).toBe(true);
	});

	it('보관된 강좌는 수업을 시작할 수 없다고 안내한다', () => {
		setup(10, true);
		expect(document.body.textContent).toContain('새 학기로 복제하면 이 값을 가져갑니다.');
		expect(document.body.textContent).not.toContain('다음에 시작하는 수업부터 쓰입니다.');
	});
});
