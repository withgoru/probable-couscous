// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchAttendanceRequests: vi.fn(), decideAttendanceRequest: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchAttendanceRequests: api.fetchAttendanceRequests,
	decideAttendanceRequest: api.decideAttendanceRequest
}));

import { ApiError, type AttendanceRequest } from '#lib/api.js';
import AttendanceRequests from './AttendanceRequests.svelte';

const req = (id: number, name: string, no: string, reason: string, minute: number): AttendanceRequest => ({
	id,
	roster_entry_id: id + 100,
	student_no: no,
	name,
	reason,
	created_at: `2026-03-04T05:${String(minute).padStart(2, '0')}:00+00:00`
});
const KIM = req(1, '김철수', '20240001', '휴대폰 배터리가 없었습니다', 3);
const LEE = req(2, '이영희', '20240002', '늦게 들어왔습니다', 7);

function setup(pending = 2) {
	const onStale = vi.fn();
	const view = render(AttendanceRequests, { classroomId: 7, sessionId: 5, pending, onStale });
	return { onStale, view };
}
const toggle = () => screen.getByRole('button', { name: /수기 출석 요청/ });
const list = () => screen.getByRole('list', { name: '수기 출석 요청 목록' });
const rowOf = (name: string) => within(list()).getByText(name).closest('li') as HTMLElement;

beforeEach(() => {
	api.fetchAttendanceRequests.mockReset();
	api.decideAttendanceRequest.mockReset();
	api.fetchAttendanceRequests.mockResolvedValue([KIM, LEE]);
	api.decideAttendanceRequest.mockResolvedValue({ id: 1, decision: 'approved', status: 'manual' });
});
afterEach(cleanup);

describe('수기 출석 요청 N (AC18)', () => {
	it('대기 요청 수가 보이고, 수가 바뀌면 바로 바뀐다', async () => {
		const { view } = setup(2);
		expect(toggle().textContent).toContain('수기 출석 요청 2');
		await view.rerender({ pending: 3 });
		expect(toggle().textContent).toContain('수기 출석 요청 3');
	});

	it('처음에는 접혀 있고 목록을 받지 않는다', () => {
		setup();
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('list')).toBeNull();
		expect(api.fetchAttendanceRequests).not.toHaveBeenCalled();
	});

	it('펼치면 요청마다 학번, 이름, 사유, 시각과 승인·거절이 있다(먼저 온 요청부터)', async () => {
		setup();
		await fireEvent.click(toggle());
		expect(toggle().getAttribute('aria-expanded')).toBe('true');
		expect(api.fetchAttendanceRequests).toHaveBeenCalledWith(7, 5);
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
		const rows = within(list()).getAllByRole('listitem');
		expect(rows.map((r) => within(r).getByText(/김철수|이영희/).textContent)).toEqual(['김철수', '이영희']);
		const kim = rowOf('김철수');
		expect(kim.textContent).toContain('20240001');
		expect(kim.textContent).toContain('휴대폰 배터리가 없었습니다');
		expect(kim.querySelector('time')?.getAttribute('datetime')).toBe(KIM.created_at);
		expect(within(kim).getByRole('button', { name: '승인: 김철수' })).toBeTruthy();
		expect(within(kim).getByRole('button', { name: '거절: 김철수' })).toBeTruthy();
	});

	it('접으면 목록이 사라진다', async () => {
		setup();
		await fireEvent.click(toggle());
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
		await fireEvent.click(toggle());
		expect(screen.queryByRole('list')).toBeNull();
		expect(toggle().getAttribute('aria-expanded')).toBe('false');
	});

	it('펼친 동안 요청 수가 바뀌면 목록을 다시 받는다', async () => {
		const { view } = setup(2);
		await fireEvent.click(toggle());
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
		api.fetchAttendanceRequests.mockResolvedValue([KIM, LEE, req(3, '박민수', '20240003', '앱이 멈췄습니다', 9)]);
		await view.rerender({ pending: 3 });
		await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(3));
	});

	it('요청이 없으면 없다고 보인다', async () => {
		api.fetchAttendanceRequests.mockResolvedValue([]);
		setup(0);
		await fireEvent.click(toggle());
		expect(await screen.findByText('대기 중인 요청이 없습니다.')).toBeTruthy();
	});

	it('목록을 받지 못하면 이유와 다시 받기를 보인다', async () => {
		api.fetchAttendanceRequests.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		await fireEvent.click(toggle());
		expect(await screen.findByText('요청 목록을 불러오지 못했습니다.')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
	});
});

