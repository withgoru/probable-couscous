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
