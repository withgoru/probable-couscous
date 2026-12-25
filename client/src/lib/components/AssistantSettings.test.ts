// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminHandlers } from '#lib/adminLive.js';

const api = vi.hoisted(() => ({
	fetchAssistants: vi.fn(),
	addAssistant: vi.fn(),
	removeAssistant: vi.fn(),
	signOutAssistant: vi.fn(),
	fetchAssistantInvite: vi.fn(),
	regenerateAssistantInvite: vi.fn(),
	fetchAssistantPendingCodes: vi.fn()
}));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
const live = vi.hoisted(() => ({ handlers: null as AdminHandlers | null, stop: vi.fn() }));
vi.mock('#lib/adminLive.js', () => ({
	connectAdmin: (_id: number, handlers: AdminHandlers) => {
		live.handlers = handlers;
		return live.stop;
	}
}));
const copy = vi.hoisted(() => ({ copyText: vi.fn(), selectText: vi.fn() }));
vi.mock('#lib/copyText.js', () => copy);

import { ApiError } from '#lib/api.js';
import AssistantSettings from './AssistantSettings.svelte';

// 007 T024: 설정 탭 조교 관리(AC18, AC19, AC21, AC22, AC31).
const DUPLICATE = '이미 등록된 조교 이메일입니다.';
const FULL = '조교는 강좌당 최대 5명까지 등록할 수 있습니다.';
const A = (id: number, name: string, signed_in = false) => ({ id, name, email: `ta${id}@x.kr`, signed_in, created_at: '2026-03-01T09:00:00+00:00' });
const URL_ = 'http://localhost:8000/assistant/join/tok1';

async function setup({ assistants = [A(1, '김조교', true), A(2, '이조교')], archived = false, invite = { token: 'tok1', url: URL_ }, codes = [] as unknown[] } = {}) {
	api.fetchAssistants.mockResolvedValue(assistants);
	api.fetchAssistantInvite.mockResolvedValue(invite);
	api.fetchAssistantPendingCodes.mockResolvedValue(codes);
	const view = render(AssistantSettings, { classroomId: 7, archived });
	await screen.findByText(/\d\/5/);
	live.handlers?.onReady(); // 연결이 붙으면 코드를 받는다
	await waitFor(() => expect(api.fetchAssistantPendingCodes).toHaveBeenCalled());
	await waitFor(() => expect(screen.queryByText('불러오는 중…')).toBeNull()); // 목록·코드가 모두 그려졌다
	return view;
}
const card = () => screen.getByRole('region', { name: '조교' });
const name = () => screen.getByLabelText('조교 이름') as HTMLInputElement;
const email = () => screen.getByLabelText('이메일') as HTMLInputElement;
const submit = () => screen.getByRole('button', { name: '조교 등록' });
const items = () => within(screen.getByRole('list', { name: '등록된 조교' })).queryAllByRole('listitem');
async function fill(n: string, e: string) {
	await fireEvent.input(name(), { target: { value: n } });
	await fireEvent.input(email(), { target: { value: e } });
}

beforeEach(() => {
	for (const f of Object.values(api)) f.mockReset();
	copy.copyText.mockReset();
	live.handlers = null;
	live.stop.mockReset();
});
afterEach(cleanup);

describe('목록 (AC18, AC22)', () => {
	it('제목과 설명, 조교 이름·이메일, 로그인 중 여부(아이콘과 글), 개수가 보인다', async () => {
		await setup();
		expect(within(card()).getByRole('heading', { level: 2, name: '조교' })).toBeTruthy();
		const [first, second] = items();
		expect(first.textContent).toContain('김조교');
		expect(first.textContent).toContain('ta1@x.kr');
		expect(first.querySelector('[data-signed-in]')?.textContent?.trim()).toBe('로그인 중');
		expect(first.querySelector('[data-signed-in] svg')).not.toBeNull();
		expect(second.querySelector('[data-signed-out]')?.textContent?.trim()).toBe('로그인 안 함');
		expect(card().querySelector('[data-count]')?.textContent).toBe('2/5');
	});

	it('없으면 안내하고, 불러오지 못하면 다시 불러오기를 준다', async () => {
		await setup({ assistants: [] });
		expect(screen.getByText('등록된 조교가 없습니다.')).toBeTruthy();
		cleanup();
		api.fetchAssistants.mockRejectedValueOnce(new Error('x')).mockResolvedValue([A(1, '김조교')]);
		api.fetchAssistantInvite.mockResolvedValue({ token: null, url: null });
		api.fetchAssistantPendingCodes.mockResolvedValue([]);
		render(AssistantSettings, { classroomId: 7 });
		expect((await screen.findByRole('alert')).textContent).toContain('조교 목록을 불러오지 못했습니다.');
		await fireEvent.click(screen.getByRole('button', { name: /다시 불러오기/ }));
		await screen.findByText('김조교');
	});
});

