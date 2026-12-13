// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/svelte';
import { fireEvent } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ beforeNavigate: vi.fn(), invalidate: vi.fn(() => Promise.resolve()), goto: vi.fn(() => Promise.resolve()) }));
const api = vi.hoisted(() => ({ createClassroom: vi.fn() }));
vi.mock('$app/navigation', () => nav);
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), createClassroom: api.createClassroom }));

import MyPage from './+page.svelte';

const item = (id: number, name: string, section: string | null, students: number) => ({
	id, name, section_name: section, status: 'active' as const, student_count: students, session_count: 0,
	created_at: '2026-03-01T09:00:00+00:00'
});
const DATA = {
	github_id: 101,
	login: 'kim',
	counts: { active: 2, archived: 3 },
	active_students: 93,
	active_classrooms: [item(3, '데이터베이스', '수요반', 55), item(2, '웹 프로그래밍', null, 38)]
};
const show = (data = DATA) => render(MyPage, { params: {}, data: { ...data, me: null } });
beforeEach(() => {
	nav.invalidate.mockClear();
	api.createClassroom.mockReset();
});
afterEach(cleanup);

// 통계 카드는 이름표와 숫자가 한 카드 안에 있어야 한다(다른 카드의 숫자와 헷갈리지 않게)
const stat = (label: string) => {
	const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-stat]'));
	const el = cards.find((c) => c.textContent?.includes(label));
	expect(el, `${label} 통계 카드`).toBeTruthy();
	return within(el!);
};

describe('마이페이지 (AC49)', () => {
	it('제목과 페이지 제목이 있다', () => {
		show();
		expect(screen.getByRole('heading', { level: 1, name: '마이페이지' })).toBeTruthy();
		expect(document.title).toContain('마이페이지');
	});

	it('@GitHub 계정과 로그인 방식이 보인다', () => {
		show();
		expect(screen.getByText('@kim')).toBeTruthy();
		expect(screen.getByText('GitHub 계정으로 로그인됨')).toBeTruthy();
	});

	it('진행 중 강좌 수, 보관된 강좌 수, 진행 중 수강생 합계가 보인다', () => {
		show();
		expect(stat('진행 중 강좌').getByText('2')).toBeTruthy();
		expect(stat('보관된 강좌').getByText('3')).toBeTruthy();
		expect(stat('진행 중 수강생').getByText('93')).toBeTruthy();
	});

	it('0도 0으로 보인다', () => {
		show({ ...DATA, counts: { active: 0, archived: 0 }, active_students: 0, active_classrooms: [] });
		expect(stat('진행 중 강좌').getByText('0')).toBeTruthy();
		expect(stat('보관된 강좌').getByText('0')).toBeTruthy();
		expect(stat('진행 중 수강생').getByText('0')).toBeTruthy();
	});

	it('진행 중 강좌마다 이름, 분반, 수강생 수, 열기가 있고 열기는 그 강좌로 간다', () => {
		show();
		const items = screen.getAllByRole('listitem');
		expect(items).toHaveLength(2);
		const first = within(items[0]);
		expect(first.getByText('데이터베이스')).toBeTruthy();
		expect(first.getByText('수요반')).toBeTruthy();
		expect(first.getByText(/55명/)).toBeTruthy();
		expect(first.getByRole('link', { name: /^열기/ }).getAttribute('href')).toBe('/courses/3');
		const second = within(items[1]);
		expect(second.getByText('분반 없음')).toBeTruthy();
		expect(second.getByRole('link', { name: /^열기/ }).getAttribute('href')).toBe('/courses/2');
	});

	it('열기 링크는 어느 강좌의 것인지 이름에 들어 있다', () => {
		show();
		const names = screen.getAllByRole('link', { name: /^열기/ }).map((a) => a.getAttribute('aria-label'));
		expect(names).toEqual(['열기: 데이터베이스 (수요반)', '열기: 웹 프로그래밍']);
	});

	it('진행 중 강좌가 없으면 "아직 강좌가 없습니다."와 큰 첫 강좌 만들기가 보인다 (AC8)', async () => {
		show({ ...DATA, counts: { active: 0, archived: 3 }, active_students: 0, active_classrooms: [] });
		expect(screen.queryAllByRole('listitem')).toHaveLength(0);
		expect(screen.getByText('아직 강좌가 없습니다.')).toBeTruthy();
		const first = screen.getByRole('button', { name: '첫 강좌 만들기' });
		expect(first.className).toContain('btn-lg');
		await fireEvent.click(first);
		expect(screen.getByRole('heading', { name: '새 강좌 만들기' })).toBeTruthy();
	});

	it('강좌가 있으면 첫 강좌 만들기는 없다', () => {
		show();
		expect(screen.queryByRole('button', { name: '첫 강좌 만들기' })).toBeNull();
	});
});

describe('마이페이지에서 새 강좌 만들기 (AC7)', () => {
	const open = async () => {
		show();
		await fireEvent.click(screen.getByRole('button', { name: '새 강좌 만들기' }));
	};

	it('새 강좌 만들기를 누르면 강좌 이름과 분반 이름(선택) 폼이 열린다', async () => {
		await open();
		expect(screen.getByRole('heading', { name: '새 강좌 만들기' })).toBeTruthy();
		expect(screen.getByLabelText('강좌 이름')).toBeTruthy();
		expect(screen.getByLabelText('분반 이름 (선택)')).toBeTruthy();
	});

	it('만들면 서버에 보내고 목록을 다시 불러온 뒤 "강좌를 만들었습니다: 이름"을 알린다', async () => {
		api.createClassroom.mockResolvedValue(item(9, '알고리즘', '월수반', 0));
		await open();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '알고리즘' } });
		await fireEvent.input(screen.getByLabelText('분반 이름 (선택)'), { target: { value: '월수반' } });
		await fireEvent.click(screen.getByRole('button', { name: '만들기' }));
		await waitFor(() => expect(screen.getByText('강좌를 만들었습니다: 알고리즘')).toBeTruthy());
		expect(api.createClassroom).toHaveBeenCalledWith({ name: '알고리즘', section_name: '월수반' });
		expect(nav.invalidate).toHaveBeenCalledWith('app:classrooms');
		expect(screen.queryByRole('heading', { name: '새 강좌 만들기' })).toBeNull();
	});

	it('다시 불러온 데이터에서 새 강좌가 진행 중 목록 맨 앞에 있다', async () => {
		const { rerender } = show();
		rerender({ params: {}, data: { ...DATA, me: null, active_classrooms: [item(9, '알고리즘', null, 0), ...DATA.active_classrooms] } });
		const first = screen.getAllByRole('listitem')[0];
		expect(within(first).getByText('알고리즘')).toBeTruthy();
	});

	it('입력 중에 나가려 하면 입력 보호 확인이 나온다', async () => {
		await open();
		const navigate = nav.beforeNavigate.mock.calls.at(-1)![0] as (n: unknown) => void;
		const cancel = vi.fn();
		const attempt = () => navigate({ cancel, to: { url: new URL('http://localhost/courses') }, type: 'link', willUnload: false });
		attempt();
		expect(cancel).not.toHaveBeenCalled();
		await fireEvent.input(screen.getByLabelText('강좌 이름'), { target: { value: '알' } });
		attempt();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(await screen.findByText('입력한 내용이 사라집니다. 나갈까요?')).toBeTruthy();
	});
});
