// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchChatWords: vi.fn(), addChatWord: vi.fn(), removeChatWord: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchChatWords: api.fetchChatWords,
	addChatWord: api.addChatWord,
	removeChatWord: api.removeChatWord
}));

import { ApiError } from '#lib/api.js';
import ChatWordsSettings from './ChatWordsSettings.svelte';

// 007 T014: 설정 탭의 채팅 금칙어 카드(AC14, AC31). 목록·추가·삭제, 오류 문구, 보관된 강좌는 읽기만
const BAD_LENGTH = '금칙어는 2~50자로 입력해 주세요.';
const DUPLICATE = '이미 등록된 금칙어입니다.';
const TOO_MANY = '금칙어는 강좌당 100개까지 등록할 수 있습니다.';
const ARCHIVED = '보관된 강좌에서는 금칙어를 바꿀 수 없습니다. 목록만 볼 수 있습니다.';

const W = (id: number, word: string) => ({ id, word });
async function setup(words = [W(1, '바보'), W(2, 'Stupid')], archived = false) {
	api.fetchChatWords.mockResolvedValue(words);
	const view = render(ChatWordsSettings, { classroomId: 7, archived });
	await screen.findByRole('region', { name: '채팅 금칙어' });
	await screen.findByText(/\d+\/100/); // 목록이 그려졌다
	return view;
}
const card = () => screen.getByRole('region', { name: '채팅 금칙어' });
const input = () => screen.getByRole('textbox', { name: '금칙어' }) as HTMLInputElement;
const errorBox = () => card().querySelector('[data-words-error]') as HTMLElement;
const addButton = () => screen.getByRole('button', { name: '추가' });
const items = () => within(screen.getByRole('list', { name: '등록된 금칙어' })).queryAllByRole('listitem');
async function type(text: string) {
	await fireEvent.input(input(), { target: { value: text } });
}

beforeEach(() => {
	api.fetchChatWords.mockReset();
	api.addChatWord.mockReset();
	api.removeChatWord.mockReset();
});
afterEach(cleanup);

