// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ regenerateInvite: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), regenerateInvite: api.regenerateInvite }));

import { ApiError } from '#lib/api.js';
import InviteCard from './InviteCard.svelte';

const INVITE = { token: 'abc', url: 'http://localhost:8000/join/abc' };
const clipboard = { writeText: vi.fn() };

beforeEach(() => {
	api.regenerateInvite.mockReset();
	clipboard.writeText.mockReset();
	Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
});
afterEach(cleanup);

const show = (invite = INVITE, onChanged = vi.fn(), checkLive?: () => Promise<boolean>) => {
	render(InviteCard, { classroomId: 7, invite, onChanged, checkLive });
	return onChanged;
};
const link = () => screen.getByLabelText('초대 링크 주소') as HTMLInputElement;
const status = () => screen.getByRole('status');

describe('초대 링크 (AC21)', () => {
	it('제목과 이 강좌의 링크가 읽기 전용 칸에 보인다', () => {
		show();
		expect(screen.getByRole('heading', { level: 2, name: '초대 링크' })).toBeTruthy();
		expect(link().value).toBe(INVITE.url);
		expect(link().readOnly).toBe(true);
	});

	it('링크를 열어도 입장되지 않고 이메일 인증이 필요하다고 알려 준다(AC23)', () => {
		show();
		expect(screen.getByText(/링크를 열어도 입장되지 않습니다/)).toBeTruthy();
		expect(screen.getByText(/수강생 명단에 있는 이메일/)).toBeTruthy();
	});

	it('복사를 누르면 링크를 클립보드에 넣고 "복사했습니다"가 보인다', async () => {
		clipboard.writeText.mockResolvedValue(undefined);
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await waitFor(() => expect(status().textContent).toContain('복사했습니다'));
		expect(clipboard.writeText).toHaveBeenCalledWith(INVITE.url);
	});

	it('복사하기 전에는 알림 문구가 비어 있다', () => {
		show();
		expect(status().textContent?.trim()).toBe('');
	});

	it('클립보드를 쓸 수 없으면 복사했다고 거짓말하지 않고 직접 복사하도록 안내하며 링크를 선택해 둔다', async () => {
		clipboard.writeText.mockRejectedValue(new Error('denied'));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('복사하지 못했습니다');
		expect(alert.textContent).toContain('직접 복사');
		expect(status().textContent).not.toContain('복사했습니다');
		expect(link().selectionStart).toBe(0);
		expect(link().selectionEnd).toBe(INVITE.url.length);
	});

	it('클립보드 기능이 아예 없는 브라우저도 같은 안내를 한다', async () => {
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		expect((await screen.findByRole('alert')).textContent).toContain('복사하지 못했습니다');
	});

	it('복사 성공 뒤 다시 실패하면 이전의 "복사했습니다"는 사라진다', async () => {
		clipboard.writeText.mockResolvedValueOnce(undefined);
		clipboard.writeText.mockRejectedValueOnce(new Error('denied'));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await waitFor(() => expect(status().textContent).toContain('복사했습니다'));
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await screen.findByRole('alert');
		expect(status().textContent).not.toContain('복사했습니다');
	});
});

describe('링크 다시 만들기 (AC22)', () => {
	it('이전 링크가 바로 쓸 수 없게 된다는 경고가 누르기 전에 보인다', () => {
		show();
		expect(screen.getByText(/이전 링크는 바로 사용할 수 없게 됩니다/)).toBeTruthy();
	});

	it('누르면 새 링크를 만들고 명단을 다시 불러오듯 화면을 새로 고친다', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'new', url: 'http://localhost:8000/join/new' });
		const onChanged = show();
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(api.regenerateInvite).toHaveBeenCalledWith(7);
		expect(status().textContent).toContain('새 링크를 만들었습니다');
		expect(status().textContent).toContain('이전 링크는 더 이상 사용할 수 없습니다');
	});

	it('실패하면 이유와 해결 방법을 알림으로 보이고 새로 고치지 않는다', async () => {
		api.regenerateInvite.mockRejectedValue(new ApiError(503, '링크를 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.'));
		const onChanged = show();
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		expect((await screen.findByRole('alert')).textContent).toContain('잠시 뒤 다시 시도해 주세요');
		expect(onChanged).not.toHaveBeenCalled();
		expect(status().textContent).not.toContain('새 링크를 만들었습니다');
	});

	it('연결 문제는 해결 방법과 함께 알려 준다', async () => {
		api.regenerateInvite.mockRejectedValue(new TypeError('network'));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		expect((await screen.findByRole('alert')).textContent).toMatch(/네트워크 연결을 확인하고 다시 시도/);
	});

	it('만드는 동안 버튼이 막혀 두 번 만들지 않는다', async () => {
		let release: (v: unknown) => void = () => {};
		api.regenerateInvite.mockReturnValue(new Promise((r) => (release = r)));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		const button = screen.getByRole('button', { name: /만드는 중/ }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		await fireEvent.click(button);
		expect(api.regenerateInvite).toHaveBeenCalledTimes(1);
		release({ token: 'n', url: 'http://localhost:8000/join/n' });
		await waitFor(() => expect(status().textContent).toContain('새 링크'));
	});

	it('새 링크로 바뀌면 칸에 새 링크가 보이고 이전의 복사 알림은 지워진다', async () => {
		clipboard.writeText.mockResolvedValue(undefined);
		api.regenerateInvite.mockResolvedValue({ token: 'new', url: 'http://localhost:8000/join/new' });
		const { rerender } = render(InviteCard, { classroomId: 7, invite: INVITE, onChanged: vi.fn() });
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await waitFor(() => expect(status().textContent).toContain('복사했습니다'));
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		await waitFor(() => expect(status().textContent).toContain('새 링크를 만들었습니다'));
		expect(status().textContent).not.toContain('복사했습니다');
		await rerender({ classroomId: 7, invite: { token: 'new', url: 'http://localhost:8000/join/new' }, onChanged: vi.fn() });
		expect(link().value).toBe('http://localhost:8000/join/new');
	});
});

