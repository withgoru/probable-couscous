// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveChat } from '#lib/chat.js';

const api = vi.hoisted(() => ({ saveChatSettings: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), saveChatSettings: api.saveChatSettings }));
import { ApiError } from '#lib/api.js';
import ChatSwitches from './ChatSwitches.svelte';

// 004 T021, 007 T011: 교수 수업 화면 위쪽 줄의 채팅 모드(자유·승인제·읽기 전용 3단, 007 AC1)와 프로젝터에 채팅 표시(AC20) 스위치
const chat = (over: Partial<LiveChat> = {}): LiveChat => ({ mode: 'free', on_projector: false, messages: [], ...over });
const NET = '네트워크 연결을 확인하고 다시 눌러 주세요.';

function setup(c: LiveChat = chat(), over: { offline?: boolean; version?: number } = {}) {
	const onProblem = vi.fn();
	const props = { classroomId: 7, sessionId: 3, chat: c, version: over.version ?? 3, offline: over.offline ?? false, offlineNotice: 'offline-notice', onProblem };
	const view = render(ChatSwitches, props);
	return { onProblem, unmount: view.unmount, rerender: (next: Partial<typeof props>) => view.rerender({ ...props, ...next }) };
}
const mode = (name: string) => screen.getByRole('radio', { name });
const readOnly = () => mode('읽기 전용');
const projector = () => screen.getByRole('switch', { name: '프로젝터에 채팅 표시' });
const on = (el: HTMLElement) => el.getAttribute('aria-checked');
const lastProblem = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0];
async function settle() {
	await act(() => Promise.resolve());
	await act(() => Promise.resolve());
}

beforeEach(() => {
	api.saveChatSettings.mockReset();
});
afterEach(cleanup);

