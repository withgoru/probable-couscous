// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { assistantLinkFor, rememberAssistantLink } from './assistantReentry';

// 007 T026: 조교 화면에서 로그인이 끊기면 "다시 입장" 링크를 보인다. 서버는 조교에게 입장 링크를 알려 주지 않으므로(교수만 안다)
// 이 기기에서 입장에 쓴 링크를 강좌별로 기억해 둔다. 개인 정보가 아니라 강좌 번호와 링크 토큰뿐이다.
beforeEach(() => localStorage.clear());

describe('조교 입장 링크 기억', () => {
	it('강좌별로 기억하고 다른 강좌의 것을 섞지 않는다', () => {
		rememberAssistantLink(7, 'abc_DEF-123');
		rememberAssistantLink(8, 'zzz');
		expect(assistantLinkFor(7)).toBe('/assistant/join/abc_DEF-123');
		expect(assistantLinkFor(8)).toBe('/assistant/join/zzz');
		expect(assistantLinkFor(9)).toBeNull();
	});

	it('다시 입장하면 새 링크로 바꾼다', () => {
		rememberAssistantLink(7, 'old');
		rememberAssistantLink(7, 'new');
		expect(assistantLinkFor(7)).toBe('/assistant/join/new');
	});

	it('주소에 쓸 수 없는 값은 기억하지도 꺼내 쓰지도 않는다(주소 조작 방지)', () => {
		rememberAssistantLink(7, '../../courses/1');
		expect(assistantLinkFor(7)).toBeNull();
		localStorage.setItem('assistant-join:7', 'https://evil.example/x');
		expect(assistantLinkFor(7)).toBeNull();
		localStorage.setItem('assistant-join:7', '//evil');
		expect(assistantLinkFor(7)).toBeNull();
	});

	it('저장소를 쓸 수 없어도 오류 없이 없는 것으로 본다', () => {
		const broken = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new Error('blocked');
		});
		expect(() => rememberAssistantLink(7, 'abc')).not.toThrow();
		expect(assistantLinkFor(7)).toBeNull();
		broken.mockRestore();
		set.mockRestore();
	});
});
