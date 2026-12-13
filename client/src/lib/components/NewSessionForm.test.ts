// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()), beforeNavigate: vi.fn() }));
vi.mock('$app/navigation', () => nav);
const api = vi.hoisted(() => ({ createSession: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), createSession: api.createSession }));

import { ApiError, type ClassSession } from '#lib/api.js';
import NewSessionForm from './NewSessionForm.svelte';

const session = (id: number, title: string): ClassSession => ({
	id, title, status: 'scheduled', sort_order: id, created_at: '2026-03-01T09:00:00+00:00', can_delete: true, deck: null
});

function setup(props: Record<string, unknown> = {}) {
	const onCreated = vi.fn(() => Promise.resolve());
	const onCancel = vi.fn();
	render(NewSessionForm, { classroomId: 7, onCreated, onCancel, ...props });
	return { onCreated, onCancel };
}
const input = () => screen.getByRole('textbox', { name: '회차 이름' }) as HTMLInputElement;

beforeEach(() => {
	api.createSession.mockReset();
	nav.goto.mockClear();
	nav.beforeNavigate.mockClear();
});
afterEach(cleanup);

describe('새 회차 폼 (AC22)', () => {
	it('이름이 비면 만들기가 흐려지고 이유가 글로 보인다', async () => {
		setup();
		const button = screen.getByRole('button', { name: '만들기' }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
		expect(screen.getByText('회차 이름을 입력해 주세요.')).toBeTruthy();
		await fireEvent.input(input(), { target: { value: '   ' } });
		expect(button.disabled).toBe(true);
		await fireEvent.input(input(), { target: { value: '3주차 1회차' } });
		expect(button.disabled).toBe(false);
		expect(input().getAttribute('maxlength')).toBe('40');
	});

	it('만들면 앞뒤 공백을 지운 이름으로 부르고 만든 회차를 알린다', async () => {
		const created = session(4, '3주차 1회차');
		api.createSession.mockResolvedValue(created);
		const { onCreated } = setup();
		await fireEvent.input(input(), { target: { value: '  3주차 1회차 ' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
		expect(api.createSession).toHaveBeenCalledWith(7, '3주차 1회차');
	});

	it('서버가 거절하면 그 안내를 보이고 입력한 값을 그대로 둔다', async () => {
		api.createSession.mockRejectedValue(new ApiError(422, '회차 이름은 40자 이하로 입력해 주세요.'));
		const { onCreated } = setup();
		await fireEvent.input(input(), { target: { value: '긴 이름' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		expect((await screen.findByRole('alert')).textContent).toContain('회차 이름은 40자 이하로 입력해 주세요.');
		expect(input().value).toBe('긴 이름');
		expect(onCreated).not.toHaveBeenCalled();
	});

	it('연결이 안 되면 무엇을 하면 되는지 알려 준다', async () => {
		api.createSession.mockRejectedValue(new TypeError('Failed to fetch'));
		setup();
		await fireEvent.input(input(), { target: { value: '이름' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		expect((await screen.findByRole('alert')).textContent).toContain('네트워크 연결을 확인하고 다시 시도해 주세요.');
	});

	it('취소하면 서버를 부르지 않고 알린다', async () => {
		const { onCancel } = setup();
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		expect(onCancel).toHaveBeenCalled();
		expect(api.createSession).not.toHaveBeenCalled();
	});

	it('이름 칸이 열릴 때 초점이 간다', async () => {
		setup();
		await waitFor(() => expect(document.activeElement).toBe(input()));
	});
});

describe('입력 보호', () => {
	const attempt = () => {
		const cancel = vi.fn();
		(nav.beforeNavigate.mock.calls.at(-1) as unknown as [(n: unknown) => void])[0]({
			cancel, willUnload: false, to: { url: new URL('http://localhost/courses/7/roster') }
		});
		return cancel;
	};
	it('이름을 입력한 채 나가려 하면 확인이 나오고 취소하면 머문다', async () => {
		setup();
		await fireEvent.input(input(), { target: { value: '3주차' } });
		expect(attempt()).toHaveBeenCalled();
		expect(await screen.findByText('입력한 내용이 사라집니다. 나갈까요?')).toBeTruthy();
		await fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByText('입력한 내용이 사라집니다. 나갈까요?')).toBeNull());
		expect(input().value).toBe('3주차');
	});
	it('입력이 없으면 막지 않는다', () => {
		setup();
		expect(attempt()).not.toHaveBeenCalled();
	});
	it('protect를 끄면(옛 관리 페이지) 입력이 있어도 막지 않는다', async () => {
		setup({ protect: false });
		await fireEvent.input(input(), { target: { value: '3주차' } });
		expect(nav.beforeNavigate.mock.calls.length === 0 || attempt().mock.calls.length === 0).toBe(true);
	});
});
