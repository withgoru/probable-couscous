// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchLookups: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchLookups: api.fetchLookups
}));

import { ApiError, type LookupRecord } from '#lib/api.js';
import { fullDateTime } from '#lib/time.js';
import LookupHistory from './LookupHistory.svelte';

const record = (id: number, over: Partial<LookupRecord> = {}): LookupRecord => ({
	id,
	at: `2026-12-05T0${id}:10:00Z`,
	reason: 'threat',
	session_id: 3,
	session_title: '7주차',
	message_id: 40 + id,
	nickname: '파란고래',
	excerpt: '문제의 글 앞부분…',
	viewer: 'prof-kim',
	...over
});
const EMPTY = '이 강의실에서 작성자를 확인한 기록이 없습니다.';

function setup(version = 0) {
	return render(LookupHistory, { classroomId: 7, version });
}
const card = () => screen.getByRole('region', { name: '조회 기록' });
const rows = () => within(card()).queryAllByRole('listitem');

beforeEach(() => {
	api.fetchLookups.mockReset();
	api.fetchLookups.mockResolvedValue([]);
});
afterEach(cleanup);

describe('조회 기록 (004 AC28)', () => {
	it('이 강좌의 기록을 받고, 없으면 안내가 보인다', async () => {
		setup();
		expect(await screen.findByText(EMPTY)).toBeTruthy();
		expect(api.fetchLookups).toHaveBeenCalledWith(7);
		expect(within(card()).getByRole('heading', { name: '조회 기록' })).toBeTruthy();
		expect(rows()).toHaveLength(0);
	});

	it('한 줄에 시각, 사유, 대상 글(회차·닉네임·내용 앞부분), 조회자가 있다', async () => {
		api.fetchLookups.mockResolvedValue([record(2, { reason: 'self_harm' })]);
		setup();
		await screen.findByText('자해·위기 신호');
		const [row] = rows();
		expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-12-05T02:10:00Z');
		expect(row.textContent).toContain(fullDateTime('2026-12-05T02:10:00Z'));
		expect(row.textContent).toContain('2026년'); // 보관한 강좌의 기록은 해를 넘길 수 있다
		expect(row.textContent).toContain('자해·위기 신호');
		expect(row.textContent).toContain('7주차');
		expect(row.textContent).toContain('파란고래');
		expect(row.textContent).toContain('문제의 글 앞부분…');
		expect(row.textContent).toContain('조회자: prof-kim');
		expect(screen.queryByText(EMPTY)).toBeNull();
	});

	it('서버가 준 순서(최근 것부터) 그대로 보인다', async () => {
		api.fetchLookups.mockResolvedValue([record(3, { reason: 'cheating' }), record(1, { reason: 'illegal' })]);
		setup();
		await screen.findByText('부정행위');
		expect(rows().map((r) => r.textContent?.includes('부정행위'))).toEqual([true, false]);
		expect(rows()[1].textContent).toContain('불법 정보');
	});

	it('고치거나 지우는 버튼이 없다', async () => {
		api.fetchLookups.mockResolvedValue([record(1), record(2)]);
		setup();
		await screen.findAllByText('협박·위해 예고');
		const labels = within(card())
			.queryAllByRole('button')
			.map((b) => b.textContent?.trim());
		expect(labels).toEqual(['다시 불러오기']);
	});

	it('학번·이름이 없다(받은 자료에도 없다)', async () => {
		const leaked = { ...record(1), student_no: '20231234', name: '김민준' } as LookupRecord;
		api.fetchLookups.mockResolvedValue([leaked]);
		setup();
		await screen.findByText('협박·위해 예고');
		expect(card().textContent).not.toContain('20231234');
		expect(card().textContent).not.toContain('김민준');
	});

	it('닉네임이나 조회자를 알 수 없으면 빈칸 대신 줄표를 둔다', async () => {
		api.fetchLookups.mockResolvedValue([record(1, { nickname: null, viewer: null })]);
		setup();
		await screen.findByText('협박·위해 예고');
		expect(rows()[0].textContent).toContain('조회자: —');
		expect(rows()[0].textContent).toContain('7주차 · — ·');
		expect(rows()[0].textContent).not.toContain('null');
	});

	it('확인할 때마다(version이 바뀌면) 다시 받아 맨 위에 새 줄이 생긴다', async () => {
		api.fetchLookups.mockResolvedValueOnce([record(1)]);
		const view = setup(0);
		await screen.findByText('협박·위해 예고');
		api.fetchLookups.mockResolvedValueOnce([record(2, { reason: 'harassment' }), record(1)]);
		await view.rerender({ classroomId: 7, version: 1 });
		await screen.findByText('심한 괴롭힘·혐오 표현');
		expect(api.fetchLookups).toHaveBeenCalledTimes(2);
		expect(rows()).toHaveLength(2);
		expect(rows()[0].textContent).toContain('심한 괴롭힘·혐오 표현');
	});

	it('받는 중에 새로 확인하면 끝난 뒤 한 번 더 받아 새 줄을 놓치지 않는다', async () => {
		let first: (v: LookupRecord[]) => void = () => {};
		api.fetchLookups.mockReturnValueOnce(new Promise((r) => (first = r)));
		const view = setup(0);
		await view.rerender({ classroomId: 7, version: 1 });
		expect(api.fetchLookups).toHaveBeenCalledTimes(1); // 겹쳐 받지 않는다
		api.fetchLookups.mockResolvedValueOnce([record(2, { reason: 'harassment' })]);
		first([]);
		await screen.findByText('심한 괴롭힘·혐오 표현');
		expect(api.fetchLookups).toHaveBeenCalledTimes(2);
	});

	it('다시 받다 실패해도 지난 기록은 그대로 두고 이유를 보인다', async () => {
		api.fetchLookups.mockResolvedValueOnce([record(1)]);
		setup();
		await screen.findByText('협박·위해 예고');
		api.fetchLookups.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText('조회 기록을 불러오지 못했습니다.')).toBeTruthy();
		expect(rows()).toHaveLength(1);
		expect(screen.queryByText('조회 기록을 불러오는 중…')).toBeNull();
	});

	it('받는 중에 카드가 사라지면 한 번 더 받지 않는다', async () => {
		let first: (v: LookupRecord[]) => void = () => {};
		api.fetchLookups.mockReturnValueOnce(new Promise((r) => (first = r)));
		const view = setup(0);
		await view.rerender({ classroomId: 7, version: 1 });
		view.unmount();
		first([]);
		await new Promise((r) => setTimeout(r, 0));
		expect(api.fetchLookups).toHaveBeenCalledTimes(1);
	});

	it('받는 동안에는 받는 중이라고 보인다', () => {
		api.fetchLookups.mockReturnValue(new Promise(() => {}));
		setup();
		expect(screen.getByText('조회 기록을 불러오는 중…').getAttribute('role')).toBe('status');
		expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
	});

	it('받지 못하면 이유와 다시 불러오기가 보이고, 누르면 다시 받는다', async () => {
		api.fetchLookups.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		expect(await screen.findByText('조회 기록을 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.getByText('네트워크 연결을 확인하고 다시 불러오기를 눌러 주세요.')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText(EMPTY)).toBeTruthy();
		expect(screen.queryByText('조회 기록을 불러오지 못했습니다.')).toBeNull();
	});

	it('서버가 거절하면(4xx) 서버의 안내를, 서버 오류(500)에는 다시 불러오라는 안내를 보인다', async () => {
		api.fetchLookups.mockRejectedValueOnce(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		setup();
		expect(await screen.findByText('이 강좌에 대한 권한이 없습니다.')).toBeTruthy();
		cleanup();
		api.fetchLookups.mockRejectedValueOnce(new ApiError(500, '서버 내부 메시지'));
		setup();
		expect(await screen.findByText('조회 기록을 불러오지 못했습니다.')).toBeTruthy();
		expect(screen.queryByText('서버 내부 메시지')).toBeNull();
	});

	it('다시 받는 동안에는 지난 기록을 그대로 두고 다시 불러오기를 누를 수 없다', async () => {
		api.fetchLookups.mockResolvedValueOnce([record(1)]);
		setup();
		await screen.findByText('협박·위해 예고');
		api.fetchLookups.mockReturnValueOnce(new Promise(() => {}));
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		const reload = screen.getByRole('button', { name: '다시 불러오기' }) as HTMLButtonElement;
		expect(reload.disabled).toBe(true);
		await fireEvent.click(reload);
		expect(api.fetchLookups).toHaveBeenCalledTimes(2);
		expect(screen.getByText('협박·위해 예고')).toBeTruthy();
	});
});