describe('등록 (AC18)', () => {
	it('이름과 이메일을 보내 목록에 더하고 입력을 비운다', async () => {
		await setup();
		api.addAssistant.mockResolvedValue(A(3, '박조교'));
		await fill('  박조교 ', ' TA3@X.kr ');
		await fireEvent.click(submit());
		await waitFor(() => expect(items()).toHaveLength(3));
		expect(api.addAssistant).toHaveBeenCalledWith(7, { name: '박조교', email: 'TA3@X.kr' });
		expect(name().value).toBe('');
		await waitFor(() => expect(card().querySelector('[role="status"]')?.textContent).toContain('조교를 등록했습니다: 박조교'));
		await waitFor(() => expect(document.activeElement).toBe(name()));
	});

	it('이름·이메일이 비었거나 형식이 틀리면 요청 없이 그 칸 옆에 알리고 초점을 옮긴다', async () => {
		await setup();
		await fireEvent.click(submit());
		expect(screen.getByText('조교 이름을 입력해 주세요.')).toBeTruthy();
		expect(screen.getByText('이메일을 입력해 주세요.')).toBeTruthy();
		expect(document.activeElement).toBe(name());
		await fill('박조교', 'no-at');
		await fireEvent.click(submit());
		expect(screen.getByText('이메일 형식을 확인해 주세요.')).toBeTruthy();
		expect(email().getAttribute('aria-invalid')).toBe('true');
		expect(email().getAttribute('aria-describedby')).toBeTruthy();
		expect(document.activeElement).toBe(email());
		await fill('가'.repeat(51), 'a@x.kr');
		await fireEvent.click(submit());
		expect(screen.getByText('조교 이름은 50자 이하로 입력해 주세요.')).toBeTruthy();
		expect(api.addAssistant).not.toHaveBeenCalled();
	});

	it('중복(409)은 이메일 칸 옆에 서버 문구로, 입력은 그대로 둔다', async () => {
		await setup();
		api.addAssistant.mockRejectedValue(new ApiError(409, DUPLICATE, 'email'));
		await fill('박조교', 'ta1@x.kr');
		await fireEvent.click(submit());
		expect(await screen.findByText(DUPLICATE)).toBeTruthy();
		expect(email().value).toBe('ta1@x.kr');
		expect(name().value).toBe('박조교');
		expect(email().getAttribute('aria-invalid')).toBe('true');
		expect(items()).toHaveLength(2);
	});

	it('5명 초과(409)는 서버 문구를 알림으로 보인다', async () => {
		await setup({ assistants: [1, 2, 3, 4, 5].map((n) => A(n, `조교${n}`)) });
		expect(screen.getByText(/5\/5 \(가득 찼습니다\)/)).toBeTruthy();
		api.addAssistant.mockRejectedValue(new ApiError(409, FULL, null));
		await fill('여섯째', 'six@x.kr');
		await fireEvent.click(submit());
		expect((await screen.findByRole('alert')).textContent).toContain(FULL);
		expect(name().value).toBe('여섯째');
	});

	it('연결이 안 되면(ApiError 아님) 입력을 두고 다시 누르라고 알린다', async () => {
		await setup();
		api.addAssistant.mockRejectedValue(new TypeError('network'));
		await fill('박조교', 'ta3@x.kr');
		await fireEvent.click(submit());
		expect((await screen.findByRole('alert')).textContent).toContain('등록하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.');
		expect(email().value).toBe('ta3@x.kr');
	});
});

