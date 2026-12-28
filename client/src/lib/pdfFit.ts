/**
 * PDF 뷰어 인자 파싱·출처 경로·contain 비율 계산(011 T005, AC10, AC11).
 *
 * 임의 URL은 받지 않고 숫자 번호(c, s, l)만 받아 같은 출처 상대 경로를 만든다.
 */

export type PdfViewerParams = {
	classroomId: number;
	sessionId: number;
	linkId: number;
	preview: boolean;
};

export type FitSize = {
	scale: number;
	width: number;
	height: number;
};

const POSITIVE_INT = /^\d+$/;

function parsePositiveInt(raw: string | null): number | null {
	if (!raw || !POSITIVE_INT.test(raw)) return null;
	const value = Number(raw);
	if (!Number.isSafeInteger(value) || value < 1) return null;
	return value;
}

/** 쿼리에서 `c`, `s`, `l`, `preview`를 읽는다. 하나라도 유효한 양의 정수가 아니면 null. */
export function parsePdfViewerParams(searchParams: Pick<URLSearchParams, 'get'>): PdfViewerParams | null {
	const classroomId = parsePositiveInt(searchParams.get('c'));
	const sessionId = parsePositiveInt(searchParams.get('s'));
	const linkId = parsePositiveInt(searchParams.get('l'));
	if (classroomId === null || sessionId === null || linkId === null) return null;
	return {
		classroomId,
		sessionId,
		linkId,
		preview: searchParams.get('preview') === '1'
	};
}

/** 같은 출처 PDF 경로. 미리 보기는 교수 전용 006/011 경로를, 수업 화면은 수업용 경로를 쓴다. */
export function pdfSourceUrl(params: PdfViewerParams): string {
	if (params.preview) {
		return `/api/classrooms/${params.classroomId}/sessions/${params.sessionId}/pdf`;
	}
	return `/api/class/${params.classroomId}/sessions/${params.sessionId}/slides/${params.linkId}.pdf`;
}

/** 16:9 고정 상자 안에 쪽을 잘림 없이 가운데 배치하는 contain 배율 계산(AC10, AC11). */
export function computeContainScale(
	boxWidth: number,
	boxHeight: number,
	pageWidth: number,
	pageHeight: number
): FitSize | null {
	if (
		!Number.isFinite(boxWidth) ||
		!Number.isFinite(boxHeight) ||
		!Number.isFinite(pageWidth) ||
		!Number.isFinite(pageHeight) ||
		boxWidth <= 0 ||
		boxHeight <= 0 ||
		pageWidth <= 0 ||
		pageHeight <= 0
	) {
		return null;
	}
	const scale = Math.min(boxWidth / pageWidth, boxHeight / pageHeight);
	return {
		scale,
		width: pageWidth * scale,
		height: pageHeight * scale
	};
}

/** 캔버스 배율을 1~2 범위로 제한해 모바일 메모리 과다 사용을 막는다. */
export function clampedDpr(rawDpr: number | undefined): number {
	if (!rawDpr || !Number.isFinite(rawDpr) || rawDpr < 1) return 1;
	return Math.min(rawDpr, 2);
}

/** 화면 낭독기용 쪽 안내 문자열(AC23). */
export function formatPageAnnouncement(slide: number, total: number): string {
	return `${slide} / ${total}쪽`;
}

/** 빠르게 쪽을 넘길 때 마지막 쪽 안내만 한 번 알리는 디바운스 도우미. */
export function createPageAnnouncer(onAnnounce: (text: string) => void, delayMs = 250) {
	let timer: ReturnType<typeof setTimeout> | null = null;
	return {
		schedule(slide: number, total: number) {
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				onAnnounce(formatPageAnnouncement(slide, total));
			}, delayMs);
		},
		cancel() {
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
		}
	};
}