describe('3단 모드 선택 (007 AC1, AC31)', () => {
	it('"채팅 모드" 라디오 그룹에 자유·승인제·읽기 전용이 있고 지금 모드만 선택돼 있다', () => {
		setup(chat({ mode: 'approval' }));
		const group = screen.getByRole('radiogroup', { name: '채팅 모드' });
		const radios = Array.from(group.querySelectorAll('[role="radio"]')) as HTMLElement[];
		expect(radios.map((r) => r.textContent?.trim())).toEqual(['자유', '승인제', '읽기 전용']);
		expect(radios.map((r) => on(r))).toEqual(['false', 'true', 'false']);
	});

	it('항목마다 아이콘과 글이 있고(색만으로 구분하지 않는다), 선택된 항목에는 선택 표시(체크)가 더 있다', () => {
		setup(chat({ mode: 'free' }));
		const radios = ['자유', '승인제', '읽기 전용'].map((n) => mode(n));
		for (const r of radios) expect(r.querySelector('svg')).toBeTruthy();
		const icons = radios.map((r) => r.querySelector('svg')!.outerHTML);
		expect(new Set(icons).size).toBe(3);
		expect(radios[0].querySelectorAll('svg').length).toBe(2); // 모드 아이콘 + 체크
		expect(radios[1].querySelectorAll('svg').length).toBe(1);
	});

	it('항목은 높이 44px 이상이고 포커스 링이 있다', () => {
		setup();
		for (const n of ['자유', '승인제', '읽기 전용']) {
			expect(mode(n).className).toContain('min-h-11');
			expect(mode(n).className).toContain('focus-visible:ring-2');
		}
	});

	it('승인제를 누르면 바로 선택돼 보이고 그 값만 보낸다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(mode('승인제'));
		expect(on(mode('승인제'))).toBe('true');
		expect(on(mode('자유'))).toBe('false');
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { mode: 'approval' });
	});

	it('지금 모드를 다시 누르면 아무것도 보내지 않는다', async () => {
		setup(chat({ mode: 'approval' }));
		await fireEvent.click(mode('승인제'));
		expect(api.saveChatSettings).not.toHaveBeenCalled();
	});

	it('키보드: 선택된 항목만 Tab 정지점이고, 화살표는 초점만 옮기며(요청을 보내지 않는다) Space·Enter로 고른다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup(chat({ mode: 'free' }));
		expect(['자유', '승인제', '읽기 전용'].map((n) => mode(n).getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
		mode('자유').focus();
		await fireEvent.keyDown(mode('자유'), { key: 'ArrowRight' });
		expect(document.activeElement).toBe(mode('승인제'));
		await fireEvent.keyDown(mode('승인제'), { key: 'ArrowRight' });
		expect(document.activeElement).toBe(mode('읽기 전용'));
		await fireEvent.keyDown(mode('읽기 전용'), { key: 'ArrowRight' });
		expect(document.activeElement).toBe(mode('자유')); // 끝에서 처음으로
		await fireEvent.keyDown(mode('자유'), { key: 'ArrowLeft' });
		expect(document.activeElement).toBe(mode('읽기 전용'));
		expect(api.saveChatSettings).not.toHaveBeenCalled(); // 지나가며 모드가 바뀌지 않는다
		await fireEvent.keyDown(mode('읽기 전용'), { key: 'Home' });
		expect(document.activeElement).toBe(mode('자유'));
		await fireEvent.keyDown(mode('자유'), { key: 'End' });
		expect(document.activeElement).toBe(mode('읽기 전용'));
		await fireEvent.click(mode('승인제')); // Space·Enter는 브라우저가 버튼 누름(click)으로 바꾼다
		expect(api.saveChatSettings).toHaveBeenCalledTimes(1);
	});

	it('화살표 키가 슬라이드 넘김으로 번지지 않는다(그룹 안의 키는 위로 올리지 않는다)', async () => {
		setup();
		const outer = vi.fn();
		document.addEventListener('keydown', outer);
		mode('자유').focus();
		await fireEvent.keyDown(mode('자유'), { key: 'ArrowRight' });
		document.removeEventListener('keydown', outer);
		expect(outer).not.toHaveBeenCalled();
	});

	it('다른 화면에서 승인제로 바뀌면(chat.settings) 따라온다', async () => {
		const { rerender } = setup();
		await rerender({ chat: chat({ mode: 'approval' }), version: 4 });
		expect(on(mode('승인제'))).toBe('true');
		expect(on(mode('자유'))).toBe('false');
	});

	it('저장하지 못하면 원래 모드로 되돌리고 이유를 알린다', async () => {
		api.saveChatSettings.mockRejectedValue(new ApiError(409, '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.'));
		const { onProblem } = setup();
		await fireEvent.click(mode('승인제'));
		await settle();
		expect(on(mode('자유'))).toBe('true');
		expect(on(mode('승인제'))).toBe('false');
		expect(lastProblem(onProblem)).toEqual({ title: '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.' });
	});

	it('연결이 끊기면 모드 항목을 눌러도 바뀌지 않고 안내를 가리킨다', async () => {
		setup(chat(), { offline: true });
		expect(mode('승인제').getAttribute('aria-disabled')).toBe('true');
		expect(mode('승인제').getAttribute('aria-describedby')).toContain('offline-notice');
		await fireEvent.click(mode('승인제'));
		expect(api.saveChatSettings).not.toHaveBeenCalled();
	});
});

