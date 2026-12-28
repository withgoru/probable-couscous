import { describe, expect, it } from 'vitest';
import { deckKey, deckKindOf, pdfSlideFileUrl, slideSrc } from './slideSrc';

describe('slideSrc (011 T019)', () => {
	it('builds iframe URLs for Slidev decks and PDF slides', () => {
		expect(slideSrc({ id: 5, kind: 'slidev' }, 1, 2)).toBe('/decks/5/');
		expect(slideSrc({ id: 5 }, 1, 2)).toBe('/decks/5/');
		expect(slideSrc({ id: 5, kind: 'pdf' }, 1, 2)).toBe('/viewer/pdf?c=1&s=2&l=5');
	});

	it('separates {#key} when Slidev and PDF share the same numeric id', () => {
		expect(deckKey({ id: 5, kind: 'slidev' })).toBe('slidev:5');
		expect(deckKey({ id: 5 })).toBe('slidev:5');
		expect(deckKey({ id: 5, kind: 'pdf' })).toBe('pdf:5');
		expect(deckKey({ id: 5, kind: 'slidev' })).not.toBe(deckKey({ id: 5, kind: 'pdf' }));
	});

	it('defaults missing kind to slidev and formats PDF file URL', () => {
		expect(deckKindOf(null)).toBe('slidev');
		expect(deckKindOf({ kind: 'pdf' })).toBe('pdf');
		expect(pdfSlideFileUrl(7, 3, 12)).toBe('/api/class/7/sessions/3/slides/12.pdf');
	});
});
