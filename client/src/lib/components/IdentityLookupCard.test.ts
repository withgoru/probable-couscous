// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchSessionChat: vi.fn(), lookupAuthor: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchSessionChat: api.fetchSessionChat,
	lookupAuthor: api.lookupAuthor
}));

import { ApiError, type SessionChatRow } from '#lib/api.js';
import { clockTime } from '#lib/time.js';
import IdentityLookupCard from './IdentityLookupCard.svelte';

const ROWS: SessionChatRow[] = [
	{ id: 11, nickname: '파란고래', at: '2026-12-05T05:01:00Z', body: '질문 있어요', hidden: false },
	{ id: 12, nickname: '빨간여우', at: '2026-12-05T05:03:00Z', body: '문제의 글', hidden: true },
	{ id: 13, nickname: '파란고래', at: '2026-12-05T05:04:00Z', body: '세 번째 글', hidden: false }
];
const NOTICE =
	'심각한 사안에 한해 사용합니다. 모든 조회는 사유와 함께 기록되며 지울 수 없습니다. 채팅 내용은 참여 점수에 반영되지 않습니다.';
const FAILED = '작성자를 확인하지 못했습니다. 다시 시도해 주세요.';

const attempted = vi.fn();
function setup() {
	return render(IdentityLookupCard, { classroomId: 7, session: { id: 3, title: '3회차' }, onAttempted: attempted });
}
const card = () => screen.getByRole('region', { name: '작성자 확인' });
const messages = () => screen.getByRole('radiogroup', { name: /대상 글/ });
const message = (body: string) => screen.getByRole('radio', { name: new RegExp(body) }) as HTMLInputElement;
const reason = () => screen.getByRole('combobox', { name: /사유/ }) as HTMLSelectElement;
const button = () => screen.getByRole('button', { name: '작성자 확인 (기록됩니다)' }) as HTMLButtonElement;
const result = () => card().querySelector('[data-lookup-result]');

async function ready() {
	setup();
	await screen.findByText('질문 있어요');
}
async function choose(body: string, value = 'threat') {
	await fireEvent.click(message(body));
	await fireEvent.change(reason(), { target: { value } });
}
async function confirmLookup() {
	await fireEvent.click(button());
	const dialog = await screen.findByRole('alertdialog');
	await fireEvent.click(within(dialog).getByRole('button', { name: '작성자 확인' }));
}

beforeEach(() => {
	api.fetchSessionChat.mockReset();
	api.fetchSessionChat.mockResolvedValue(ROWS);
	api.lookupAuthor.mockReset();
	api.lookupAuthor.mockResolvedValue({ student_no: '20231234', name: '김민준', removed: false });
	attempted.mockReset();
});
afterEach(cleanup);

describe('작성자 확인 카드 (004 AC23)', () => {
	it('제목과 안내가 카드 위에 보인다', async () => {
		await ready();
		expect(within(card()).getByRole('heading', { name: '작성자 확인' })).toBeTruthy();
		expect(card().textContent).toContain(NOTICE);
	});
});

