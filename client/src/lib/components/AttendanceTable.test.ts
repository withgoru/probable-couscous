// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	fetchAttendanceTable: vi.fn(),
	changeAttendance: vi.fn(),
	decideAttendanceRequest: vi.fn()
}));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	fetchAttendanceTable: api.fetchAttendanceTable,
	changeAttendance: api.changeAttendance,
	decideAttendanceRequest: api.decideAttendanceRequest
}));

import { ApiError, type AttendanceRow, type AttendanceTable as Table } from '#lib/api.js';
import AttendanceTable from './AttendanceTable.svelte';

const row = (
	id: number,
	no: string,
	name: string,
	status: AttendanceRow['status'],
	source: AttendanceRow['source'],
	at: string | null = null
): AttendanceRow => ({
	roster_entry_id: id,
	student_no: no,
	name,
	status,
	at,
	source
});
const TABLE: Table = {
	started: true,
	present: 2,
	roster: 3,
	pending: 1,
	// 서버는 명단 순서로 준다. 화면은 학번 순이다
	students: [
		row(3, '20240003', '박민수', 'absent', null),
		row(1, '20240001', '김철수', 'present', 'code', '2026-03-04T05:03:00+00:00'),
		row(2, '20240002', '이영희', 'manual', 'request', '2026-03-04T05:07:00+00:00')
	],
	requests: [
		{
			id: 11,
			roster_entry_id: 3,
			student_no: '20240003',
			name: '박민수',
			reason: '배터리가 없었습니다',
			created_at: '2026-03-04T05:05:00+00:00'
		}
	]
};

function setup() {
	return render(AttendanceTable, { classroomId: 7, sessionId: 5 });
}
const table = () => screen.getByRole('table', { name: '출석 현황' });
const bodyRows = () => within(table()).getAllByRole('row').slice(1);
const cellsOf = (r: HTMLElement) =>
	within(r)
		.getAllByRole('cell')
		.map((c) => c.textContent?.replace(/\s+/g, ' ').trim());
const rowOf = (name: string) => within(table()).getByText(name).closest('tr') as HTMLElement;
const filter = (name: RegExp | string) =>
	within(screen.getByRole('group', { name: '상태로 거르기' })).getByRole('button', { name });

beforeEach(() => {
	api.fetchAttendanceTable.mockReset();
	api.changeAttendance.mockReset();
	api.decideAttendanceRequest.mockReset();
	api.fetchAttendanceTable.mockResolvedValue(structuredClone(TABLE));
	api.changeAttendance.mockResolvedValue({ roster_entry_id: 1, status: 'absent', at: null, source: 'manual' });
	api.decideAttendanceRequest.mockResolvedValue({ id: 11, decision: 'approved', status: 'manual' });
});
afterEach(cleanup);