describe('로그인 끊기 (AC22)', () => {
	it('로그인 중인 조교에만 있고, 누르면 확인 없이 끊고 "로그인 안 함"으로 바뀐다', async () => {
		await setup();
		expect(screen.queryByRole('button', { name: '로그인 끊기: 이조교' })).toBeNull();
		api.signOutAssistant.mockResolvedValue({ id: 1, revoked: true });
		await fireEvent.click(screen.getByRole('button', { name: '로그인 끊기: 김조교' }));
		await waitFor(() => expect(items()[0].querySelector('[data-signed-out]')).not.toBeNull());
		expect(api.signOutAssistant).toHaveBeenCalledWith(7, 1);
		expect(card().querySelector('[role="status"]')?.textContent).toContain('김조교 조교의 로그인을 끊었습니다.');
	});

	it('이미 로그인 중이 아니면(409) 서버 문구를 알리고 상태를 맞춘다', async () => {
		await setup();
		api.signOutAssistant.mockRejectedValue(new ApiError(409, '이 조교는 로그인 중이 아닙니다.'));
		await fireEvent.click(screen.getByRole('button', { name: '로그인 끊기: 김조교' }));
		await waitFor(() => expect(card().querySelector('[role="status"]')?.textContent).toContain('이 조교는 로그인 중이 아닙니다.'));
		expect(items()[0].querySelector('[data-signed-out]')).not.toBeNull();
	});
});

describe('해제 확인 창 (AC22)', () => {
	it('누르면 확인 창이 열리고 초점은 취소에 있다. 취소하면 아무것도 바뀌지 않고 초점이 해제 단추로 돌아온다', async () => {
		await setup();
		await fireEvent.click(screen.getByRole('button', { name: '해제: 이조교' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('조교를 해제할까요?')).toBeTruthy();
		expect(dialog.textContent).toContain('이조교 조교의 권한과 모든 기기의 로그인이 바로 끝나고');
		await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' })));
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.removeAssistant).not.toHaveBeenCalled();
		expect(items()).toHaveLength(2);
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '해제: 이조교' })));
	});

	it('해제하면 목록에서 빠지고 알린다. 대기 코드 목록도 다시 받는다', async () => {
		await setup();
		api.removeAssistant.mockResolvedValue({ id: 2, removed: true });
		const before = api.fetchAssistantPendingCodes.mock.calls.length;
		await fireEvent.click(screen.getByRole('button', { name: '해제: 이조교' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '해제' }));
		await waitFor(() => expect(items()).toHaveLength(1));
		expect(api.removeAssistant).toHaveBeenCalledWith(7, 2);
		expect(api.fetchAssistantPendingCodes.mock.calls.length).toBeGreaterThan(before);
		await waitFor(() => expect(card().querySelector('[role="status"]')?.textContent).toContain('조교를 해제했습니다: 이조교'));
	});

	it('실패하면 창 안에 문구가 보이고 창은 그대로다. 이미 해제됐으면(404) 목록에서 지우고 닫는다', async () => {
		await setup();
		api.removeAssistant.mockRejectedValueOnce(new TypeError('network'));
		await fireEvent.click(screen.getByRole('button', { name: '해제: 이조교' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '해제' }));
		expect((await screen.findByRole('alertdialog')).textContent).toContain('해제하지 못했습니다.');
		expect(items()).toHaveLength(2);
		api.removeAssistant.mockRejectedValueOnce(new ApiError(404, '조교를 찾을 수 없습니다.'));
		await fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '해제' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(items()).toHaveLength(1);
	});
});

