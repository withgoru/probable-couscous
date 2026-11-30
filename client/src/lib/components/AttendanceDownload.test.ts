// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ downloadAttendanceCsv: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	downloadAttendanceCsv: api.downloadAttendanceCsv
}));

import { ApiError } from '#lib/api.js';
import AttendanceDownload from './AttendanceDownload.svelte';

const button = () => screen.getByRole('button', { name: '출석부 내려받기(CSV)' });
const statusText = () => screen.getByRole('status').textContent?.replace(/\s+/g, ' ').trim();
let clicked: { href: string; download: string }[] = [];
const blob = new Blob(['﻿학번,이름,출석 횟수\r\n'], { type: 'text/csv' });

beforeEach(() => {
	clicked = [];
	api.downloadAttendanceCsv.mockReset();
	api.downloadAttendanceCsv.mockResolvedValue({ blob, fileName: '알고리즘 출석부.csv' });
	URL.createObjectURL = vi.fn(() => 'blob:attendance');
	URL.revokeObjectURL = vi.fn();
	vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
		clicked.push({ href: this.href, download: this.download });
	});
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe('출석부 내려받기 (AC24)', () => {
	it('제목과 무엇을 담는지 안내하고 내려받기 버튼이 있다(이메일은 넣지 않는다)', () => {
		render(AttendanceDownload, { classroomId: 7 });
		expect(screen.getByRole('heading', { name: '출석부' })).toBeTruthy();
		expect(button().textContent).toContain('출석부 내려받기(CSV)');
		expect(document.body.textContent?.replace(/\s+/g, ' ')).toContain('이메일은 넣지 않습니다');
	});

	it('누르면 이 강좌의 출석부를 받아 서버가 준 이름으로 저장한다', async () => {
		render(AttendanceDownload, { classroomId: 7 });
		await fireEvent.click(button());
		expect(api.downloadAttendanceCsv).toHaveBeenCalledWith(7);
		await waitFor(() => expect(clicked).toEqual([{ href: 'blob:attendance', download: '알고리즘 출석부.csv' }]));
		expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
		await waitFor(() => expect(statusText()).toBe('출석부 파일을 받았습니다. 내려받기 폴더를 확인해 주세요.'));
		expect(screen.getByRole('status').querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('success');
		expect(document.querySelector('a[download]')).toBeNull(); // 임시 링크는 남기지 않는다
	});

	it('받는 동안에는 다시 받지 않는다', async () => {
		api.downloadAttendanceCsv.mockReturnValue(new Promise(() => {}));
		render(AttendanceDownload, { classroomId: 7 });
		await fireEvent.click(button());
		expect(statusText()).toBe('내려받는 중…'); // 이름은 그대로 두고 알림 자리에서 알린다
		expect(button().getAttribute('aria-busy')).toBe('true');
		expect(button().getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(button());
		expect(api.downloadAttendanceCsv).toHaveBeenCalledTimes(1);
	});

	it('거절되면 서버의 안내를, 서버 오류면 잠시 뒤 누르라고, 연결이 끊겼으면 네트워크를 확인하라고 한다', async () => {
		render(AttendanceDownload, { classroomId: 7 });
		api.downloadAttendanceCsv.mockRejectedValueOnce(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		await fireEvent.click(button());
		await waitFor(() => expect(statusText()).toBe('이 강좌에 대한 권한이 없습니다.'));
		api.downloadAttendanceCsv.mockRejectedValueOnce(new ApiError(500, '서버에 문제가 있습니다.'));
		await fireEvent.click(button());
		await waitFor(() => expect(statusText()).toBe('서버에 문제가 있습니다. 잠시 뒤 다시 눌러 주세요.'));
		api.downloadAttendanceCsv.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await fireEvent.click(button());
		await waitFor(() =>
			expect(statusText()).toBe('출석부를 내려받지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')
		);
		expect(clicked).toEqual([]);
		expect(screen.getByRole('status').querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('error');
	});

	it('다시 누르면 지난 안내를 지운다', async () => {
		api.downloadAttendanceCsv.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		render(AttendanceDownload, { classroomId: 7 });
		await fireEvent.click(button());
		await waitFor(() => expect(statusText()).toContain('내려받지 못했습니다'));
		api.downloadAttendanceCsv.mockReturnValueOnce(new Promise(() => {}));
		await fireEvent.click(button());
		expect(statusText()).not.toContain('내려받지 못했습니다');
	});

	it('파일 주소는 누른 뒤 바로 치우지 않고 30초 뒤에 치운다(브라우저가 나중에 읽는다)', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			render(AttendanceDownload, { classroomId: 7 });
			await fireEvent.click(button());
			for (let i = 0; i < 10; i++) await Promise.resolve(); // vi.waitFor는 가짜 시계를 앞당기므로 쓰지 않는다
			expect(clicked).toHaveLength(1);
			vi.advanceTimersByTime(29_999);
			expect(URL.revokeObjectURL).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:attendance');
		} finally {
			vi.useRealTimers();
		}
	});

	it('받은 뒤 저장하다 실패해도 안내를 보이고 임시 링크를 남기지 않는다', async () => {
		URL.createObjectURL = vi.fn(() => {
			throw new Error('blob');
		});
		render(AttendanceDownload, { classroomId: 7 });
		await fireEvent.click(button());
		await waitFor(() => expect(statusText()).toContain('출석부를 내려받지 못했습니다.'));
		expect(document.querySelector('a[download]')).toBeNull();
	});
});