describe('출석 현황 표 (AC22, AC25)', () => {
	it('이 회차의 현황을 받아 학번 순으로 학번, 이름, 상태(아이콘과 글), 출석 시각을 보인다', async () => {
		setup();
		expect(api.fetchAttendanceTable).toHaveBeenCalledWith(7, 5);
		await screen.findByRole('table', { name: '출석 현황' });
		const headers = within(table())
			.getAllByRole('columnheader')
			.map((h) => h.textContent?.trim());
		expect(headers.slice(0, 4)).toEqual(['학번', '이름', '상태', '출석 시각']);
		expect(bodyRows().map((r) => cellsOf(r)[0])).toEqual(['20240001', '20240002', '20240003']);
		expect(cellsOf(rowOf('김철수'))[2]).toBe('출석');
		expect(cellsOf(rowOf('이영희'))[2]).toBe('출석 (수기)');
		expect(cellsOf(rowOf('박민수'))[2]).toBe('결석');
		for (const name of ['김철수', '이영희', '박민수']) expect(rowOf(name).querySelector('svg')).not.toBeNull();
		expect(rowOf('김철수').querySelector('time')?.getAttribute('datetime')).toBe('2026-03-04T05:03:00+00:00');
		expect(cellsOf(rowOf('박민수'))[3]).toBe('—');
	});

	it('위에 "출석 N / M"이 있다', async () => {
		setup();
		expect(await screen.findByText('출석 2 / 3')).toBeTruthy();
	});

	it('전체·출석·결석으로 거른다(출석에는 수기 출석도 든다)', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		expect(filter(/^전체/).getAttribute('aria-pressed')).toBe('true');
		await fireEvent.click(filter(/^출석/));
		expect(filter(/^출석/).getAttribute('aria-pressed')).toBe('true');
		expect(bodyRows().map((r) => cellsOf(r)[1])).toEqual(['김철수', '이영희']);
		await fireEvent.click(filter(/^결석/));
		expect(bodyRows().map((r) => cellsOf(r)[1])).toEqual(['박민수']);
		await fireEvent.click(filter(/^전체/));
		expect(bodyRows()).toHaveLength(3);
	});

	it('거르기 버튼에 각각의 수가 있다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		expect(filter('전체 3')).toBeTruthy();
		expect(filter('출석 2')).toBeTruthy();
		expect(filter('결석 1')).toBeTruthy();
	});

	it('거른 결과가 없으면 없다고 보인다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({
			...structuredClone(TABLE),
			students: [row(1, '1', '김철수', 'present', 'code', '2026-03-04T05:03:00+00:00')]
		});
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^결석/));
		expect(screen.getByText('결석한 학생이 없습니다.')).toBeTruthy();
	});

	it('명단이 비었으면 명단부터 넣으라고 한다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({
			started: true,
			present: 0,
			roster: 0,
			pending: 0,
			students: [],
			requests: []
		});
		setup();
		expect(await screen.findByText('명단에 학생이 없습니다. 명단을 먼저 넣어 주세요.')).toBeTruthy();
	});
});

describe('시작하지 않은 회차 (AC23)', () => {
	it('"아직 수업하지 않은 회차입니다."가 보이고 표가 없다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({ started: false });
		setup();
		expect(await screen.findByText('아직 수업하지 않은 회차입니다.')).toBeTruthy();
		expect(screen.queryByRole('table')).toBeNull();
	});
});

describe('불러오기', () => {
	it('불러오는 중이라고 보이고, 실패하면 이유와 다시 불러오기를 보인다', async () => {
		api.fetchAttendanceTable.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		expect(screen.getByText('출석 현황을 불러오는 중…')).toBeTruthy();
		expect(await screen.findByText('출석 현황을 불러오지 못했습니다.')).toBeTruthy();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await screen.findByRole('table', { name: '출석 현황' });
	});

	it('다시 불러오기로 지금 현황을 받는다(다른 화면의 출석은 이 페이지에 저절로 오지 않는다)', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		api.fetchAttendanceTable.mockResolvedValue({ ...structuredClone(TABLE), present: 3 });
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText('출석 3 / 3')).toBeTruthy();
	});
});

