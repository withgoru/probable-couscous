import { beforeEach, describe, expect, it, vi } from 'vitest';

import { isReturnPath, rememberReturn, takeReturn } from './loginReturn';

function fakeStorage() {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
		removeItem: (k: string) => void data.delete(k)
	};
}

let storage: ReturnType<typeof fakeStorage>;
beforeEach(() => {
	storage = fakeStorage();
	vi.stubGlobal('sessionStorage', storage);
});

describe('돌아올 경로 모양 (009 오류와 예외: 로그인이 끊김, C8)', () => {
	it.each(['/courses/7', '/courses/7/sessions', '/courses/7/sessions/12', '/courses/7/publish?publish=choose', '/courses/7/live#a'])(
		'%s는 받는다',
		(path) => expect(isReturnPath(path)).toBe(true)
	);

	it.each([
		'',
		'/courses',
		'/courses/',
		'/courses/x',
		'/courses/x/sessions',
		'/courses/7x',
		'//evil.example/courses/7',
		'https://evil.example/courses/7',
		'/\\evil.example',
		'/courses/7\\..\\x',
		'/login',
		'/mypage',
		'courses/7',
		'/courses/7 /x',
		'/courses/7/\nx'
	])('%j는 받지 않는다', (path) => expect(isReturnPath(path)).toBe(false));
});

describe('경로를 적고 꺼내기', () => {
	it('가려던 경로(쿼리 포함)를 적는다', () => {
		rememberReturn(new URL('http://localhost/courses/7/sessions?x=1'));
		expect(takeReturn()).toBe('/courses/7/sessions?x=1');
	});

	it('한 번 꺼내면 지운다', () => {
		rememberReturn(new URL('http://localhost/courses/7'));
		expect(takeReturn()).toBe('/courses/7');
		expect(takeReturn()).toBeNull();
	});

	it('모양이 맞지 않는 주소는 적지 않고, 이전에 적어 둔 것도 지운다', () => {
		rememberReturn(new URL('http://localhost/courses/7'));
		rememberReturn(new URL('http://localhost/mypage'));
		expect(takeReturn()).toBeNull();
	});

	it('저장소에 이미 들어 있는 엉뚱한 값은 꺼낼 때도 무시하고 지운다', () => {
		for (const bad of ['//evil.example', 'https://evil.example', '/courses/x', '']) {
			storage.setItem('login-return', bad);
			expect(takeReturn()).toBeNull();
			expect(storage.getItem('login-return')).toBeNull();
		}
	});

	it('저장소를 쓸 수 없어도 오류 없이 지나간다', () => {
		vi.stubGlobal('sessionStorage', {
			getItem() {
				throw new Error('denied');
			},
			setItem() {
				throw new Error('denied');
			},
			removeItem() {
				throw new Error('denied');
			}
		});
		expect(() => rememberReturn(new URL('http://localhost/courses/7'))).not.toThrow();
		expect(takeReturn()).toBeNull();
	});
});
