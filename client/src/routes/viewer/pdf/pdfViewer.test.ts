// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stateMock = vi.hoisted(() => ({
	url: new URL('https://class.example.test/viewer/pdf?c=1&s=2&l=3')
}));

const pdfjsMock = vi.hoisted(() => {
	const getDocument = vi.fn();
	return {
		getDocument,
		GlobalWorkerOptions: { workerSrc: '' },
		TextLayer: vi.fn().mockImplementation(() => ({ render: vi.fn().mockResolvedValue(undefined) }))
	};
});

vi.mock('$app/state', () => ({
	page: {
		get url() {
			return stateMock.url;
		}
	}
}));

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => pdfjsMock);

import PdfViewerPage from './+page.svelte';
import { PDFJS_ASSET_BASE } from '#lib/pdfAssets.js';

describe('/viewer/pdf (011 T005, T006)', () => {
	beforeEach(() => {
		pdfjsMock.getDocument.mockReset();
	});

	it('does not request a PDF when query parameters are invalid', async () => {
		stateMock.url = new URL('https://class.example.test/viewer/pdf?c=abc&s=2&l=3');
		render(PdfViewerPage);

		expect(await screen.findByText(/PDF 주소를 확인하지 못했습니다/)).toBeTruthy();
		expect(pdfjsMock.getDocument).not.toHaveBeenCalled();
	});

	it('shows error notice with a 44px retry button when PDF loading fails', async () => {
		stateMock.url = new URL('https://class.example.test/viewer/pdf?c=1&s=2&l=3');
		pdfjsMock.getDocument.mockImplementationOnce(() => ({
			promise: Promise.reject(new Error('network error')),
			destroy: vi.fn().mockResolvedValue(undefined)
		}));

		render(PdfViewerPage);

		expect(
			await screen.findByText('PDF를 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.')
		).toBeTruthy();
		const retry = screen.getByRole('button', { name: '다시 시도' });
		expect(retry.className).toContain('min-h-11');

		pdfjsMock.getDocument.mockImplementationOnce(() => ({
			promise: Promise.reject(new Error('still failing')),
			destroy: vi.fn().mockResolvedValue(undefined)
		}));
		await fireEvent.click(retry);
		await waitFor(() => expect(pdfjsMock.getDocument).toHaveBeenCalledTimes(2));
	});

	it('renders the fixed 16:9 dark stage, unified static workerSrc, and aria-hidden canvas', async () => {
		stateMock.url = new URL('https://class.example.test/viewer/pdf?c=1&s=2&l=3');
		pdfjsMock.getDocument.mockImplementationOnce(() => ({
			promise: new Promise(() => {}),
			destroy: vi.fn().mockResolvedValue(undefined)
		}));

		const { container } = render(PdfViewerPage);
		const stage = container.querySelector('[data-pdf-stage]');
		expect(stage?.className).toContain('aspect-video');
		expect(stage?.className).toContain('bg-[#1e1b18]');
		const canvas = container.querySelector('canvas');
		expect(canvas?.getAttribute('aria-hidden')).toBe('true');
		await waitFor(() => expect(pdfjsMock.GlobalWorkerOptions.workerSrc).toBe(`${PDFJS_ASSET_BASE}/pdf.worker.min.mjs`));
	});

	it('hides internal nav for parent-controlled embeds even when mode is browse', async () => {
		stateMock.url = new URL('https://class.example.test/viewer/pdf?c=1&s=2&l=3');
		const fakeParent = { postMessage: vi.fn() } as unknown as Window;
		const origParent = window.parent;
		Object.defineProperty(window, 'parent', { value: fakeParent, configurable: true });
		try {
			pdfjsMock.getDocument.mockImplementationOnce(() => ({
				promise: Promise.resolve({
					numPages: 3,
					getPage: vi.fn().mockResolvedValue({
						getViewport: () => ({ width: 800, height: 450 }),
						render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
						streamTextContent: () => ({})
					})
				}),
				destroy: vi.fn().mockResolvedValue(undefined)
			}));
			render(PdfViewerPage);
			await waitFor(() => expect(pdfjsMock.getDocument).toHaveBeenCalledTimes(1));
			expect(screen.queryByRole('navigation', { name: 'PDF 쪽 이동' })).toBeNull();
		} finally {
			Object.defineProperty(window, 'parent', { value: origParent, configurable: true });
		}
	});

	it('shows internal nav for standalone/preview mode', async () => {
		stateMock.url = new URL('https://class.example.test/viewer/pdf?c=1&s=2&l=3&preview=1');
		pdfjsMock.getDocument.mockImplementationOnce(() => ({
			promise: Promise.resolve({
				numPages: 3,
				getPage: vi.fn().mockResolvedValue({
					getViewport: () => ({ width: 800, height: 450 }),
					render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
					streamTextContent: () => ({})
				})
			}),
			destroy: vi.fn().mockResolvedValue(undefined)
		}));
		render(PdfViewerPage);
		expect(await screen.findByRole('navigation', { name: 'PDF 쪽 이동' })).toBeTruthy();
	});
});
