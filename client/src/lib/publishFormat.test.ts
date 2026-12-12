import { describe, expect, it } from 'vitest';
import { fileSize, publishDate } from './publishFormat';

describe('fileSize', () => {
	it.each([
		[0, '1KB'],
		[1, '1KB'],
		[1024, '1KB'],
		[1536, '2KB'],
		[300 * 1024, '300KB'],
		[1024 * 1024 - 1, '1024KB'],
		[1024 * 1024, '1.0MB'],
		[2.4 * 1024 * 1024, '2.4MB'],
		[30 * 1024 * 1024, '30.0MB']
	])('%d바이트 → %s', (bytes, text) => expect(fileSize(bytes)).toBe(text));
});

describe('publishDate', () => {
	it('시각을 YYYY-MM-DD로 보인다(이 기기의 시간대)', () => {
		const d = new Date(2026, 11, 3, 16, 42); // 기기 시간대의 12월 3일
		expect(publishDate(d.toISOString())).toBe('2026-12-03');
	});
});
