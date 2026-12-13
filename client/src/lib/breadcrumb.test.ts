import { describe, expect, it } from 'vitest';

import { courseCrumbLabel } from './breadcrumb';

describe('강좌 칸의 글 (009 AC1)', () => {
	it('분반 이름이 없으면 강좌 이름만 쓴다', () => {
		expect(courseCrumbLabel({ name: '웹프로그래밍', section_name: null })).toBe('웹프로그래밍');
	});

	it('분반 이름이 있으면 "이름 · 분반"이다', () => {
		expect(courseCrumbLabel({ name: '웹프로그래밍', section_name: 'A반' })).toBe('웹프로그래밍 · A반');
	});

	it('분반 이름이 공백뿐이면 없는 것으로 본다', () => {
		expect(courseCrumbLabel({ name: '웹프로그래밍', section_name: '  ' })).toBe('웹프로그래밍');
	});
});
