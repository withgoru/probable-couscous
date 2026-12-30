// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '#lib/api.js';

const api = vi.hoisted(() => ({
	fetchCoursePdfs: vi.fn(),
	linkSessionPdf: vi.fn(),
	unlinkSessionPdf: vi.fn()
}));

vi.mock('#lib/api.js', async (orig) => ({
	...(await orig<typeof import('#lib/api.js')>()),
	...api
}));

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

describe('SessionPdfCard (011 T014)', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});
	afterEach(cleanup);

	it('links a course PDF with default range 1~page_count and shows AC9 notice', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ONE]);
		api.linkSessionPdf.mockResolvedValue({
			link_id: 99,
			pdf_id: 5,
			original_name: 'slides-all.pdf',
			first_page: 1,
			last_page: 30,
			page_count: 30,
			as_slides: false,
			public: false,
			size_bytes: 4096,
			status: 'ready'
		});

		render(SessionPdfCard, { classroomId: 7, sessionId: 2, title: '1주차', editable: true });

		expect(
			screen.getByText('PDF는 발표자 노트가 포함되어 있는지 자동으로 확인할 수 없습니다. 수업 전에 직접 확인해 주세요.')
		).toBeTruthy();

		const select = (await screen.findByLabelText('강좌 PDF')) as HTMLSelectElement;
		await fireEvent.change(select, { target: { value: '5' } });
		expect((screen.getByLabelText('시작 쪽') as HTMLInputElement).value).toBe('1');
		expect((screen.getByLabelText(/끝 쪽/) as HTMLInputElement).value).toBe('30');

		await fireEvent.click(screen.getByRole('button', { name: 'PDF 연결' }));
		await waitFor(() =>
			expect(api.linkSessionPdf).toHaveBeenCalledWith(7, 2, {
				pdf_id: 5,
				first_page: 1,
				last_page: 30,
				as_slides: false
			})
		);
		expect(await screen.findByText('준비됨')).toBeTruthy();
	});

	it('shows field error beside input on server 422', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ONE]);
		api.linkSessionPdf.mockRejectedValue(new ApiError(422, '끝 쪽은 전체 쪽수(30) 이하여야 합니다.', 'last_page'));

		render(SessionPdfCard, { classroomId: 7, sessionId: 2, title: '1주차', editable: true });
		await fireEvent.change(await screen.findByLabelText('강좌 PDF'), { target: { value: '5' } });
		await fireEvent.input(screen.getByLabelText(/끝 쪽/), { target: { value: '99' } });
		await fireEvent.click(screen.getByRole('button', { name: 'PDF 연결' }));

		expect(await screen.findByText('끝 쪽은 전체 쪽수(30) 이하여야 합니다.')).toBeTruthy();
	});

	it('opens preview iframe with preview=1 browse URL', async () => {
		api.fetchCoursePdfs.mockResolvedValue([PDF_ONE]);
		const { container } = render(SessionPdfCard, {
			classroomId: 7,
			sessionId: 2,
			title: '1주차',
			editable: true,
			initialPdf: {
				link_id: 42,
				pdf_id: 5,
				original_name: 'slides-all.pdf',
				first_page: 1,
				last_page: 10,
				page_count: 30,
				as_slides: false,
				public: false,
				size_bytes: 2048,
				status: 'ready'
			}
		});

		await fireEvent.click(await screen.findByRole('button', { name: '미리 보기: 1주차' }));
		const iframe = container.querySelector('iframe');
		expect(iframe?.getAttribute('src')).toBe('/viewer/pdf?c=7&s=2&l=42&preview=1');

		// 열린 상태의 접근 가능한 이름은 보이는 글자를 담는다(WCAG 2.5.3).
		const close = screen.getByRole('button', { name: '미리 보기 닫기: 1주차' });
		expect(close.getAttribute('aria-expanded')).toBe('true');
		await fireEvent.click(close);
		expect(screen.getByRole('button', { name: '미리 보기: 1주차' })).toBeTruthy();
	});
});
