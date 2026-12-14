// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';

import Breadcrumb from './Breadcrumb.svelte';

afterEach(cleanup);

const three = [
	{ label: '내 강좌', href: '/courses' },
	{ label: '웹프로그래밍 · A반', href: '/courses/7/sessions' },
	{ label: '3주차 1회차' }
];

function items() {
	return within(screen.getByRole('navigation', { name: '이동 경로' })).getAllByRole('listitem');
}

describe('이동 경로 (009 AC1~AC3)', () => {
	it('이름이 "이동 경로"인 nav 안의 순서 목록으로 그린다', () => {
		render(Breadcrumb, { steps: three });
		const nav = screen.getByRole('navigation', { name: '이동 경로' });
		expect(nav.querySelector('ol')).toBeTruthy();
		expect(items().map((li) => li.textContent?.replace('/', '').trim())).toEqual(['내 강좌', '웹프로그래밍 · A반', '3주차 1회차']);
	});

	it('마지막 칸을 뺀 나머지는 링크이고 마지막 칸은 링크가 아닌 현재 위치다 (AC2)', () => {
		render(Breadcrumb, { steps: three });
		const links = screen.getAllByRole('link');
		expect(links.map((a) => a.getAttribute('href'))).toEqual(['/courses', '/courses/7/sessions']);
		const current = screen.getByText('3주차 1회차');
		expect(current.closest('a')).toBeNull();
		expect(current.getAttribute('aria-current')).toBe('page');
		expect(screen.getAllByRole('link').some((a) => a.getAttribute('aria-current'))).toBe(false);
	});

	it('칸이 한 개여도 현재 위치로만 그린다', () => {
		render(Breadcrumb, { steps: [{ label: '마이페이지' }] });
		expect(screen.queryAllByRole('link')).toHaveLength(0);
		expect(screen.getByText('마이페이지').getAttribute('aria-current')).toBe('page');
	});

	it('구분자는 보조 기술에 읽히지 않는다', () => {
		render(Breadcrumb, { steps: three });
		const separators = screen.getByRole('navigation').querySelectorAll('[data-separator]');
		expect(separators).toHaveLength(2);
		for (const s of separators) expect(s.getAttribute('aria-hidden')).toBe('true');
	});

	it('긴 이름은 줄여 그리되 전체 이름이 title과 글에 남고, 초점을 두면 펼쳐진다 (AC3)', () => {
		const long = '아주 긴 강좌 이름 '.repeat(8).trim();
		render(Breadcrumb, { steps: [{ label: '내 강좌', href: '/courses' }, { label: long, href: '/courses/1/sessions' }, { label: '회차' }] });
		const link = screen.getByRole('link', { name: long });
		expect(link.getAttribute('title')).toBe(long);
		expect(link.className).toContain('truncate');
		expect(link.className).toContain('focus-visible:max-w-none');
		expect(screen.getByText('회차').className).toContain('truncate');
	});

	it('좁은 폭에서는 가운데 칸이 숨고 현재 칸과 한 단계 위 링크는 남는다 (AC3)', () => {
		render(Breadcrumb, { steps: three });
		const [first, parent, current] = items();
		expect(first.className).toContain('hidden');
		expect(first.className).toContain('sm:');
		expect(parent.className).not.toContain('hidden');
		expect(current.className).not.toContain('hidden');
	});

	it('칸이 늘어도 코드를 바꾸지 않는다: 가운데 칸은 숨기고 끝의 두 칸은 남긴다', () => {
		render(Breadcrumb, {
			steps: [
				{ label: '내 강좌', href: '/courses' },
				{ label: '강좌', href: '/courses/1/sessions' },
				{ label: '회차 목록', href: '/courses/1/sessions' },
				{ label: '회차', href: '/courses/1/sessions/2' },
				{ label: '자료' }
			]
		});
		const list = items();
		expect(list).toHaveLength(5);
		expect(list.map((li) => li.className.includes('hidden'))).toEqual([true, true, true, false, false]);
	});
});

describe('칸 대신 그릴 내용 (009 AC9)', () => {
	const mark = createRawSnippet((step: () => { label: string }) => ({
		render: () => `<button type="button" data-switcher>${step().label}</button>`
	}));

	it('switcher 표시가 있는 칸은 넘긴 내용으로 그리고, 링크나 글자 칸으로는 그리지 않는다', () => {
		render(Breadcrumb, {
			steps: [{ label: '내 강좌', href: '/courses' }, { label: '자료구조', switcher: true }],
			switcher: mark
		});
		expect(screen.getByRole('button', { name: '자료구조' }).hasAttribute('data-switcher')).toBe(true);
		expect(screen.getAllByRole('link')).toHaveLength(1);
		expect(screen.getByRole('navigation').querySelectorAll('[data-separator]')).toHaveLength(1);
	});

	it('마지막 칸이 아닌 강좌 칸도 같은 내용으로 그린다', () => {
		render(Breadcrumb, {
			steps: [{ label: '내 강좌', href: '/courses' }, { label: '자료구조', href: '/courses/7/sessions', switcher: true }, { label: '1주차' }],
			switcher: mark
		});
		expect(screen.getByRole('button', { name: '자료구조' })).toBeTruthy();
		expect(screen.getByText('1주차').getAttribute('aria-current')).toBe('page');
	});
});
