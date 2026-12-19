// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText, selectText } from './copyText.js';

const clipboard = { writeText: vi.fn() };
beforeEach(() => {
	clipboard.writeText.mockReset();
	Object.defineProperty(navigator, 'clipboard', { value: clipboard, configurable: true });
});
afterEach(() => document.body.replaceChildren());

describe('copyText', () => {
	it('writeText를 부르는 호출 안에서 바로(기다리기 전에) 부른다', () => {
		clipboard.writeText.mockResolvedValue(undefined);
		void copyText('abc');
		expect(clipboard.writeText).toHaveBeenCalledWith('abc');
	});
	it('성공하면 true', async () => {
		clipboard.writeText.mockResolvedValue(undefined);
		expect(await copyText('abc')).toBe(true);
	});
	it('거부되면 false', async () => {
		clipboard.writeText.mockRejectedValue(new Error('denied'));
		expect(await copyText('abc')).toBe(false);
	});
	it('바로 던져도 false', async () => {
		clipboard.writeText.mockImplementation(() => {
			throw new Error('x');
		});
		expect(await copyText('abc')).toBe(false);
	});
	it('클립보드 기능이 없으면 false', async () => {
		Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
		expect(await copyText('abc')).toBe(false);
	});
});

describe('selectText', () => {
	it('입력 칸의 글 전체를 선택한다', () => {
		const input = document.createElement('input');
		input.value = 'http://x/join/1';
		document.body.append(input);
		selectText(input);
		expect(input.selectionStart).toBe(0);
		expect(input.selectionEnd).toBe(input.value.length);
	});
	it('칸이 없으면 아무 일도 없다', () => {
		expect(() => selectText(null)).not.toThrow();
	});
});
