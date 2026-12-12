import { describe, expect, it } from 'vitest';
import type { PublishPreview } from './api';
import { blockMessage, buildSelection, initialChecks, summarize, type Checks } from './publishPrepare';

const MB = 1024 * 1024;
const cand = (id: number, over: Record<string, unknown> = {}) => ({
	id,
	checked: false,
	is_new: false,
	warning: null,
	blocked: null,
	file_count: 0,
	bytes: 100,
	preview: {},
	...over
});
const section = (candidates: ReturnType<typeof cand>[], extra: Record<string, unknown> = {}) => ({
	empty_message: candidates.length ? null : '없음',
	candidates,
	...extra
});
function preview(over: Record<string, unknown> = {}): PublishPreview {
	return {
		blocked: null,
		limits: { max_files: 300, max_bytes: 60 * MB },
		document: { file_count: 1, bytes: 1000 },
		items: section([cand(1, { checked: true }), cand(2, { checked: true, warning: '경고' }), cand(3, { checked: true, bytes: 50 })]),
		pdf: section([cand(9, { file_count: 1, bytes: 2 * MB, needs_notes_confirmation: true })]),
		deck: section([cand(5, { file_count: 40, bytes: 10 * MB }), cand(6, { blocked: '막힘', file_count: 0 })]),
		quizzes: section([cand(21, { bytes: 30 }), cand(22, { bytes: 20 })]),
		snapshot: 's',
		...over
	} as unknown as PublishPreview;
}

describe('기본 체크', () => {
	it('서버가 정한 checked를 그대로 쓴다(경고·막힘은 서버가 이미 해제)', () => {
		const p = preview();
		const base = initialChecks(p);
		expect(base['items:1']).toBe(true);
		expect(base['pdf:9']).toBe(false);
		expect(base['deck:6']).toBe(false);
		expect(base['quizzes:21']).toBe(false);
	});

	it('막힌 묶음은 서버가 checked를 보냈어도 체크하지 않는다', () => {
		const p = preview({ deck: section([cand(6, { checked: true, blocked: '막힘' })]) });
		expect(initialChecks(p)['deck:6']).toBe(false);
	});
});

describe('합계와 한도', () => {
	it('문서 1개와 문서 크기에 고른 것의 파일 수와 크기를 더한다', () => {
		const p = preview();
		const checks: Checks = { ...initialChecks(p), 'items:2': false, 'deck:5': true, 'quizzes:21': true };
		expect(summarize(p, checks)).toEqual({ count: 4, files: 1 + 40, bytes: 1000 + 100 + 50 + 10 * MB + 30 });
	});

	it('고른 것이 없으면 0이다', () => {
		expect(summarize(preview(), {})).toEqual({ count: 0, files: 0, bytes: 0 });
	});

	it('서버가 준 한도를 넘어야 막는다(같으면 괜찮다)', () => {
		const limit = (max_files: number, max_bytes: number) => preview({ limits: { max_files, max_bytes } });
		const one: Checks = { 'items:1': true }; // 파일 1개, 크기 1000 + 100
		expect(blockMessage(limit(1, 1100), one, false)).toBeNull();
		expect(blockMessage(limit(1, 1099), one, false)).toContain('한 번에 파일');
		expect(blockMessage(limit(0, 1100), one, false)).toContain('한 번에 파일');
	});

	it('파일 수나 크기가 한도를 넘으면 한도 문구', () => {
		const p = preview({ limits: { max_files: 300, max_bytes: 1000 } });
		expect(blockMessage(p, { 'items:1': true }, false)).toBe('한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요.');
		const many = preview({ limits: { max_files: 10, max_bytes: 60 * MB } });
		expect(blockMessage(many, { 'deck:5': true }, false)).toBe('한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요.');
	});
});

describe('막힘 문구는 한 번에 한 가지', () => {
	it('고른 것이 없으면 항목 고르기 문구가 먼저다', () => {
		expect(blockMessage(preview(), {}, false)).toBe('공개할 항목을 하나 이상 고르세요.');
	});

	it('PDF를 골랐는데 확인하지 않았으면 PDF 문구가 한도보다 먼저다', () => {
		const p = preview({ limits: { max_files: 1, max_bytes: 1 } });
		expect(blockMessage(p, { 'pdf:9': true }, false)).toBe('PDF에 발표자 노트가 없는지 확인해 주세요.');
		expect(blockMessage(p, { 'pdf:9': true }, true)).toContain('한 번에 파일 300개');
	});

	it('문제가 없으면 null', () => {
		expect(blockMessage(preview(), { 'items:1': true }, false)).toBeNull();
	});
});

describe('올릴 선택', () => {
	it('번호만 종류별로 담고 막힌 것은 뺀다', () => {
		const p = preview();
		const checks: Checks = { 'items:1': true, 'items:3': true, 'pdf:9': true, 'deck:6': true, 'quizzes:22': true };
		expect(buildSelection(p, checks)).toEqual({ items: [1, 3], pdf: 9, deck: null, quizzes: [22] });
	});
});
