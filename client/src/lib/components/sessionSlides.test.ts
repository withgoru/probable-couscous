// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ClassSession } from '#lib/api.js';

const api = vi.hoisted(() => ({
	fetchCoursePdfs: vi.fn(),
	linkSessionPdf: vi.fn(),
	unlinkSessionPdf: vi.fn(),
	setDeckVisibility: vi.fn()
}));

vi.mock('#lib/api.js', async (orig) => ({
	...(await orig<typeof import('#lib/api.js')>()),
	...api
}));

import PrepSummary from './PrepSummary.svelte';
import SessionPdfCard from './SessionPdfCard.svelte';

const PDF_ONE = {
	id: 5,
	original_name: 'slides-all.pdf',
	size_bytes: 10240,
	page_count: 30,
	status: 'ready' as const,
	uploaded_at: '2026-12-28T00:00:00Z',
	sessions: []
};

const PDF_LINK = {
	link_id: 99,
	pdf_id: 5,
	original_name: 'slides-all.pdf',
	first_page: 11,
	last_page: 25,
	page_count: 30,
	as_slides: true,
	public: false,
	size_bytes: 4096,
	status: 'ready' as const
};

describe('sessionSlides (011 T018)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});
	afterEach(cleanup);

	it('shows PDF slide kind, file name, page range, count, and visibility in PrepSummary', () => {
		const session: ClassSession = {
			id: 2,
			title: '2주차',
			status: 'scheduled',
			sort_order: 1,
			created_at: '2026-12-28T00:00:00Z',
			can_delete: true,
			deck: null,
			pdf: PDF_LINK,
			quiz_count: 1
		};
		render(PrepSummary, { session });

		expect(screen.getByText('PDF 슬라이드 사용 중')).toBeTruthy();
		expect(screen.getByText('PDF · slides-all.pdf · 11~25쪽 · 15쪽')).toBeTruthy();
		expect(screen.getByText(/비공개/)).toBeTruthy();
	});

	it('confirms replace_deck 409 when switching Slidev session to PDF slides', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ONE]);
		api.linkSessionPdf
			.mockRejectedValueOnce(new ApiError(409, 'Slidev 묶음이 연결되어 있습니다.', 'replace_deck'))
			.mockResolvedValueOnce({ ...PDF_LINK, first_page: 1, last_page: 30 });

		render(SessionPdfCard, { classroomId: 7, sessionId: 2, sessionStatus: 'scheduled', title: '2주차', editable: true });

		await fireEvent.change(await screen.findByLabelText('강좌 PDF'), { target: { value: '5' } });
		await fireEvent.click(screen.getByRole('radio', { name: '수업 슬라이드로 사용' }));
		await fireEvent.click(screen.getByRole('button', { name: 'PDF 연결' }));

		expect(await screen.findByText('PDF 슬라이드로 바꿀까요?')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '바꾸기' }));

		await waitFor(() =>
			expect(api.linkSessionPdf).toHaveBeenLastCalledWith(7, 2, {
				pdf_id: 5,
				first_page: 1,
				last_page: 30,
				as_slides: true,
				replace_deck: true
			})
		);
	});

	it('toggles visibility via setDeckVisibility and locks editing while live', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ONE]);
		api.setDeckVisibility.mockResolvedValue({ ...PDF_LINK, public: true });

		render(SessionPdfCard, {
			classroomId: 7,
			sessionId: 2,
			sessionStatus: 'live',
			title: '2주차',
			editable: true,
			initialPdf: PDF_LINK
		});

		expect(screen.getByText('수업 중에는 슬라이드를 바꿀 수 없습니다.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: 'PDF 범위 저장' })).toBeNull();

		const sw = screen.getByRole('switch', { name: '학생에게 공개' });
		await fireEvent.click(sw);
		await waitFor(() => expect(api.setDeckVisibility).toHaveBeenCalledWith(7, 2, true));
	});
});
