import { isRedirect } from '@sveltejs/kit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadSession, urlOutOfSync } from './auth';

const ME = { github_id: 101, login: 'kim' };
const loggedIn = () => Promise.resolve(new Response(JSON.stringify(ME), { status: 200 }));
const loggedOut = () => Promise.resolve(new Response('{}', { status: 401 }));
const at = (path: string) => new URL(path, 'http://localhost:8000');

async function redirectOf(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (e) {
		if (isRedirect(e)) return { status: e.status, location: e.location };
		throw e;
	}
	return null;
}

describe('로그인 가드 (AC3)', () => {
	it('로그인되어 있으면 내 정보를 돌려준다', async () => {
		expect(await loadSession(loggedIn, at('/courses'))).toEqual({ me: ME });
	});

	it.each(['/courses', '/courses/42/admin', '/courses/42/live', '/courses/42/projector', '/mypage', '/', '/something-unknown'])(
		'로그인하지 않은 채 %s를 열면 로그인 화면으로 보낸다',
		async (path) => {
			expect(await redirectOf(loadSession(loggedOut, at(path)))).toEqual({ status: 302, location: '/login' });
		}
	);

	it('로그인 화면은 로그인하지 않아도 열린다', async () => {
		expect(await loadSession(loggedOut, at('/login'))).toEqual({ me: null });
		expect(await loadSession(loggedOut, at('/login?error=not_allowed'))).toEqual({ me: null });
	});

	it('서버 오류는 로그인 화면으로 보내지 않고 오류로 올린다', async () => {
		const broken = () => Promise.resolve(new Response('{}', { status: 500 }));
		await expect(loadSession(broken, at('/courses'))).rejects.toThrow();
	});

	it('경로를 바꿔 가며 뚫을 수 없다: 쿼리와 해시에 login이 들어 있어도 보호된다', async () => {
		for (const path of ['/courses?next=/login', '/courses#/login', '/login/../courses', '/Login']) {
			const result = await redirectOf(loadSession(loggedOut, at(path)));
			expect(result, path).toEqual({ status: 302, location: '/login' });
		}
	});
});

