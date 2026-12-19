// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SavedNoticeHost from './SavedNoticeHost.test.svelte';

const host = () => screen.getByTestId('host');
const status = () => screen.getByRole('status');
const flush = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve(); // 가짜 시계에서는 vi.waitFor를 쓰지 않는다
};

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('SavedNotice (002 AC52)', () => {
	it('처음에는 role=status 빈 영역만 있고 글이 없다', () => {
		render(SavedNoticeHost);
		expect(status().textContent?.trim()).toBe('');
		expect(host().textContent).not.toContain('저장되었습니다.');
	});

	it('show하면 글이 보이고 4초 뒤에 사라지되 영역은 남는다', async () => {
		render(SavedNoticeHost);
		const region = status();
		(screen.getByRole('button', { name: 'show' }) as HTMLButtonElement).click();
		await flush();
		expect(region.textContent).toContain('저장되었습니다.');
		expect(region.querySelector('svg')).toBeTruthy();
		vi.advanceTimersByTime(3_999);
		await flush();
		expect(region.textContent).toContain('저장되었습니다.');
		vi.advanceTimersByTime(1);
		await flush();
		expect(region.textContent?.trim()).toBe('');
		expect(screen.getByRole('status')).toBe(region);
	});

	it('보이는 동안 다시 show하면 4초를 다시 센다', async () => {
		render(SavedNoticeHost);
		const show = screen.getByRole('button', { name: 'show' }) as HTMLButtonElement;
		show.click();
		await flush();
		vi.advanceTimersByTime(3_000);
		show.click();
		await flush();
		expect(status().textContent).toContain('저장되었습니다.');
		vi.advanceTimersByTime(3_000);
		await flush();
		expect(status().textContent).toContain('저장되었습니다.');
		vi.advanceTimersByTime(1_000);
		await flush();
		expect(status().textContent?.trim()).toBe('');
	});

	it('clear하면 바로 사라진다', async () => {
		render(SavedNoticeHost);
		(screen.getByRole('button', { name: 'show' }) as HTMLButtonElement).click();
		await flush();
		(screen.getByRole('button', { name: 'clear' }) as HTMLButtonElement).click();
		await flush();
		expect(status().textContent?.trim()).toBe('');
	});

	it('없어질 때 시간 재기를 치운다', async () => {
		render(SavedNoticeHost);
		(screen.getByRole('button', { name: 'show' }) as HTMLButtonElement).click();
		await flush();
		cleanup();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('show 직후 바로 clear하면 영역이 비어 있다', async () => {
		render(SavedNoticeHost);
		const show = screen.getByRole('button', { name: 'show' }) as HTMLButtonElement;
		const clear = screen.getByRole('button', { name: 'clear' }) as HTMLButtonElement;
		show.click();
		clear.click();
		await flush();
		expect(status().textContent?.trim()).toBe('');
		expect(vi.getTimerCount()).toBe(0);
	});

	it('show를 연달아 두 번 불러도 시간 재기는 하나다', async () => {
		render(SavedNoticeHost);
		const show = screen.getByRole('button', { name: 'show' }) as HTMLButtonElement;
		show.click();
		show.click();
		await flush();
		expect(vi.getTimerCount()).toBe(1);
	});

	it('없어진 뒤에는 늦게 끝난 show가 시간 재기를 만들지 않는다', async () => {
		render(SavedNoticeHost);
		(screen.getByRole('button', { name: 'show' }) as HTMLButtonElement).click();
		cleanup();
		await flush();
		expect(vi.getTimerCount()).toBe(0);
	});
});
