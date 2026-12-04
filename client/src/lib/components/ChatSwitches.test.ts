// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveChat } from '#lib/chat.js';

const api = vi.hoisted(() => ({ saveChatSettings: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), saveChatSettings: api.saveChatSettings }));
import { ApiError } from '#lib/api.js';
import ChatSwitches from './ChatSwitches.svelte';

// 004 T021: 교수 수업 화면 위쪽 줄의 채팅 읽기 전용(AC9)·프로젝터에 채팅 표시(AC20) 스위치
const chat = (over: Partial<LiveChat> = {}): LiveChat => ({ read_only: false, on_projector: false, messages: [], ...over });

function setup(c: LiveChat = chat(), over: { offline?: boolean } = {}) {
	const props = { classroomId: 7, sessionId: 3, chat: c, offline: over.offline ?? false, offlineNotice: 'offline-notice' };
	const view = render(ChatSwitches, props);
	return { rerender: (next: Partial<typeof props>) => view.rerender({ ...props, ...next }) };
}
const readOnly = () => screen.getByRole('switch', { name: '채팅 읽기 전용' });
const projector = () => screen.getByRole('switch', { name: '프로젝터에 채팅 표시' });
const alerts = () => screen.queryAllByRole('alert').map((el) => el.textContent?.replace(/\s+/g, ' ').trim());
async function settle() {
	await act(() => Promise.resolve());
	await act(() => Promise.resolve());
}

beforeEach(() => {
	api.saveChatSettings.mockReset();
});
afterEach(cleanup);

describe('스위치 (AC9, AC20)', () => {
	it('채팅 읽기 전용과 프로젝터에 채팅 표시 스위치가 있고, 지금 값을 보인다. 프로젝터 표시는 처음 꺼져 있다', () => {
		setup();
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
		expect(projector().getAttribute('aria-checked')).toBe('false');
		cleanup();
		setup(chat({ read_only: true, on_projector: true }));
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		expect(projector().getAttribute('aria-checked')).toBe('true');
	});

	it('글자를 눌러도 바뀌고, 누를 수 있는 높이가 44px 이상이다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup();
		const label = readOnly().closest('label')!;
		expect(label.className).toContain('min-h-11');
		expect(projector().closest('label')!.className).toContain('min-h-11');
		await fireEvent.click(screen.getByText('채팅 읽기 전용'));
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { read_only: true });
	});

	it('읽기 전용을 누르면 바로 켜져 보이고 이 강좌·이 회차로 그 값만 보낸다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(readOnly());
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { read_only: true });
		expect(projector().getAttribute('aria-checked')).toBe('false');
	});

	it('프로젝터 표시를 누르면 그 값만 보낸다. 켜진 것을 누르면 끈다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup(chat({ read_only: true }));
		await fireEvent.click(projector());
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { on_projector: true });
		await fireEvent.click(readOnly());
		expect(api.saveChatSettings).toHaveBeenLastCalledWith(7, 3, { read_only: false });
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
	});

	it('저장한 뒤 바뀜 알림이 오기 전에도 켜진 채로 있고, 그사이 다른 글이 와도 되돌아가지 않는다', async () => {
		api.saveChatSettings.mockResolvedValue({ read_only: true, on_projector: false, version: 4 });
		const { rerender } = setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		await rerender({ chat: chat({ messages: [{ id: 1, author: 'professor', body: '공지', at: '2026-03-04T05:00:00Z' }] }) });
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		await rerender({ chat: chat({ read_only: true }) }); // 바뀜 알림(chat.settings)
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
	});

	it('다른 화면에서 바뀌면(chat.settings) 따라온다', async () => {
		const { rerender } = setup();
		await rerender({ chat: chat({ read_only: true, on_projector: true }) });
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		expect(projector().getAttribute('aria-checked')).toBe('true');
		await rerender({ chat: chat({ read_only: false, on_projector: true }) });
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
	});

	it('보내는 동안 다른 화면이 값을 바꾸면 그 값을 따른다(바꿔 보인 값이 서버 상태를 덮지 않는다)', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		const { rerender } = setup(chat({ read_only: true }));
		await fireEvent.click(readOnly()); // 끄려고 누름
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
		await rerender({ chat: chat({ read_only: false }) }); // 다른 화면이 먼저 껐다
		await rerender({ chat: chat({ read_only: true }) }); // 그 뒤 다시 켰다
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
	});

	it('서버가 거절하면 원래 값으로 되돌리고 서버의 이유를 보인다', async () => {
		api.saveChatSettings.mockRejectedValue(new ApiError(409, '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.'));
		setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
		expect(alerts()).toEqual(['진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.']);
	});

	it('연결 문제로 바꾸지 못하면 되돌리고 어떻게 할지 알린다(5xx도 같다)', async () => {
		api.saveChatSettings.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError(502, 'Bad Gateway'));
		setup();
		await fireEvent.click(projector());
		await settle();
		expect(projector().getAttribute('aria-checked')).toBe('false');
		expect(alerts()).toEqual(['프로젝터 표시를 바꾸지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.']);
		await fireEvent.click(readOnly());
		await settle();
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
		expect(alerts()).toEqual(['읽기 전용을 바꾸지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.']);
	});

	it('다시 누르면 지난 안내를 지운다', async () => {
		api.saveChatSettings.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(new Promise(() => {}));
		setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(alerts()).toHaveLength(1);
		await fireEvent.click(readOnly());
		expect(alerts()).toEqual([]);
	});

	it('보내는 동안 다시 눌러도 한 번만 보내고, 그 스위치는 누를 수 없어 보인다. 다른 스위치는 누를 수 있다', async () => {
		let resolve!: (v: unknown) => void;
		api.saveChatSettings.mockImplementationOnce(() => new Promise((r) => (resolve = r))).mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(readOnly());
		await fireEvent.click(readOnly());
		expect(api.saveChatSettings).toHaveBeenCalledTimes(1);
		expect(readOnly().getAttribute('aria-checked')).toBe('true');
		expect(readOnly().getAttribute('aria-disabled')).toBe('true');
		expect(projector().getAttribute('aria-disabled')).toBeNull();
		await fireEvent.click(projector());
		expect(api.saveChatSettings).toHaveBeenCalledTimes(2);
		await act(() => resolve({ read_only: true, on_projector: false, version: 4 }));
		await settle();
		expect(readOnly().getAttribute('aria-disabled')).toBeNull();
	});

	it('연결이 끊긴 동안에는 보내지 않고, 스위치가 수업 화면 맨 위의 끊김 안내를 가리킨다', async () => {
		const { rerender } = setup(chat(), { offline: true });
		expect(readOnly().getAttribute('aria-disabled')).toBe('true');
		expect(readOnly().getAttribute('aria-describedby')).toContain('offline-notice');
		expect(projector().getAttribute('aria-describedby')).toContain('offline-notice');
		await fireEvent.click(readOnly());
		await fireEvent.click(projector());
		expect(api.saveChatSettings).not.toHaveBeenCalled();
		expect(readOnly().getAttribute('aria-checked')).toBe('false');
		await rerender({ offline: false });
		expect(readOnly().getAttribute('aria-disabled')).toBeNull();
		expect(readOnly().getAttribute('aria-describedby') ?? '').not.toContain('offline-notice');
	});
});
