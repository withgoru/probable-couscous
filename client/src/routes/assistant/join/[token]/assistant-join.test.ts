// @vitest-environment jsdom
import { isRedirect } from '@sveltejs/kit';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ submitAssistantEmail: vi.fn(), verifyAssistantCode: vi.fn(), resendAssistantCode: vi.fn(), notifyProfessorOfAssistant: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));
const nav = vi.hoisted(() => ({ goto: vi.fn(() => Promise.resolve()) }));
vi.mock('$app/navigation', () => nav);

import { ApiError } from '#lib/api.js';
import { load } from './+page';
import Page from './+page.svelte';

// 007 T025: 조교 입장 화면(AC20, AC21, AC23, AC31).
const NOT_REGISTERED = '이 강좌의 조교로 등록되지 않은 이메일입니다.';
const REVOKED = '이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.';
const ARCHIVED = '이 강좌는 보관되었습니다. 교수님께 문의해 주세요.';
const reply = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

const data = (over: Record<string, unknown> = {}) => ({ token: 'tok', invite: { open: true, name: '웹 프로그래밍', me: { state: 'login' } }, ...over });
const show = (d: unknown) => render(Page, { data: d, params: { token: 'tok' } } as never);
const email = () => screen.getByLabelText('이메일') as HTMLInputElement;
const send = () => screen.getByRole('button', { name: /인증 코드 받기/ });
const codeBox = () => screen.getByLabelText('인증 코드 6자리') as HTMLInputElement;
async function toCodeStep(address = 'ta@x.kr') {
	api.submitAssistantEmail.mockResolvedValue({ next: 'code', wait_seconds: 60, maskedEmail: 't***@x.kr' });
	show(data());
	await fireEvent.input(email(), { target: { value: address } });
	await fireEvent.click(send());
	await screen.findByRole('heading', { level: 1, name: '메일로 받은 코드' });
}

beforeEach(() => {
	for (const f of Object.values(api)) f.mockReset();
	nav.goto.mockClear();
});
afterEach(cleanup);

describe('load: 링크 상태 (AC20)', () => {
	const server = (me: () => Promise<Response>) => {
		const calls: string[] = [];
		const fetch = vi.fn((url: string) => {
			calls.push(url);
			return url.endsWith('/me') ? me() : reply(200, { name: '웹 프로그래밍' });
		});
		return { fetch, calls };
	};

	it('열린 링크면 강좌 이름과 이 기기의 상태를 돌려주고, 링크를 연 다음에 상태를 묻는다', async () => {
		const { fetch, calls } = server(() => reply(200, { state: 'login' }));
		expect(await load({ fetch, params: { token: 'tok' } } as never)).toEqual({ token: 'tok', invite: { open: true, name: '웹 프로그래밍', me: { state: 'login' } } });
		expect(calls).toEqual(['/api/assistant/tok', '/api/assistant/tok/me']);
	});

	it('로그인 유지 중인 기기는 이메일 없이 바로 조교 화면으로 보낸다', async () => {
		const { fetch } = server(() => reply(200, { state: 'entered', classroom_id: 7 }));
		const err = await (load({ fetch, params: { token: 'tok' } } as never) as Promise<unknown>).catch((e: unknown) => e as { location: string });
		expect(isRedirect(err)).toBe(true);
		expect((err as { location: string }).location).toBe('/assistant/7');
	});

	it('로그인 유지 기기가 링크로 들어와도 그 링크를 기억한다', async () => {
		localStorage.clear();
		const { fetch } = server(() => reply(200, { state: 'entered', classroom_id: 7 }));
		await (load({ fetch, params: { token: 'tok' } } as never) as Promise<unknown>).catch(() => {});
		expect(localStorage.getItem('assistant-join:7')).toBe('tok');
	});

	it('상태를 모르면(서버 오류) 막지 않고 이메일 단계부터 시작한다', async () => {
		const { fetch } = server(() => reply(500, {}));
		const result = await load({ fetch, params: { token: 'tok' } } as never);
		expect((result as { invite: { me: unknown } }).invite.me).toEqual({ state: 'login' });
	});

	it('폐기·삭제된 링크(404)와 보관된 강좌(403)는 서버 안내를 담은 닫힌 화면이다', async () => {
		for (const [status, message] of [[404, REVOKED], [403, ARCHIVED]] as const) {
			const result = await load({ fetch: () => reply(status, { detail: message }), params: { token: 'x' } } as never);
			expect(result).toEqual({ token: 'x', invite: { open: false, message } });
		}
	});

	it('서버 오류나 연결 문제는 오류 화면이 안내하도록 올린다', async () => {
		await expect(load({ fetch: () => reply(500, {}), params: { token: 'x' } } as never)).rejects.toThrow();
		await expect(load({ fetch: () => Promise.reject(new TypeError('network')), params: { token: 'x' } } as never)).rejects.toThrow();
	});
});

