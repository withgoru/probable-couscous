// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '#lib/api.js';

const api = vi.hoisted(() => ({
	fetchCoursePdfs: vi.fn(),
	uploadCoursePdf: vi.fn(),
	replaceCoursePdf: vi.fn(),
	deleteCoursePdf: vi.fn()
}));

vi.mock('#lib/api.js', async (orig) => ({
	...(await orig<typeof import('#lib/api.js')>()),
	...api
}));

import CoursePdfsSection from './CoursePdfsSection.svelte';

const PDF_ITEM = {
	id: 10,
	original_name: 'lecture-all.pdf',
	size_bytes: 2048,
	page_count: 20,
	status: 'ready' as const,
	uploaded_at: '2026-12-28T00:00:00Z',
	sessions: [{ session_id: 1, title: '1주차', status: 'scheduled' as const, link_id: 11, first_page: 1, last_page: 10, as_slides: false, public: false, link_status: 'ready' as const }]
};

describe('CoursePdfsSection (011 T013)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});
	afterEach(cleanup);

	it('always renders both guidance texts and lists uploaded PDFs', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ITEM]);
		render(CoursePdfsSection, { classroomId: 7 });

		expect(screen.getByText(/PowerPoint\(PPTX\)나 Google Slides는 직접 올리지 않고 PDF로 내보낸 뒤/)).toBeTruthy();
		expect(screen.getByText('가로(16:9) 슬라이드를 권장합니다. 세로 문서는 작게 보입니다.')).toBeTruthy();
		expect(await screen.findByText('lecture-all.pdf')).toBeTruthy();
		expect(screen.getByText(/20쪽/)).toBeTruthy();
		expect(screen.getByText(/사용 중인 회차: 1주차/)).toBeTruthy();
		expect(screen.getByRole('button', { name: 'PDF 올리기' }).className).toContain('min-h-11');
	});

	it('shows upload error message when server rejects PDF', async () => {
		api.fetchCoursePdfs.mockResolvedValue([]);
		api.uploadCoursePdf.mockRejectedValue(new ApiError(413, '파일이 너무 큽니다. 100MB 이하로 올려 주세요.'));
		const { container } = render(CoursePdfsSection, { classroomId: 7 });

		const input = container.querySelector('input[type="file"]') as HTMLInputElement;
		const file = new File(['bad'], 'big.pdf', { type: 'application/pdf' });
		await fireEvent.change(input, { target: { files: [file] } });

		expect(await screen.findByText('파일이 너무 큽니다. 100MB 이하로 올려 주세요.')).toBeTruthy();
	});

	it('opens confirmation dialog listing affected sessions on 409 in_use delete', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ITEM]);
		api.deleteCoursePdf
			.mockRejectedValueOnce(new ApiError(409, '이 PDF를 쓰는 회차가 있습니다.', null, { code: 'in_use', sessions: PDF_ITEM.sessions }))
			.mockResolvedValueOnce(undefined);

		render(CoursePdfsSection, { classroomId: 7 });
		const delBtn = await screen.findByRole('button', { name: '지우기: lecture-all.pdf' });
		await fireEvent.click(delBtn);

		expect(await screen.findByText('PDF를 지울까요?')).toBeTruthy();
		expect(screen.getByText(/영향 회차: 1주차/)).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '지우기' }));

		await waitFor(() => expect(api.deleteCoursePdf).toHaveBeenCalledWith(7, 10, true));
	});

	it('shows error notice when deleting a PDF used by a live session', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ITEM]);
		api.deleteCoursePdf.mockRejectedValue(
			new ApiError(409, '수업 중인 회차가 쓰는 PDF는 바꾸거나 지울 수 없습니다.', null, {
				code: 'session_live',
				sessions: [{ ...PDF_ITEM.sessions[0], status: 'live' }]
			})
		);

		render(CoursePdfsSection, { classroomId: 7 });
		await fireEvent.click(await screen.findByRole('button', { name: '지우기: lecture-all.pdf' }));

		expect(await screen.findByText(/수업 중인 회차가 쓰는 PDF는 바꾸거나 지울 수 없습니다/)).toBeTruthy();
		expect(screen.getByText(/1주차\(수업 중\)/)).toBeTruthy();
	});
});
