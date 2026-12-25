// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	ACTOR_HEADER,
	ApiError,
	addAssistant,
	asAssistant,
	assistantMode,
	fetchAssistantInvite,
	fetchAssistantPendingCodes,
	fetchAssistantState,
	fetchAssistants,
	fetchRoster,
	fetchWaiting,
	isAssistantScreen,
	notifyProfessorOfAssistant,
	openAssistantLink,
	regenerateAssistantInvite,
	removeAssistant,
	resendAssistantCode,
	setAssistantMode,
	signOutAssistant,
	submitAssistantEmail,
	verifyAssistantCode
} from './api';

const json = (status: number, body: unknown) =>
	Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const header = (fetchFn: { mock: { calls: unknown[][] } }, call = 0) =>
	new Headers((fetchFn.mock.calls[call][1] as RequestInit).headers).get(ACTOR_HEADER);

afterEach(() => {
	setAssistantMode(null);
	history.replaceState(null, '', '/');
});

describe('조교 모드: 모든 요청에 X-Actor: assistant (007 T023, AC23)', () => {
	it('교수·학생 화면의 요청에는 붙이지 않는다', async () => {
		history.replaceState(null, '', '/courses/7/roster');
		const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => json(200, { entries: [], count: 0, limit: 200 }));
		await fetchRoster(7, fetch);
		await fetchWaiting(7, fetch);
		expect(assistantMode()).toBe(false);
		expect(header(fetch, 0)).toBeNull();
		expect(header(fetch, 1)).toBeNull();
		history.replaceState(null, '', '/join/abc');
		await fetchRoster(7, fetch);
		expect(header(fetch, 2)).toBeNull();
	});

	it('/assistant 아래 화면에서는 어떤 요청에도 붙는다(GET·POST·DELETE, 입장 화면 포함)', async () => {
		const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => json(200, { name: '웹', items: [], id: 1, removed: true }));
		for (const path of ['/assistant/join/tok', '/assistant/7', '/assistant/7/live', '/assistant/7/sessions/3']) {
			history.replaceState(null, '', path);
			expect(assistantMode()).toBe(true);
			fetch.mockClear();
			await openAssistantLink('tok', fetch);
			await submitAssistantEmail('tok', 'ta@x.kr', fetch).catch(() => undefined);
			await removeAssistant(7, 1, fetch);
			expect(fetch).toHaveBeenCalledTimes(3);
			for (let i = 0; i < 3; i += 1) expect(header(fetch, i)).toBe('assistant');
		}
	});

	it('비슷한 주소(/assistants, /assistantx)는 조교 화면이 아니다', () => {
		for (const path of ['/assistants', '/assistantx/1', '/courses/1/assistant', '/join/assistant']) expect(isAssistantScreen(path)).toBe(false);
		for (const path of ['/assistant', '/assistant/', '/assistant/7']) expect(isAssistantScreen(path)).toBe(true);
	});

	it('시험용 덮어쓰기가 주소보다 먼저다', async () => {
		const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => json(200, { entries: [], count: 0, limit: 200 }));
		setAssistantMode(true);
		await fetchRoster(7, fetch);
		expect(header(fetch)).toBe('assistant');
		history.replaceState(null, '', '/assistant/7');
		setAssistantMode(false);
		await fetchRoster(7, fetch);
		expect(header(fetch, 1)).toBeNull();
	});

	it('시간 제한이 없는 요청에도 붙고 원래 헤더·본문은 그대로다', async () => {
		setAssistantMode(true);
		const fetch = vi.fn((_url: RequestInfo | URL, _init?: RequestInit) => json(200, { id: 1, revoked: true }));
		await signOutAssistant(7, 1, fetch);
		const init = fetch.mock.calls[0][1] as RequestInit;
		expect(init.method).toBe('POST');
		expect(new Headers(init.headers).get('Accept')).toBe('application/json');
		expect(init.credentials).toBe('same-origin');
	});

	it('asAssistant는 감싼 fetch의 모든 호출에 헤더를 더하고 다른 헤더를 지키며 원래 init를 바꾸지 않는다', async () => {
		const inner = vi.fn(() => json(200, {}));
		const wrapped = asAssistant(inner as unknown as typeof fetch);
		const init = { headers: { Accept: 'application/json' }, credentials: 'same-origin' as const };
		await wrapped('/api/x', init);
		await wrapped('/api/y');
		expect(new Headers(((inner.mock.calls[0] as unknown[])[1] as RequestInit).headers).get('Accept')).toBe('application/json');
		expect(new Headers(((inner.mock.calls[0] as unknown[])[1] as RequestInit).headers).get(ACTOR_HEADER)).toBe('assistant');
		expect(new Headers(((inner.mock.calls[1] as unknown[])[1] as RequestInit).headers).get(ACTOR_HEADER)).toBe('assistant');
		expect(init.headers).toEqual({ Accept: 'application/json' }); // 원래 init는 그대로
	});
});