describe('이메일 단계 (AC20)', () => {
	it('강좌 이름과 조교로 입장한다는 안내가 보이고, 학생 입장 화면이 아니다', () => {
		show(data());
		const h1 = screen.getByRole('heading', { level: 1 });
		expect(h1.textContent).toBe('웹 프로그래밍조교로 입장'); // 줄바꿈(<br>)으로 나뉜 두 줄
		expect(screen.getByText('교수님이 등록한 이메일로 입장합니다. 가입은 필요 없습니다.')).toBeTruthy();
		expect(screen.queryByText(/수강생 명단/)).toBeNull();
	});

	it('비었거나 형식이 틀리면 요청 없이 칸 옆에 알린다', async () => {
		show(data());
		await fireEvent.click(send());
		expect(screen.getByText('이메일을 입력해 주세요.')).toBeTruthy();
		await fireEvent.input(email(), { target: { value: 'no-at' } });
		await fireEvent.click(send());
		expect(screen.getByText('이메일 형식을 확인해 주세요.')).toBeTruthy();
		expect(email().getAttribute('aria-invalid')).toBe('true');
		expect(api.submitAssistantEmail).not.toHaveBeenCalled();
	});

	it('등록되지 않았거나 해제된 이메일(422)은 서버 문구를 칸 옆에 보이고 코드 단계로 가지 않는다', async () => {
		api.submitAssistantEmail.mockRejectedValue(new ApiError(422, NOT_REGISTERED, 'email'));
		show(data());
		await fireEvent.input(email(), { target: { value: 'x@x.kr' } });
		await fireEvent.click(send());
		expect(await screen.findByText(NOT_REGISTERED)).toBeTruthy();
		expect(email().value).toBe('x@x.kr');
		expect(document.activeElement).toBe(email());
		expect(screen.queryByLabelText('인증 코드 6자리')).toBeNull();
	});

	it('방금 코드를 보냈다는 429는 막지 않고 코드 단계로 간다(남은 시간 뒤에 다시 받기)', async () => {
		api.submitAssistantEmail.mockRejectedValue(new ApiError(429, '코드는 30초 뒤에 다시 받을 수 있습니다.', null, { wait_seconds: 30, maskedEmail: 't***@x.kr' }));
		show(data());
		await fireEvent.input(email(), { target: { value: 'ta@x.kr' } });
		await fireEvent.click(send());
		await screen.findByRole('heading', { level: 1, name: '메일로 받은 코드' });
		expect(screen.getByText(/30초 뒤에 다시 받을 수 있습니다/)).toBeTruthy();
	});

	it('링크가 그사이 폐기·보관되면 입장할 수 없다는 화면으로 바뀐다', async () => {
		api.submitAssistantEmail.mockRejectedValue(new ApiError(404, REVOKED));
		show(data());
		await fireEvent.input(email(), { target: { value: 'ta@x.kr' } });
		await fireEvent.click(send());
		expect(await screen.findByRole('heading', { level: 1, name: '입장할 수 없습니다' })).toBeTruthy();
		expect(screen.getByText(REVOKED)).toBeTruthy();
	});

	it('닫힌 링크는 서버 안내를 그대로 보인다', () => {
		show(data({ invite: { open: false, message: ARCHIVED } }));
		expect(screen.getByRole('heading', { level: 1, name: '입장할 수 없습니다' })).toBeTruthy();
		expect(screen.getByText(ARCHIVED)).toBeTruthy();
		expect(screen.queryByLabelText('이메일')).toBeNull();
	});

	it('연결 문제면 입력을 두고 다시 시도하라고 알린다', async () => {
		api.submitAssistantEmail.mockRejectedValue(new TypeError('network'));
		show(data());
		await fireEvent.input(email(), { target: { value: 'ta@x.kr' } });
		await fireEvent.click(send());
		expect((await screen.findByRole('alert')).textContent).toContain('인증 코드를 요청하지 못했습니다.');
		expect(email().value).toBe('ta@x.kr');
	});
});

