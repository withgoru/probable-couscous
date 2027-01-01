// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	saveAttendanceMinutes: vi.fn(),
	saveChatStartMode: vi.fn(),
	archiveClassroom: vi.fn(),
	cloneClassroom: vi.fn(),
	deleteClassroom: vi.fn(),
	fetchChatWords: vi.fn(),
	fetchAssistants: vi.fn(),
	fetchAssistantInvite: vi.fn(),
	fetchAssistantPendingCodes: vi.fn(),
	fetchSlidevSource: vi.fn()
}));
const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()), replaceState: vi.fn(), beforeNavigate: vi.fn(), afterNavigate: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/adminLive.js', () => ({ connectAdmin: () => () => {} })); // 조교 카드(007 T024)의 실시간 연결은 열지 않는다
vi.mock('$app/state', () => ({ page: { url: new URL('http://localhost/courses/7/settings') } }));

import { ApiError, type Classroom } from '#lib/api.js';
import Page from './+page.svelte';

const COURSE: Classroom = {
	id: 7, name: '자료구조', section_name: 'A분반', status: 'active', student_count: 3, session_count: 1, created_at: '',
	attendance_minutes: 15, chat_start_mode: 'read_only'
};
const data = (over: Partial<Classroom> = {}) => ({ me: { id: 1, name: '교수' }, classroom: { ...COURSE, ...over }, sessions: [], sessionsFailed: false, notice: null });
const show = (over: Partial<Classroom> = {}) => render(Page, { data: data(over) } as never);

beforeEach(() => {
	for (const f of Object.values(api)) f.mockReset();
	api.saveAttendanceMinutes.mockImplementation(async (_c: number, m: number) => m);
	api.fetchChatWords.mockResolvedValue([{ id: 1, word: '바보' }]); // 금칙어 카드(007 T014)
	api.fetchAssistants.mockResolvedValue([]); // 조교 카드(007 T024)
	api.fetchAssistantInvite.mockResolvedValue({ token: null, url: null });
	api.fetchAssistantPendingCodes.mockResolvedValue([]);
	api.fetchSlidevSource.mockResolvedValue({
		configured: true,
		message: null,
		connection: null,
		settings_url: null,
		runs: []
	}); // 012 소스 저장소 카드(T011)
});
afterEach(() => {
	cleanup();
	vi.clearAllMocks();
});

