import { describe, expect, it } from 'vitest';
import { fileSize, publishDate, publishDateTime, recordKindLabel, selectionCount } from './publishFormat';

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

describe('publishDateTime', () => {
	it('시각을 "YYYY-MM-DD HH:MM"으로 보인다(이 기기의 시간대)', () => {
		expect(publishDateTime(new Date(2026, 11, 3, 16, 42).toISOString())).toBe('2026-12-03 16:42');
		expect(publishDateTime(new Date(2026, 0, 5, 9, 5).toISOString())).toBe('2026-01-05 09:05');
	});
});

describe('recordKindLabel (AC24 종류)', () => {
	it.each([
		['connect', '연결'],
		['disconnect', '연결 끊기'],
		['change', '저장소 바꾸기'],
		['publish', '공개'],
		['republish', '다시 공개'],
		['unpublish', '내리기']
	])('%s → %s', (kind, label) => expect(recordKindLabel(kind)).toBe(label));
	it('모르는 종류는 값 그대로 보인다', () => expect(recordKindLabel('zzz')).toBe('zzz'));
});

describe('selectionCount (기록의 올린 항목 수)', () => {
	it('보낸 항목·PDF·묶음·퀴즈를 합한다', () =>
		expect(selectionCount({ items: [1, 2], pdf: 9, deck: null, quizzes: [4] })).toBe(4));
	it('선택이 없으면 0', () => {
		expect(selectionCount(null)).toBe(0);
		expect(selectionCount({ items: [], pdf: null, deck: null, quizzes: [] })).toBe(0);
	});
});
