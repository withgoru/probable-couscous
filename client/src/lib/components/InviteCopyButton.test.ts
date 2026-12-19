// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchInvite: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), fetchInvite: api.fetchInvite }));

import InviteCopyButton from './InviteCopyButton.svelte';

const A = { token: 'a', url: 'http://localhost:8000/join/a' };
const B = { token: 'b', url: 'http://localhost:8000/join/b' };
const clipboard = { writeText: vi.fn() };
const OK = '초대 링크를 복사했습니다.';
const CHANGED = '초대 링크가 바뀌었습니다. 다시 눌러 새 링크를 복사해 주세요.';
const FAIL = '복사하지 못했습니다. 링크를 직접 선택해 복사해 주세요.';
const NOLINK = '초대 링크를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.';

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
}

beforeEach(() => {
	api.fetchInvite.mockReset();
	clipboard.writeText.mockReset();
	clipboard.writeText.mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const button = () => screen.getByRole('button', { name: '초대 링크 복사' });
const status = () => screen.getByRole('status');
async function mount(first: unknown = A) {
	api.fetchInvite.mockResolvedValueOnce(first);
	const view = render(InviteCopyButton, { classroomId: 7 });
	await waitFor(() => expect(api.fetchInvite).toHaveBeenCalledTimes(1));
	await act(async () => {});
	return view;
}
// 누른 직후 비동기를 기다리지 않고 동기 호출을 본다
async function click() {
	await fireEvent.click(button());
}

describe('초대 링크 복사 버튼 (AC12, AC58)', () => {
	it('아이콘과 글 "초대 링크 복사" 버튼이 늘 있고 알림 영역은 비어 있다', async () => {
		await mount();
		expect(button().classList.contains('btn-outline')).toBe(true);
		expect(button().querySelector('svg')).toBeTruthy();
		expect(status().textContent?.trim()).toBe('');
	});

	it('열릴 때 링크를 받아 오고 강좌 번호를 쓴다', async () => {
		await mount();
		expect(api.fetchInvite).toHaveBeenCalledWith(7, expect.anything());
	});

	it('누르면 받아 둔 링크를 동기로 복사한다(기다리기 전에 writeText가 불렸다)', async () => {
		await mount();
		button().dispatchEvent(new MouseEvent('click', { bubbles: true }));
		expect(clipboard.writeText).toHaveBeenCalledWith(A.url);
	});

	it('성공하면 "초대 링크를 복사했습니다."가 role=status로 보이고 4초 뒤 사라진다', async () => {
		await mount();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		api.fetchInvite.mockResolvedValueOnce(A);
		await click();
		await waitFor(() => expect(status().textContent).toContain(OK));
		expect(status().className).toContain('pointer-events-none');
		await act(() => vi.advanceTimersByTime(3900));
		expect(status().textContent).toContain(OK);
		await act(() => vi.advanceTimersByTime(200));
		expect(status().textContent?.trim()).toBe('');
	});

	it('다시 누르면 4초를 다시 세고 한 번 더 읽히도록 글을 지웠다 다시 넣는다', async () => {
		await mount();
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		api.fetchInvite.mockResolvedValue(A);
		await click();
		await waitFor(() => expect(status().textContent).toContain(OK));
		await act(() => vi.advanceTimersByTime(3000));
		const seen: string[] = [];
		const observer = new MutationObserver(() => seen.push(status().textContent ?? ''));
		observer.observe(status(), { childList: true, characterData: true, subtree: true });
		await click();
		await waitFor(() => expect(status().textContent).toContain(OK));
		observer.disconnect();
		expect(seen).toContain('');
		await act(() => vi.advanceTimersByTime(3000));
		expect(status().textContent).toContain(OK);
		await act(() => vi.advanceTimersByTime(1100));
		expect(status().textContent?.trim()).toBe('');
	});

	it('누르면 백그라운드로 링크를 다시 받고 같으면 알림이 그대로다', async () => {
		await mount();
		api.fetchInvite.mockResolvedValueOnce(A);
		await click();
		await waitFor(() => expect(api.fetchInvite).toHaveBeenCalledTimes(2));
		await act(async () => {});
		expect(status().textContent).toContain(OK);
	});

	it('다시 받은 링크가 방금 복사한 것과 다르면 알림을 "바뀌었습니다"로 바꾸고 새 링크를 쥔다', async () => {
		await mount();
		api.fetchInvite.mockResolvedValueOnce(B);
		await click();
		await waitFor(() => expect(status().textContent).toContain(CHANGED));
		expect(status().textContent).not.toContain(OK);
		api.fetchInvite.mockResolvedValue(B);
		clipboard.writeText.mockClear();
		await click();
		expect(clipboard.writeText).toHaveBeenCalledWith(B.url);
	});

	it('이미 가는 중이던 요청이 다른 링크를 가져와도 바뀐 것으로 알린다', async () => {
		const first = deferred<typeof A>();
		const refetch = deferred<typeof A>();
		api.fetchInvite.mockReset();
		api.fetchInvite.mockResolvedValueOnce(A).mockReturnValueOnce(first.promise).mockReturnValueOnce(refetch.promise);
		render(InviteCopyButton, { classroomId: 7 });
		await act(async () => {});
		window.dispatchEvent(new Event('focus')); // 두 번째 요청이 가는 중
		await click(); // 세 번째 요청
		first.resolve(B);
		await act(async () => {});
		refetch.resolve(B);
		await waitFor(() => expect(status().textContent).toContain(CHANGED));
	});

	it('다시 보일 때와 창에 초점이 올 때 링크를 새로 받는다', async () => {
		await mount();
		api.fetchInvite.mockResolvedValue(B);
		document.dispatchEvent(new Event('visibilitychange'));
		await waitFor(() => expect(api.fetchInvite).toHaveBeenCalledTimes(2));
		window.dispatchEvent(new Event('focus'));
		await waitFor(() => expect(api.fetchInvite).toHaveBeenCalledTimes(3));
		await act(async () => {});
		clipboard.writeText.mockClear();
		await click();
		expect(clipboard.writeText).toHaveBeenCalledWith(B.url);
	});

	it('숨겨진 상태의 visibilitychange에서는 받지 않는다', async () => {
		await mount();
		const spy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));
		await act(async () => {});
		expect(api.fetchInvite).toHaveBeenCalledTimes(1);
		spy.mockRestore();
	});

	it('순서가 뒤바뀐 응답은 버린다', async () => {
		const slow = deferred<typeof A>();
		api.fetchInvite.mockReset();
		api.fetchInvite.mockResolvedValueOnce(A).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(B);
		render(InviteCopyButton, { classroomId: 7 });
		await act(async () => {});
		window.dispatchEvent(new Event('focus'));
		window.dispatchEvent(new Event('focus'));
		await act(async () => {});
		slow.resolve(A); // 늦게 온 옛 응답
		await act(async () => {});
		await click();
		expect(clipboard.writeText).toHaveBeenCalledWith(B.url);
	});

	it('없어진 뒤에 온 응답은 무시하고 리스너를 뗀다', async () => {
		const late = deferred<typeof A>();
		api.fetchInvite.mockReset();
		api.fetchInvite.mockReturnValueOnce(late.promise);
		const { unmount } = render(InviteCopyButton, { classroomId: 7 });
		unmount();
		late.resolve(A);
		await act(async () => {});
		window.dispatchEvent(new Event('focus'));
		document.dispatchEvent(new Event('visibilitychange'));
		await act(async () => {});
		expect(api.fetchInvite).toHaveBeenCalledTimes(1);
	});

	it('다시 받기가 실패해도 쥐고 있던 링크를 지키고 복사한다', async () => {
		await mount();
		api.fetchInvite.mockRejectedValue(new Error('network'));
		window.dispatchEvent(new Event('focus'));
		await act(async () => {});
		await click();
		expect(clipboard.writeText).toHaveBeenCalledWith(A.url);
		await waitFor(() => expect(status().textContent).toContain(OK));
	});

	describe('복사 실패', () => {
		beforeEach(() => {
			clipboard.writeText.mockRejectedValue(new Error('denied'));
		});

		it('경고, 이름이 있는 읽기 전용 칸, 선택된 링크가 보이고 초점이 칸에 있다', async () => {
			await mount();
			api.fetchInvite.mockResolvedValue(A);
			await click();
			const alert = await screen.findByRole('alert');
			expect(alert.textContent).toContain(FAIL);
			const input = screen.getByRole('textbox', { name: /초대 링크/ }) as HTMLInputElement;
			expect(input.readOnly).toBe(true);
			expect(input.value).toBe(A.url);
			await waitFor(() => expect(document.activeElement).toBe(input));
			expect(input.selectionStart).toBe(0);
			expect(input.selectionEnd).toBe(A.url.length);
			expect(status().textContent).not.toContain(OK);
		});

		it('저절로 사라지지 않고 닫기 버튼(44px 이상 클래스)과 Esc로 닫으면 초점이 복사 버튼으로 돌아간다', async () => {
			await mount();
			api.fetchInvite.mockResolvedValue(A);
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
			await click();
			await screen.findByRole('alert');
			await act(() => vi.advanceTimersByTime(60_000));
			expect(screen.queryByRole('alert')).toBeTruthy();
			const close = screen.getByRole('button', { name: '닫기' });
			expect(close.className).toMatch(/btn/);
			await fireEvent.click(close);
			expect(screen.queryByRole('alert')).toBeNull();
			expect(document.activeElement).toBe(button());

			await click();
			const input = await screen.findByRole('textbox', { name: /초대 링크/ });
			await fireEvent.keyDown(input, { key: 'Escape' });
			expect(screen.queryByRole('alert')).toBeNull();
			expect(document.activeElement).toBe(button());
		});

		it('나중에 복사가 성공하면 경고가 사라진다', async () => {
			await mount();
			api.fetchInvite.mockResolvedValue(A);
			await click();
			await screen.findByRole('alert');
			clipboard.writeText.mockResolvedValue(undefined);
			await click();
			await waitFor(() => expect(status().textContent).toContain(OK));
			expect(screen.queryByRole('alert')).toBeNull();
		});

		it('칸에서 키를 눌러도 위로 퍼지지 않는다(슬라이드 키 보호)', async () => {
			await mount();
			api.fetchInvite.mockResolvedValue(A);
			await click();
			const input = await screen.findByRole('textbox', { name: /초대 링크/ });
			const onWindow = vi.fn();
			window.addEventListener('keydown', onWindow);
			for (const key of ['ArrowRight', 'ArrowLeft', ' ']) await fireEvent.keyDown(input, { key });
			await fireEvent.keyDown(screen.getByRole('button', { name: '닫기' }), { key: 'ArrowRight' });
			window.removeEventListener('keydown', onWindow);
			expect(onWindow).not.toHaveBeenCalled();
		});

		it('실패한 뒤 다시 받은 링크가 달라도 안내는 그대로 열려 있고 칸에 새 링크가 선택돼 있다(바뀌었다는 알림 없음)', async () => {
			await mount();
			const refetch = deferred<typeof A>();
			api.fetchInvite.mockReturnValueOnce(refetch.promise);
			await click();
			const input = (await screen.findByRole('textbox', { name: /초대 링크/ })) as HTMLInputElement;
			await waitFor(() => expect(document.activeElement).toBe(input));
			refetch.resolve(B);
			await act(async () => {});
			await waitFor(() => expect(input.value).toBe(B.url));
			expect(screen.getByRole('alert').textContent).toContain(FAIL);
			expect(document.activeElement).toBe(input);
			expect(input.selectionStart).toBe(0);
			expect(input.selectionEnd).toBe(B.url.length);
			expect(status().textContent?.trim()).toBe('');
		});

		it('다시 받기가 거부보다 먼저 끝나도 안내가 열리고 새 링크를 보이며 알림은 없다', async () => {
			await mount();
			const write = deferred<void>();
			clipboard.writeText.mockReturnValue(write.promise);
			api.fetchInvite.mockResolvedValueOnce(B);
			await click();
			await act(async () => {});
			write.reject(new Error('denied'));
			const input = (await screen.findByRole('textbox', { name: /초대 링크/ })) as HTMLInputElement;
			expect(input.value).toBe(B.url);
			expect(screen.getByRole('alert').textContent).toContain(FAIL);
			expect(status().textContent?.trim()).toBe('');
		});

		it('클립보드 기능이 없어도 같은 경고가 나온다', async () => {
			Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
			await mount();
			api.fetchInvite.mockResolvedValue(A);
			await click();
			expect((await screen.findByRole('alert')).textContent).toContain(FAIL);
		});
	});

	describe('링크를 아직 받지 못했을 때', () => {
		it('불러오지 못했습니다 안내도 닫기로 닫히고 초점은 복사 버튼에 있다', async () => {
			api.fetchInvite.mockRejectedValue(new Error('network'));
			render(InviteCopyButton, { classroomId: 7 });
			await act(async () => {});
			button().focus();
			await click();
			await screen.findByRole('alert');
			expect(document.activeElement).toBe(button());
			await fireEvent.click(screen.getByRole('button', { name: '닫기' }));
			expect(screen.queryByRole('alert')).toBeNull();
			expect(document.activeElement).toBe(button());
		});

		it('복사한 척하지 않고 알려 주며 다시 받는다. 링크가 오면 알림이 사라진다', async () => {
			api.fetchInvite.mockRejectedValueOnce(new Error('network'));
			render(InviteCopyButton, { classroomId: 7 });
			await act(async () => {});
			const again = deferred<typeof A>();
			api.fetchInvite.mockReturnValueOnce(again.promise);
			await click();
			expect(clipboard.writeText).not.toHaveBeenCalled();
			const alert = await screen.findByRole('alert');
			expect(alert.textContent).toContain(NOLINK);
			expect(status().textContent).not.toContain(OK);
			again.resolve(A);
			await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
			expect(api.fetchInvite).toHaveBeenCalledTimes(2);
		});
	});
});
