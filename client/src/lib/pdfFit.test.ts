import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	clampedDpr,
	computeContainScale,
	createPageAnnouncer,
	parsePdfViewerParams,
	pdfSourceUrl
} from './pdfFit';

describe('pdfFit (011 T005)', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('parses valid numeric viewer params and builds same-origin source URLs', () => {
		const live = parsePdfViewerParams(new URLSearchParams('c=1&s=2&l=3'));
		expect(live).toEqual({ classroomId: 1, sessionId: 2, linkId: 3, preview: false });
		expect(pdfSourceUrl(live!)).toBe('/api/class/1/sessions/2/slides/3.pdf');

		const preview = parsePdfViewerParams(new URLSearchParams('c=1&s=2&l=3&preview=1'));
		expect(preview).toEqual({ classroomId: 1, sessionId: 2, linkId: 3, preview: true });
		expect(pdfSourceUrl(preview!)).toBe('/api/classrooms/1/sessions/2/pdf');
	});

	it('rejects non-numeric, zero, negative, or missing params', () => {
		expect(parsePdfViewerParams(new URLSearchParams(''))).toBeNull();
		expect(parsePdfViewerParams(new URLSearchParams('c=abc&s=2&l=3'))).toBeNull();
		expect(parsePdfViewerParams(new URLSearchParams('c=1&s=0&l=3'))).toBeNull();
		expect(parsePdfViewerParams(new URLSearchParams('c=1&s=2&l=-1'))).toBeNull();
		expect(parsePdfViewerParams(new URLSearchParams('c=1&s=2.5&l=3'))).toBeNull();
		expect(parsePdfViewerParams(new URLSearchParams('c=1&s=2&l=3http://evil'))).toBeNull();
	});

	it('computes contain scale for landscape, portrait, and square pages inside 16:9 box', () => {
		// 16:9 box (1600x900)
		const landscape = computeContainScale(1600, 900, 1920, 1080);
		expect(landscape).not.toBeNull();
		expect(landscape!.width).toBeCloseTo(1600);
		expect(landscape!.height).toBeCloseTo(900);

		const portrait = computeContainScale(1600, 900, 595, 842);
		expect(portrait).not.toBeNull();
		expect(portrait!.height).toBeCloseTo(900);
		expect(portrait!.width).toBeLessThan(1600);

		const square = computeContainScale(1600, 900, 500, 500);
		expect(square).not.toBeNull();
		expect(square!.width).toBeCloseTo(900);
		expect(square!.height).toBeCloseTo(900);

		const wide = computeContainScale(1600, 900, 2000, 500);
		expect(wide).not.toBeNull();
		expect(wide!.width).toBeCloseTo(1600);
		expect(wide!.height).toBeCloseTo(400);
	});

	it('returns null for invalid contain dimensions and clamps DPR to [1, 2]', () => {
		expect(computeContainScale(0, 900, 100, 100)).toBeNull();
		expect(computeContainScale(1600, 900, 0, 100)).toBeNull();
		expect(computeContainScale(1600, 900, -10, 100)).toBeNull();
		expect(clampedDpr(undefined)).toBe(1);
		expect(clampedDpr(0.5)).toBe(1);
		expect(clampedDpr(1.5)).toBe(1.5);
		expect(clampedDpr(3)).toBe(2);
	});

	it('debounces page announcements so rapid navigation only announces the last page', () => {
		vi.useFakeTimers();
		const spoken: string[] = [];
		const announcer = createPageAnnouncer((text) => spoken.push(text), 200);
		announcer.schedule(2, 10);
		vi.advanceTimersByTime(100);
		announcer.schedule(3, 10);
		vi.advanceTimersByTime(100);
		announcer.schedule(4, 10);
		expect(spoken).toEqual([]);
		vi.advanceTimersByTime(200);
		expect(spoken).toEqual(['4 / 10쪽']);
		announcer.cancel();
	});
});
