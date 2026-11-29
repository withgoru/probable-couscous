// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ requestAttendance: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	requestAttendance: api.requestAttendance
}));

import { ApiError } from '#lib/api.js';
import AttendanceRequestDialog from './AttendanceRequestDialog.svelte';

function setup() {
	const onSent = vi.fn();
	const onClose = vi.fn();
	const onStale = vi.fn();
	render(AttendanceRequestDialog, { classroomId: 7, sessionId: 5, onSent, onClose, onStale });
	return { onSent, onClose, onStale };
}
const reason = () => screen.getByLabelText('사유') as HTMLTextAreaElement;
const send = () => screen.getByRole('button', { name: /요청 보내기|보내는 중/ }) as HTMLButtonElement;
async function type(text: string) {
	await fireEvent.input(reason(), { target: { value: text } });
}

beforeEach(() => {
	api.requestAttendance.mockReset();
	api.requestAttendance.mockResolvedValue({ id: 3, request: 'pending' });
});
afterEach(cleanup);

describe('수기 출석 요청 대화상자 (AC17)', () => {
	it('제목, 사유 칸(예시), 남은 글자 수, 요청 보내기와 취소가 있다', async () => {
		setup();
		const dialog = await screen.findByRole('dialog', { name: '수기 출석 요청' });
		expect(reason().getAttribute('placeholder')).toContain('휴대폰 배터리가 없었습니다');
		expect(reason().getAttribute('maxlength')).toBeNull(); // 막지 않고 넘친 만큼 보인다(앞뒤 공백 때문에 몰래 잘리지 않게)
		expect(dialog.textContent).toContain('200자 남음');
		expect(send()).toBeTruthy();
		expect(screen.getByRole('button', { name: '취소' })).toBeTruthy();
		expect(document.activeElement).toBe(reason()); // 열면 사유 칸에서 바로 쓴다
	});

	it('쓰면 남은 글자 수가 줄어든다(앞뒤 공백은 세지 않는다)', async () => {
		setup();
		await type('  배터리  ');
		expect(screen.getByText('197자 남음')).toBeTruthy();
	});

	it('사유가 비었으면 보내지 않고 무엇을 고치면 되는지 보인다', async () => {
		setup();
		await type('   ');
		await fireEvent.click(send());
		expect(api.requestAttendance).not.toHaveBeenCalled();
		const error = screen.getByText('사유를 1~200자로 적어 주세요.');
		expect(reason().getAttribute('aria-invalid')).toBe('true');
		expect(reason().getAttribute('aria-describedby')).toContain(error.id);
		expect(document.activeElement).toBe(reason());
	});

	it('보내면 이 회차로 사유를 보내고 보냈다고 알린다', async () => {
		const { onSent } = setup();
		await type('휴대폰 배터리가 없었습니다');
		await fireEvent.click(send());
		expect(api.requestAttendance).toHaveBeenCalledWith(7, 5, '휴대폰 배터리가 없었습니다');
		await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
	});

	it('보내는 동안에는 다시 보내지 않는다', async () => {
		api.requestAttendance.mockReturnValue(new Promise(() => {}));
		setup();
		await type('배터리');
		await fireEvent.click(send());
		expect(send().textContent).toContain('보내는 중…');
		await fireEvent.click(send());
		expect(api.requestAttendance).toHaveBeenCalledTimes(1);
	});

	it('이미 보냈거나 이미 출석했으면 서버의 안내를 보이고 수업 상태를 다시 받는다', async () => {
		api.requestAttendance.mockRejectedValue(
			new ApiError(409, '이미 요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.')
		);
		const { onStale, onSent } = setup();
		await type('배터리');
		await fireEvent.click(send());
		expect(await screen.findByText('이미 요청을 보냈습니다. 교수님이 확인하면 출석 처리됩니다.')).toBeTruthy();
		expect(onStale).toHaveBeenCalledTimes(1);
		expect(onSent).not.toHaveBeenCalled();
	});

	it('연결이 끊겨 실패하면 쓴 사유를 그대로 두고 다시 누르라고 한다', async () => {
		api.requestAttendance.mockRejectedValue(new TypeError('Failed to fetch'));
		const { onStale } = setup();
		await type('휴대폰 배터리가 없었습니다');
		await fireEvent.click(send());
		expect(
			await screen.findByText('요청을 보내지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')
		).toBeTruthy();
		expect(reason().value).toBe('휴대폰 배터리가 없었습니다');
		expect(onStale).not.toHaveBeenCalled();
	});

	it('안내는 알림 자리에 있다', async () => {
		api.requestAttendance.mockRejectedValue(new ApiError(409, '수업이 진행 중일 때만 수기 출석을 요청할 수 있습니다.'));
		setup();
		await type('배터리');
		await fireEvent.click(send());
		const notice = await screen.findByText('수업이 진행 중일 때만 수기 출석을 요청할 수 있습니다.');
		expect(notice.closest('[role="alert"]')).not.toBeNull();
	});

	it('취소하면 보내지 않고 닫는다', async () => {
		const { onClose } = setup();
		await type('배터리');
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		expect(onClose).toHaveBeenCalled();
		expect(api.requestAttendance).not.toHaveBeenCalled();
	});
});

