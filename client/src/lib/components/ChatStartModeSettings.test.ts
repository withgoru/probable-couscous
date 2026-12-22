// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ saveChatStartMode: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	saveChatStartMode: api.saveChatStartMode
}));

import check from 'iconoir/icons/regular/check.svg?raw';
import warningCircle from 'iconoir/icons/regular/warning-circle.svg?raw';
import { ApiError } from '#lib/api.js';
import type { ChatMode } from '#lib/chat.js';
import ChatStartModeSettings from './ChatStartModeSettings.svelte';

function setup(mode: ChatMode | undefined = 'free', archived = false) {
	return render(ChatStartModeSettings, { classroomId: 7, mode, archived });
}
const group = () => screen.getByRole('radiogroup', { name: '채팅 시작 모드' });
const free = () => screen.getByRole('radio', { name: '자유' }) as HTMLInputElement;
const approval = () => screen.getByRole('radio', { name: '승인제' }) as HTMLInputElement;
const readOnly = () => screen.getByRole('radio', { name: '읽기 전용' }) as HTMLInputElement;
// 안내 앞의 아이콘이 어느 Iconoir 그림인지(그림의 선 모양으로 비교)
const shape = (svg: string | Element | null | undefined) => {
	const el = typeof svg === 'string' ? new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement : svg;
	return [...(el?.querySelectorAll('path, circle') ?? [])].map((n) => n.getAttribute('d') ?? n.outerHTML);
};

beforeEach(() => {
	api.saveChatStartMode.mockReset();
	api.saveChatStartMode.mockImplementation(async (_c: number, value: ChatMode) => value);
});
afterEach(cleanup);

