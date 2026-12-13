// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import SessionsPage from './+page.svelte';

afterEach(cleanup);

const s = (id: number, title: string, status: 'scheduled' | 'live' | 'ended', extra: Record<string, unknown> = {}) => ({
	id, title, status, sort_order: id, created_at: '2026-03-01T09:00:00+00:00', can_delete: false, deck: null, pdf: null, quiz_count: 0, ...extra
});
const classroom = { id: 3, name: '웹', section_name: null, status: 'active' };
const publish = (conn: unknown) => ({
	configured: true, message: null, connection: conn, settings_url: null,
	sessions: [
		{ session_id: 1, state: 'published', last_published_at: '2026-12-03T12:00:00+09:00', commit_url: null, folder_url: null },
		{ session_id: 2, state: 'none', last_published_at: null, commit_url: null, folder_url: null }
	]
});
const conn = { status: 'ok', repo: 'a/b', visibility: 'private' };
const render_ = (data: Record<string, unknown>) =>
	render(SessionsPage, { data: { classroom, sessions: [], sessionsFailed: false, notice: null, publish: null, ...data } as never });

describe('회차 탭 목록', () => {
	it('회차를 순서대로 한 줄씩 보인다', () => {
		render_({ sessions: [s(1, '1주차', 'ended'), s(2, '2주차', 'live'), s(3, '3주차', 'scheduled')], publish: publish(conn) });
		const items = screen.getAllByRole('listitem');
		expect(items.map((li) => within(li).getByRole('link', { name: /주차/ }).textContent)).toEqual(['1주차', '2주차', '3주차']);
		expect(within(items[0]).getByText(/^공개됨 · /)).toBeTruthy();
		expect(within(items[1]).getByText('공개 안 함')).toBeTruthy();
		expect(screen.getAllByRole('link', { name: /수업 화면으로/ })).toHaveLength(1);
	});
	it('저장소 연결이 없으면 모든 줄이 저장소 미연결이다', () => {
		render_({ sessions: [s(1, '1주차', 'ended'), s(2, '2주차', 'scheduled')], publish: publish(null) });
		expect(screen.getAllByText('저장소 미연결')).toHaveLength(2);
	});
	it('공개 정보를 못 불러와도 줄은 보인다', () => {
		render_({ sessions: [s(1, '1주차', 'ended')], publish: null });
		expect(screen.getByText('확인하지 못함')).toBeTruthy();
	});
	it('제목(h1)과 목록 이름이 있고 새 회차 버튼 자리가 목록 위에 비어 있다', () => {
		render_({ sessions: [s(1, '1주차', 'ended')] });
		expect(screen.getByRole('heading', { level: 1, name: '회차' })).toBeTruthy();
		expect(screen.getByRole('list', { name: '회차 목록' })).toBeTruthy();
		expect(document.querySelector('[data-slot="session-list-actions"]')).toBeTruthy();
	});
	it('회차가 없으면 목록 대신 빈 상태 글이 있다', () => {
		render_({ sessions: [] });
		expect(screen.getByText('아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.')).toBeTruthy();
	});
	it('회차 목록을 못 불러왔으면(레이아웃이 안내함) 빈 상태 글을 보이지 않는다', () => {
		render_({ sessions: null, sessionsFailed: true });
		expect(screen.queryByText(/아직 회차가 없습니다/)).toBeNull();
	});
});