describe('회차의 학생 글 (AC24)', () => {
	it('고른 회차의 글을 이 강좌에서 받아 닉네임·시각·내용으로 보이고, 숨긴 글에는 "숨김"이 붙는다', async () => {
		await ready();
		expect(api.fetchSessionChat).toHaveBeenCalledWith(7, 3);
		expect(messages()).toBeTruthy();
		const radios = within(messages()).getAllByRole('radio');
		expect(radios).toHaveLength(3);
		const first = radios[0].closest('label')!;
		expect(first.textContent).toContain('파란고래');
		expect(first.textContent).toContain(clockTime(ROWS[0].at));
		expect(first.textContent).toContain('질문 있어요');
		expect(first.textContent).not.toContain('숨김');
		expect(radios[1].closest('label')!.textContent).toContain('숨김');
		expect(screen.getByRole('radiogroup', { name: '1. 대상 글 (3회차)' })).toBe(messages()); // 어느 회차의 글인지
	});

	it('승인되지 않은 글에는 "미승인"이 아이콘과 글로 붙고 원문이 그대로 남아 고를 수 있다(007 AC12)', async () => {
		api.fetchSessionChat.mockResolvedValue([
			...ROWS,
			{ id: 14, nickname: '노란새', at: '2026-12-05T05:05:00Z', body: '끝날 때까지 승인되지 않은 글', hidden: false, review: 'pending' }
		]);
		await ready();
		const label = within(messages()).getByRole('radio', { name: /끝날 때까지 승인되지 않은 글/ }).closest('label')!;
		const badge = within(label as HTMLElement).getByText('미승인').closest('.badge')!;
		expect(badge.querySelector('svg')).toBeTruthy();
		expect(label.textContent).toContain('끝날 때까지 승인되지 않은 글');
		expect(within(messages()).getAllByText('미승인')).toHaveLength(1);
	});

	it('글은 하나만 고를 수 있다', async () => {
		await ready();
		await fireEvent.click(message('질문 있어요'));
		await fireEvent.click(message('문제의 글'));
		expect(message('질문 있어요').checked).toBe(false);
		expect(message('문제의 글').checked).toBe(true);
	});

	it('고르는 줄은 44px 이상이고 라디오에 초점 링이 있다 (C14)', async () => {
		await ready();
		const radio = message('질문 있어요');
		expect(radio.closest('label')?.className).toContain('min-h-11');
		expect(radio.className).toContain('focus-visible:outline-2');
		expect(radio.className).toContain('focus-visible:outline-offset-2');
		expect(radio.className).toContain('focus-visible:outline-solid');
		expect(radio.className).toContain('focus-visible:outline-ring');
	});

	it('글이 없으면 안내가 보이고 고를 것이 없다', async () => {
		api.fetchSessionChat.mockResolvedValue([]);
		setup();
		expect(await screen.findByText('이 회차에는 학생이 쓴 글이 없습니다.')).toBeTruthy();
		expect(screen.queryAllByRole('radio')).toHaveLength(0);
		expect(button().disabled).toBe(true);
	});

	it('받는 동안에는 받는 중이라고 보인다', async () => {
		api.fetchSessionChat.mockReturnValue(new Promise(() => {}));
		setup();
		expect(screen.getByText('글 목록을 불러오는 중…')).toBeTruthy();
	});

	it('받지 못하면 이유와 다시 불러오기가 보이고, 누르면 다시 받는다', async () => {
		api.fetchSessionChat.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		expect(await screen.findByText('글 목록을 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.getByText('네트워크 연결을 확인하고 다시 불러오기를 눌러 주세요.')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText('질문 있어요')).toBeTruthy();
		expect(api.fetchSessionChat).toHaveBeenCalledTimes(2);
		expect(screen.queryByText('글 목록을 불러오지 못했습니다.')).toBeNull();
	});

	it('받은 뒤에도 다시 불러오기로 새 글을 받는다(진행 중인 회차), 고른 글은 그대로다', async () => {
		await ready();
		await fireEvent.click(message('문제의 글'));
		api.fetchSessionChat.mockResolvedValueOnce([
			...ROWS,
			{ id: 14, nickname: '노란새', at: '2026-12-05T05:09:00Z', body: '새로 온 글', hidden: false }
		]);
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText('새로 온 글')).toBeTruthy();
		expect(api.fetchSessionChat).toHaveBeenLastCalledWith(7, 3);
		expect(message('문제의 글').checked).toBe(true);
	});

	it('받는 동안에는 다시 불러오기가 없다(첫 받기)', async () => {
		api.fetchSessionChat.mockReturnValue(new Promise(() => {}));
		setup();
		expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
	});

	it('서버 오류(500)에는 서버의 문구 대신 다시 불러오라는 안내를 보인다', async () => {
		api.fetchSessionChat.mockRejectedValueOnce(new ApiError(500, '서버 내부 메시지'));
		setup();
		expect(await screen.findByText('글 목록을 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.queryByText('서버 내부 메시지')).toBeNull();
	});

	it('다시 받는 동안에는 다시 불러오기를 누를 수 없다', async () => {
		await ready();
		api.fetchSessionChat.mockReturnValueOnce(new Promise(() => {}));
		const reload = screen.getByRole('button', { name: '다시 불러오기' }) as HTMLButtonElement;
		expect(reload.disabled).toBe(false);
		await fireEvent.click(reload);
		expect((screen.getByRole('button', { name: '다시 불러오기' }) as HTMLButtonElement).disabled).toBe(true);
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(api.fetchSessionChat).toHaveBeenCalledTimes(2);
		expect(screen.getByText('질문 있어요')).toBeTruthy(); // 받는 동안에도 지난 목록은 그대로 보인다
	});

	it('서버가 거절하면(4xx) 서버의 안내를 보인다', async () => {
		api.fetchSessionChat.mockRejectedValueOnce(new ApiError(404, '회차를 찾을 수 없습니다.'));
		setup();
		expect(await screen.findByText('회차를 찾을 수 없습니다.')).toBeTruthy();
	});
});

describe('사유 (AC25)', () => {
	it('다섯 사유 중에서만 고르고, 아래에 목록에 없는 것을 알린다', async () => {
		await ready();
		const options = [...reason().options].map((o) => o.textContent?.trim());
		expect(options).toEqual([
			'사유를 선택하세요',
			'협박·위해 예고',
			'심한 괴롭힘·혐오 표현',
			'자해·위기 신호',
			'불법 정보',
			'부정행위'
		]);
		expect(reason().value).toBe('');
		const note = screen.getByText('단순한 욕설, 수업 방해, 교수에 대한 비판은 사유 목록에 없습니다.');
		expect(reason().getAttribute('aria-describedby')).toBe(note.id);
		expect(screen.queryByRole('textbox')).toBeNull(); // 직접 쓰는 칸이 없다
	});

	it('사유 칸은 44px 이상이고 초점 링이 있다 (C14)', async () => {
		await ready();
		expect(reason().className).toMatch(/\bselect\b/);
	});
});

describe('작성자 확인 (AC26)', () => {
	it('글과 사유를 모두 골라야 누를 수 있다', async () => {
		await ready();
		expect(button().disabled).toBe(true);
		await fireEvent.click(message('문제의 글'));
		expect(button().disabled).toBe(true);
		await fireEvent.change(reason(), { target: { value: 'harassment' } });
		expect(button().disabled).toBe(false);
		await fireEvent.change(reason(), { target: { value: '' } });
		expect(button().disabled).toBe(true);
	});

	it('사유만 골라도 누를 수 없다', async () => {
		await ready();
		await fireEvent.change(reason(), { target: { value: 'threat' } });
		expect(button().disabled).toBe(true);
	});

	it('누르면 확인 창을 거치고, 취소하면 확인하지 않는다', async () => {
		await ready();
		await choose('문제의 글');
		await fireEvent.click(button());
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByRole('heading', { name: '작성자를 확인할까요?' })).toBeTruthy();
		expect(dialog.textContent).toContain('이 조회는 기록되며 지울 수 없습니다.');
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.lookupAuthor).not.toHaveBeenCalled();
		expect(result()).toBeNull();
		expect(document.activeElement).toBe(button()); // 취소해도 초점이 확인 버튼으로 돌아온다
	});

	it('확인하면 고른 글과 사유로 확인하고 학번·이름이 보인다. 이메일은 없다', async () => {
		await ready();
		await choose('문제의 글', 'self_harm');
		await confirmLookup();
		expect(api.lookupAuthor).toHaveBeenCalledWith(7, { message_id: 12, reason: 'self_harm' });
		await waitFor(() => expect(result()).not.toBeNull());
		const shown = result()!;
		expect(shown.closest('[role="status"]')).not.toBeNull();
		expect(shown.textContent).toContain('20231234');
		expect(shown.textContent).toContain('김민준');
		expect(shown.textContent).toContain('빨간여우'); // 어느 글의 작성자인지
		expect(shown.textContent).not.toContain('@');
		expect(shown.textContent).not.toContain('명단에서 빠진 학생');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(document.activeElement).toBe(button()); // 초점이 확인 버튼으로 돌아온다
	});

	it('명단에서 빠진 학생이면 함께 알린다', async () => {
		api.lookupAuthor.mockResolvedValue({ student_no: '20231234', name: '김민준', removed: true });
		await ready();
		await choose('질문 있어요');
		await confirmLookup();
		await waitFor(() => expect(result()?.textContent).toContain('명단에서 빠진 학생'));
	});

	it('실패하면 결과 없이 이유가 보인다', async () => {
		api.lookupAuthor.mockRejectedValue(new TypeError('Failed to fetch'));
		await ready();
		await choose('질문 있어요');
		await confirmLookup();
		expect(await screen.findByText(FAILED)).toBeTruthy();
		expect(result()).toBeNull();
		expect(document.body.textContent).not.toContain('20231234');
	});

	it('같은 글로 다시 확인하다 실패하면 예전 결과도 남지 않는다(리뷰)', async () => {
		await ready();
		await choose('문제의 글');
		await confirmLookup();
		await waitFor(() => expect(result()).not.toBeNull());
		api.lookupAuthor.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await confirmLookup();
		expect(await screen.findByText(FAILED)).toBeTruthy();
		expect(result()).toBeNull();
		expect(card().textContent).not.toContain('20231234');
	});

	it('확인 창을 열었다 취소해도 예전 결과는 지워진다', async () => {
		await ready();
		await choose('문제의 글');
		await confirmLookup();
		await waitFor(() => expect(result()).not.toBeNull());
		await fireEvent.click(button());
		expect(result()).toBeNull();
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(result()).toBeNull();
		expect(api.lookupAuthor).toHaveBeenCalledTimes(1);
	});

	it('결과는 창이 닫힌 뒤에 보인다(초점이 돌아온 다음 읽히게)', async () => {
		await ready();
		await choose('문제의 글');
		await fireEvent.click(button());
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '작성자 확인' }));
		await waitFor(() => expect(result()).not.toBeNull());
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(document.activeElement).toBe(button());
	});

	it('서버 오류(500)에는 서버의 문구를 보이지 않는다', async () => {
		api.lookupAuthor.mockRejectedValue(new ApiError(500, '서버 내부 메시지'));
		await ready();
		await choose('질문 있어요');
		await confirmLookup();
		expect(await screen.findByText(FAILED)).toBeTruthy();
		expect(screen.queryByText('서버 내부 메시지')).toBeNull();
	});

	it('서버가 거절하면(4xx) 서버의 안내를 함께 보인다', async () => {
		api.lookupAuthor.mockRejectedValue(new ApiError(404, '글을 찾을 수 없습니다.'));
		await ready();
		await choose('질문 있어요');
		await confirmLookup();
		expect(await screen.findByText(FAILED)).toBeTruthy();
		expect(screen.getByText('글을 찾을 수 없습니다.')).toBeTruthy();
		expect(result()).toBeNull();
	});
});

