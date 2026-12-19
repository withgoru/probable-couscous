// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ checkCancelStart: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), checkCancelStart: api.checkCancelStart }));

import MoreMenu from './MoreMenu.svelte';

const FAIL = '취소할 수 있는지 확인하지 못했습니다. 네트워크 연결을 확인하고 메뉴를 다시 열어 주세요.';
const deferred = <T,>() => {
	let resolve: (v: T) => void = () => {};
	let reject: (e: unknown) => void = () => {};
	const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
	return { promise, resolve, reject };
};
const show = (over: Record<string, unknown> = {}) => {
	const onChoose = vi.fn();
	const view = render(MoreMenu, { classroomId: 7, sessionId: 5, onChoose, ...over });
	return { onChoose, ...view };
};
async function open() {
	await fireEvent.keyDown(screen.getByRole('button', { name: '더보기' }), { key: 'Enter' });
	return screen.findByRole('menuitem', { name: '수업 시작 취소' });
}

beforeEach(() => {
	api.checkCancelStart.mockReset();
});
afterEach(cleanup);

describe('더보기 메뉴', () => {
	it('버튼은 메뉴를 알리고, 열기 전에는 조회하지 않는다', () => {
		show();
		const button = screen.getByRole('button', { name: '더보기' });
		expect(button.getAttribute('aria-haspopup')).toBe('menu');
		expect(button.className).toContain('btn-outline');
		expect(api.checkCancelStart).not.toHaveBeenCalled();
	});

	it('가능하면 항목을 고를 수 있고 고르면 알린다. 항목은 44px 이상 높이 클래스를 쓴다', async () => {
		api.checkCancelStart.mockResolvedValue({ cancellable: true, reason: null });
		const { onChoose } = show();
		const item = await open();
		expect(item.className).toContain('menu-item');
		await waitFor(() => expect(item.getAttribute('aria-disabled')).not.toBe('true'));
		await fireEvent.click(item);
		expect(onChoose).toHaveBeenCalledTimes(1);
	});

	it('불가능하면 aria-disabled, 보이는 사유, 초점은 받고 고르면 알리지 않는다', async () => {
		api.checkCancelStart.mockResolvedValue({ cancellable: false, reason: '열린 퀴즈가 있어 취소할 수 없습니다.' });
		const { onChoose } = show();
		const item = await open();
		await screen.findByText('열린 퀴즈가 있어 취소할 수 없습니다.');
		expect(item.getAttribute('aria-disabled')).toBe('true');
		const reasonEl = document.getElementById(item.getAttribute('aria-describedby')!)!;
		expect(reasonEl.textContent).toBe('열린 퀴즈가 있어 취소할 수 없습니다.');
		// 보이는 글이 이름과 같도록 사유는 항목 밖에 둔다(label-content-name-mismatch)
		expect(item.textContent?.trim()).toBe('수업 시작 취소');
		expect(item.contains(reasonEl)).toBe(false);
		(item as HTMLElement).focus();
		expect(document.activeElement).toBe(item);
		await fireEvent.click(item);
		await fireEvent.keyDown(item, { key: 'Enter' });
		expect(onChoose).not.toHaveBeenCalled();
	});

	it('사유가 없는 불가능은 일반 안내를 보인다', async () => {
		api.checkCancelStart.mockResolvedValue({ cancellable: false, reason: null });
		show();
		const item = await open();
		await waitFor(() => expect(document.getElementById(item.getAttribute('aria-describedby')!)?.textContent).toBeTruthy());
		expect(item.getAttribute('aria-disabled')).toBe('true');
	});

	it('조회하는 동안은 확인하는 중…이다', async () => {
		api.checkCancelStart.mockReturnValue(new Promise(() => {}));
		const { onChoose } = show();
		const item = await open();
		expect(screen.getByText('확인하는 중…')).toBeTruthy();
		expect(item.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(item);
		expect(onChoose).not.toHaveBeenCalled();
	});

	it('조회에 실패하면 안내하고 항목을 쓸 수 없다', async () => {
		api.checkCancelStart.mockImplementation(() => Promise.reject(new TypeError('x')));
		const { onChoose } = show();
		const item = await open();
		await screen.findByText(FAIL);
		expect(item.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(item);
		expect(onChoose).not.toHaveBeenCalled();
	});

	it('다시 열면 새로 조회하고, 닫기 전에 시작한 조회의 늦은 응답은 버린다', async () => {
		const first = deferred<{ cancellable: boolean; reason: string | null }>();
		api.checkCancelStart.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ cancellable: true, reason: null });
		show();
		const item = await open();
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		const again = await open();
		await waitFor(() => expect(again.getAttribute('aria-disabled')).not.toBe('true'));
		await act(() => first.resolve({ cancellable: false, reason: '늦게 온 사유' }));
		expect(screen.queryByText('늦게 온 사유')).toBeNull();
		expect(screen.getByRole('menuitem', { name: '수업 시작 취소' }).getAttribute('aria-disabled')).not.toBe('true');
		expect(api.checkCancelStart).toHaveBeenCalledTimes(2);
		void item;
	});

	it('회차가 바뀌면 이전 회차의 늦은 응답을 버린다', async () => {
		const first = deferred<{ cancellable: boolean; reason: string | null }>();
		api.checkCancelStart.mockReturnValueOnce(first.promise);
		const { rerender } = show();
		await open();
		await rerender({ classroomId: 7, sessionId: 6, onChoose: vi.fn() });
		await act(() => first.resolve({ cancellable: true, reason: null }));
		const item = screen.queryByRole('menuitem', { name: '수업 시작 취소' });
		if (item) expect(item.getAttribute('aria-disabled')).toBe('true');
	});

	it('사라진 뒤에 온 응답은 오류를 내지 않는다', async () => {
		const first = deferred<{ cancellable: boolean; reason: string | null }>();
		api.checkCancelStart.mockReturnValueOnce(first.promise);
		show();
		await open();
		cleanup();
		await act(() => first.resolve({ cancellable: true, reason: null }));
	});
});