describe('스위치 (AC9, AC20)', () => {
	it('채팅 읽기 전용과 프로젝터에 채팅 표시 스위치가 있고, 지금 값을 보인다. 프로젝터 표시는 처음 꺼져 있다', () => {
		setup();
		expect(on(readOnly())).toBe('false');
		expect(on(projector())).toBe('false');
		cleanup();
		setup(chat({ mode: 'read_only', on_projector: true }));
		expect(on(readOnly())).toBe('true');
		expect(on(projector())).toBe('true');
	});

	it('글자를 눌러도 바뀌고, 누를 수 있는 높이가 44px 이상이다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup();
		expect(readOnly().className).toContain('min-h-11');
		expect(projector().closest('label')!.className).toContain('min-h-11');
		await fireEvent.click(screen.getByText('읽기 전용'));
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { mode: 'read_only' });
	});

	it('읽기 전용을 누르면 바로 켜져 보이고 이 강좌·이 회차로 그 값만 보낸다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(readOnly());
		expect(on(readOnly())).toBe('true');
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { mode: 'read_only' });
		expect(on(projector())).toBe('false');
	});

	it('프로젝터 표시를 누르면 그 값만 보낸다. 켜진 것을 누르면 끈다', async () => {
		api.saveChatSettings.mockReturnValue(new Promise(() => {}));
		setup(chat({ mode: 'read_only' }));
		await fireEvent.click(projector());
		expect(api.saveChatSettings).toHaveBeenCalledWith(7, 3, { on_projector: true });
		await fireEvent.click(mode('자유')); // 읽기 전용에서 자유로 돌아간다
		expect(api.saveChatSettings).toHaveBeenLastCalledWith(7, 3, { mode: 'free' });
		expect(on(readOnly())).toBe('false');
	});

	it('저장한 뒤 바뀜 알림이 오기 전에도 켜진 채로 있고, 그사이 다른 글이 와도 되돌아가지 않는다', async () => {
		api.saveChatSettings.mockResolvedValue({ mode: 'read_only', on_projector: false, version: 4 });
		const { rerender } = setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(on(readOnly())).toBe('true');
		await rerender({ chat: chat({ messages: [{ id: 1, author: 'professor', body: '공지', at: '2026-03-04T05:00:00Z' }] }) });
		expect(on(readOnly())).toBe('true');
		await rerender({ chat: chat({ mode: 'read_only' }), version: 4 }); // 바뀜 알림(chat.settings)
		expect(on(readOnly())).toBe('true');
	});

	it('바뀜 알림이 응답보다 먼저 와도 켜진 채로 있다', async () => {
		let resolve!: (v: unknown) => void;
		api.saveChatSettings.mockImplementation(() => new Promise((r) => (resolve = r)));
		const { rerender } = setup();
		await fireEvent.click(readOnly());
		await rerender({ chat: chat({ mode: 'read_only' }), version: 4 });
		expect(on(readOnly())).toBe('true');
		await act(() => resolve({ mode: 'read_only', on_projector: false, version: 4 }));
		await settle();
		expect(on(readOnly())).toBe('true');
	});

	it('저장한 뒤 알림이 오기 전에 다시 눌러 끄면, 늦게 온 켜짐 알림에 흔들리지 않는다(리뷰)', async () => {
		api.saveChatSettings
			.mockResolvedValueOnce({ mode: 'read_only', on_projector: false, version: 4 })
			.mockResolvedValueOnce({ mode: 'free', on_projector: false, version: 5 });
		const { rerender } = setup();
		await fireEvent.click(readOnly());
		await settle();
		await fireEvent.click(mode('자유'));
		await settle();
		expect(api.saveChatSettings).toHaveBeenLastCalledWith(7, 3, { mode: 'free' });
		expect(on(readOnly())).toBe('false');
		await rerender({ chat: chat({ mode: 'read_only' }), version: 4 }); // 첫 저장의 알림이 이제 온다
		expect(on(readOnly())).toBe('false');
		await rerender({ chat: chat({ mode: 'free' }), version: 5 });
		expect(on(readOnly())).toBe('false');
	});

	it('다른 화면에서 바뀌면(chat.settings) 따라온다', async () => {
		const { rerender } = setup();
		await rerender({ chat: chat({ mode: 'read_only', on_projector: true }), version: 4 });
		expect(on(readOnly())).toBe('true');
		expect(on(projector())).toBe('true');
		await rerender({ chat: chat({ mode: 'free', on_projector: true }), version: 5 });
		expect(on(readOnly())).toBe('false');
	});

	it('저장한 뒤 다른 화면이 다시 바꾸면(더 늦은 version) 그 값을 따른다(바꿔 보인 값이 서버 상태를 덮지 않는다)', async () => {
		api.saveChatSettings.mockResolvedValue({ mode: 'free', on_projector: false, version: 4 });
		const { rerender } = setup(chat({ mode: 'read_only' }));
		await fireEvent.click(mode('자유')); // 자유로 돌아간다
		await settle();
		expect(on(readOnly())).toBe('false');
		await rerender({ chat: chat({ mode: 'free' }), version: 4 }); // 내 알림
		await rerender({ chat: chat({ mode: 'read_only' }), version: 5 }); // 다른 화면이 다시 켰다
		expect(on(readOnly())).toBe('true');
	});

	it('알림이 한꺼번에 와 값이 제자리로 돌아와도(A→B→A) 서버 값을 따른다', async () => {
		api.saveChatSettings.mockResolvedValue({ mode: 'read_only', on_projector: false, version: 4 });
		const { rerender } = setup();
		await fireEvent.click(readOnly());
		await settle();
		await rerender({ chat: chat({ mode: 'free' }), version: 5 }); // 내 켬(4)과 다른 화면의 끔(5)이 한 번에 반영됐다
		expect(on(readOnly())).toBe('false');
	});

	it('이미 그 값이라 서버가 알리지 않아도(같은 version) 서버 값을 보인다', async () => {
		api.saveChatSettings.mockResolvedValue({ mode: 'read_only', on_projector: false, version: 4 });
		const { rerender } = setup(chat(), { version: 3 });
		await fireEvent.click(readOnly());
		await rerender({ chat: chat({ mode: 'read_only' }), version: 4 }); // 다른 화면이 먼저 켰다
		await settle(); // 내 요청은 바뀐 것이 없어 알림 없이 version 4를 돌려준다
		expect(on(readOnly())).toBe('true');
		await rerender({ chat: chat({ mode: 'free' }), version: 5 });
		expect(on(readOnly())).toBe('false');
	});

	it('서버가 거절하면 원래 값으로 되돌리고 서버의 이유를 알린다', async () => {
		api.saveChatSettings.mockRejectedValue(new ApiError(409, '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.'));
		const { onProblem } = setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(on(readOnly())).toBe('false');
		expect(lastProblem(onProblem)).toEqual({ title: '진행 중인 수업에서만 채팅 설정을 바꿀 수 있습니다.' });
	});

	it('연결 문제로 바꾸지 못하면 되돌리고 어떻게 할지 알린다(500 이상도 같다)', async () => {
		api.saveChatSettings.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(new ApiError(500, '서버 내부 오류'));
		const { onProblem } = setup();
		await fireEvent.click(projector());
		await settle();
		expect(on(projector())).toBe('false');
		expect(lastProblem(onProblem)).toEqual({ title: '프로젝터 표시를 바꾸지 못했습니다.', hint: NET });
		await fireEvent.click(readOnly());
		await settle();
		expect(on(readOnly())).toBe('false');
		expect(lastProblem(onProblem)).toEqual({ title: '채팅 모드를 바꾸지 못했습니다.', hint: NET });
	});

	it('다시 누르면 지난 안내를 지우고, 회차가 바뀌어 새로 그리면 안내를 지운다', async () => {
		api.saveChatSettings.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockReturnValueOnce(new Promise(() => {}));
		const { onProblem, unmount } = setup();
		await fireEvent.click(readOnly());
		await settle();
		expect(lastProblem(onProblem)).toMatchObject({ title: '채팅 모드를 바꾸지 못했습니다.' });
		await fireEvent.click(readOnly());
		expect(lastProblem(onProblem)).toBeNull();
		onProblem.mockClear();
		unmount();
		expect(onProblem).toHaveBeenCalledWith(null);
	});

	it('보내는 동안 다시 눌러도 한 번만 보내고, 그 스위치는 누를 수 없어 보인다. 다른 스위치는 누를 수 있다', async () => {
		let resolve!: (v: unknown) => void;
		api.saveChatSettings.mockImplementationOnce(() => new Promise((r) => (resolve = r))).mockReturnValue(new Promise(() => {}));
		setup();
		await fireEvent.click(readOnly());
		await fireEvent.click(readOnly());
		expect(api.saveChatSettings).toHaveBeenCalledTimes(1);
		expect(on(readOnly())).toBe('true');
		expect(readOnly().getAttribute('aria-disabled')).toBe('true');
		expect(readOnly().className).toContain('cursor-not-allowed');
		expect(projector().getAttribute('aria-disabled')).toBeNull();
		await fireEvent.click(projector());
		expect(api.saveChatSettings).toHaveBeenCalledTimes(2);
		await act(() => resolve({ mode: 'read_only', on_projector: false, version: 4 }));
		await settle();
		expect(readOnly().getAttribute('aria-disabled')).toBeNull();
		expect(readOnly().className).toContain('cursor-pointer');
	});

	it('연결이 끊긴 동안에는 보내지 않고, 스위치가 수업 화면 맨 위의 끊김 안내를 가리킨다', async () => {
		const { rerender } = setup(chat(), { offline: true });
		expect(readOnly().getAttribute('aria-disabled')).toBe('true');
		expect(readOnly().getAttribute('aria-describedby')).toContain('offline-notice');
		expect(projector().getAttribute('aria-describedby')).toContain('offline-notice');
		await fireEvent.click(readOnly());
		await fireEvent.click(projector());
		expect(api.saveChatSettings).not.toHaveBeenCalled();
		expect(on(readOnly())).toBe('false');
		await rerender({ offline: false });
		expect(readOnly().getAttribute('aria-disabled')).toBeNull();
		expect(readOnly().getAttribute('aria-describedby') ?? '').not.toContain('offline-notice');
	});
});
