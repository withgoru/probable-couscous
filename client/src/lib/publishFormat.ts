const KB = 1024;
const MB = 1024 * 1024;

/** 파일 크기를 "2.4MB", "300KB"로 보인다. 1MB보다 작으면 KB(올림, 최소 1KB). */
export function fileSize(bytes: number): string {
	if (bytes >= MB) return `${(bytes / MB).toFixed(1)}MB`;
	return `${Math.max(1, Math.ceil(bytes / KB))}KB`;
}

/** 공개한 날짜를 "2026-12-03"처럼 보인다(이 기기의 시간대). */
export function publishDate(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 기록의 시각을 "2026-12-03 16:42"처럼 보인다(이 기기의 시간대). */
export function publishDateTime(iso: string): string {
	const d = new Date(iso);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${publishDate(iso)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const KIND_LABELS: Record<string, string> = {
	connect: '연결',
	disconnect: '연결 끊기',
	change: '저장소 바꾸기',
	publish: '공개',
	republish: '다시 공개',
	unpublish: '내리기'
};
/** 기록 종류의 한국어 이름(AC24). 모르는 값은 그대로 보인다. */
export const recordKindLabel = (kind: string): string => KIND_LABELS[kind] ?? kind;

/** 기록의 "올린 항목 수": 선택한 보낸 항목·PDF·묶음·퀴즈의 합. 선택이 없으면 0. */
export function selectionCount(sel: { items: number[]; pdf: number | null; deck: number | null; quizzes: number[] } | null): number {
	if (!sel) return 0;
	return sel.items.length + (sel.pdf === null ? 0 : 1) + (sel.deck === null ? 0 : 1) + sel.quizzes.length;
}
