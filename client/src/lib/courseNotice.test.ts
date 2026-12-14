import { describe, expect, it } from 'vitest';
import { COURSE_LOAD_FAILED, NOT_FOUND_MESSAGE, SESSIONS_LOAD_FAILED, SESSION_NOT_FOUND_MESSAGE } from './courseNotice.js';

// 009 AC34: 오류 문구는 한국어이고 무엇이 잘못됐는지와 어떻게 고치는지를 함께 말한다.
describe('강좌 화면의 오류 문구', () => {
	const notices = { NOT_FOUND_MESSAGE, COURSE_LOAD_FAILED, SESSIONS_LOAD_FAILED, SESSION_NOT_FOUND_MESSAGE };
	for (const [name, text] of Object.entries(notices)) {
		it(`${name}: 한국어이고, 문제와 해결 방법이 모두 있다`, () => {
			expect(text).toMatch(/[가-힣]/);
			expect(text).not.toMatch(/[A-Za-z]/);
			expect(text.split(/(?<=[.])\s+/).length, '문제 한 문장과 해결 한 문장').toBeGreaterThanOrEqual(2);
			expect(text).toMatch(/확인|다시/);
		});
	}
});