describe('설정 탭 (AC16)', () => {
	it('조교 카드가 채팅 금칙어 카드 다음에 있고, 보관된 강좌에서는 읽기만이다 (007 T024)', async () => {
		show();
		const cards = screen.getAllByRole('region').map((r) => r.getAttribute('aria-labelledby') && document.getElementById(r.getAttribute('aria-labelledby')!)?.textContent);
		expect(cards.indexOf('조교')).toBe(cards.indexOf('채팅 금칙어') + 1);
		await screen.findByText('등록된 조교가 없습니다.');
		expect(screen.getByRole('button', { name: '조교 등록' })).toBeTruthy();
		cleanup();
		show({ status: 'archived' });
		await screen.findByText('등록된 조교가 없습니다.');
		expect(screen.queryByRole('button', { name: '조교 등록' })).toBeNull();
	});

	it('화면 대표 제목(h1)이 설정이다', () => {
		show();
		expect(screen.getByRole('heading', { level: 1, name: '설정' })).toBeTruthy();
	});

	it('출석 받는 시간과 채팅 시작 방식이 지금 값으로 보이고 기존처럼 저장한다', async () => {
		show();
		expect((screen.getByRole('radio', { name: '15분' }) as HTMLInputElement).checked).toBe(true);
		expect((screen.getByRole('radio', { name: '읽기 전용' }) as HTMLInputElement).checked).toBe(true);
		await fireEvent.click(screen.getByRole('radio', { name: '5분' }));
		expect(api.saveAttendanceMinutes).toHaveBeenCalledWith(7, 5);
	});

	it('보관, 분반 만들기가 있다(진행 중 강좌)', () => {
		show();
		expect(screen.getByRole('button', { name: '보관' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '분반 만들기' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '새 학기로 복제' })).toBeNull();
	});

	it('보관을 누르면 확인 창이 열리고 확인하면 보관한 뒤 강좌 정보를 다시 받는다', async () => {
		api.archiveClassroom.mockResolvedValue({ ...COURSE, status: 'archived' });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '보관' }));
		expect(await screen.findByText('자료구조 (A분반) 강좌를 보관할까요?')).toBeTruthy();
		expect(api.archiveClassroom).not.toHaveBeenCalled();
		const buttons = screen.getAllByRole('button', { name: '보관' });
		await fireEvent.click(buttons.at(-1)!);
		await waitFor(() => expect(api.archiveClassroom).toHaveBeenCalledWith(7));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:sessions'));
	});

	it('수업 중이라 보관이 거절되면 이유와 수업 화면으로 가는 길을 보인다', async () => {
		api.archiveClassroom.mockRejectedValue(new ApiError(409, '수업 중에는 보관할 수 없습니다.', null, { live_session_id: 3 }));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '보관' }));
		await screen.findByText('자료구조 (A분반) 강좌를 보관할까요?');
		await fireEvent.click(screen.getAllByRole('button', { name: '보관' }).at(-1)!);
		expect((await screen.findByRole('alert')).textContent).toContain('수업 중에는 보관할 수 없습니다.');
		expect(screen.getByRole('link', { name: '수업 화면으로' }).getAttribute('href')).toBe('/courses/7/live');
	});

	it('분반 만들기는 이름과 분반을 채운 폼을 열고 만들면 새 강좌를 열 수 있는 링크를 알린다', async () => {
		api.cloneClassroom.mockResolvedValue({ ...COURSE, id: 8, section_name: 'B분반' });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '분반 만들기' }));
		const name = (await screen.findByLabelText(/강좌 이름/)) as HTMLInputElement;
		expect(name.value).toBe('자료구조');
		const section = screen.getByLabelText(/분반/, { selector: 'input' }) as HTMLInputElement;
		await fireEvent.input(section, { target: { value: 'B분반' } });
		await fireEvent.click(within(name.closest('form')!).getByRole('radio', { name: '자료 포함(전체 복사한 뒤 수정)' }));
		await fireEvent.click(within(name.closest('form')!).getByRole('button', { name: /^만들기|^저장/ }));
		await waitFor(() => expect(api.cloneClassroom).toHaveBeenCalledWith(7, { name: '자료구조', section_name: 'B분반', materials: 'include' }));
		const done = await screen.findByText('강좌를 만들었습니다: 자료구조 (B분반)');
		expect(done.closest('[role="status"]')).not.toBeNull();
		expect(screen.getByRole('link', { name: '새 강좌 열기' }).getAttribute('href')).toBe('/courses/8/sessions');
	});

	it('폼을 취소하면 닫히고 열었던 버튼으로 초점이 돌아온다', async () => {
		show();
		const open = screen.getByRole('button', { name: '분반 만들기' });
		await fireEvent.click(open);
		await fireEvent.click(await screen.findByRole('button', { name: '취소' }));
		await waitFor(() => expect(document.activeElement).toBe(open));
	});
});

describe('보관된 강좌의 설정 탭 (AC17)', () => {
	it('보관 버튼은 없고 새 학기로 복제가 있다', () => {
		show({ status: 'archived' });
		expect(screen.queryByRole('button', { name: '보관' })).toBeNull();
		expect(screen.getByRole('button', { name: '새 학기로 복제' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '분반 만들기' })).toBeNull();
	});
});

// 001 T044 (AC58, AC60~AC62). 서버 문구와 확인 문구는 그대로 보인다.
const NOTICE =
	'이 강좌를 삭제합니다. 수강생 명단(이메일, 학번, 이름), 입장 요청, 올린 슬라이드, 출석, 채팅, 퀴즈, 앱에 있는 공개 기록이 지워지고 되돌릴 수 없습니다. 이전에 저장소에 올린 자료는 지워지지 않고 남습니다.';
const STARTED = '수업을 시작한 강좌는 먼저 보관해야 삭제할 수 있습니다.';
const openDelete = async () => {
	await fireEvent.click(screen.getByRole('button', { name: '강좌 삭제' }));
	return screen.findByRole('alertdialog');
};

