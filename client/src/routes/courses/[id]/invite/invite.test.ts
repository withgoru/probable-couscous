// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ invalidate: vi.fn(() => Promise.resolve()) }));
const api = vi.hoisted(() => ({ regenerateInvite: vi.fn(), fetchSessions: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), regenerateInvite: api.regenerateInvite, fetchSessions: api.fetchSessions }));

import { load } from './+page.js';
import Page from './+page.svelte';

const INVITE = { token: 'abc', url: 'http://localhost:8000/join/abc' };
const clipboard = { writeText: vi.fn() };

beforeEach(() => {
	Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
});
afterEach(() => {
	cleanup();
	api.fetchSessions.mockReset();
	vi.clearAllMocks();
});

const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const run = (fetch: unknown, id = '7', depends = vi.fn()) =>
	load({ fetch, params: { id }, depends } as never) as Promise<{ invite: unknown; inviteFailed: boolean }>;
const show = (data: object = { classroom: { id: 7 }, invite: INVITE, inviteFailed: false }) => render(Page, { data: data as never });

describe('초대 링크 탭 불러오기', () => {
	it('초대 링크를 불러오고 app:invite에 의존한다', async () => {
		const depends = vi.fn();
		const fetch = vi.fn(async (..._a: unknown[]) => res(200, INVITE));
		const result = await run(fetch, '7', depends);
		expect(result.invite).toEqual(INVITE);
		expect(result.inviteFailed).toBe(false);
		expect(depends).toHaveBeenCalledWith('app:invite');
		expect(String(fetch.mock.calls[0]?.[0])).toContain('/api/classrooms/7/invite');
	});

	it('숫자가 아닌 주소는 아무것도 부르지 않는다(안내는 강좌 틀이 보인다)', async () => {
		const fetch = vi.fn();
		const result = await run(fetch, 'abc');
		expect(fetch).not.toHaveBeenCalled();
		expect(result.invite).toBeNull();
	});

	it('불러오지 못하면 실패로 표시한다', async () => {
		const result = await run(vi.fn(async () => res(500, { detail: '오류' })));
		expect(result.invite).toBeNull();
		expect(result.inviteFailed).toBe(true);
	});
});

describe('초대 링크 탭 화면 (AC14)', () => {
	it('화면 제목과 초대 링크, 복사 버튼, 다시 만들기가 있다', () => {
		show();
		expect(screen.getByRole('heading', { level: 1, name: '초대 링크' })).toBeTruthy();
		expect((screen.getByLabelText('초대 링크 주소') as HTMLInputElement).value).toBe(INVITE.url);
		expect(screen.getByRole('button', { name: '복사' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '링크 다시 만들기' })).toBeTruthy();
	});

	it('복사하면 "복사했습니다"가 보인다', async () => {
		clipboard.writeText.mockResolvedValue(undefined);
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		await waitFor(() => expect(screen.getByRole('status').textContent).toContain('복사했습니다'));
		expect(clipboard.writeText).toHaveBeenCalledWith(INVITE.url);
	});

	it('복사가 막히면 "복사했습니다" 없이 직접 복사하라는 안내가 보이고 링크가 선택된다 (AC21)', async () => {
		clipboard.writeText.mockRejectedValue(new Error('denied'));
		show();
		await fireEvent.click(screen.getByRole('button', { name: '복사' }));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('복사하지 못했습니다');
		expect(alert.textContent).toContain('직접 복사');
		expect(screen.getByRole('status').textContent).not.toContain('복사했습니다');
		const field = screen.getByLabelText('초대 링크 주소') as HTMLInputElement;
		expect([field.selectionStart, field.selectionEnd]).toEqual([0, INVITE.url.length]);
	});

	it('다시 만들면 app:invite를 다시 불러온다', async () => {
		api.regenerateInvite.mockResolvedValue({ token: 'new', url: 'x' });
		show();
		await fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));
		await waitFor(() => expect(nav.invalidate).toHaveBeenCalledWith('app:invite'));
		expect(api.regenerateInvite).toHaveBeenCalledWith(7);
	});

	it('링크를 불러오지 못하면 이유와 다시 시도를 보인다', async () => {
		show({ classroom: { id: 7 }, invite: null, inviteFailed: true });
		expect(screen.getByRole('alert').textContent).toContain('초대 링크를 불러오지 못했습니다');
		await fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
		expect(nav.invalidate).toHaveBeenCalledWith('app:invite');
	});

	it('강좌 안내(없는 강좌)일 때는 본문을 그리지 않는다', () => {
		show({ classroom: null, invite: null, inviteFailed: false });
		expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
	});
});

describe('수업 중 다시 만들기 확인 (AC59)', () => {
	const sess = (status: string) => [{ id: 1, status }] as never;
	const page = (sessions: unknown) => ({ classroom: { id: 7 }, invite: INVITE, inviteFailed: false, sessions });
	const click = () => fireEvent.click(screen.getByRole('button', { name: '링크 다시 만들기' }));

	it('목록은 수업 중이 아니라 해도 새로 받은 목록에 수업 중이 있으면 확인 창이 뜬다', async () => {
		api.fetchSessions.mockResolvedValue(sess('live'));
		show(page(sess('ended')));
		await click();
		expect((await screen.findByRole('alertdialog')).textContent).toContain('진행 중인 수업이 있습니다');
		expect(api.fetchSessions).toHaveBeenCalledWith(7);
		expect(api.regenerateInvite).not.toHaveBeenCalled();
	});

	it('새로 받은 목록에 수업 중이 없으면 바로 만든다', async () => {
		api.fetchSessions.mockResolvedValue(sess('ended'));
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'x' });
		show(page(sess('live')));
		await click();
		await waitFor(() => expect(api.regenerateInvite).toHaveBeenCalledWith(7));
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('새로 받지 못하면 받아 둔 목록을 따른다: 수업 중이면 확인 창', async () => {
		api.fetchSessions.mockRejectedValue(new Error('network'));
		show(page(sess('live')));
		await click();
		await screen.findByRole('alertdialog');
		expect(api.regenerateInvite).not.toHaveBeenCalled();
	});

	it('새로 받지 못하면 받아 둔 목록을 따른다: 수업 중이 아니면 바로 만든다', async () => {
		api.fetchSessions.mockRejectedValue(new Error('network'));
		api.regenerateInvite.mockResolvedValue({ token: 'n', url: 'x' });
		show(page(sess('ended')));
		await click();
		await waitFor(() => expect(api.regenerateInvite).toHaveBeenCalledTimes(1));
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});
});