describe('조교 관리 API (교수, T017)', () => {
	it('목록·등록·해제·로그인 끊기가 맞는 주소와 방식을 쓴다', async () => {
		const fetch = vi.fn((target: RequestInfo | URL, init?: RequestInit) => {
			const url = String(target);
			if (init?.method === 'POST' && url.endsWith('/assistants')) return json(201, { id: 3, name: '이조교', email: 'ta@x.kr', signed_in: false, created_at: 'x' });
			if (init?.method === 'DELETE') return json(200, { id: 3, removed: true });
			if (url.endsWith('/logout')) return json(200, { id: 3, revoked: true });
			return json(200, { items: [{ id: 3, name: '이조교', email: 'ta@x.kr', signed_in: true, created_at: 'x' }] });
		});
		expect((await fetchAssistants(7, fetch as never))[0].signed_in).toBe(true);
		expect((await addAssistant(7, { name: '이조교', email: 'ta@x.kr' }, fetch as never)).id).toBe(3);
		expect(JSON.parse((fetch.mock.calls[1][1] as RequestInit).body as string)).toEqual({ name: '이조교', email: 'ta@x.kr' });
		expect(await removeAssistant(7, 3, fetch as never)).toEqual({ id: 3, removed: true });
		expect(await signOutAssistant(7, 3, fetch as never)).toEqual({ id: 3, revoked: true });
		expect(fetch.mock.calls.map((c) => `${(c[1] as RequestInit).method ?? 'GET'} ${c[0]}`)).toEqual([
			'GET /api/classrooms/7/assistants',
			'POST /api/classrooms/7/assistants',
			'DELETE /api/classrooms/7/assistants/3',
			'POST /api/classrooms/7/assistants/3/logout'
		]);
	});

	it('등록 실패는 서버 안내와 칸 이름을 ApiError로 올린다(중복·5명·형식)', async () => {
		const dup = await addAssistant(7, { name: 'a', email: 'a@x.kr' }, () =>
			json(409, { detail: { field: 'email', message: '이미 등록된 조교 이메일입니다.' } })
		).catch((e) => e);
		expect(dup).toBeInstanceOf(ApiError);
		expect([dup.status, dup.field, dup.message]).toEqual([409, 'email', '이미 등록된 조교 이메일입니다.']);
		const full = await addAssistant(7, { name: 'a', email: 'a@x.kr' }, () =>
			json(409, { detail: { field: null, message: '조교는 강좌당 최대 5명까지 등록할 수 있습니다.' } })
		).catch((e) => e);
		expect([full.status, full.field, full.message]).toEqual([409, null, '조교는 강좌당 최대 5명까지 등록할 수 있습니다.']);
	});

	it('해제·로그인 끊기 실패는 서버 문구를 담는다(문자열 detail)', async () => {
		const gone = await removeAssistant(7, 9, () => json(404, { detail: '조교를 찾을 수 없습니다.' })).catch((e) => e);
		expect([gone.status, gone.message]).toEqual([404, '조교를 찾을 수 없습니다.']);
		const no = await signOutAssistant(7, 9, () => json(409, { detail: '이 조교는 로그인 중이 아닙니다.' })).catch((e) => e);
		expect([no.status, no.message]).toEqual([409, '이 조교는 로그인 중이 아닙니다.']);
	});

	it('입장 링크: 없으면 null, 다시 만들기, 대기 코드', async () => {
		const fetch = vi.fn((target: RequestInfo | URL, init?: RequestInit) =>
			String(target).endsWith('/invite/regenerate')
				? json(200, { token: 'new', url: 'http://h/assistant/join/new' })
				: String(target).endsWith('/pending-codes')
					? json(200, { items: [{ id: 1, assistant_id: 3, name: '이조교', notified_at: 'n', status: 'waiting', code: '123456', expires_at: 'e' }] })
					: json(200, { token: null, url: null })
		);
		expect(await fetchAssistantInvite(7, fetch as never)).toEqual({ token: null, url: null });
		expect((await regenerateAssistantInvite(7, fetch as never)).token).toBe('new');
		expect((fetch.mock.calls[1][1] as RequestInit).method).toBe('POST');
		const [item] = await fetchAssistantPendingCodes(7, fetch as never);
		expect(item.status === 'waiting' && item.code).toBe('123456');
		expect(fetch.mock.calls[2][0]).toBe('/api/classrooms/7/assistants/pending-codes');
	});

	it('waiting에 조교 코드 수가 있다', async () => {
		const waiting = await fetchWaiting(7, () => json(200, { join_requests: 1, pending_auth: 2, assistant_codes: 3 }));
		expect(waiting.assistant_codes).toBe(3);
	});
});