describe('학생 입장 화면은 교수 로그인과 무관하다', () => {
	it('초대 링크 주소는 로그인하지 않아도 열리고 교수 로그인을 묻지도 않는다', async () => {
		const fetch = vi.fn(loggedOut);
		expect(await loadSession(fetch, at('/join/abcDEF_123-x'))).toEqual({ me: null });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('교수로 로그인한 브라우저에서 열어도 학생 화면이라 교수 메뉴를 붙이지 않는다', async () => {
		expect(await loadSession(loggedIn, at('/join/abc'))).toEqual({ me: null });
	});

	it.each(['/join', '/join/', '/joinx/abc', '/join/abc/extra'])('%s는 학생 입장 주소가 아니라 보호된다', async (path) => {
		expect(await redirectOf(loadSession(loggedOut, at(path)))).toEqual({ status: 302, location: '/login' });
	});
});

describe('조교 화면은 교수 로그인과 무관하다 (007 T023, AC23)', () => {
	it.each(['/assistant/join/tok', '/assistant/7', '/assistant/7/live', '/assistant/7/sessions/3'])(
		'%s는 로그인하지 않아도 열리고 교수 로그인을 묻지도 않는다',
		async (path) => {
			const fetch = vi.fn(loggedOut);
			expect(await loadSession(fetch, at(path))).toEqual({ me: null });
			expect(fetch).not.toHaveBeenCalled();
		}
	);

	it('교수로 로그인한 브라우저에서 열어도 조교 화면이라 교수 메뉴를 붙이지 않는다', async () => {
		expect(await loadSession(loggedIn, at('/assistant/7'))).toEqual({ me: null });
	});

	it.each(['/assistants', '/assistantx/1', '/courses/7/assistant'])('%s는 조교 주소가 아니라 보호된다', async (path) => {
		expect(await redirectOf(loadSession(loggedOut, at(path)))).toEqual({ status: 302, location: '/login' });
	});
});

describe('독립 PDF 뷰어 화면은 교수 로그인을 묻지 않는다 (011 T005)', () => {
	it.each(['/viewer/pdf', '/viewer/pdf/', '/viewer/pdf?c=1&s=2&l=3'])(
		'%s는 로그인하지 않아도 열리고 /api/me를 부르지 않는다',
		async (path) => {
			const fetch = vi.fn(loggedOut);
			expect(await loadSession(fetch, at(path))).toEqual({ me: null });
			expect(fetch).not.toHaveBeenCalled();
		}
	);

	it('교수로 로그인한 브라우저에서 열어도 교수 메뉴를 붙이지 않는다', async () => {
		const fetch = vi.fn(loggedIn);
		expect(await loadSession(fetch, at('/viewer/pdf?c=1&s=2&l=3&preview=1'))).toEqual({ me: null });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('로그인하지 않은 채 열어도 return 경로를 오염시키지 않는다', async () => {
		const data = new Map<string, string>();
		vi.stubGlobal('sessionStorage', {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			removeItem: (k: string) => void data.delete(k)
		});
		expect(await loadSession(loggedOut, at('/viewer/pdf?c=1&s=2&l=3'))).toEqual({ me: null });
		expect(data.size).toBe(0);
	});
});

describe('루트 레이아웃이 가드를 쓴다', () => {
	it('load가 loadSession을 거친다', async () => {
		const { load, ssr } = await import('../routes/+layout');
		expect(ssr).toBe(false);
		const fetch = vi.fn(loggedOut);
		const result = await redirectOf(Promise.resolve(load({ fetch, url: at('/courses') } as never)));
		expect(result).toEqual({ status: 302, location: '/login' });
		expect(fetch).toHaveBeenCalledWith('/api/me', expect.anything());
	});
});

describe('뒤로 가기 뒤 주소 맞추기 (AC4)', () => {
	const shown = new URL('http://localhost:8000/login');

	it('화면의 주소와 브라우저 주소가 같으면 맞출 필요가 없다', () => {
		expect(urlOutOfSync(shown, { pathname: '/login', search: '' })).toBe(false);
	});

	it('로그아웃 뒤 뒤로 가기: 브라우저는 /courses인데 화면은 /login이면 맞춘다', () => {
		expect(urlOutOfSync(shown, { pathname: '/courses', search: '' })).toBe(true);
	});

	it('쿼리가 다르면 맞춘다', () => {
		expect(urlOutOfSync(new URL('http://x/login?error=not_allowed'), { pathname: '/login', search: '' })).toBe(true);
	});

	it('해시는 비교하지 않는다', () => {
		expect(urlOutOfSync(shown, { pathname: '/login', search: '' })).toBe(false);
	});
});

describe('로그인 뒤 돌아오기 (009 오류와 예외: 로그인이 끊김)', () => {
	let data: Map<string, string>;
	beforeEach(() => {
		data = new Map();
		vi.stubGlobal('sessionStorage', {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			removeItem: (k: string) => void data.delete(k)
		});
	});

	it('로그인 없이 강좌 화면을 열면 가려던 경로를 적고 로그인 화면으로 보낸다', async () => {
		const result = await redirectOf(loadSession(loggedOut, at('/courses/42/sessions?x=1')));
		expect(result).toEqual({ status: 302, location: '/login' }); // 주소에 경로를 싣지 않는다
		expect([...data.values()]).toEqual(['/courses/42/sessions?x=1']);
	});

	it('강좌 화면이 아닌 곳에서 로그인으로 보내질 때는 적지 않는다', async () => {
		await redirectOf(loadSession(loggedOut, at('/mypage')));
		expect(data.size).toBe(0);
	});

	it('로그인한 뒤 첫 화면(/courses)에서 적어 둔 경로로 간다', async () => {
		await redirectOf(loadSession(loggedOut, at('/courses/42/sessions')));
		const result = await redirectOf(loadSession(loggedIn, at('/courses')));
		expect(result).toEqual({ status: 302, location: '/courses/42/sessions' });
	});

	it('한 번 쓴 경로는 지워서 다음에 /courses를 열면 그대로 열린다', async () => {
		await redirectOf(loadSession(loggedOut, at('/courses/42')));
		await redirectOf(loadSession(loggedIn, at('/courses')));
		expect(data.size).toBe(0);
		expect(await loadSession(loggedIn, at('/courses'))).toEqual({ me: ME });
	});

	it.each(['//evil.example', 'https://evil.example/courses/1', '/courses/x', ''])(
		'적혀 있는 값이 %j처럼 이상하면 무시하고 /courses를 연다',
		async (bad) => {
			data.set('login-return', bad);
			expect(await redirectOf(loadSession(loggedIn, at('/courses')))).toBeNull();
			expect(data.size).toBe(0);
		}
	);

	it('로그인하지 않은 채 로그인 화면을 열 때는 적어 둔 경로를 건드리지 않는다', async () => {
		data.set('login-return', '/courses/42');
		await loadSession(loggedOut, at('/login'));
		expect(data.get('login-return')).toBe('/courses/42');
	});

	it('/courses가 아닌 화면에서는 이동하지 않는다(적어 둔 경로는 지운다)', async () => {
		data.set('login-return', '/courses/42');
		expect(await loadSession(loggedIn, at('/mypage'))).toEqual({ me: ME });
		expect(data.size).toBe(0);
	});
});