describe('수업 중 다시 만들기 확인 (AC59)', () => {
	const NOTICE = '진행 중인 수업이 있습니다. 이전 링크로는 새 학생이 입장할 수 없게 됩니다.';
	const regen = () => screen.getByRole('button', { name: '링크 다시 만들기' });
	const live = () => Promise.resolve(true);

	it('수업 중이 아니면 확인 창 없이 바로 만든다', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'x' });
		const onChanged = show(INVITE, vi.fn(), () => Promise.resolve(false));
		await fireEvent.click(regen());
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(api.regenerateInvite).toHaveBeenCalledTimes(1);
	});

	it('수업 중이면 확인 창이 뜨고 정해진 문구가 보이며 아직 만들지 않는다', async () => {
		show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('초대 링크를 다시 만들까요?');
		expect(dialog.textContent).toContain('다시 만들면 이전 링크는 바로 사용할 수 없게 됩니다.');
		expect(dialog.textContent).toContain(NOTICE);
		expect(dialog.querySelector('svg')).toBeTruthy();
		expect(Array.from(dialog.querySelectorAll('button')).some((b) => b.textContent?.trim() === '링크 다시 만들기')).toBe(true);
		expect(api.regenerateInvite).not.toHaveBeenCalled();
	});

	it('취소하면 아무것도 바뀌지 않고 초점이 다시 만들기 버튼으로 돌아온다', async () => {
		const onChanged = show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		await fireEvent.click(await screen.findByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.regenerateInvite).not.toHaveBeenCalled();
		expect(onChanged).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(regen()));
		expect((regen() as HTMLButtonElement).disabled).toBe(false);
	});

	it('Esc도 취소와 같다', async () => {
		show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.keyDown(dialog, { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.regenerateInvite).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement).toBe(regen()));
	});

	it('확인하면 한 번 만들고 새로 고친 뒤 창이 닫히고 알림이 보이며 초점이 돌아온다', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'x' });
		const onChanged = show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		const dialog = await screen.findByRole('alertdialog');
		const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 다시 만들기')!;
		await fireEvent.click(confirm);
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.regenerateInvite).toHaveBeenCalledTimes(1);
		expect(api.regenerateInvite).toHaveBeenCalledWith(7);
		expect(onChanged).toHaveBeenCalledTimes(1);
		expect(status().textContent).toContain('새 링크를 만들었습니다');
		await waitFor(() => expect(document.activeElement).toBe(regen()));
	});

	it('실패하면 이유가 창 안에 보이고 창은 열려 있다', async () => {
		api.regenerateInvite.mockRejectedValue(new ApiError(503, '링크를 만들지 못했습니다. 잠시 뒤 다시 시도해 주세요.'));
		const onChanged = show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		const dialog = await screen.findByRole('alertdialog');
		const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 다시 만들기')!;
		await fireEvent.click(confirm);
		await waitFor(() => expect(dialog.textContent).toContain('잠시 뒤 다시 시도해 주세요'));
		expect(screen.getByRole('alertdialog')).toBe(dialog);
		expect(onChanged).not.toHaveBeenCalled();
	});

	it('확인 중에는 "만드는 중…"이 보인다', async () => {
		api.regenerateInvite.mockReturnValue(new Promise(() => {}));
		show(INVITE, vi.fn(), live);
		await fireEvent.click(regen());
		const dialog = await screen.findByRole('alertdialog');
		const confirm = Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '링크 다시 만들기')!;
		await fireEvent.click(confirm);
		await waitFor(() => expect(dialog.textContent).toContain('만드는 중…'));
	});

	it('수업 중인지 확인하는 동안 버튼이 막혀 두 번 눌러도 한 번만 확인한다', async () => {
		let release: (v: boolean) => void = () => {};
		const check = vi.fn(() => new Promise<boolean>((r) => (release = r)));
		show(INVITE, vi.fn(), check);
		await fireEvent.click(regen());
		const button = screen.getByRole('button', { name: /만드는 중/ }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		await fireEvent.click(button);
		expect(check).toHaveBeenCalledTimes(1);
		release(true);
		await screen.findByRole('alertdialog');
		expect(check).toHaveBeenCalledTimes(1);
		expect(api.regenerateInvite).not.toHaveBeenCalled();
	});

	it('확인하는 동안 화면이 없어지면 만들지 않는다', async () => {
		let release: (v: boolean) => void = () => {};
		const { unmount } = render(InviteCard, {
			classroomId: 7,
			invite: INVITE,
			onChanged: vi.fn(),
			checkLive: () => new Promise<boolean>((r) => (release = r))
		});
		await fireEvent.click(regen());
		unmount();
		release(false);
		await new Promise((r) => setTimeout(r, 10));
		expect(api.regenerateInvite).not.toHaveBeenCalled();
	});

	it('checkLive가 없으면 지금처럼 바로 만든다', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'x' });
		show();
		await fireEvent.click(regen());
		await waitFor(() => expect(api.regenerateInvite).toHaveBeenCalledTimes(1));
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});
});