describe('입장 링크 (AC19)', () => {
	it('학생 링크와 다른 조교 입장 링크가 보이고 복사한다', async () => {
		await setup();
		expect((screen.getByLabelText('조교 입장 링크 주소') as HTMLInputElement).value).toBe(URL_);
		copy.copyText.mockResolvedValue(true);
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await waitFor(() => expect(card().querySelector('[role="status"]')?.textContent).toBe('조교 입장 링크를 복사했습니다.'));
		expect(copy.copyText).toHaveBeenCalledWith(URL_);
	});

	it('복사하지 못하면 거짓으로 알리지 않고 직접 복사하게 안내한다', async () => {
		await setup();
		copy.copyText.mockResolvedValue(false);
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		expect((await screen.findByRole('alert')).textContent).toContain('복사하지 못했습니다. 링크를 선택해 직접 복사해 주세요.');
		expect(copy.selectText).toHaveBeenCalled();
	});

	it('다시 만들면 새 링크로 바뀌고 이전 링크를 쓸 수 없다고 알린다', async () => {
		await setup();
		api.regenerateAssistantInvite.mockResolvedValue({ token: 'tok2', url: 'http://localhost:8000/assistant/join/tok2' });
		await fireEvent.click(screen.getByRole('button', { name: /링크 다시 만들기/ }));
		await waitFor(() => expect((screen.getByLabelText('조교 입장 링크 주소') as HTMLInputElement).value).toContain('tok2'));
		expect(card().querySelector('[role="status"]')?.textContent).toContain('이전 링크는 더 이상 사용할 수 없습니다.');
	});

	it('아직 링크가 없으면 만들기 단추를 준다', async () => {
		await setup({ invite: { token: null as never, url: null as never } });
		expect(screen.queryByLabelText('조교 입장 링크 주소')).toBeNull();
		api.regenerateAssistantInvite.mockResolvedValue({ token: 't', url: 'http://localhost:8000/assistant/join/t' });
		await fireEvent.click(screen.getByRole('button', { name: /링크 만들기/ }));
		await screen.findByLabelText('조교 입장 링크 주소');
	});
});

describe('대기 중인 인증 코드 (AC21, C12)', () => {
	const waiting = { id: 1, assistant_id: 1, name: '김조교', notified_at: '2026-03-01T09:00:00+00:00', status: 'waiting', code: '123456', expires_at: '2099-03-01T09:10:00+00:00' };

	it('코드와 조교 이름, 만료 시각이 보이고 이메일은 없다', async () => {
		await setup({ codes: [waiting] });
		const list = screen.getByRole('list', { name: '대기 중인 인증 코드' });
		expect(list.querySelector('[data-code]')?.textContent).toBe('123456');
		expect(list.textContent).toContain('김조교');
		expect(list.textContent).not.toContain('@');
	});

	it('없으면 안내한다. 사용됨·만료됨은 코드 없이 상태만 보인다', async () => {
		await setup({ codes: [] });
		expect(screen.getByText('대기 중인 인증 코드가 없습니다.')).toBeTruthy();
		cleanup();
		await setup({ codes: [{ ...waiting, status: 'used', used_at: '2026-03-01T09:05:00+00:00' }, { ...waiting, id: 2, status: 'expired' }] });
		const list = screen.getByRole('list', { name: '대기 중인 인증 코드' });
		expect(list.textContent).toContain('사용됨');
		expect(list.textContent).toContain('만료됨');
		expect(list.querySelector('[data-code]')).toBeNull();
	});

	it('시간이 지난 코드는 서버에 다시 묻지 않고 만료됨으로 바꾼다', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
		try {
			vi.setSystemTime(new Date('2026-03-01T09:00:00+00:00'));
			await setup({ codes: [{ ...waiting, expires_at: '2026-03-01T09:10:00+00:00' }] });
			expect(screen.getByRole('list', { name: '대기 중인 인증 코드' }).querySelector('[data-code]')).not.toBeNull();
			const calls = api.fetchAssistantPendingCodes.mock.calls.length;
			await vi.advanceTimersByTimeAsync(11 * 60_000);
			expect(screen.getByRole('list', { name: '대기 중인 인증 코드' }).textContent).toContain('만료됨');
			expect(api.fetchAssistantPendingCodes.mock.calls.length).toBe(calls); // 열람 기록이 늘지 않는다
		} finally {
			vi.useRealTimers();
		}
	});

	it('실시간 알림(assistant_pending.*)이 오면 다시 받고, 관계없는 알림은 무시한다', async () => {
		await setup();
		const calls = () => api.fetchAssistantPendingCodes.mock.calls.length;
		const base = calls();
		live.handlers?.onEvent({ type: 'roster.updated' });
		live.handlers?.onEvent({ type: 'pending_auth.created', id: 1 });
		expect(calls()).toBe(base);
		api.fetchAssistantPendingCodes.mockResolvedValue([waiting]);
		live.handlers?.onEvent({ type: 'assistant_pending.created', id: 1 });
		await screen.findByText('123456');
		expect(calls()).toBe(base + 1);
		live.handlers?.onEvent({ type: 'assistant_pending.updated', id: 1 });
		await waitFor(() => expect(calls()).toBe(base + 2));
	});

	it('실시간 연결이 한 번도 안 붙어도(never-connected) 코드를 한 번 받아 보인다(대체 경로, C12)', async () => {
		api.fetchAssistants.mockResolvedValue([A(1, '김조교')]);
		api.fetchAssistantInvite.mockResolvedValue({ token: 't', url: URL_ });
		api.fetchAssistantPendingCodes.mockResolvedValue([waiting]);
		render(AssistantSettings, { classroomId: 7 });
		await screen.findByText('1/5');
		expect(api.fetchAssistantPendingCodes).not.toHaveBeenCalled(); // ready도 아직 없다
		expect(screen.getAllByText('불러오는 중…')).toHaveLength(1);
		live.handlers?.onStatus('reconnecting');
		expect(api.fetchAssistantPendingCodes).not.toHaveBeenCalled();
		live.handlers?.onStatus('never-connected');
		await screen.findByText('123456');
		expect(api.fetchAssistantPendingCodes).toHaveBeenCalledTimes(1);
	});

	it('화면을 떠나면 연결을 닫는다', async () => {
		const view = await setup();
		view.unmount();
		expect(live.stop).toHaveBeenCalled();
	});

	it('코드를 받지 못하면 알린다', async () => {
		await setup();
		api.fetchAssistantPendingCodes.mockRejectedValue(new Error('x'));
		live.handlers?.onEvent({ type: 'assistant_pending.updated', id: 1 });
		expect((await screen.findByText('대기 중인 인증 코드를 불러오지 못했습니다.')).getAttribute('role')).toBe('alert');
	});
});

