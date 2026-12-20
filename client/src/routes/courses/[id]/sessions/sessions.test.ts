// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({
	invalidate: vi.fn(() => Promise.resolve()),
	goto: vi.fn(() => Promise.resolve()),
	beforeNavigate: vi.fn()
}));
vi.mock('$app/navigation', () => nav);
const api = vi.hoisted(() => ({ createSession: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), createSession: api.createSession }));
import { fireEvent, waitFor } from '@testing-library/svelte';
import SessionsPage from './+page.svelte';

beforeEach(() => {
	nav.invalidate.mockClear();
	nav.goto.mockClear();
	api.createSession.mockReset();
});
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
	it('제목(h1)과 목록 이름이 있고 새 회차 버튼이 목록 위에 있다', () => {
		render_({ sessions: [s(1, '1주차', 'ended')] });
		expect(screen.getByRole('heading', { level: 1, name: '회차' })).toBeTruthy();
		const list = screen.getByRole('list', { name: '회차 목록' });
		const button = screen.getByRole('button', { name: '새 회차' });
		expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(document.querySelector('[data-slot="session-list-actions"]')?.contains(button)).toBe(true);
	});
	it('회차가 없으면 목록 대신 빈 상태 글과 첫 회차 만들기가 같은 자리에 있다', () => {
		render_({ sessions: [] });
		const text = screen.getByText('아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.');
		const button = screen.getByRole('button', { name: '첫 회차 만들기' });
		expect(text.parentElement).toBe(button.parentElement);
		expect(screen.queryByRole('button', { name: '새 회차' })).toBeNull();
	});
	it('회차가 없으면 순서 안내가 번호 목록으로 네 단계를 차례로 읽힌다 (AC54)', () => {
		render_({ sessions: [] });
		const list = screen.getByRole('list', { name: '순서:' });
		const items = within(list).getAllByRole('listitem');
		const read = (li: Element) => {
			const c = li.cloneNode(true) as Element;
			c.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
			return c.textContent?.trim();
		};
		expect(items.map(read)).toEqual(['1. 회차 만들기', '2. 자료 올리기', '3. 퀴즈 만들기', '4. 수업 시작']);
		expect(list.tagName).toBe('OL');
		// 보이는 글이 스펙 문구와 같다(번호는 글자, 화살표는 장식)
		const wrap = list.parentElement as HTMLElement;
		expect(wrap.textContent?.replace(/\s+/g, ' ').trim()).toBe('순서: 1. 회차 만들기 → 2. 자료 올리기 → 3. 퀴즈 만들기 → 4. 수업 시작');
		// 장식인 화살표 셋만 숨긴다(번호는 낭독기가 읽는다)
		expect(list.querySelectorAll('[aria-hidden="true"]')).toHaveLength(3);
	});
	it('순서 안내는 빈 상태 글과 첫 회차 만들기 버튼 아래에 있고 폼이 열려도 남는다 (AC22)', async () => {
		render_({ sessions: [] });
		const text = screen.getByText('아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.');
		const list = screen.getByRole('list', { name: '순서:' });
		const button = screen.getByRole('button', { name: '첫 회차 만들기' });
		expect(text.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		await fireEvent.click(button);
		expect(screen.getByRole('textbox', { name: '회차 이름' })).toBeTruthy();
		expect(screen.getByRole('list', { name: '순서:' })).toBeTruthy();
	});
	it('회차가 있으면 순서 안내가 없다 (AC54)', () => {
		render_({ sessions: [s(1, '1주차', 'ended')] });
		expect(screen.queryByRole('list', { name: '순서:' })).toBeNull();
		expect(screen.queryByText(/순서:/)).toBeNull();
	});
	it('회차 목록을 못 불러왔으면 순서 안내도 없다', () => {
		render_({ sessions: null, sessionsFailed: true });
		expect(screen.queryByRole('list', { name: '순서:' })).toBeNull();
		expect(screen.queryByText(/순서:/)).toBeNull();
	});
	it('회차 목록을 못 불러왔으면(레이아웃이 안내함) 빈 상태 글을 보이지 않는다', () => {
		render_({ sessions: null, sessionsFailed: true });
		expect(screen.queryByText(/아직 회차가 없습니다/)).toBeNull();
		expect(screen.queryByRole('button', { name: /회차/ })).toBeNull();
	});
});

describe('출석부 내려받기 (003 AC24가 회차 탭 위쪽에 둔다)', () => {
	it('목록 위에 출석부 내려받기 버튼이 있다(강좌 단위)', () => {
		render_({ sessions: [s(1, '1주차', 'ended')] });
		const list = screen.getByRole('list', { name: '회차 목록' });
		const button = screen.getByRole('button', { name: '출석부 내려받기(CSV)' });
		expect(button.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});
	it('회차가 없어도 보인다', () => {
		render_({ sessions: [] });
		expect(screen.getByRole('button', { name: '출석부 내려받기(CSV)' })).toBeTruthy();
	});
});

describe('새 회차 만들기 (AC22)', () => {
	it('만들면 이동하지 않고 목록을 다시 받고 "회차를 만들었습니다: 이름"을 알린다', async () => {
		api.createSession.mockResolvedValue(s(9, '3주차 1회차', 'scheduled'));
		render_({ sessions: [s(1, '1주차', 'ended')] });
		await fireEvent.click(screen.getByRole('button', { name: '새 회차' }));
		await fireEvent.input(screen.getByRole('textbox', { name: '회차 이름' }), { target: { value: '3주차 1회차' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
		expect(api.createSession).toHaveBeenCalledWith(3, '3주차 1회차');
		expect(nav.goto).not.toHaveBeenCalled();
		expect(screen.getByText('회차를 만들었습니다: 3주차 1회차').closest('[role="status"]')).toBeTruthy();
		expect(screen.queryByRole('textbox', { name: '회차 이름' })).toBeNull();
	});
	it('첫 회차 만들기도 같은 폼을 열고 만든 뒤 안내가 남는다', async () => {
		api.createSession.mockResolvedValue(s(1, '1주차', 'scheduled'));
		render_({ sessions: [] });
		await fireEvent.click(screen.getByRole('button', { name: '첫 회차 만들기' }));
		await fireEvent.input(screen.getByRole('textbox', { name: '회차 이름' }), { target: { value: '1주차' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		await waitFor(() => expect(screen.getByText('회차를 만들었습니다: 1주차').closest('[role="status"]')).toBeTruthy());
	});
	it('취소하면 폼이 닫히고 버튼이 다시 보인다', async () => {
		render_({ sessions: [s(1, '1주차', 'ended')] });
		await fireEvent.click(screen.getByRole('button', { name: '새 회차' }));
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		expect(screen.queryByRole('textbox', { name: '회차 이름' })).toBeNull();
		expect(screen.getByRole('button', { name: '새 회차' })).toBeTruthy();
	});
});
