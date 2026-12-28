// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), replaceState: vi.fn(), beforeNavigate: vi.fn() }));
const api = vi.hoisted(() => ({
	fetchAttendanceTable: vi.fn(async () => ({ started: false })),
	fetchSessionChat: vi.fn(async (): Promise<unknown[]> => []),
	fetchLookups: vi.fn(async (): Promise<unknown[]> => []),
	fetchQuizzes: vi.fn(async (): Promise<unknown[]> => []),
	fetchPdfInfo: vi.fn(async () => null),
	fetchCoursePdfs: vi.fn(async () => [{ id: 10, original_name: 'a.pdf', size_bytes: 100, page_count: 5, status: 'ready', uploaded_at: '2026-12-28T00:00:00Z', sessions: [] }]),
	linkSessionPdf: vi.fn(async () => ({ link_id: 1, pdf_id: 10, original_name: 'a.pdf', first_page: 1, last_page: 5, page_count: 5, as_slides: false, public: false, size_bytes: 100, status: 'ready' })),
	fetchPublishCard: vi.fn(async () => ({ configured: true, message: null, connection: null, settings_url: null, sessions: [] })),
	startSession: vi.fn(async () => ({})),
	resumeSession: vi.fn(async () => ({})),
	renameSession: vi.fn(),
	deleteSession: vi.fn(),
	uploadPdf: vi.fn()
}));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { fireEvent, waitFor, within } from '@testing-library/svelte';
import { load } from './+page.js';
import SessionPage from './+page.svelte';

afterEach(() => {
	window.history.replaceState(null, '', '/');
	cleanup();
	vi.clearAllMocks();
});

const COURSE = { id: 7, name: '자료구조', section_name: 'A분반', status: 'active', student_count: 3, session_count: 3, created_at: '' } as const;
const session = (id: number, title: string, status: 'scheduled' | 'live' | 'ended', deck: unknown = null) => ({
	id, title, status, sort_order: id, created_at: '', can_delete: status === 'scheduled', deck
});
const DECK = { id: 1, slide_count: 3, available: true, public: false, uploaded_at: '2026-01-01T00:00:00Z', size_bytes: 10, filename: 'a.zip' };
type ClassStatus = 'scheduled' | 'live' | 'ended';
const SESSIONS = [session(1, '1주차', 'ended'), session(2, '2주차', 'live'), session(3, '3주차', 'scheduled')];
const show = (props: { data: never }) => render(SessionPage, { ...props, params: { id: '7', sessionId: '0' } } as never);
const data = (sessionId: number | null, sessions: unknown = SESSIONS, over = {}) =>
	({ classroom: COURSE, sessions, sessionsFailed: false, notice: null, sessionId, ...over }) as never;

describe('회차 화면 load', () => {
	it('주소의 회차 번호를 숫자로 돌려주고, 숫자가 아니면 null이다', () => {
		expect(load({ params: { id: '7', sessionId: '3' } } as never)).toEqual({ sessionId: 3 });
		expect(load({ params: { id: '7', sessionId: 'abc' } } as never)).toEqual({ sessionId: null });
	});
});

