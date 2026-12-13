// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import UnsavedDialog from './UnsavedDialog.svelte';

afterEach(cleanup);

function guard(pending: boolean) {
	return { pending, stay: vi.fn(), leave: vi.fn(() => Promise.resolve()) };
}

describe('입력 보호 확인 창', () => {
	it('확인할 것이 없으면 아무것도 그리지 않는다', () => {
		render(UnsavedDialog, { guard: guard(false) });
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('"입력한 내용이 사라집니다. 나갈까요?"를 묻고 초점은 취소(머무르기)에 있다', async () => {
		render(UnsavedDialog, { guard: guard(true) });
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText('입력한 내용이 사라집니다. 나갈까요?')).toBeTruthy();
		await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole('button', { name: '취소' })));
	});

	it('취소를 누르면 머무른다', async () => {
		const g = guard(true);
		render(UnsavedDialog, { guard: g });
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		expect(g.stay).toHaveBeenCalledTimes(1);
		expect(g.leave).not.toHaveBeenCalled();
	});

	it('나가기를 누르면 이동한다', async () => {
		const g = guard(true);
		render(UnsavedDialog, { guard: g });
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '나가기' }));
		await waitFor(() => expect(g.leave).toHaveBeenCalledTimes(1));
		expect(g.stay).not.toHaveBeenCalled();
	});
});