describe('채팅 시작 모드 (004 AC11)', () => {
	it('자유·승인제·읽기 전용 중에서 고르고 지금 값이 골라져 있다(007 AC1)', () => {
		setup('read_only');
		expect(group().closest('section')).not.toBeNull();
		expect(screen.getByRole('heading', { name: '채팅 시작 모드' })).toBeTruthy();
		const labels = Array.from(group().querySelectorAll('label')).map((l) => l.textContent?.trim());
		expect(labels).toEqual(['자유', '승인제', '읽기 전용']);
		expect([free().checked, approval().checked, readOnly().checked]).toEqual([false, false, true]);
		expect(document.body.textContent).toContain('승인제로 시작하면 교수·조교가 승인한 글만 다른 학생에게 보입니다.');
		expect(document.body.textContent).toContain('읽기 전용으로 시작하면 학생은 글을 읽기만 합니다. 다음에 시작하는 수업부터 쓰입니다.');
	});

	it('승인제를 고르면 저장하고 "저장했습니다."가 보인다(기본은 자유)', async () => {
		setup('free');
		expect(free().checked).toBe(true);
		await fireEvent.click(approval());
		expect(api.saveChatStartMode).toHaveBeenCalledWith(7, 'approval');
		await screen.findByText('저장했습니다.');
		expect([free().checked, approval().checked, readOnly().checked]).toEqual([false, true, false]);
	});

	it('승인제에서 읽기 전용으로, 자유로 바꿔도 저장한다', async () => {
		setup('approval');
		await fireEvent.click(readOnly());
		await waitFor(() => expect(api.saveChatStartMode).toHaveBeenLastCalledWith(7, 'read_only'));
		await screen.findByText('저장했습니다.');
		await fireEvent.click(free());
		await waitFor(() => expect(api.saveChatStartMode).toHaveBeenLastCalledWith(7, 'free'));
	});

	it('값이 없으면(처음) 자유다', () => {
		render(ChatStartModeSettings, { classroomId: 7, mode: undefined });
		expect([free().checked, readOnly().checked]).toEqual([true, false]);
	});

	it('읽기 전용을 고르면 저장하고 "저장했습니다."가 보인다', async () => {
		setup('free');
		await fireEvent.click(readOnly());
		expect(api.saveChatStartMode).toHaveBeenCalledWith(7, 'read_only');
		const done = await screen.findByText('저장했습니다.');
		expect(done.closest('[role="status"]')).not.toBeNull();
		expect(readOnly().checked).toBe(true);
		expect(done.className).toContain('text-success-text');
		expect(shape(done.querySelector('svg'))).toEqual(shape(check));
	});

	it('자유로 되돌려도 저장한다', async () => {
		setup('read_only');
		await fireEvent.click(free());
		expect(api.saveChatStartMode).toHaveBeenCalledWith(7, 'free');
		await screen.findByText('저장했습니다.');
		expect(free().checked).toBe(true);
	});

	it('저장하는 동안에는 다른 값을 고를 수 없고, 끝나면 다시 고를 수 있다', async () => {
		let finish: (v: ChatMode) => void = () => {};
		api.saveChatStartMode.mockReturnValueOnce(new Promise((r) => (finish = r)));
		setup('free');
		await fireEvent.click(readOnly());
		expect(free().disabled).toBe(true);
		expect(readOnly().disabled).toBe(false); // 고른 것은 남겨 초점을 잃지 않는다
		expect(group().getAttribute('aria-busy')).toBe('true');
		expect(screen.getByText('저장하는 중…')).toBeTruthy();
		finish('read_only');
		await screen.findByText('저장했습니다.');
		expect(group().getAttribute('aria-busy')).toBe('false');
		await fireEvent.click(free());
		await waitFor(() => expect(api.saveChatStartMode).toHaveBeenLastCalledWith(7, 'free'));
	});

	it('다시 고르면 지난 "저장했습니다."를 지운다', async () => {
		let finish: (v: ChatMode) => void = () => {};
		setup('free');
		await fireEvent.click(readOnly());
		await screen.findByText('저장했습니다.');
		api.saveChatStartMode.mockReturnValueOnce(new Promise((r) => (finish = r)));
		await fireEvent.click(free());
		expect(screen.queryByText('저장했습니다.')).toBeNull();
		finish('free');
		await screen.findByText('저장했습니다.');
	});

	it('저장하지 못하면 원래 값으로 돌아가고 서버의 안내를 보인다', async () => {
		api.saveChatStartMode.mockRejectedValue(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		setup('free');
		await fireEvent.click(readOnly());
		const error = await screen.findByText('이 강좌에 대한 권한이 없습니다.');
		expect(error.closest('[role="status"]')).not.toBeNull();
		expect(error.className).toContain('text-destructive-strong');
		expect(shape(error.querySelector('svg'))).toEqual(shape(warningCircle));
		expect(free().checked).toBe(true);
		expect(readOnly().checked).toBe(false);
		expect(screen.queryByText('저장했습니다.')).toBeNull();
	});

	it('연결이 끊겨 실패하면 무엇을 하면 되는지 보인다', async () => {
		api.saveChatStartMode.mockRejectedValue(new TypeError('Failed to fetch'));
		setup('read_only');
		await fireEvent.click(free());
		expect(await screen.findByText('저장하지 못했습니다. 네트워크 연결을 확인하고 다시 골라 주세요.')).toBeTruthy();
		expect(readOnly().checked).toBe(true);
	});

	it('같은 값이 바뀜으로 오면 보내지 않는다', async () => {
		setup('free');
		await fireEvent.change(free());
		expect(api.saveChatStartMode).not.toHaveBeenCalled();
	});

	it('저장하는 동안 다른 바뀜이 와도 다시 보내지 않는다', async () => {
		api.saveChatStartMode.mockReturnValueOnce(new Promise(() => {}));
		setup('free');
		await fireEvent.click(readOnly());
		await fireEvent.change(free());
		expect(api.saveChatStartMode).toHaveBeenCalledTimes(1);
	});

	it('저장하는 동안 고른 값이 다시 바뀜으로 와도 다시 보내지 않는다(변형 검사)', async () => {
		api.saveChatStartMode.mockReturnValueOnce(new Promise(() => {}));
		setup('free');
		await fireEvent.click(readOnly());
		await fireEvent.change(readOnly());
		expect(api.saveChatStartMode).toHaveBeenCalledTimes(1);
	});

	it('라디오 묶음 이름에 강좌 번호가 들어간다(다른 강좌·다른 설정과 섞이지 않는다)', () => {
		setup('free');
		expect(free().name).toBe('chat-start-mode-7');
		expect(readOnly().name).toBe('chat-start-mode-7');
	});

	it('서버가 돌려준 값을 저장된 값으로 쓴다', async () => {
		api.saveChatStartMode.mockResolvedValueOnce('free');
		setup('free');
		await fireEvent.click(readOnly());
		await screen.findByText('저장했습니다.');
		expect(free().checked).toBe(true);
	});

	it('보관된 강좌도 고를 수 있고, 수업을 시작할 수 없다고 안내한다', async () => {
		setup('free', true);
		expect(document.body.textContent).toContain('새 학기로 복제하면 이 값을 가져갑니다.');
		expect(document.body.textContent).not.toContain('다음에 시작하는 수업부터 쓰입니다.');
		expect(free().disabled || readOnly().disabled).toBe(false);
		await fireEvent.click(readOnly());
		expect(api.saveChatStartMode).toHaveBeenCalledWith(7, 'read_only');
		await screen.findByText('저장했습니다.');
	});

	it('누르는 범위는 줄 높이 44px 이상이고 라디오에 초점 링이 있다 (C14)', () => {
		setup('free');
		for (const radio of [free(), approval(), readOnly()]) {
			expect(radio.closest('label')?.className).toContain('min-h-11');
			expect(radio.className).toContain('focus-visible:outline-2');
			expect(radio.className).toContain('focus-visible:outline-offset-2');
		}
	});
});

describe('강좌 정보가 다시 올 때', () => {
	it('저장한 뒤 예전 값(같은 값)이 다시 와도 방금 저장한 값을 덮지 않는다', async () => {
		const view = setup('free');
		await fireEvent.click(readOnly());
		await screen.findByText('저장했습니다.');
		await view.rerender({ classroomId: 7, mode: 'free' });
		expect(readOnly().checked).toBe(true);
	});

	it('저장하는 동안 온 값은 덮지 않는다', async () => {
		let finish: (v: ChatMode) => void = () => {};
		api.saveChatStartMode.mockReturnValueOnce(new Promise((r) => (finish = r)));
		const view = setup('free');
		await fireEvent.click(readOnly());
		await view.rerender({ classroomId: 7, mode: 'free' });
		await view.rerender({ classroomId: 7, mode: 'read_only' });
		expect(readOnly().checked).toBe(true);
		finish('read_only');
		await screen.findByText('저장했습니다.');
		expect(readOnly().checked).toBe(true);
	});

	it('저장 중이 아닐 때 다른 값이 오면(다른 탭에서 바꿈) 그 값을 따른다', async () => {
		const view = setup('free');
		await view.rerender({ classroomId: 7, mode: 'read_only' });
		expect(readOnly().checked).toBe(true);
		await view.rerender({ classroomId: 7, mode: 'free' }); // 다시 되돌려도 따른다(변형 검사)
		expect(free().checked).toBe(true);
	});

	it('저장하는 동안 처음 값과 다른 값이 마지막으로 와도 덮지 않는다(변형 검사)', async () => {
		api.saveChatStartMode.mockReturnValueOnce(new Promise(() => {}));
		const view = setup('free');
		await fireEvent.click(readOnly());
		await view.rerender({ classroomId: 7, mode: 'read_only' });
		await view.rerender({ classroomId: 7, mode: 'free' });
		expect(readOnly().checked).toBe(true);
	});
});