describe('회차 화면 틀(AC24, AC25, AC28)', () => {
	it('위쪽에 회차 이름(화면 대표 제목 하나)과 상태 배지가 있다', () => {
		show({ data: data(3) });
		const h1 = screen.getAllByRole('heading', { level: 1 });
		expect(h1).toHaveLength(1);
		expect(h1[0].textContent).toBe('3주차');
		expect(screen.getByText('수업 전')).toBeTruthy();
	});

	it('상태 배지: 수업 중, 수업 종료', () => {
		show({ data: data(2) });
		expect(screen.getByText('수업 중')).toBeTruthy();
		cleanup();
		show({ data: data(1) });
		expect(screen.getByText('수업 종료')).toBeTruthy();
	});

	it('수업 전에는 수업 시작, 수업 중에는 수업 화면으로, 수업 종료에는 이어서 수업하기 하나만 주 버튼이다', () => {
		show({ data: data(3, [session(3, '3주차', 'scheduled')]) });
		expect(screen.getByRole('button', { name: '수업 시작' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '이어서 수업하기' })).toBeNull();
		cleanup();
		show({ data: data(2) });
		expect(screen.getByRole('link', { name: '수업 화면으로' }).getAttribute('href')).toBe('/courses/7/live');
		cleanup();
		show({ data: data(1, [session(1, '1주차', 'ended')]) });
		expect(screen.getByRole('button', { name: '이어서 수업하기' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '수업 시작' })).toBeNull();
	});

	it('상태마다 주 버튼은 정확히 하나이고 다른 상태의 주 버튼은 없다 (AC24)', () => {
		const main = () =>
			['수업 시작', '이어서 수업하기', '수업 화면으로'].flatMap((name) =>
				screen.queryAllByRole(name === '수업 화면으로' ? 'link' : 'button', { name }).map(() => name)
			);
		const cases: [ClassStatus, string][] = [['scheduled', '수업 시작'], ['live', '수업 화면으로'], ['ended', '이어서 수업하기']];
		for (const [status, name] of cases) {
			cleanup();
			show({ data: data(3, [session(3, '3주차', status)]) });
			expect(main()).toEqual([name]);
		}
	});

	it('준비 요약은 이름·상태 배지·주 버튼 뒤, 첫 구역 앞에 있다 (AC24, 002 AC51)', () => {
		show({ data: data(3, [session(3, '3주차', 'scheduled')]) });
		const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
		const summary = screen.getByRole('list', { name: '준비 요약' });
		expect(after(screen.getByRole('heading', { level: 1 }), summary)).toBe(true);
		expect(after(screen.getByText('수업 전'), summary)).toBe(true);
		expect(after(screen.getByRole('button', { name: '수업 시작' }), summary)).toBe(true);
		expect(after(summary, screen.getByRole('region', { name: '자료' }))).toBe(true);
	});

	it('수업 시작은 슬라이드가 있어도 확인을 거쳐 시작한다 (002 AC53)', async () => {
		show({ data: data(3, [session(3, '3주차', 'scheduled', DECK)]) });
		await fireEvent.click(screen.getByRole('button', { name: '수업 시작' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(api.startSession).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '수업 시작' }));
		await waitFor(() => expect(api.startSession).toHaveBeenCalledWith(7, 3));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/live'));
	});

	it('준비 요약은 수업 전 회차에만, 구역들 위에 있다 (002 AC51)', () => {
		show({ data: data(3) });
		const summary = screen.getByRole('list', { name: '준비 요약' });
		const materials = screen.getByRole('heading', { level: 2, name: '자료' });
		expect(summary.compareDocumentPosition(materials) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		for (const id of [1, 2]) {
			cleanup();
			show({ data: data(id) });
			expect(screen.queryByRole('list', { name: '준비 요약' })).toBeNull();
		}
	});

	it('준비 요약의 모든 줄은 초점을 받을 수 있는 자리를 가리킨다 (002 AC51)', async () => {
		show({ data: data(3, [session(3, '3주차', 'scheduled', DECK)]) });
		await screen.findByRole('heading', { name: '퀴즈' });
		const links = within(screen.getByRole('list', { name: '준비 요약' })).getAllByRole('link');
		expect(links).toHaveLength(4);
		for (const link of links) expect(document.querySelector(link.getAttribute('href')!)?.getAttribute('tabindex')).toBe('-1');
	});

	it('자료 구역에 슬라이드 PDF 연결 카드가 있고 연결하면 목록을 다시 받는다 (009 AC25, 002 AC51)', async () => {
		show({ data: data(3) });
		const zone = screen.getByRole('region', { name: '자료' });
		const select = await within(zone).findByLabelText('강좌 PDF');
		await fireEvent.change(select, { target: { value: '10' } });
		await fireEvent.click(within(zone).getByRole('button', { name: 'PDF 연결' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
	});

	it('자료 구역 위에 바로 저장된다는 안내가 있고 저장 버튼은 없다 (002 AC52)', () => {
		show({ data: data(3, [session(3, '3주차', 'scheduled', DECK)]) });
		const zone = screen.getByRole('region', { name: '자료' });
		const hint = within(zone).getByText('올리거나 바꾸면 바로 저장됩니다.');
		const deckCard = within(zone).getByRole('region', { name: '이 회차의 자료' });
		expect(hint.compareDocumentPosition(deckCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(within(zone).queryByRole('button', { name: /저장/ })).toBeNull();
	});

	it('구역이 자료 → 출석 현황 → 퀴즈 → 채팅 기록과 작성자 확인 → 수업 후 공개 순서이고 모두 제목이다', () => {
		show({ data: data(1) });
		const names = ['자료', '출석 현황', '퀴즈', '채팅 기록과 작성자 확인', '수업 후 공개'];
		const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent?.trim());
		const at = names.map((n) => headings.indexOf(n));
		expect(at.every((i) => i >= 0)).toBe(true);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
	});

	it('출석부 CSV는 이 화면에 없다', () => {
		show({ data: data(1) });
		expect(screen.queryByRole('button', { name: /출석부/ })).toBeNull();
	});

	it('기존 컴포넌트가 들어 있다(자료·퀴즈·출석 현황·작성자 확인·조회 기록)', () => {
		show({ data: data(1) });
		for (const name of ['이 회차의 자료', '퀴즈', '출석 현황', '작성자 확인', '조회 기록']) {
			expect(screen.getByRole('heading', { name })).toBeTruthy();
		}
	});
});

describe('이름 바꾸기와 삭제(AC27)', () => {
	it('회차 화면 위쪽에 이름 바꾸기와 삭제가 있다', () => {
		show({ data: data(3) });
		expect(screen.getByRole('button', { name: '이름 바꾸기' })).toBeTruthy();
		expect((screen.getByRole('button', { name: '삭제' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('시작한 회차는 삭제가 꺼져 있고 이유가 보인다', () => {
		show({ data: data(1) });
		expect((screen.getByRole('button', { name: '삭제' }) as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByText('수업을 시작한 회차는 지울 수 없습니다.')).toBeTruthy();
	});

	it('삭제 뒤에는 회차 목록을 다시 받고 회차 목록으로 돌아간다', async () => {
		api.deleteSession.mockResolvedValue(undefined);
		show({ data: data(3) });
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses/7/sessions'));
		expect(api.deleteSession).toHaveBeenCalledWith(7, 3);
		expect(nav.invalidate).toHaveBeenCalledWith('app:sessions');
	});

	it('이름을 바꾸면 회차 목록을 다시 받는다', async () => {
		api.renameSession.mockResolvedValue({});
		show({ data: data(1) });
		await fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
		await fireEvent.input(await screen.findByRole('textbox', { name: '회차 이름' }), { target: { value: '새 이름' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
		expect(api.renameSession).toHaveBeenCalledWith(7, 1, '새 이름');
	});
});

describe('없는 회차·다른 강좌의 회차(오류와 예외)', () => {
	it.each([[null], [99]])('회차 번호 %s는 같은 안내와 회차 목록으로 링크를 보인다', (sessionId) => {
		show({ data: data(sessionId) });
		expect(screen.getByRole('alert').textContent).toContain('찾을 수 없습니다. 주소를 확인하거나 회차 목록에서 다시 열어 주세요.');
		expect(screen.getByRole('link', { name: '회차 목록으로' }).getAttribute('href')).toBe('/courses/7/sessions');
		expect(screen.queryByRole('button', { name: '수업 시작' })).toBeNull();
		expect(screen.queryByRole('heading', { name: '퀴즈' })).toBeNull();
	});

	it('회차 목록을 못 불러왔으면 안내는 레이아웃이 맡고 이 화면은 없다고 말하지 않는다', () => {
		show({ data: data(3, null, { sessionsFailed: true }) });
		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.queryByRole('link', { name: '회차 목록으로' })).toBeNull();
	});
});

describe('수업 시작을 취소하고 온 뒤(002 AC55, ?cancelled=1)', () => {
	const NOTICE = '수업 시작을 취소했습니다.';
	const arrive = () => window.history.replaceState(null, '', '/courses/7/sessions/3?cancelled=1');

	it('수업 전 회차에 한 번 알리고 주소에서 cancelled를 지운다', () => {
		arrive();
		show({ data: data(3) });
		const notice = screen.getByText(NOTICE).closest('[role="status"]')!;
		expect(notice.className).toContain('alert-info');
		expect(nav.replaceState).toHaveBeenCalledWith('/courses/7/sessions/3', {});
	});

	it('값이 없으면 알리지 않는다', () => {
		show({ data: data(3) });
		expect(screen.queryByText(NOTICE)).toBeNull();
		expect(nav.replaceState).not.toHaveBeenCalled();
	});

	it('다시 수업을 시작하면 사라진다', async () => {
		arrive();
		const view = show({ data: data(3) });
		expect(screen.getByText(NOTICE)).toBeTruthy();
		await view.rerender({ params: { id: '7', sessionId: '0' }, data: data(3, [session(3, '3주차', 'live')]) });
		expect(screen.queryByText(NOTICE)).toBeNull();
		await view.rerender({ params: { id: '7', sessionId: '0' }, data: data(3) });
		expect(screen.queryByText(NOTICE)).toBeNull();
	});

	it('다른 회차로 옮기면 그 회차에는 보이지 않는다', async () => {
		arrive();
		const view = show({ data: data(3, [session(3, '3주차', 'scheduled'), session(4, '4주차', 'scheduled')]) });
		expect(screen.getByText(NOTICE)).toBeTruthy();
		await view.rerender({ params: { id: '7', sessionId: '0' }, data: data(4, [session(3, '3주차', 'scheduled'), session(4, '4주차', 'scheduled')]) });
		expect(screen.queryByText(NOTICE)).toBeNull();
	});
});