describe('검증에서 더한 경우', () => {
	it('200자를 넘으면 넘친 글자 수를 보이고 보내지 않는다(앞뒤 공백은 세지 않는다)', async () => {
		setup();
		await type(' ' + '가'.repeat(203) + ' ');
		expect(screen.getByText('3자 넘었습니다')).toBeTruthy();
		await fireEvent.click(send());
		expect(api.requestAttendance).not.toHaveBeenCalled();
		expect(screen.getByText('사유를 1~200자로 적어 주세요.')).toBeTruthy();
		cleanup();
		setup();
		await type('  ' + '가'.repeat(200) + '  ');
		expect(screen.getByText('0자 남음')).toBeTruthy();
		await fireEvent.click(send());
		expect(api.requestAttendance).toHaveBeenCalledWith(7, 5, '가'.repeat(200));
	});

	it('사유가 비었으면 버튼에 있던 초점을 사유 칸으로 돌린다', async () => {
		setup();
		send().focus();
		await fireEvent.click(send());
		expect(document.activeElement).toBe(reason());
	});

	it('409가 아닌 거절(403, 422)은 안내만 보이고 수업 상태를 다시 받지 않는다', async () => {
		api.requestAttendance.mockRejectedValueOnce(new ApiError(422, '사유를 1~200자로 적어 주세요.'));
		const { onStale } = setup();
		await type('배터리');
		await fireEvent.click(send());
		await screen.findByText('사유를 1~200자로 적어 주세요.');
		expect(reason().getAttribute('aria-invalid')).toBe('true');
		api.requestAttendance.mockRejectedValueOnce(
			new ApiError(403, '이 강좌에 입장한 학생만 출석할 수 있습니다. 강좌 링크를 다시 열어 입장해 주세요.')
		);
		await type('배터리');
		await fireEvent.click(send());
		await screen.findByText(/이 강좌에 입장한 학생만/);
		expect(onStale).not.toHaveBeenCalled();
	});

	it('보내는 동안에는 Escape로 닫히지 않는다', async () => {
		api.requestAttendance.mockReturnValue(new Promise(() => {}));
		const { onClose } = setup();
		await type('배터리');
		await fireEvent.click(send());
		await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		expect(onClose).not.toHaveBeenCalled();
		expect(screen.getByRole('dialog', { name: '수기 출석 요청' })).toBeTruthy();
	});

	it('보내지 않을 때는 Escape로 닫는다', async () => {
		const { onClose } = setup();
		await screen.findByRole('dialog');
		await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});
});