describe('목록 (AC14)', () => {
	it('제목과 설명, 등록된 낱말(등록 순서)과 개수가 보인다', async () => {
		await setup();
		expect(within(card()).getByRole('heading', { name: '채팅 금칙어' })).toBeTruthy();
		expect(api.fetchChatWords).toHaveBeenCalledWith(7);
		expect(items().map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual(['바보 삭제', 'Stupid 삭제']);
		expect(card().textContent).toContain('2/100');
		expect(card().textContent).toContain('학생이 보내는 글에 이 낱말이 들어 있으면 보내지지 않습니다.');
	});

	it('낱말이 없으면 비어 있다고 알린다', async () => {
		await setup([]);
		expect(screen.getByText('등록된 금칙어가 없습니다.')).toBeTruthy();
		expect(card().textContent).toContain('0/100');
	});

	it('목록을 받지 못하면 이유와 다시 불러오기를 보인다(C12)', async () => {
		api.fetchChatWords.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce([W(1, '바보')]);
		render(ChatWordsSettings, { classroomId: 7, archived: false });
		await screen.findByText(/금칙어 목록을 불러오지 못했습니다\./);
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await screen.findByText('바보');
	});
});

describe('추가 (AC14)', () => {
	it('낱말을 쓰고 추가하면 목록 끝에 들어가고 입력이 비며 알림이 보이고 초점은 입력에 남는다', async () => {
		api.addChatWord.mockResolvedValue(W(3, '나쁜말'));
		await setup();
		await type('  나쁜말  ');
		await fireEvent.click(addButton());
		expect(api.addChatWord).toHaveBeenCalledWith(7, '나쁜말');
		await screen.findByText('나쁜말');
		expect(items().map((li) => li.textContent)).toHaveLength(3);
		expect(input().value).toBe('');
		await waitFor(() => expect(screen.getByRole('status').textContent).toContain('금칙어를 추가했습니다.'));
		await waitFor(() => expect(document.activeElement).toBe(input()));
	});

	it('Enter로도 추가한다', async () => {
		api.addChatWord.mockResolvedValue(W(3, '나쁜말'));
		await setup();
		await type('나쁜말');
		await fireEvent.submit(input().closest('form')!);
		await waitFor(() => expect(api.addChatWord).toHaveBeenCalledTimes(1));
	});

	it.each([['', ''], ['한 글자', '가'], ['공백만', '   '], ['51자', '가'.repeat(51)]])('2~50자가 아니면(%s) 요청 없이 안내하고 글은 남는다', async (_n, text) => {
		await setup();
		await type(text);
		await fireEvent.click(addButton());
		expect(api.addChatWord).not.toHaveBeenCalled();
		expect(errorBox().textContent).toContain(BAD_LENGTH);
		expect(input().getAttribute('aria-invalid')).toBe('true');
		expect(input().value).toBe(text);
	});

	it('50자와 2자는 요청한다(코드 포인트로 센다)', async () => {
		api.addChatWord.mockResolvedValueOnce(W(9, '😀😀')).mockResolvedValueOnce(W(10, '가'.repeat(50)));
		await setup();
		await type('😀😀');
		await fireEvent.click(addButton());
		await waitFor(() => expect(api.addChatWord).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(addButton().getAttribute('aria-disabled')).toBeNull());
		await type('가'.repeat(50));
		await fireEvent.click(addButton());
		await waitFor(() => expect(api.addChatWord).toHaveBeenCalledTimes(2));
	});

	it.each([[409, DUPLICATE], [409, TOO_MANY], [409, ARCHIVED], [422, BAD_LENGTH]])('서버 거절(%i)은 서버 문구 그대로 입력 칸 옆에 보이고 낱말은 남는다: %s', async (status, message) => {
		api.addChatWord.mockRejectedValue(new ApiError(status, message));
		await setup();
		await type('바보');
		await fireEvent.click(addButton());
		await waitFor(() => expect(errorBox().textContent).toContain(message));
		expect(input().value).toBe('바보');
		expect(input().getAttribute('aria-describedby')).toContain(errorBox().id);
	});

	it('연결이 끊겼으면 다시 눌러 달라고 알리고 낱말은 남는다(C12)', async () => {
		api.addChatWord.mockRejectedValue(new TypeError('Failed to fetch'));
		await setup();
		await type('나쁜말');
		await fireEvent.click(addButton());
		await waitFor(() => expect(errorBox().textContent).toContain('추가하지 못했습니다.'));
		expect(input().value).toBe('나쁜말');
	});

	it('고치기 시작하면 이전 안내를 지운다. 보내는 동안은 버튼이 막혀 한 번만 보낸다', async () => {
		let done!: (w: unknown) => void;
		api.addChatWord.mockReturnValue(new Promise((r) => (done = r)));
		await setup();
		await type('나쁜말');
		await fireEvent.click(addButton());
		await fireEvent.click(addButton());
		expect(api.addChatWord).toHaveBeenCalledTimes(1);
		expect(addButton().getAttribute('aria-disabled')).toBe('true');
		done(W(3, '나쁜말'));
		await screen.findByText('나쁜말');
		await type('가');
		await fireEvent.click(addButton());
		expect(errorBox().textContent).toContain(BAD_LENGTH);
		await type('가나');
		expect(errorBox().textContent?.trim()).toBe('');
	});
});

describe('삭제 (AC14, AC17)', () => {
	it('삭제를 누르면 확인 없이 바로 지우고 목록에서 빠지며 알림과 함께 초점이 입력으로 간다', async () => {
		api.removeChatWord.mockResolvedValue({ id: 1, removed: true });
		await setup();
		await fireEvent.click(screen.getByRole('button', { name: '삭제: 바보' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(api.removeChatWord).toHaveBeenCalledWith(7, 1);
		await waitFor(() => expect(screen.queryByText('바보')).toBeNull());
		await waitFor(() => expect(screen.getByRole('status').textContent).toContain('금칙어를 삭제했습니다.'));
		await waitFor(() => expect(document.activeElement).toBe(input()));
		expect(items()).toHaveLength(1);
	});

	it('이미 지워졌으면(404) 목록에서 빼고 안내한다', async () => {
		api.removeChatWord.mockRejectedValue(new ApiError(404, '찾을 수 없는 금칙어입니다.'));
		await setup();
		await fireEvent.click(screen.getByRole('button', { name: '삭제: 바보' }));
		await waitFor(() => expect(screen.queryByText('바보')).toBeNull());
	});

	it('삭제하지 못하면 낱말이 남고 이유를 보인다', async () => {
		api.removeChatWord.mockRejectedValue(new TypeError('Failed to fetch'));
		await setup();
		await fireEvent.click(screen.getByRole('button', { name: '삭제: 바보' }));
		await waitFor(() => expect(errorBox().textContent).toContain('삭제하지 못했습니다.'));
		expect(screen.getByText('바보')).toBeTruthy();
	});
});

describe('보관된 강좌 (AC14)', () => {
	it('목록만 보이고 입력·추가·삭제가 없다. 이유를 안내한다', async () => {
		await setup([W(1, '바보')], true);
		expect(screen.queryByRole('textbox', { name: '금칙어' })).toBeNull();
		expect(screen.queryByRole('button', { name: '추가' })).toBeNull();
		expect(screen.queryByRole('button', { name: /^삭제/ })).toBeNull();
		expect(items().map((li) => li.textContent?.trim())).toEqual(['바보']);
		expect(card().textContent).toContain('보관된 강좌라 목록만 볼 수 있습니다.');
	});
});

describe('접근성 (AC31, C14)', () => {
	it('입력과 버튼은 높이 44px 이상이고 포커스 링이 있으며 입력에 이름이 있다', async () => {
		await setup();
		expect(input().className).toContain('h-11');
		expect(input().className).toContain('focus-visible:ring-2');
		for (const b of [addButton(), screen.getByRole('button', { name: '삭제: 바보' })]) {
			expect(b.className).toMatch(/\bbtn\b/);
		}
		expect(input().getAttribute('aria-describedby')).toBeTruthy();
	});

	it('목록은 긴 낱말도 줄을 바꿔 넘치지 않는다(390px)', async () => {
		await setup([W(1, '가'.repeat(50))]);
		expect(items()[0].className).toContain('min-w-0');
		expect(card().querySelector('.break-words, .break-all')).toBeTruthy();
	});

	it('알림 자리는 늘 있고 글만 바뀐다(낭독)', async () => {
		await setup();
		expect(screen.getByRole('status')).toBeTruthy();
		expect(errorBox()).toBeTruthy();
	});
});
