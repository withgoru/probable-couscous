// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ downloadParticipationCsv: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import ParticipationDownload from './ParticipationDownload.svelte';

beforeEach(() => {
	api.downloadParticipationCsv.mockReset();
	vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:csv'), revokeObjectURL: vi.fn() });
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe('참여 점수 CSV 내려받기 (008 T028, AC21·AC23·AC34)', () => {
	it('클릭하면 CSV를 받아 저장하고 44px 이상이다', async () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
		api.downloadParticipationCsv.mockResolvedValue({ blob: new Blob(['csv']), fileName: '자료구조 참여 점수.csv' });

		render(ParticipationDownload, { classroomId: 7 });
		const btn = screen.getByRole('button', { name: '참여 점수 CSV 내려받기' });
		expect(btn.className).toContain('min-h-11');
		await fireEvent.click(btn);
		await waitFor(() => expect(api.downloadParticipationCsv).toHaveBeenCalledWith(7));
		await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
		expect(screen.getByRole('status').textContent).toContain('참여 점수 파일을 받았습니다.');
		click.mockRestore();
	});

	it('실패하면 안내 문구를 보이고 다시 누를 수 있다', async () => {
		api.downloadParticipationCsv
			.mockRejectedValueOnce(new TypeError('offline'))
			.mockResolvedValueOnce({ blob: new Blob(['ok']), fileName: 'participation.csv' });
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

		render(ParticipationDownload, { classroomId: 7 });
		const btn = screen.getByRole('button', { name: '참여 점수 CSV 내려받기' });
		await fireEvent.click(btn);
		expect(await screen.findByText('내려받지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();

		await fireEvent.click(btn);
		await waitFor(() => expect(api.downloadParticipationCsv).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
		click.mockRestore();
	});
});