describe('결과는 한 번에 하나 (AC27)', () => {
	async function looked() {
		await ready();
		await choose('문제의 글');
		await confirmLookup();
		await waitFor(() => expect(result()).not.toBeNull());
	}

	it('다른 글을 고르면 결과가 사라진다', async () => {
		await looked();
		await fireEvent.click(message('질문 있어요'));
		expect(result()).toBeNull();
		expect(document.body.textContent).not.toContain('20231234');
	});

	it('사유를 바꿔도 결과가 사라진다', async () => {
		await looked();
		await fireEvent.change(reason(), { target: { value: 'cheating' } });
		expect(result()).toBeNull();
	});

	it('다시 보려면 다시 확인해야 하고, 그때마다 확인 창을 거쳐 다시 기록된다', async () => {
		await looked();
		await fireEvent.click(message('질문 있어요'));
		await fireEvent.click(message('문제의 글'));
		expect(result()).toBeNull();
		await confirmLookup();
		await waitFor(() => expect(result()).not.toBeNull());
		expect(api.lookupAuthor).toHaveBeenCalledTimes(2);
	});

	it('카드가 사라지면(페이지를 떠나거나 회차를 바꿈) 결과도 남지 않는다', async () => {
		await looked();
		cleanup();
		const view = setup();
		await screen.findByText('질문 있어요');
		expect(result()).toBeNull();
		view.unmount();
	});
});

describe('조회 기록과 잇기 (AC28, T025)', () => {
	it('확인하면 한 번 알린다(조회 기록을 다시 받게)', async () => {
		await ready();
		await choose('문제의 글');
		await confirmLookup();
		await waitFor(() => expect(result()).not.toBeNull());
		expect(attempted).toHaveBeenCalledTimes(1);
	});

	it('실패해도 알린다(서버가 기록을 남긴 뒤 응답만 잃었을 수 있다)', async () => {
		api.lookupAuthor.mockRejectedValue(new TypeError('Failed to fetch'));
		await ready();
		await choose('문제의 글');
		await confirmLookup();
		await screen.findByText(FAILED);
		expect(attempted).toHaveBeenCalledTimes(1);
	});

	it('취소하면 알리지 않는다', async () => {
		await ready();
		await choose('문제의 글');
		await fireEvent.click(button());
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(attempted).not.toHaveBeenCalled();
	});
});
