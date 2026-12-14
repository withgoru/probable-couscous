// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchClassrooms: vi.fn() }));
vi.mock('#lib/api.js', () => api);

import CourseSwitcher from './CourseSwitcher.svelte';

const course = (id: number, name: string, section: string | null, status: 'active' | 'archived') => ({
	id,
	name,
	section_name: section,
	status,
	student_count: 0,
	session_count: 0,
	created_at: ''
});
const LIST = {
	classrooms: [course(7, '자료구조', 'A분반', 'active'), course(8, '알고리즘', null, 'active'), course(9, '지난 학기', null, 'archived')],
	counts: { active: 2, archived: 1 }
};

beforeEach(() => {
	api.fetchClassrooms.mockReset();
	api.fetchClassrooms.mockResolvedValue(LIST);
});
afterEach(cleanup);

const mount = (current = false) => render(CourseSwitcher, { courseId: 7, label: '자료구조 · A분반', current });
const trigger = () => screen.getByRole('button', { name: /자료구조 · A분반/ });
async function open() {
	await fireEvent.keyDown(trigger(), { key: 'Enter' });
	return screen.findByRole('menu');
}

describe('강좌 바꾸기 (009 AC9)', () => {
	it('강좌 칸은 현재 강좌 이름이 보이는 버튼이고 처음에는 닫혀 있으며 목록을 부르지 않는다', () => {
		mount();
		expect(trigger().getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByRole('menu')).toBeNull();
		expect(api.fetchClassrooms).not.toHaveBeenCalled();
		expect(trigger().textContent).toContain('자료구조 · A분반');
	});

	it('열면 진행 중인 강좌만 보이고 보관된 강좌는 없다', async () => {
		mount();
		await open();
		await screen.findByRole('menuitem', { name: '알고리즘' });
		const names = screen.getAllByRole('menuitem').map((i) => i.textContent?.trim());
		expect(names).toEqual(['자료구조 · A분반', '알고리즘', '새 강좌 만들기']);
		expect(screen.queryByText('지난 학기')).toBeNull();
	});

	it('강좌 항목은 그 강좌의 회차 탭으로 가는 링크이고, 현재 강좌는 현재 위치로 알린다', async () => {
		mount();
		await open();
		const other = await screen.findByRole('menuitem', { name: '알고리즘' });
		expect(other.tagName).toBe('A');
		expect(other.getAttribute('href')).toBe('/courses/8/sessions');
		const current = screen.getByRole('menuitem', { name: '자료구조 · A분반' });
		expect(current.getAttribute('href')).toBe('/courses/7/sessions');
		expect(current.getAttribute('aria-current')).toBe('true');
		expect(other.getAttribute('aria-current')).toBeNull();
	});

	it('맨 아래에 새 강좌 만들기가 있다', async () => {
		mount();
		await open();
		await screen.findByRole('menuitem', { name: '알고리즘' });
		const items = screen.getAllByRole('menuitem');
		const last = items[items.length - 1];
		expect(last.textContent?.trim()).toBe('새 강좌 만들기');
		expect(last.tagName).toBe('A');
		expect(last.getAttribute('href')).toBe('/courses?new=1');
	});

	it('열 때마다 목록을 한 번만 불러온다 (열린 동안 다시 부르지 않는다)', async () => {
		mount();
		await open();
		await screen.findByRole('menuitem', { name: '알고리즘' });
		expect(api.fetchClassrooms).toHaveBeenCalledTimes(1);
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		await open();
		await screen.findByRole('menuitem', { name: '알고리즘' });
		expect(api.fetchClassrooms).toHaveBeenCalledTimes(2);
	});

	it('불러오는 동안 안내하고, 실패하면 이유와 해결 방법을 알리되 새 강좌 만들기는 남긴다', async () => {
		let reject!: (e: Error) => void;
		api.fetchClassrooms.mockReturnValue(new Promise((_, r) => (reject = r)));
		mount();
		const menu = await open();
		expect(within(menu).getByText('강좌 목록을 불러오는 중입니다.')).toBeTruthy();
		reject(new Error('network'));
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('강좌 목록을 불러오지 못했습니다');
		expect(alert.textContent).toContain('다시 열어');
		expect(screen.getByRole('menuitem', { name: '새 강좌 만들기' })).toBeTruthy();
	});

	it('키보드로 열고 Esc로 닫으면 초점이 강좌 칸으로 돌아온다', async () => {
		mount();
		trigger().focus();
		await open();
		await fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
		await waitFor(() => expect(document.activeElement).toBe(trigger()));
	});

	it('지금 화면이 강좌 칸이면 현재 위치로 알린다', () => {
		mount(true);
		expect(trigger().getAttribute('aria-current')).toBe('page');
	});

	it('강좌 칸은 높이 44px 이상을 정의한 클래스를 쓴다 (C14)', () => {
		mount();
		expect(trigger().className).toContain('min-h-11');
	});
});
