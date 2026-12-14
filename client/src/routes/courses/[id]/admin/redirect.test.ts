import { isRedirect } from '@sveltejs/kit';
import { describe, expect, it } from 'vitest';
import { load } from './+page';

// 009 T021. 옛 관리 주소는 오류 화면 없이 새 탭으로 보낸다(스펙 "오류와 예외: 옛 주소")
function run(id: string, search = '') {
	try {
		(load as (e: unknown) => unknown)({ params: { id }, url: new URL(`http://localhost/courses/${id}/admin${search}`) });
	} catch (e) {
		if (isRedirect(e)) return { status: e.status, location: e.location };
		throw e;
	}
	throw new Error('리다이렉트가 일어나지 않았습니다.');
}

describe('옛 /courses/[id]/admin 주소', () => {
	it('회차 탭으로 보낸다', () => {
		expect(run('7')).toEqual({ status: 302, location: '/courses/7/sessions' });
	});
	it('?publish=가 있으면 수업 후 공개 탭으로 그 값을 붙여 보낸다', () => {
		expect(run('7', '?publish=choose')).toEqual({ status: 302, location: '/courses/7/publish?publish=choose' });
	});
	it('값은 주소에 안전하게 붙인다', () => {
		expect(run('7', '?publish=a%26b%3Dc').location).toBe('/courses/7/publish?publish=a%26b%3Dc');
	});
	it('숫자가 아닌 강좌 번호도 오류 없이 회차 탭 주소로 보낸다(안내는 레이아웃이 맡는다)', () => {
		expect(run('x/..')).toEqual({ status: 302, location: '/courses/x%2F../sessions' });
	});
});
