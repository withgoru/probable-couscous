import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';

import { load } from './+page';

function redirectOf(id: string, search = '') {
	try {
		// @ts-expect-error 시험에서는 이 값만 쓴다
		load({ params: { id }, url: new URL(`http://localhost/courses/${id}/publish${search}`) });
	} catch (e) {
		if (isRedirect(e)) return { status: e.status, location: e.location };
		throw e;
	}
	return null;
}

describe('임시 경로: 수업 후 공개 탭이 생기기 전까지 옛 관리 페이지로 넘긴다 (009 T003)', () => {
	it.each(['choose', 'refused', 'cancelled', 'github', 'not_installed'])('연결 결과 %s를 그대로 넘긴다', (code) => {
		expect(redirectOf('41', `?publish=${code}`)).toEqual({ status: 302, location: `/courses/41/admin?publish=${code}` });
	});

	it('쿼리가 없어도 관리 페이지로 간다', () => {
		expect(redirectOf('41')).toEqual({ status: 302, location: '/courses/41/admin' });
	});

	it('이상한 강좌 번호는 주소에 안전하게 넣는다', () => {
		expect(redirectOf('x/../y')?.location).toBe('/courses/x%2F..%2Fy/admin');
	});
});