describe('보관된 강좌 (AC18)', () => {
	it('목록과 코드만 보이고 등록 폼·끊기·해제·링크는 없다', async () => {
		await setup({ archived: true });
		expect(screen.getByText(/보관된 강좌라 목록만 볼 수 있습니다/)).toBeTruthy();
		expect(items()).toHaveLength(2);
		expect(screen.queryByRole('button', { name: '조교 등록' })).toBeNull();
		expect(screen.queryByRole('button', { name: /로그인 끊기/ })).toBeNull();
		expect(screen.queryByRole('button', { name: /^해제/ })).toBeNull();
		expect(screen.queryByLabelText('조교 입장 링크 주소')).toBeNull();
		expect(api.fetchAssistantInvite).not.toHaveBeenCalled();
		expect(screen.getByText('대기 중인 인증 코드가 없습니다.')).toBeTruthy();
	});
});

describe('접근성과 390px (AC31, C14)', () => {
	it('입력 칸은 이름 있는 라벨과 w-full min-w-0, 단추는 44px 이상 클래스를 갖는다', async () => {
		await setup();
		for (const input of [name(), email()]) {
			expect(input.className).toContain('h-11');
			expect(input.className).toContain('w-full');
			expect(input.className).toContain('min-w-0');
		}
		expect(card().className).toContain('min-w-0');
		const link = screen.getByLabelText('조교 입장 링크 주소') as HTMLInputElement;
		expect(link.readOnly).toBe(true);
		expect(link.className).toContain('w-full');
		expect(link.className).toContain('min-w-0');
		// 목록의 모든 줄·본문 래퍼에 min-w-0(CSS Grid 안에서 넘치지 않게, PR #466)
		for (const li of items()) expect(li.className).toContain('min-w-0');
		expect(items()[0].querySelector('.break-all')?.textContent).toBe('ta1@x.kr');
	});

	it('등록 알림 자리는 늘 있다(낭독)', async () => {
		await setup();
		expect(card().querySelector('[role="status"]')).not.toBeNull();
	});
});
