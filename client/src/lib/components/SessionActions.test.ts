// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ beforeNavigate: vi.fn(), goto: vi.fn(() => Promise.resolve()) }));
const api = vi.hoisted(() => ({ renameSession: vi.fn(), deleteSession: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError, type ClassSession } from '#lib/api.js';
import SessionActions from './SessionActions.svelte';

const session = (id: number, title: string, status: ClassSession['status'], can_delete = status === 'scheduled'): ClassSession => ({
	id, title, status, sort_order: id, created_at: '2026-03-01T09:00:00+00:00', can_delete, deck: null
});

function setup(s: ClassSession) {
	const onChanged = vi.fn(() => Promise.resolve());
	const onDeleted = vi.fn();
	render(SessionActions, { classroomId: 7, session: s, onChanged, onDeleted });
	return { onChanged, onDeleted };
}

beforeEach(() => {
	api.renameSession.mockReset();
	api.deleteSession.mockReset();
	nav.beforeNavigate.mockClear();
});
afterEach(cleanup);

describe('이름 바꾸기 (AC27)', () => {
	it('어느 상태의 회차든 이름을 바꾸고 목록을 다시 받는다', async () => {
		api.renameSession.mockResolvedValue(session(2, '새 이름', 'live', false));
		const { onChanged } = setup(session(2, '1주차 2회차', 'live'));
		await fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
		const input = (await screen.findByRole('textbox', { name: '회차 이름' })) as HTMLInputElement;
		expect(input.value).toBe('1주차 2회차');
		await fireEvent.input(input, { target: { value: '새 이름' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(api.renameSession).toHaveBeenCalledWith(7, 2, '새 이름');
		expect(screen.queryByRole('textbox', { name: '회차 이름' })).toBeNull();
	});

	it('이름이 비면 저장할 수 없고 이유가 보인다', async () => {
		setup(session(2, '가', 'ended'));
		await fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
		await fireEvent.input(await screen.findByRole('textbox', { name: '회차 이름' }), { target: { value: ' ' } });
		expect((screen.getByRole('button', { name: '저장' }) as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByText('회차 이름을 입력해 주세요.')).toBeTruthy();
	});

	it('저장하지 못하면 이유를 보이고 입력은 그대로다', async () => {
		api.renameSession.mockRejectedValue(new ApiError(422, '회차 이름이 너무 깁니다.'));
		setup(session(2, '가', 'ended'));
		await fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
		await fireEvent.input(await screen.findByRole('textbox', { name: '회차 이름' }), { target: { value: '나' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect((await screen.findByRole('alert')).textContent).toContain('회차 이름이 너무 깁니다.');
		expect((screen.getByRole('textbox', { name: '회차 이름' }) as HTMLInputElement).value).toBe('나');
	});

	it('이름을 고친 채 나가려 하면 입력 보호 확인이 나온다', async () => {
		setup(session(2, '가', 'ended'));
		const navigate = (nav.beforeNavigate.mock.calls.at(-1) as unknown as [(n: unknown) => void])[0];
		const attempt = () => {
			const cancel = vi.fn();
			navigate({ cancel, willUnload: false, to: { url: new URL('http://x/courses/7/sessions') } });
			return cancel;
		};
		expect(attempt()).not.toHaveBeenCalled(); // 열지 않았으면 묻지 않는다
		await fireEvent.click(screen.getByRole('button', { name: '이름 바꾸기' }));
		expect(attempt()).not.toHaveBeenCalled(); // 고치지 않았으면 묻지 않는다
		await fireEvent.input(await screen.findByRole('textbox', { name: '회차 이름' }), { target: { value: '나' } });
		expect(attempt()).toHaveBeenCalled();
		expect(await screen.findByText('입력한 내용이 사라집니다. 나갈까요?')).toBeTruthy();
	});
});

describe('삭제 (AC27)', () => {
	it('시작하지 않은 회차는 삭제가 켜져 있고 이유 문구는 없다', () => {
		setup(session(3, '2주차', 'scheduled'));
		expect((screen.getByRole('button', { name: '삭제' }) as HTMLButtonElement).disabled).toBe(false);
		expect(screen.queryByText('수업을 시작한 회차는 지울 수 없습니다.')).toBeNull();
	});

	it('시작한 회차는 삭제가 꺼져 있고 이유가 보인다', () => {
		for (const s of [session(1, '가', 'ended'), session(2, '나', 'live')]) {
			setup(s);
			const button = screen.getByRole('button', { name: '삭제' }) as HTMLButtonElement;
			expect(button.disabled).toBe(true);
			const reason = screen.getByText('수업을 시작한 회차는 지울 수 없습니다.');
			expect(button.getAttribute('aria-describedby')).toBe(reason.id);
			cleanup();
		}
	});

	it('확인 뒤에 지우고 목록을 다시 받은 다음 알린다', async () => {
		api.deleteSession.mockResolvedValue(undefined);
		const { onChanged, onDeleted } = setup(session(3, '2주차 1회차', 'scheduled'));
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('2주차 1회차 회차를 삭제할까요?');
		expect(dialog.textContent).toContain('올린 슬라이드도 함께 지워집니다.');
		expect(api.deleteSession).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
		await waitFor(() => expect(onDeleted).toHaveBeenCalled());
		expect(api.deleteSession).toHaveBeenCalledWith(7, 3);
		expect(onChanged).toHaveBeenCalled();
	});

	it('서버가 거절하면 확인 창 안에 이유를 보인다', async () => {
		api.deleteSession.mockRejectedValue(new ApiError(409, '한 번이라도 시작한 회차는 삭제할 수 없습니다.'));
		const { onDeleted } = setup(session(3, '가', 'scheduled'));
		await fireEvent.click(screen.getByRole('button', { name: '삭제' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '삭제' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('한 번이라도 시작한 회차는 삭제할 수 없습니다.');
		expect(onDeleted).not.toHaveBeenCalled();
	});
});