describe('승인·거절 (AC19)', () => {
	async function opened(pending = 2) {
		const out = setup(pending);
		await fireEvent.click(toggle());
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
		return out;
	}

	it('승인하면 승인을 보내고 그 요청이 목록에서 빠진다', async () => {
		const { onStale } = await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledWith(7, 1, 'approve');
		await waitFor(() => expect(within(list()).queryByText('김철수')).toBeNull());
		expect(within(list()).getByText('이영희')).toBeTruthy();
		expect(onStale).not.toHaveBeenCalled(); // 성공하면 서버의 출석 수 알림으로 수가 바뀐다
	});

	it('거절하면 거절을 보내고 목록에서 빠진다', async () => {
		await opened();
		await fireEvent.click(within(rowOf('이영희')).getByRole('button', { name: '거절: 이영희' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledWith(7, 2, 'reject');
		await waitFor(() => expect(within(list()).queryByText('이영희')).toBeNull());
	});

	it('처리하는 동안 그 요청의 버튼은 다시 보내지 않는다', async () => {
		api.decideAttendanceRequest.mockReturnValue(new Promise(() => {}));
		await opened();
		const approve = within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' });
		await fireEvent.click(approve);
		expect(approve.getAttribute('aria-disabled')).toBe('true');
		expect(within(rowOf('김철수')).getByRole('button', { name: '거절: 김철수' }).getAttribute('aria-disabled')).toBe(
			'true'
		);
		await fireEvent.click(approve);
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '거절: 김철수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledTimes(1);
		// 다른 요청은 따로 처리할 수 있다
		expect(within(rowOf('이영희')).getByRole('button', { name: '승인: 이영희' }).getAttribute('aria-disabled')).toBe(
			'false'
		);
	});

	it('이미 처리한 요청이면 서버의 안내를 보이고 목록에서 빼며 수를 다시 받는다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(409, '이미 처리한 요청입니다.'));
		const { onStale } = await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		expect(await screen.findByText('이미 처리한 요청입니다.')).toBeTruthy();
		expect(within(list()).queryByText('김철수')).toBeNull();
		expect(onStale).toHaveBeenCalledTimes(1);
	});

	it('찾을 수 없는 요청(명단에서 빠짐)도 안내하고 목록에서 뺀다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(404, '찾을 수 없는 요청입니다.'));
		await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '거절: 김철수' }));
		expect(await screen.findByText('찾을 수 없는 요청입니다.')).toBeTruthy();
		expect(within(list()).queryByText('김철수')).toBeNull();
	});

	it('연결이 끊겨 실패하면 요청을 그대로 두고 무엇을 하면 되는지 보인다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new TypeError('Failed to fetch'));
		const { onStale } = await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		expect(await screen.findByText('김철수 학생의 요청을 처리하지 못했습니다.')).toBeTruthy();
		expect(screen.getByText('네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
		expect(within(list()).getByText('김철수')).toBeTruthy();
		expect(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }).getAttribute('aria-disabled')).toBe(
			'false'
		);
		expect(onStale).not.toHaveBeenCalled();
	});

	it('안내는 알림 자리에 있어 화면 낭독기가 읽는다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(409, '이미 처리한 요청입니다.'));
		await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		const notice = await screen.findByText('이미 처리한 요청입니다.');
		expect(notice.closest('[role="status"]')).not.toBeNull();
	});

	it('처리해서 요청이 빠지면 다음 요청의 승인으로 초점을 옮긴다', async () => {
		await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('승인: 이영희'));
	});

	it('마지막 요청을 처리하면 초점이 펼침 버튼으로 간다', async () => {
		api.fetchAttendanceRequests.mockResolvedValue([KIM]);
		await opened(1);
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		await waitFor(() => expect(document.activeElement).toBe(toggle()));
	});
});

