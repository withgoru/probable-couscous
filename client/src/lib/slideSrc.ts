/**
 * Slidev 묶음 / PDF 슬라이드 공용 iframe 주소·키 도우미(011 T019, AC10, AC13, AC14).
 *
 * 두 표(`decks`, `session_pdf_links`)의 id가 겹칠 수 있으므로 `{#key}`에는 `deckKey(deck)`를 쓴다.
 */

export type DeckKind = 'slidev' | 'pdf';
export type DeckRef = { id: number; kind?: DeckKind };

export function deckKindOf(deck: { kind?: DeckKind } | null | undefined): DeckKind {
	return deck?.kind === 'pdf' ? 'pdf' : 'slidev';
}

export function deckKey(deck: DeckRef): string {
	return `${deckKindOf(deck)}:${deck.id}`;
}

export function slideSrc(deck: DeckRef, classroomId: number, sessionId: number): string {
	if (deckKindOf(deck) === 'pdf') {
		return `/viewer/pdf?c=${classroomId}&s=${sessionId}&l=${deck.id}`;
	}
	return `/decks/${deck.id}/`;
}

export function pdfSlideFileUrl(classroomId: number, sessionId: number, linkId: number): string {
	return `/api/class/${classroomId}/sessions/${sessionId}/slides/${linkId}.pdf`;
}
