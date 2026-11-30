// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AttendanceCodeStep, { type StepOutcome } from './AttendanceCodeStep.svelte';

const GUIDE = '교실 화면의 숫자 6자리를 입력하세요. 15초마다 바뀌니 보이는 숫자를 바로 입력하세요.';

function setup(onSubmit = vi.fn(async (_code: string) => null as StepOutcome | null)) {
	const view = render(AttendanceCodeStep, { classroom: '웹 프로그래밍 · 월수반', session: '3주차 1회차', onSubmit });
	return { onSubmit, view };
}
const input = () => screen.getByLabelText('출석코드 6자리') as HTMLInputElement;
const submit = () => screen.getByRole('button', { name: /출석하기|확인하는 중/ }) as HTMLButtonElement;

afterEach(cleanup);

describe('출석코드 단계 (AC10)', () => {
	it('안내 문구, 6자리 입력 칸, 출석하기, 수기 출석 요청 안내가 있다', () => {
		render(AttendanceCodeStep, {
			classroom: '웹 프로그래밍 · 월수반',
			session: '3주차 1회차',
			onSubmit: vi.fn(async () => null),
			onRequest: vi.fn()
		});
		expect(screen.getByRole('heading', { level: 1, name: '출석코드' })).toBeTruthy();
		expect(screen.getByText(GUIDE)).toBeTruthy();
		expect(input().getAttribute('inputmode')).toBe('numeric');
		expect(input().getAttribute('autocomplete')).toBe('off'); // 일회용 코드 제안(입장 인증 코드)을 끈다(plan C14, T027 결정)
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
		const onSubmit = vi.fn(() => new Promise<StepOutcome | null>(() => {}));
		setup(onSubmit);
		await fireEvent.input(input(), { target: { value: '482913' } });
		await fireEvent.click(submit());
		expect(submit().textContent).toContain('확인하는 중…');
		await fireEvent.click(submit());
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it('서버가 거절하면 그 안내를 입력 칸 아래에 보인다', async () => {
		setup(vi.fn(async () => ({ message: '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.' })));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		const error = await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.');
		expect(input().getAttribute('aria-describedby')).toContain(error.id);
		expect(error.closest('[role="alert"]')).not.toBeNull();
	});

	it('다시 입력하면 지난 안내를 지운다', async () => {
		setup(vi.fn(async () => ({ message: '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.' })));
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
		setup(vi.fn(async () => ({ message: '코드가 맞지 않습니다.' })));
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

describe('코드 입력 결과 (AC13, T021)', () => {
	it('틀렸다고 하면 안내를 보이고 입력 칸을 비운다', async () => {
		setup(
			vi.fn(async () => ({ message: '코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.', clear: true }))
		);
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		await screen.findByText('코드가 맞지 않습니다. 교실 화면의 숫자를 다시 확인해 주세요.');
		expect(input().value).toBe('');
		expect(document.activeElement).toBe(input());
	});

	it('연결 실패처럼 비우라고 하지 않으면 숫자를 남긴다', async () => {
		setup(vi.fn(async () => ({ message: '출석하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.' })));
		await fireEvent.input(input(), { target: { value: '482913' } });
		await fireEvent.click(submit());
		await screen.findByText(/출석하지 못했습니다/);
		expect(input().value).toBe('482913');
	});

	describe('막힘', () => {
		beforeEach(() =>
			vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
		);
		afterEach(() => vi.useRealTimers());

		it('막히면 남은 초를 세며 보이고, 그동안 입력하거나 보낼 수 없다', async () => {
			const { onSubmit } = setup(
				vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', clear: true, lockSeconds: 3 }))
			);
			await fireEvent.input(input(), { target: { value: '000000' } });
			await fireEvent.click(submit());
			expect(await screen.findByText('잠시 뒤에 다시 입력해 주세요. (3초)')).toBeTruthy();
			expect(input().disabled).toBe(true);
			expect(submit().getAttribute('aria-disabled')).toBe('true');
			await act(() => vi.advanceTimersByTimeAsync(1_000));
			expect(screen.getByText('잠시 뒤에 다시 입력해 주세요. (2초)')).toBeTruthy();
			await fireEvent.submit(input().form!);
			expect(onSubmit).toHaveBeenCalledTimes(1);
			await act(() => vi.advanceTimersByTimeAsync(2_000));
			expect(screen.queryByText(/잠시 뒤에 다시 입력해 주세요/)).toBeNull();
			expect(input().disabled).toBe(false);
			expect(document.activeElement).toBe(input()); // 풀리면 바로 입력할 수 있게
		});

		it('남은 초는 화면 낭독기가 매초 읽지 않는다(처음 한 번만 알린다)', async () => {
			setup(vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', clear: true, lockSeconds: 3 })));
			await fireEvent.input(input(), { target: { value: '000000' } });
			await fireEvent.click(submit());
			const alert = document.querySelector('[role="alert"]') as HTMLElement;
			expect(alert.textContent).toContain('잠시 뒤에 다시 입력해 주세요.');
			await act(() => vi.advanceTimersByTimeAsync(1_000));
			expect(alert.textContent).not.toContain('(2초)'); // 알림 자리의 글은 그대로, 세는 숫자는 알림 밖에
			expect(screen.getByText('잠시 뒤에 다시 입력해 주세요. (2초)').closest('[role="alert"]')).toBeNull();
		});
	});
});

describe('막힘: 검증에서 더한 경우', () => {
	beforeEach(() =>
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
	);
	afterEach(() => vi.useRealTimers());

	it('알림 자리의 글은 막힌 동안 바뀌지 않고, 마지막 1초까지 막혀 있다', async () => {
		setup(vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', clear: true, lockSeconds: 3 })));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		const alert = document.querySelector('[role="alert"]') as HTMLElement;
		const first = alert.textContent;
		await act(() => vi.advanceTimersByTimeAsync(2_000));
		expect(alert.textContent).toBe(first);
		expect(screen.getByText('잠시 뒤에 다시 입력해 주세요. (1초)')).toBeTruthy();
		expect(input().disabled).toBe(true);
	});

	it('0초 막힘은 막지 않는다', async () => {
		setup(vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (0초)', clear: true, lockSeconds: 0 })));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		await screen.findByText(/잠시 뒤에 다시 입력해 주세요/);
		expect(input().disabled).toBe(false);
	});

	it('막힌 동안에는 비우지 않은 숫자가 있어도 보내지 않는다', async () => {
		const { onSubmit } = setup(vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', lockSeconds: 3 })));
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		await screen.findByText('잠시 뒤에 다시 입력해 주세요. (3초)');
		await fireEvent.submit(input().form!);
		expect(onSubmit).toHaveBeenCalledTimes(1);
	});

	it('입력 칸에서 Enter로 보냈다가 막히면 초점을 출석하기 버튼으로 옮긴다', async () => {
		setup(vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', clear: true, lockSeconds: 3 })));
		await fireEvent.input(input(), { target: { value: '000000' } });
		input().focus();
		await fireEvent.submit(input().form!);
		await screen.findByText('잠시 뒤에 다시 입력해 주세요. (3초)');
		await waitFor(() => expect(document.activeElement).toBe(submit()));
	});

	it('막힌 채 화면을 떠나도 남은 타이머가 아무것도 바꾸지 않는다', async () => {
		const { view } = setup(
			vi.fn(async () => ({ message: '잠시 뒤에 다시 입력해 주세요. (3초)', clear: true, lockSeconds: 3 }))
		);
		await fireEvent.input(input(), { target: { value: '000000' } });
		await fireEvent.click(submit());
		await screen.findByText('잠시 뒤에 다시 입력해 주세요. (3초)');
		view.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('수기 출석 요청 안내 (T022)', () => {
	it('요청할 수 있으면 안내와 수기 출석 요청 보내기가 있고, 누르면 그 버튼을 알린다', async () => {
		const onRequest = vi.fn();
		render(AttendanceCodeStep, { classroom: 'c', session: 's', onSubmit: vi.fn(async () => null), onRequest });
		const button = screen.getByRole('button', { name: '수기 출석 요청 보내기' });
		await fireEvent.click(button);
		expect(onRequest).toHaveBeenCalledWith(button);
	});

	it('요청할 수 없으면(보냈음, 거절됨) 안내 카드가 없다', () => {
		setup();
		expect(screen.queryByRole('region', { name: '코드를 넣을 수 없나요?' })).toBeNull();
		expect(document.body.textContent).not.toContain('수기 출석을 요청할 수 있습니다');
	});
});