describe('검증에서 더한 경우', () => {
	const PARK = req(3, '박민수', '20240003', '앱이 멈췄습니다', 9);
	async function opened(pending = 2) {
		const out = setup(pending);
		await fireEvent.click(toggle());
		await screen.findByRole('list', { name: '수기 출석 요청 목록' });
		return out;
	}
	function deferred<T>() {
		let resolve!: (v: T) => void;
		let reject!: (e: unknown) => void;
		const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
		return { promise, resolve, reject };
	}

	it('서버 오류(5xx)면 처리되지 않았으니 요청을 그대로 두고 다시 누르라고 한다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(500, '요청을 처리하지 못했습니다 (500)'));
		const { onStale } = await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		expect(await screen.findByText('요청을 처리하지 못했습니다 (500)')).toBeTruthy();
		expect(screen.getByText('잠시 뒤 다시 눌러 주세요.')).toBeTruthy();
		expect(within(list()).getByText('김철수')).toBeTruthy();
		expect(onStale).not.toHaveBeenCalled();
	});

	it('처리 전에 시작한 목록 받기가 늦게 와도 처리한 요청은 다시 보이지 않는다', async () => {
		const { view } = await opened();
		const slow = deferred<AttendanceRequest[]>();
		api.fetchAttendanceRequests.mockReturnValueOnce(slow.promise);
		await view.rerender({ pending: 3 }); // 새 요청이 와서 다시 받기 시작(처리 전의 목록)
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		await waitFor(() => expect(within(list()).queryByText('김철수')).toBeNull());
		slow.resolve([KIM, LEE, PARK]);
		await waitFor(() => expect(within(list()).getByText('박민수')).toBeTruthy());
		expect(within(list()).queryByText('김철수')).toBeNull();
	});

	it('늦게 온 앞선 목록이 새 목록을 덮지 않는다(성공과 실패 모두)', async () => {
		for (const late of ['resolve', 'reject'] as const) {
			const first = deferred<AttendanceRequest[]>();
			api.fetchAttendanceRequests.mockReturnValueOnce(first.promise).mockResolvedValueOnce([KIM]);
			const { view } = setup(2);
			await fireEvent.click(toggle());
			await view.rerender({ pending: 1 });
			await screen.findByRole('list', { name: '수기 출석 요청 목록' });
			if (late === 'resolve') first.resolve([KIM, LEE]);
			else first.reject(new TypeError('Failed to fetch'));
			await new Promise((r) => setTimeout(r, 0));
			expect(within(list()).getAllByRole('listitem')).toHaveLength(1);
			expect(screen.queryByText('요청 목록을 불러오지 못했습니다.')).toBeNull();
			cleanup();
		}
	});

	it('다시 받기에 실패해도 받아 둔 목록은 그대로 쓰고 실패만 알린다', async () => {
		const { view } = await opened();
		api.fetchAttendanceRequests.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await view.rerender({ pending: 3 });
		expect(await screen.findByText('요청 목록을 불러오지 못했습니다.')).toBeTruthy();
		expect(within(list()).getByText('김철수')).toBeTruthy();
	});

	it('접혀 있을 때는 수가 바뀌어도 목록을 받지 않는다', async () => {
		const { view } = setup(2);
		await view.rerender({ pending: 3 });
		expect(api.fetchAttendanceRequests).not.toHaveBeenCalled();
	});

	it('접었다가 다시 펼치면 예전 목록을 보이지 않고 새로 받는다', async () => {
		await opened();
		await fireEvent.click(toggle());
		api.fetchAttendanceRequests.mockReturnValueOnce(new Promise(() => {}));
		await fireEvent.click(toggle());
		expect(screen.getByText('요청을 불러오는 중…')).toBeTruthy();
		expect(screen.queryByRole('list')).toBeNull();
	});

	it('새로 처리하면 지난 안내를 지운다', async () => {
		api.decideAttendanceRequest.mockRejectedValueOnce(new ApiError(409, '이미 처리한 요청입니다.'));
		await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		await screen.findByText('이미 처리한 요청입니다.');
		await fireEvent.click(within(rowOf('이영희')).getByRole('button', { name: '승인: 이영희' }));
		await waitFor(() => expect(screen.queryByText('이미 처리한 요청입니다.')).toBeNull());
	});

	it('가운데 요청을 처리하면 바로 다음 요청으로, 마지막 요청이면 그 앞 요청으로 초점이 간다', async () => {
		api.fetchAttendanceRequests.mockResolvedValue([KIM, LEE, PARK]);
		await opened(3);
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('승인: 이영희'));
		const park = within(rowOf('박민수')).getByRole('button', { name: '거절: 박민수' });
		park.focus(); // 키보드로 그 요청의 거절을 눌렀다
		await fireEvent.click(park);
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('승인: 이영희'));
	});

	it('그사이 다른 곳에 초점을 두었으면 초점을 빼앗지 않는다', async () => {
		const answer = deferred<unknown>();
		api.decideAttendanceRequest.mockReturnValueOnce(answer.promise);
		await opened();
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '승인: 김철수' }));
		const elsewhere = document.createElement('textarea');
		document.body.append(elsewhere);
		elsewhere.focus();
		answer.resolve({ id: 1, decision: 'approved', status: 'manual' });
		await waitFor(() => expect(within(list()).queryByText('김철수')).toBeNull());
		await new Promise((r) => setTimeout(r, 0)); // 초점을 옮길 차례가 지나간 뒤에 본다
		expect(document.activeElement).toBe(elsewhere);
		elsewhere.remove();
	});

	it('접혀 있을 때는 카드 없이 한 줄이다', async () => {
		setup();
		const section = toggle().closest('section')!;
		expect(section.className).not.toContain('card');
		await fireEvent.click(toggle());
		expect(section.className).toContain('card');
	});
});