describe('코드 단계: 학생 입장과 같은 단계 부품을 조교용 API로 (AC20, AC21)', () => {
	it('가린 주소와 이 기기에서 입력해야 한다는 안내, 로그인 유지(기본 켜짐, 공용 기기 안내)가 보인다', async () => {
		await toCodeStep();
		expect(api.submitAssistantEmail).toHaveBeenCalledWith('tok', 'ta@x.kr');
		expect(screen.getByText(/t\*\*\*@x\.kr/)).toBeTruthy();
		expect(screen.getByText('코드는 지금 이 화면을 연 기기에서 입력해야 합니다.')).toBeTruthy();
		const keep = screen.getByLabelText('이 기기에서 로그인 유지') as HTMLInputElement;
		expect(keep.checked).toBe(true);
		expect(screen.getByText('공용 기기라면 끄세요.')).toBeTruthy();
	});

	it('맞는 코드면 조교 API로 확인하고(로그인 유지 켜짐) 그 강좌의 조교 화면으로 간다. 학생 API는 쓰지 않는다', async () => {
		await toCodeStep();
		api.verifyAssistantCode.mockResolvedValue({ classroom_id: 7 });
		await fireEvent.input(codeBox(), { target: { value: '123456' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7'));
		expect(api.verifyAssistantCode).toHaveBeenCalledWith('tok', { email: 'ta@x.kr', code: '123456', keep_login: true });
	});

	it('입장하면 이 기기에 입장 링크를 기억해 둔다(로그인이 끊겼을 때 다시 입장하는 링크, 007 T026)', async () => {
		localStorage.clear();
		await toCodeStep();
		api.verifyAssistantCode.mockResolvedValue({ classroom_id: 7 });
		await fireEvent.input(codeBox(), { target: { value: '123456' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		await waitFor(() => expect(nav.goto).toHaveBeenCalledWith('/assistant/7'));
		expect(localStorage.getItem('assistant-join:7')).toBe('tok');
	});

	it('로그인 유지를 끄면 끈 채로 보낸다', async () => {
		await toCodeStep();
		api.verifyAssistantCode.mockResolvedValue({ classroom_id: 7 });
		await fireEvent.click(screen.getByLabelText('이 기기에서 로그인 유지'));
		await fireEvent.input(codeBox(), { target: { value: '123456' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		await waitFor(() => expect(api.verifyAssistantCode).toHaveBeenCalled());
		expect(api.verifyAssistantCode.mock.calls[0][1].keep_login).toBe(false);
	});

	it('틀린 코드는 서버가 알려 준 남은 횟수 문구를 보이고 입력을 비운다. 이동하지 않는다', async () => {
		await toCodeStep();
		api.verifyAssistantCode.mockRejectedValue(new ApiError(422, '코드가 맞지 않습니다. 4번 더 입력할 수 있습니다.', 'code', { outcome: 'wrong', remaining: 4 }));
		await fireEvent.input(codeBox(), { target: { value: '000000' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		expect(await screen.findByText('코드가 맞지 않습니다. 4번 더 입력할 수 있습니다.')).toBeTruthy();
		expect(codeBox().value).toBe('');
		expect(nav.goto).not.toHaveBeenCalled();
	});

	it('다른 기기에서 입력하면 서버가 알려 준 이유를 그대로 보인다', async () => {
		await toCodeStep();
		const message = '이 코드는 요청한 기기에서만 쓸 수 있습니다. 코드를 받은 기기에서 입력하거나, 이 기기에서 코드를 다시 받아 주세요.';
		api.verifyAssistantCode.mockRejectedValue(new ApiError(422, message, 'code', { outcome: 'other_device', remaining: null }));
		await fireEvent.input(codeBox(), { target: { value: '123456' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		expect(await screen.findByText(message)).toBeTruthy();
	});

	it('코드 다시 받기는 조교 API로, 60초 동안은 눌리지 않는다', async () => {
		await toCodeStep();
		const resend = screen.getByRole('button', { name: /코드 다시 받기/ }) as HTMLButtonElement;
		expect(resend.disabled).toBe(true);
		expect(screen.getByText(/초 뒤에 다시 받을 수 있습니다/)).toBeTruthy();
		expect(api.resendAssistantCode).not.toHaveBeenCalled();
	});

	it('"교수님께 알리기"는 조교 API로 보내고 안내를 보인다', async () => {
		await toCodeStep();
		api.notifyProfessorOfAssistant.mockResolvedValue({ next: 'notified', message: '교수님께 알렸습니다. 교수님이 알려 주는 코드를 입력하세요.' });
		await fireEvent.click(screen.getByRole('button', { name: '교수님께 알리기' }));
		expect(await screen.findByText('교수님께 알렸습니다. 교수님이 알려 주는 코드를 입력하세요.')).toBeTruthy();
		expect(api.notifyProfessorOfAssistant).toHaveBeenCalledWith('tok', 'ta@x.kr');
		expect(screen.queryByRole('button', { name: '교수님께 알리기' })).toBeNull(); // 한 번 알린 뒤에는 다시 알리지 않는다
	});

	it('이메일 다시 입력으로 돌아가 칸에 초점을 둔다', async () => {
		await toCodeStep();
		await fireEvent.click(screen.getByRole('button', { name: '이메일 다시 입력' }));
		await waitFor(() => expect(document.activeElement).toBe(email()));
	});

	it('링크가 그사이 폐기되면(코드 확인 404) 입장할 수 없다는 화면이 된다', async () => {
		await toCodeStep();
		api.verifyAssistantCode.mockRejectedValue(new ApiError(404, REVOKED));
		await fireEvent.input(codeBox(), { target: { value: '123456' } });
		await fireEvent.click(screen.getByRole('button', { name: '확인하고 계속' }));
		expect(await screen.findByRole('heading', { level: 1, name: '입장할 수 없습니다' })).toBeTruthy();
	});
});

describe('접근성과 390px (AC31, C14)', () => {
	it('이메일 입력은 w-full min-w-0이고 단추는 크게(btn-lg)이며 제목이 하나다', () => {
		show(data());
		expect(email().className).toContain('w-full');
		expect(email().className).toContain('min-w-0');
		expect(send().className).toContain('btn-lg');
		expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
		expect(within(document.body).getByRole('main').className).toContain('max-w-md');
	});

	it('단계가 바뀌면 새 제목에 초점을 옮겨 화면 읽기 도구가 알게 한다', async () => {
		await toCodeStep();
		await waitFor(() => expect(document.activeElement?.tagName).toBe('H1'));
	});
});