describe('직접 바꾸기 (AC21)', () => {
	it('결석인 학생을 출석으로 바꾸면 보내고 현황을 다시 받는다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(within(rowOf('박민수')).getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		expect(api.changeAttendance).toHaveBeenCalledWith(7, 5, 3, 'present');
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
	});

	it('수기 출석을 결석으로 바꿀 때는 확인 없이 바꾼다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(within(rowOf('이영희')).getByRole('button', { name: '결석으로 바꾸기: 이영희' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(api.changeAttendance).toHaveBeenCalledWith(7, 5, 2, 'absent');
	});

	it('코드로 출석한 학생을 결석으로 바꿀 때는 확인을 거친다. 취소하면 바꾸지 않는다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '결석으로 바꾸기: 김철수' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(dialog.textContent).toContain('코드로 출석한 학생입니다. 결석으로 바꿀까요?');
		await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(api.changeAttendance).not.toHaveBeenCalled();
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('결석으로 바꾸기: 김철수'));
	});

	it('확인하면 결석으로 바꾼다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(within(rowOf('김철수')).getByRole('button', { name: '결석으로 바꾸기: 김철수' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '결석으로 바꾸기' }));
		expect(api.changeAttendance).toHaveBeenCalledWith(7, 5, 1, 'absent');
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
	});

	it('바꾸는 동안 그 학생의 버튼은 다시 보내지 않는다', async () => {
		api.changeAttendance.mockReturnValue(new Promise(() => {}));
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		const button = within(rowOf('박민수')).getByRole('button', { name: '출석으로 바꾸기: 박민수' });
		await fireEvent.click(button);
		expect(button.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(button);
		expect(api.changeAttendance).toHaveBeenCalledTimes(1);
	});

	it('바꾸지 못하면 서버의 안내를, 연결이 끊겼으면 무엇을 하면 되는지 보인다', async () => {
		api.changeAttendance.mockRejectedValueOnce(
			new ApiError(404, '명단에 없는 학생입니다. 명단을 새로 고친 뒤 다시 시도해 주세요.')
		);
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(within(rowOf('박민수')).getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		const notice = await screen.findByText('명단에 없는 학생입니다. 명단을 새로 고친 뒤 다시 시도해 주세요.');
		expect(notice.closest('[role="status"]')).not.toBeNull();
		api.changeAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await fireEvent.click(within(rowOf('박민수')).getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		await waitFor(() =>
			expect(screen.getByRole('status').textContent?.replace(/\s+/g, ' ').trim()).toBe(
				'박민수 학생의 출석을 바꾸지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.'
			)
		);
	});
});

describe('대기 중인 요청 (AC20)', () => {
	it('이 회차의 대기 요청이 학번, 이름, 사유, 시각과 함께 보이고 승인·거절할 수 있다', async () => {
		setup();
		const list = await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' });
		const item = within(list).getByText('박민수').closest('li') as HTMLElement;
		expect(item.textContent).toContain('20240003');
		expect(item.textContent).toContain('배터리가 없었습니다');
		expect(item.querySelector('time')?.getAttribute('datetime')).toBe('2026-03-04T05:05:00+00:00');
		await fireEvent.click(within(item).getByRole('button', { name: '승인: 박민수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledWith(7, 11, 'approve');
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
	});

	it('거절도 보낸다', async () => {
		setup();
		const list = await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' });
		await fireEvent.click(within(list).getByRole('button', { name: '거절: 박민수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledWith(7, 11, 'reject');
	});

	it('이미 처리된 요청이면 서버의 안내를 보이고 현황을 다시 받는다', async () => {
		api.decideAttendanceRequest.mockRejectedValue(new ApiError(409, '이미 처리한 요청입니다.'));
		setup();
		const list = await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' });
		await fireEvent.click(within(list).getByRole('button', { name: '승인: 박민수' }));
		expect(await screen.findByText('이미 처리한 요청입니다.')).toBeTruthy();
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
	});

	it('대기 요청이 없으면 목록이 없다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({ ...structuredClone(TABLE), pending: 0, requests: [] });
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		expect(screen.queryByRole('list', { name: '대기 중인 수기 출석 요청' })).toBeNull();
	});
});

describe('검증에서 더한 경우', () => {
	const statusText = () => screen.getByRole('status').textContent?.replace(/\s+/g, ' ').trim();
	function deferred<T>() {
		let resolve!: (v: T) => void;
		const promise = new Promise<T>((r) => (resolve = r));
		return { promise, resolve };
	}

	it('학번 길이가 달라도 숫자 순이다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({
			...structuredClone(TABLE),
			students: [
				row(1, '100', '가', 'absent', null),
				row(2, '9', '나', 'absent', null),
				row(3, '10', '다', 'absent', null)
			]
		});
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		expect(bodyRows().map((r) => cellsOf(r)[0])).toEqual(['9', '10', '100']);
	});

	it('교수가 출석으로 바꾼 학생(출처 manual)은 확인 없이 결석으로 바꾼다', async () => {
		api.fetchAttendanceTable.mockResolvedValue({
			...structuredClone(TABLE),
			students: [row(1, '1', '김철수', 'manual', 'manual', '2026-03-04T05:03:00+00:00')]
		});
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(screen.getByRole('button', { name: '결석으로 바꾸기: 김철수' }));
		expect(screen.queryByRole('alertdialog')).toBeNull();
		expect(api.changeAttendance).toHaveBeenCalledWith(7, 5, 1, 'absent');
	});

	it('바꾸기가 404·409로 거절되면 현황을 다시 받고, 서버 오류(5xx)면 다시 받지 않고 잠시 뒤 누르라고 한다', async () => {
		api.changeAttendance.mockRejectedValueOnce(new ApiError(409, '아직 수업하지 않은 회차입니다.'));
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
		expect(statusText()).toBe('아직 수업하지 않은 회차입니다.');
		api.changeAttendance.mockRejectedValueOnce(new ApiError(500, '서버에 문제가 있습니다.'));
		await fireEvent.click(screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		await waitFor(() => expect(statusText()).toBe('서버에 문제가 있습니다. 잠시 뒤 다시 눌러 주세요.'));
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2);
	});

	it('바꾼 뒤에는 다시 받기 전에 그 행부터 바뀐다', async () => {
		const later = deferred<Table>();
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		api.fetchAttendanceTable.mockReturnValueOnce(later.promise);
		api.changeAttendance.mockResolvedValueOnce({
			roster_entry_id: 3,
			status: 'manual',
			at: '2026-03-04T05:09:00+00:00',
			source: 'manual'
		});
		await fireEvent.click(screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		await waitFor(() => expect(cellsOf(rowOf('박민수'))[2]).toBe('출석 (수기)'));
		expect(screen.getByRole('button', { name: '결석으로 바꾸기: 박민수' })).toBeTruthy();
	});

	it('확인 창에서 바꾸지 못하면 창 안에 이유를 보이고 창은 그대로 둔다', async () => {
		api.changeAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(screen.getByRole('button', { name: '결석으로 바꾸기: 김철수' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '결석으로 바꾸기' }));
		expect(await within(dialog).findByText('김철수 학생의 출석을 바꾸지 못했습니다.')).toBeTruthy();
		expect(screen.getByRole('alertdialog')).toBeTruthy();
	});

	it('처리하는 동안 같은 요청을 다시 보내지 않는다', async () => {
		api.decideAttendanceRequest.mockReturnValue(new Promise(() => {}));
		setup();
		const list = await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' });
		const approve = within(list).getByRole('button', { name: '승인: 박민수' });
		await fireEvent.click(approve);
		expect(approve.getAttribute('aria-disabled')).toBe('true');
		await fireEvent.click(approve);
		await fireEvent.click(within(list).getByRole('button', { name: '거절: 박민수' }));
		expect(api.decideAttendanceRequest).toHaveBeenCalledTimes(1);
	});

	it('요청 처리 중 오류: 404는 다시 받고, 403은 안내만, 5xx는 잠시 뒤, 연결 끊김은 네트워크를 확인하라고 한다', async () => {
		setup();
		const approve = async () =>
			fireEvent.click(
				within(await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' })).getByRole('button', {
					name: '승인: 박민수'
				})
			);
		api.decideAttendanceRequest.mockRejectedValueOnce(new ApiError(404, '요청을 찾을 수 없습니다.'));
		await approve();
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
		expect(statusText()).toBe('요청을 찾을 수 없습니다.');
		api.decideAttendanceRequest.mockRejectedValueOnce(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		await approve();
		await waitFor(() => expect(statusText()).toBe('이 강좌에 대한 권한이 없습니다.'));
		api.decideAttendanceRequest.mockRejectedValueOnce(new ApiError(503, '서버에 문제가 있습니다.'));
		await approve();
		await waitFor(() => expect(statusText()).toBe('서버에 문제가 있습니다. 잠시 뒤 다시 눌러 주세요.'));
		api.decideAttendanceRequest.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await approve();
		await waitFor(() =>
			expect(statusText()).toBe('박민수 학생의 요청을 처리하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')
		);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2);
	});

	it('늦게 온 이전 응답이 새 현황을 덮지 않는다', async () => {
		const first = deferred<Table>();
		api.fetchAttendanceTable.mockReturnValueOnce(first.promise);
		setup();
		api.fetchAttendanceTable.mockResolvedValueOnce({ ...structuredClone(TABLE), present: 3 });
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		expect(await screen.findByText('출석 3 / 3')).toBeTruthy();
		first.resolve({ ...structuredClone(TABLE), present: 1 });
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.getByText('출석 3 / 3')).toBeTruthy();
	});

	it('불러오기에 실패한 뒤 다시 불러오기가 되면 실패 안내가 사라진다', async () => {
		api.fetchAttendanceTable.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		await screen.findByText('출석 현황을 불러오지 못했습니다.');
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await screen.findByRole('table', { name: '출석 현황' });
		expect(screen.queryByText('출석 현황을 불러오지 못했습니다.')).toBeNull();
	});

	it('불러오기가 서버에서 거절되면(403·404) 서버의 안내를 보인다', async () => {
		api.fetchAttendanceTable.mockRejectedValueOnce(new ApiError(404, '찾을 수 없는 회차입니다.'));
		setup();
		await waitFor(() => expect(statusText()).toBe('찾을 수 없는 회차입니다.'));
	});

	it('다시 불러오기를 누르면 지난 안내를 지우고, 그래도 실패하면 실패를 알린다', async () => {
		api.changeAttendance.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
		await waitFor(() => expect(statusText()).toContain('박민수 학생의 출석을 바꾸지 못했습니다.'));
		api.fetchAttendanceTable.mockRejectedValueOnce(new TypeError('Failed to fetch'));
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await waitFor(() => expect(statusText()).toContain('출석 현황을 불러오지 못했습니다.'));
		expect(screen.getByRole('table', { name: '출석 현황' })).toBeTruthy(); // 받아 둔 표는 그대로
	});

	it('바꾼 행이 거르기로 사라지면 초점이 같은 자리의 다음 행 버튼으로, 없으면 표 영역으로 간다', async () => {
		const base = structuredClone(TABLE);
		const absentBoth = { ...base, students: [row(1, '1', '가', 'absent', null), row(2, '2', '나', 'absent', null)] };
		api.fetchAttendanceTable.mockResolvedValue(absentBoth);
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^결석/));
		const first = screen.getByRole('button', { name: '출석으로 바꾸기: 가' });
		first.focus();
		api.fetchAttendanceTable.mockResolvedValue({
			...base,
			students: [row(1, '1', '가', 'manual', 'manual', '2026-03-04T05:03:00+00:00'), row(2, '2', '나', 'absent', null)]
		});
		await fireEvent.click(first);
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('출석으로 바꾸기: 나'));
		api.fetchAttendanceTable.mockResolvedValue({
			...base,
			students: [
				row(1, '1', '가', 'manual', 'manual', '2026-03-04T05:03:00+00:00'),
				row(2, '2', '나', 'manual', 'manual', '2026-03-04T05:04:00+00:00')
			]
		});
		await fireEvent.click(document.activeElement as HTMLElement);
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: '출석 현황 표' })));
	});

	it('요청을 처리하면 초점이 다음 요청의 승인으로, 마지막이면 다시 불러오기로 간다', async () => {
		const two = {
			...structuredClone(TABLE),
			requests: [
				{
					id: 11,
					roster_entry_id: 3,
					student_no: '20240003',
					name: '박민수',
					reason: '배터리가 없었습니다',
					created_at: '2026-03-04T05:05:00+00:00'
				},
				{
					id: 12,
					roster_entry_id: 2,
					student_no: '20240002',
					name: '이영희',
					reason: '늦었습니다',
					created_at: '2026-03-04T05:06:00+00:00'
				}
			]
		} as Table;
		api.fetchAttendanceTable.mockResolvedValue(two);
		setup();
		const list = await screen.findByRole('list', { name: '대기 중인 수기 출석 요청' });
		const approve = within(list).getByRole('button', { name: '승인: 박민수' });
		approve.focus();
		api.fetchAttendanceTable.mockResolvedValue({ ...two, requests: two.started ? [two.requests[1]] : [] } as Table);
		await fireEvent.click(approve);
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('승인: 이영희'));
		api.fetchAttendanceTable.mockResolvedValue({ ...two, requests: [] } as Table);
		await fireEvent.click(document.activeElement as HTMLElement);
		await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '다시 불러오기' })));
	});

	it('확인하고 바꾼 뒤 그 행이 거르기로 사라지면 초점이 같은 자리의 다음 행으로 간다', async () => {
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^출석/));
		const opener = screen.getByRole('button', { name: '결석으로 바꾸기: 김철수' });
		opener.focus();
		await fireEvent.click(opener);
		const dialog = await screen.findByRole('alertdialog');
		const after = structuredClone(TABLE);
		if (after.started)
			after.students = after.students.map((s) =>
				s.roster_entry_id === 1 ? { ...s, status: 'absent', at: null, source: 'manual' } : s
			);
		api.fetchAttendanceTable.mockResolvedValue(after);
		await fireEvent.click(within(dialog).getByRole('button', { name: '결석으로 바꾸기' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('결석으로 바꾸기: 이영희'));
	});

	it('회차 상태가 바뀌면 현황을 다시 받는다', async () => {
		const { rerender } = render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'scheduled' });
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1));
		await rerender({ classroomId: 7, sessionId: 5, status: 'scheduled' });
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1);
		await rerender({ classroomId: 7, sessionId: 5, status: 'live' });
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
	});

	const four = (status: 'absent' | 'present', source: 'code' | null) => ({
		...structuredClone(TABLE),
		requests: [],
		students: ['1', '2', '3', '4'].map((n, i) =>
			row(i + 1, n, `학생${n}`, status, source, status === 'absent' ? null : '2026-03-04T05:03:00+00:00')
		)
	});
	const without = (t: ReturnType<typeof four>, id: number) => ({
		...t,
		students: t.students.map((s) =>
			s.roster_entry_id === id
				? {
						...s,
						status: s.status === 'absent' ? ('manual' as const) : ('absent' as const),
						at: s.status === 'absent' ? '2026-03-04T05:09:00+00:00' : null,
						source: 'manual' as const
					}
				: s
		)
	});

	it('늦게 실패한 이전 불러오기가 새 현황 위에 실패를 띄우지 않는다', async () => {
		let reject!: (e: unknown) => void;
		api.fetchAttendanceTable.mockReturnValueOnce(new Promise((_, r) => (reject = r)));
		setup();
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await screen.findByRole('table', { name: '출석 현황' });
		reject(new TypeError('Failed to fetch'));
		await new Promise((r) => setTimeout(r, 0));
		expect(screen.queryByText('출석 현황을 불러오지 못했습니다.')).toBeNull();
	});

	it('가운데 행이 거르기로 사라지면 초점이 그 자리의 다음 행으로 간다', async () => {
		const t = four('absent', null);
		api.fetchAttendanceTable.mockResolvedValue(t);
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^결석/));
		const button = screen.getByRole('button', { name: '출석으로 바꾸기: 학생2' });
		button.focus();
		api.fetchAttendanceTable.mockResolvedValue(without(t, 2));
		await fireEvent.click(button);
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('출석으로 바꾸기: 학생3'));
	});

	it('확인하고 가운데 행이 거르기로 사라지면 같은 자리의 다음 행으로 간다', async () => {
		const t = four('present', 'code');
		api.fetchAttendanceTable.mockResolvedValue(t);
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^출석/));
		const button = screen.getByRole('button', { name: '결석으로 바꾸기: 학생2' });
		button.focus();
		await fireEvent.click(button);
		const dialog = await screen.findByRole('alertdialog');
		api.fetchAttendanceTable.mockResolvedValue(without(t, 2));
		await fireEvent.click(within(dialog).getByRole('button', { name: '결석으로 바꾸기' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('결석으로 바꾸기: 학생3'));
	});

	it('바꾸는 동안 다른 곳으로 옮긴 초점은 건드리지 않는다', async () => {
		const t = four('absent', null);
		api.fetchAttendanceTable.mockResolvedValue(t);
		let resolve!: (v: unknown) => void;
		api.changeAttendance.mockReturnValueOnce(new Promise((r) => (resolve = r)));
		setup();
		await screen.findByRole('table', { name: '출석 현황' });
		await fireEvent.click(filter(/^결석/));
		const button = screen.getByRole('button', { name: '출석으로 바꾸기: 학생1' });
		button.focus();
		await fireEvent.click(button);
		const reload = screen.getByRole('button', { name: '다시 불러오기' });
		reload.focus();
		api.fetchAttendanceTable.mockResolvedValue(without(t, 1));
		resolve({ roster_entry_id: 1, status: 'manual', at: '2026-03-04T05:09:00+00:00', source: 'manual' });
		await waitFor(() => expect(screen.queryByText('학생1')).toBeNull());
		await new Promise((r) => setTimeout(r, 0));
		expect(document.activeElement).toBe(reload);
	});
});

