/**
 * 공개 묶음 / 공개 PDF 미리 받기(002 T038, 011 T020).
 *
 * 수업이 시작되면 학생 200명이 한꺼번에 슬라이드를 받아 일부가 받지 못할 수 있다(T030 측정).
 * - Slidev 공개 묶음: 첫 화면(index.html)과 바로 부르는 JS·CSS를 미리 받는다.
 * - PDF 공개 슬라이드: 공개이고 10MB 이하일 때만 회차 PDF를 미리 받는다. 큰 파일은 받지 않는다.
 * 비공개 자료는 수업 밖에서 받을 수 없다(AC50, 011 AC15). 실패해도 조용히 넘어간다.
 */

import { deckKindOf, pdfSlideFileUrl, type DeckKind } from './slideSrc';

export const PDF_PREFETCH_MAX_BYTES = 10 * 1024 * 1024;

export type PrefetchTarget = {
	classroomId: number;
	sessionId: number;
	deck: {
		id: number;
		kind?: DeckKind;
		public: boolean;
		size_bytes?: number | null;
	};
};

/** index.html이 바로 부르는 그 묶음의 JS·CSS. 나머지 조각과 그림은 슬라이드를 넘길 때 받는다. */
export function firstScreenFiles(indexHtml: string, deckId: number): string[] {
	const pattern = new RegExp(`(?:src|href)="(/decks/${deckId}/[^"]+\\.(?:js|css))"`, 'g');
	return [...new Set([...indexHtml.matchAll(pattern)].map((m) => m[1]))].sort();
}

/** 첫 화면과 그 파일들을 받는다. 다 받았으면 참. 받지 못해도 던지지 않는다(화면에 알리지 않는다). */
export async function prefetchDeck(deckId: number, fetchFn: typeof fetch = fetch): Promise<boolean> {
	const init: RequestInit = { credentials: 'same-origin' };
	try {
		const index = await fetchFn(`/decks/${deckId}/index.html`, init);
		if (!index.ok) return false;
		const files = firstScreenFiles(await index.text(), deckId);
		const responses = await Promise.all(files.map((file) => fetchFn(file, init)));
		await Promise.all(responses.map((r) => r.arrayBuffer().catch(() => null))); // 끝까지 받아야 캐시에 남는다
		return responses.every((r) => r.ok);
	} catch {
		return false;
	}
}

/** Slidev 묶음과 공개 PDF(10MB 이하)를 분기해 미리 받는다(011 T020). */
export async function prefetchSlideSource(target: PrefetchTarget, fetchFn: typeof fetch = fetch): Promise<boolean> {
	const { classroomId, sessionId, deck } = target;
	if (deckKindOf(deck) === 'pdf') {
		if (!deck.public) return false;
		if (typeof deck.size_bytes !== 'number' || deck.size_bytes <= 0 || deck.size_bytes > PDF_PREFETCH_MAX_BYTES) {
			return false;
		}
		try {
			const res = await fetchFn(pdfSlideFileUrl(classroomId, sessionId, deck.id), { credentials: 'same-origin' });
			if (!res.ok) return false;
			await res.arrayBuffer();
			return true;
		} catch {
			return false;
		}
	}
	return prefetchDeck(deck.id, fetchFn);
}
