import { describe, expect, it } from 'vitest';
import type { PublishCard } from '#lib/api.js';
import { materialsText, publishStatus, sessionStatusText } from './sessionList';

const deck = { id: 1, original_name: 'a.zip', slide_count: 3, size_bytes: 10, uploaded_at: '2026-03-01T00:00:00Z', available: true, public: false };
const pdf = { original_name: 'a.pdf', size_bytes: 10 };
const base = { deck: null, pdf: null, quiz_count: 0 };

describe('수업 상태 글 (AC18)', () => {
	it('수업 전 / 수업 중 / 수업 종료', () => {
		expect(sessionStatusText('scheduled')).toBe('수업 전');
		expect(sessionStatusText('live')).toBe('수업 중');
		expect(sessionStatusText('ended')).toBe('수업 종료');
	});
});

describe('자료 상태 글 (AC19)', () => {
	it('있는 것과 없는 것을 모두 적는다', () => {
		expect(materialsText({ ...base, deck, quiz_count: 2 })).toBe('슬라이드 묶음 있음 · PDF 없음 · 퀴즈 2개');
		expect(materialsText({ ...base, pdf })).toBe('슬라이드 묶음 없음 · PDF 있음 · 퀴즈 0개');
	});
	it('아무것도 없으면 "자료 없음"', () => {
		expect(materialsText(base)).toBe('자료 없음');
		expect(materialsText({ deck: null })).toBe('자료 없음'); // 서버가 값을 안 준 옛 응답도 깨지지 않는다
	});
});

const connection = { status: 'ok', repo: 'a/b', visibility: 'private' } as unknown as PublishCard['connection'];
const card = (state: 'none' | 'published' | 'publishing' | 'checking', at: string | null = null, conn = connection): PublishCard => ({
	configured: true,
	message: null,
	connection: conn,
	settings_url: null,
	sessions: [{ session_id: 5, state, last_published_at: at, commit_url: null, folder_url: null }]
});

describe('공개 상태 (AC20)', () => {
	it('006 상태를 글로 옮긴다', () => {
		expect(publishStatus(card('none'), 5)).toMatchObject({ label: '공개 안 함' });
		expect(publishStatus(card('published', '2026-12-03T12:00:00+09:00'), 5).label).toMatch(/^공개됨 · \d{4}-\d{2}-\d{2}$/);
		expect(publishStatus(card('publishing'), 5)).toMatchObject({ label: '공개 중' });
		expect(publishStatus(card('checking'), 5)).toMatchObject({ label: '확인 중' });
	});
	it('저장소 연결이 없으면 "저장소 미연결"', () => {
		expect(publishStatus(card('none', null, null), 5).label).toBe('저장소 미연결');
	});
	it('공개 정보를 못 불러왔거나 회차가 없으면 알 수 없음을 글로 알린다', () => {
		expect(publishStatus(null, 5).label).toBe('확인하지 못함');
		expect(publishStatus(card('none'), 99).label).toBe('공개 안 함');
	});
});