describe('수업 중 자동 갱신 (사용자 결정 2026-11-30)', () => {
	afterEach(() => {
		vi.useRealTimers();
		Object.defineProperty(document, 'hidden', { configurable: true, value: false });
	});
	const fake = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });

	it('진행 중인 회차는 10초마다 현황을 다시 받는다', async () => {
		fake();
		render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'live' });
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1));
		vi.advanceTimersByTime(9_999);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(1);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(10_000);
		expect(api.fetchAttendanceTable).toHaveBeenLastCalledWith(7, 5);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(3);
	});

	it('예정이거나 끝난 회차는 저절로 다시 받지 않는다', async () => {
		fake();
		for (const status of ['scheduled', 'ended', undefined]) {
			api.fetchAttendanceTable.mockClear();
			render(AttendanceTable, { classroomId: 7, sessionId: 5, status });
			vi.advanceTimersByTime(30_000);
			expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1);
			cleanup();
		}
	});

	it('수업이 끝나면 멈추고, 화면을 닫으면 멈춘다', async () => {
		fake();
		const { rerender, unmount } = render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'live' });
		await rerender({ classroomId: 7, sessionId: 5, status: 'ended' }); // 상태가 바뀌어 한 번 다시 받는다
		const after = api.fetchAttendanceTable.mock.calls.length;
		vi.advanceTimersByTime(30_000);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(after);
		await rerender({ classroomId: 7, sessionId: 5, status: 'live' });
		const live = api.fetchAttendanceTable.mock.calls.length;
		unmount();
		vi.advanceTimersByTime(30_000);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(live);
	});

	it('탭이 가려져 있으면 건너뛴다', async () => {
		fake();
		render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'live' });
		Object.defineProperty(document, 'hidden', { configurable: true, value: true });
		vi.advanceTimersByTime(30_000);
		expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(1);
	});

	it('저절로 다시 받을 때는 초점과 안내를 건드리지 않는다', async () => {
		fake();
		api.changeAttendance.mockRejectedValueOnce(new ApiError(422, '상태는 출석 또는 결석으로 골라 주세요.'));
		render(AttendanceTable, { classroomId: 7, sessionId: 5, status: 'live' });
		await screen.findByRole('table', { name: '출석 현황' });
		const button = screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' });
		button.focus();
		await fireEvent.click(button);
		await screen.findByText('상태는 출석 또는 결석으로 골라 주세요.');
		vi.advanceTimersByTime(10_000);
		await waitFor(() => expect(api.fetchAttendanceTable).toHaveBeenCalledTimes(2));
		expect(screen.getByText('상태는 출석 또는 결석으로 골라 주세요.')).toBeTruthy();
		expect(document.activeElement).toBe(screen.getByRole('button', { name: '출석으로 바꾸기: 박민수' }));
	});
});