describe('조교 입장 API (T018)', () => {
	it('링크 열기·이메일·다시 받기·알리기·코드·내 상태의 주소와 본문', async () => {
		const fetch = vi.fn((target: RequestInfo | URL, _init?: RequestInit) => {
			const url = String(target);
			if (url.endsWith('/me')) return json(200, { state: 'entered', classroom_id: 7 });
			if (url.endsWith('/code')) return json(200, { classroom_id: 7 });
			if (url.endsWith('/notify-professor')) return json(200, { next: 'notified', message: '알렸습니다' });
			if (url.endsWith('/email') || url.endsWith('/resend')) return json(200, { next: 'code', wait_seconds: 60, maskedEmail: 't***@x.kr' });
			return json(200, { name: '웹' });
		});
		expect(await openAssistantLink('a/b', fetch as never)).toEqual({ name: '웹' });
		expect((await submitAssistantEmail('tok', 'ta@x.kr', fetch as never)).wait_seconds).toBe(60);
		expect((await resendAssistantCode('tok', 'ta@x.kr', fetch as never)).next).toBe('code');
		expect((await notifyProfessorOfAssistant('tok', 'ta@x.kr', fetch as never)).next).toBe('notified');
		expect(await verifyAssistantCode('tok', { email: 'ta@x.kr', code: '123456', keep_login: false }, fetch as never)).toEqual({ classroom_id: 7 });
		expect(await fetchAssistantState('tok', fetch as never)).toEqual({ state: 'entered', classroom_id: 7 });
		expect(fetch.mock.calls.map((c) => c[0])).toEqual([
			'/api/assistant/a%2Fb',
			'/api/assistant/tok/email',
			'/api/assistant/tok/resend',
			'/api/assistant/tok/notify-professor',
			'/api/assistant/tok/code',
			'/api/assistant/tok/me'
		]);
		expect(JSON.parse((fetch.mock.calls[4][1] as RequestInit).body as string)).toEqual({ email: 'ta@x.kr', code: '123456', keep_login: false });
	});

	it('미등록 이메일 422는 칸 이름과 서버 문구를, 틀린 코드는 outcome·remaining을 담는다', async () => {
		const no = await submitAssistantEmail('tok', 'x@x.kr', () =>
			json(422, { detail: { field: 'email', message: '이 강좌의 조교로 등록되지 않은 이메일입니다.' } })
		).catch((e) => e);
		expect([no.status, no.field, no.message]).toEqual([422, 'email', '이 강좌의 조교로 등록되지 않은 이메일입니다.']);
		const wrong = await verifyAssistantCode('tok', { email: 'a@x.kr', code: '000000', keep_login: true }, () =>
			json(422, { detail: { field: 'code', message: '코드가 맞지 않습니다. 4번 더 입력할 수 있습니다.', outcome: 'wrong', remaining: 4 } })
		).catch((e) => e);
		expect(wrong.data).toEqual({ outcome: 'wrong', remaining: 4 });
		const tooSoon = await resendAssistantCode('tok', 'a@x.kr', () =>
			json(429, { detail: { field: null, message: '코드는 30초 뒤에 다시 받을 수 있습니다.', wait_seconds: 30, maskedEmail: 'a***@x.kr' } })
		).catch((e) => e);
		expect(tooSoon.data?.wait_seconds).toBe(30);
	});

	it('폐기·삭제된 링크(404)와 보관된 강좌(403)는 서버 안내를 담는다', async () => {
		const revoked = await openAssistantLink('old', () => json(404, { detail: '이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.' })).catch((e) => e);
		expect([revoked.status, revoked.message]).toEqual([404, '이 링크는 더 이상 사용할 수 없습니다. 교수님께 새 링크를 받으세요.']);
		const archived = await openAssistantLink('tok', () => json(403, { detail: '이 강좌는 보관되었습니다. 교수님께 문의해 주세요.' })).catch((e) => e);
		expect(archived.status).toBe(403);
	});
});