describe('강좌 삭제 (설정 탭, AC58·AC60·AC61·AC62)', () => {
	it('설정 탭 맨 아래에 있고 높이가 44px 이상이다', () => {
		const { container } = show();
		const button = screen.getByRole('button', { name: '강좌 삭제' });
		expect(button.classList.contains('btn')).toBe(true);
		const sections = [...container.querySelectorAll('section')];
		expect(sections.at(-1)!.contains(button)).toBe(true);
		expect(button.hasAttribute('disabled')).toBe(false);
	});

	it('시작한 진행 중 강좌에서는 꺼져 있고 서버가 준 이유가 글로 보인다', () => {
		show({ delete_blocked_reason: STARTED });
		const button = screen.getByRole('button', { name: '강좌 삭제' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(screen.getByText(STARTED)).toBeTruthy();
		expect(button.getAttribute('aria-describedby')).toBe(screen.getByText(STARTED).id);
	});

	it('공개 진행 중 문구도 그대로 보인다', () => {
		show({ delete_blocked_reason: '공개가 끝난 뒤 삭제해 주세요.' });
		expect(screen.getByText('공개가 끝난 뒤 삭제해 주세요.')).toBeTruthy();
		expect((screen.getByRole('button', { name: '강좌 삭제' }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('보관된 강좌에서는 다른 쓰기 버튼 없이 삭제만 켜져 있다', () => {
		show({ status: 'archived', delete_blocked_reason: null });
		expect(screen.queryByRole('button', { name: '보관' })).toBeNull();
		expect((screen.getByRole('button', { name: '강좌 삭제' }) as HTMLButtonElement).disabled).toBe(false);
	});

	it('확인 창에 지워지는 항목과 되돌릴 수 없음, 저장소 자료가 남는다는 문장이 그대로 나오고 회차는 쓰지 않는다', async () => {
		show();
		const dialog = await openDelete();
		expect(dialog.textContent).toContain(NOTICE);
		expect(dialog.textContent).not.toContain('회차');
		expect(document.activeElement).toBe(screen.getByRole('button', { name: '취소' }));
	});

	it('강좌 이름 입력이 같을 때만 삭제가 켜지고, 다르면 안내가 글로 보인다', async () => {
		show({ section_name: null });
		await openDelete();
		const input = screen.getByLabelText('강좌 이름') as HTMLInputElement;
		const del = () => screen.getByRole('button', { name: '삭제' }) as HTMLButtonElement;
		expect(del().disabled).toBe(true);
		expect(screen.queryByText(/일치하지 않습니다/)).toBeNull(); // 아직 아무것도 입력하지 않았다
		await fireEvent.input(input, { target: { value: '자료구' } });
		expect(del().disabled).toBe(true);
		expect(screen.getByText('입력한 이름이 강좌 이름과 다릅니다. 강좌 이름을 그대로 입력해 주세요: 자료구조')).toBeTruthy();
		expect(input.getAttribute('aria-invalid')).toBe('true');
		await fireEvent.input(input, { target: { value: '자료구조' } });
		expect(del().disabled).toBe(false);
		expect(screen.queryByText(/다릅니다/)).toBeNull();
	});

	it('삭제하면 서버에 이름을 보내고 목록으로 이동한다', async () => {
		api.deleteClassroom.mockResolvedValue(undefined);
		show({ section_name: null });
		await openDelete();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '자료구조' } });
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		await waitFor(() => expect(api.deleteClassroom).toHaveBeenCalledWith(7, '자료구조'));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/courses?deleted=1', { invalidateAll: true }));
	});

	it('Enter로도 삭제할 수 있다(이름이 같을 때만)', async () => {
		api.deleteClassroom.mockResolvedValue(undefined);
		show({ section_name: null });
		await openDelete();
		const input = screen.getByLabelText('강좌 이름');
		await fireEvent.keyDown(input, { key: 'Enter' });
		expect(api.deleteClassroom).not.toHaveBeenCalled();
		await fireEvent.input(input, { target: { value: '자료구조' } });
		await fireEvent.keyDown(input, { key: 'Enter' });
		await waitFor(() => expect(api.deleteClassroom).toHaveBeenCalledTimes(1));
	});

	it('서버가 거절하면 그 문구를 그대로 보이고 창은 열려 있다', async () => {
		api.deleteClassroom.mockRejectedValue(new ApiError(409, STARTED));
		show({ section_name: null });
		await openDelete();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '자료구조' } });
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		expect((await screen.findByRole('alert')).textContent).toContain(STARTED);
		expect(nav.goto).not.toHaveBeenCalled();
		expect(screen.getByRole('alertdialog')).toBeTruthy();
	});

	it('네트워크 오류는 무엇이 잘못됐고 어떻게 할지 알린다', async () => {
		api.deleteClassroom.mockRejectedValue(new TypeError('x'));
		show({ section_name: null });
		await openDelete();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '자료구조' } });
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('강좌를 삭제하지 못했습니다.');
		expect(alert.textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
	});

	it('취소하면 닫히고 강좌 삭제 버튼으로 초점이 돌아온다', async () => {
		show();
		await openDelete();
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '강좌 삭제' })));
		expect(api.deleteClassroom).not.toHaveBeenCalled();
	});
});

describe('채팅 금칙어 카드 (007 AC14)', () => {
	it('설정 탭에 채팅 금칙어 카드가 있고 이 강좌의 목록을 받아 보인다', async () => {
		show();
		expect(await screen.findByRole('region', { name: '채팅 금칙어' })).toBeTruthy();
		expect(api.fetchChatWords).toHaveBeenCalledWith(7);
		expect(await screen.findByText('바보')).toBeTruthy();
	});
});
