// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import AttendanceCodeStep from './AttendanceCodeStep.svelte';

const GUIDE = '교실 화면의 숫자 6자리를 입력하세요. 15초마다 바뀌니 보이는 숫자를 바로 입력하세요.';

function setup(onSubmit = vi.fn(async () => null as string | null)) {
	const view = render(AttendanceCodeStep, { classroom: '웹 프로그래밍 · 월수반', session: '3주차 1회차', onSubmit });
	return { onSubmit, view };
}
const input = () => screen.getByLabelText('출석코드 6자리') as HTMLInputElement;
const submit = () => screen.getByRole('button', { name: /출석하기|확인하는 중/ }) as HTMLButtonElement;

afterEach(cleanup);

describe('출석코드 단계 (AC10)', () => {
	it('안내 문구, 6자리 입력 칸, 출석하기, 수기 출석 요청 안내가 있다', () => {
		setup();
		expect(screen.getByRole('heading', { level: 1, name: '출석코드' })).toBeTruthy();
		expect(screen.getByText(GUIDE)).toBeTruthy();
		expect(input().getAttribute('inputmode')).toBe('numeric');
		expect(input().getAttribute('autocomplete')).toBe('off');
		expect(submit()).toBeTruthy();
		const help = screen.getByRole('region', { name: '코드를 넣을 수 없나요?' });
		expect(help.textContent).toContain('수기 출석');
		expect(document.body.textContent).toContain('3주차 1회차');
	});

	it('숫자만 6자리까지 받는다(붙여 넣은 공백·글자는 뺀다)', async () => {
		setup();
		await fireEvent.input(input(), { target: { value: '48 29a13 7' } });
		expect(input().value).toBe('482913');
	});

	it('6자리를 넣고 출석하기를 누르면 그 코드를 보낸다', async () => {
		const { onSubmit } = setup();
		await fireEvent.input(input(), { target: { value: '482913' } });
		await fireEvent.click(submit());
		expect(onSubmit).toHaveBeenCalledWith('482913');
	});

	it('Enter로도 보낸다', async () => {
		const { onSubmit } = setup();
		await fireEvent.input(input(), { target: { value: '482913' } });
		await fireEvent.submit(input().form!);
		expect(onSubmit).toHaveBeenCalledWith('482913');
	});

	it('6자리가 아니면 보내지 않고 무엇을 고치면 되는지 보인다', async () => {
		const { onSubmit } = setup();
		await fireEvent.input(input(), { target: { value: '4829' } });
		await fireEvent.click(submit());
		expect(onSubmit).not.toHaveBeenCalled();
		const error = screen.getByText('숫자 6자리를 모두 입력해 주세요.');
		expect(input().getAttribute('aria-invalid')).toBe('true');
		expect(input().getAttribute('aria-describedby')).toContain(error.id);
	});

	it('보내는 동안에는 다시 보내지 않는다', async () => {
		const onSubmit = vi.fn(() => new Promise<string | null>(() => {}));
		setup(onSubmit);
		await fireEvent.input(input(), { target: { value: '482913' } });
		await fireEvent.click(submit());
		expect(submit().textContent).toContain('확인하는 중…');
		await fireEvent.click(submit());
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it('서버가 거절하면 그 안내를 입력 칸 아래에 보인다', async () => {
		setup(vi.fn(async () => '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.'));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		const error = await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.');
		expect(input().getAttribute('aria-describedby')).toContain(error.id);
		expect(error.closest('[role="alert"]')).not.toBeNull();
	});

	it('다시 입력하면 지난 안내를 지운다', async () => {
		setup(vi.fn(async () => '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.'));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.');
		await fireEvent.input(input(), { target: { value: '1' } });
		await waitFor(() => expect(screen.queryByText(/코드가 맞지 않습니다/)).toBeNull());
	});

	it('입력 칸과 버튼은 44px 이상이다(C14)', () => {
		setup();
		expect(input().className).toContain('h-[72px]');
		expect(submit().className).toContain('btn-lg');
	});
});

describe('검증에서 더한 경우', () => {
	it('거절되거나 6자리가 아니면 입력 칸으로 초점을 돌린다', async () => {
		setup(vi.fn(async () => '코드가 맞지 않습니다.'));
		await fireEvent.input(input(), { target: { value: '12' } });
		await fireEvent.click(submit());
		expect(document.activeElement).toBe(input());
		submit().focus();
		await fireEvent.input(input(), { target: { value: '123456' } });
		await fireEvent.click(submit());
		await screen.findByText('코드가 맞지 않습니다.');
		expect(document.activeElement).toBe(input());
	});

	it('숫자가 아닌 글자를 치면 칸에서도 지운다', async () => {
		setup();
		await fireEvent.input(input(), { target: { value: '123' } });
		await fireEvent.input(input(), { target: { value: '123a' } });
		expect(input().value).toBe('123');
	});
});
