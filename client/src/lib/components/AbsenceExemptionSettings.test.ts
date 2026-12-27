// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ setAbsenceExemption: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError } from '#lib/api.js';
import AbsenceExemptionSettings from './AbsenceExemptionSettings.svelte';

beforeEach(() => {
	api.setAbsenceExemption.mockReset();
});
afterEach(cleanup);

describe('결석 자동 면제 횟수 카드 (008 T029, AC24~AC26·AC34)', () => {
	it('기본값 2와 보이는 이름표·안내·저장 버튼을 보여 주고 저장하면 "저장했습니다."를 보인다', async () => {
		api.setAbsenceExemption.mockResolvedValue(4);
		render(AbsenceExemptionSettings, { classroomId: 7, limit: undefined });

		const input = screen.getByLabelText('면제 횟수 (0~100)') as HTMLInputElement;
		expect(input.value).toBe('2');
		expect(input.className).toContain('w-full');
		expect(input.className).toContain('min-h-11');
		expect(screen.getByText('결석 수에서 이 횟수만큼은 참여 점수에서 결석으로 치지 않습니다. 이미 지난 회차에도 적용됩니다.')).toBeTruthy();

		await fireEvent.input(input, { target: { value: '4' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(api.setAbsenceExemption).toHaveBeenCalledWith(7, 4));
		expect(await screen.findByText('저장했습니다.')).toBeTruthy();
	});

	it('0~100 정수가 아닌 값은 요청하지 않고 입력 칸 옆에 오류를 보인다', async () => {
		render(AbsenceExemptionSettings, { classroomId: 7, limit: 2 });
		const input = screen.getByLabelText('면제 횟수 (0~100)');
		for (const bad of ['', '-1', '101', '2.5', 'abc']) {
			await fireEvent.input(input, { target: { value: bad } });
			await fireEvent.click(screen.getByRole('button', { name: '저장' }));
			expect(screen.getByText('0 이상 100 이하의 정수로 입력해 주세요.')).toBeTruthy();
			expect(input.getAttribute('aria-invalid')).toBe('true');
		}
		expect(api.setAbsenceExemption).not.toHaveBeenCalled();
	});

	it('서버 422 문구를 입력 칸 옆에 보이고 네트워크 실패 시 이전 값을 유지한다', async () => {
		api.setAbsenceExemption
			.mockRejectedValueOnce(new ApiError(422, '0 이상 100 이하의 정수로 입력해 주세요.'))
			.mockRejectedValueOnce(new TypeError('offline'));
		render(AbsenceExemptionSettings, { classroomId: 7, limit: 3 });
		const input = screen.getByLabelText('면제 횟수 (0~100)') as HTMLInputElement;

		await fireEvent.input(input, { target: { value: '5' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(await screen.findByText('0 이상 100 이하의 정수로 입력해 주세요.')).toBeTruthy();

		await fireEvent.input(input, { target: { value: '6' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(await screen.findByText('저장하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
		expect(input.value).toBe('3');
	});

	it('서버 500은 서버 문구 대신 저장 실패 안내를 보이고 이전 값을 유지한다', async () => {
		api.setAbsenceExemption.mockRejectedValue(new ApiError(500, 'Internal Server Error'));
		render(AbsenceExemptionSettings, { classroomId: 7, limit: 3 });
		const input = screen.getByLabelText('면제 횟수 (0~100)') as HTMLInputElement;
		await fireEvent.input(input, { target: { value: '5' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		expect(await screen.findByText('저장하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.')).toBeTruthy();
		expect(screen.queryByText('Internal Server Error')).toBeNull();
		expect(input.value).toBe('3');
	});

	it('보관된 강좌에서도 안내 문구를 보이고 값을 바꿀 수 있다', async () => {
		api.setAbsenceExemption.mockResolvedValue(1);
		render(AbsenceExemptionSettings, { classroomId: 7, limit: 2, archived: true });
		expect(
			screen.getByText('보관된 강좌입니다. 값을 바꾸면 이 강좌의 참여 점수와 이후 받는 CSV, 새 학기 복제에 반영됩니다.')
		).toBeTruthy();
		await fireEvent.input(screen.getByLabelText('면제 횟수 (0~100)'), { target: { value: '1' } });
		await fireEvent.click(screen.getByRole('button', { name: '저장' }));
		await waitFor(() => expect(api.setAbsenceExemption).toHaveBeenCalledWith(7, 1));
		expect(await screen.findByText('저장했습니다.')).toBeTruthy();
	});
});
