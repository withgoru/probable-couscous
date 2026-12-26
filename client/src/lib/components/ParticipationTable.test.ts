// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { ParticipationStudent } from '#lib/api.js';
import ParticipationTable from './ParticipationTable.svelte';

afterEach(cleanup);

const student = (id: number, over: Partial<ParticipationStudent> = {}): ParticipationStudent => ({
	roster_entry_id: id,
	student_no: `2024${String(id).padStart(4, '0')}`,
	name: `학생${id}`,
	attended: 8,
	absent: 2,
	exempted: 2,
	score: '100',
	daily_answered: 3,
	daily_rate: '75',
	...over
});

describe('참여 점수 표 (008 T026, AC8·AC16·AC17·AC19·AC20·AC34)', () => {
	it('정확히 8열이며 서버 문자열을 재계산 없이 그대로 표시한다', () => {
		render(ParticipationTable, {
			started: 10,
			dailyOpened: 4,
			students: [
				student(1, { attended: 7, absent: 3, exempted: 2, score: '85.7', daily_answered: 3, daily_rate: '75' }),
				student(2, { attended: 10, absent: 0, exempted: 0, score: '100', daily_answered: 0, daily_rate: '0' })
			]
		});
		const headers = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
		expect(headers).toEqual(['학번', '이름', '출석', '결석', '면제된 결석', '참여 점수', '오늘의 퀴즈 응답', '응답률']);
		expect(screen.queryByRole('columnheader', { name: /이메일|닉네임|채팅/ })).toBeNull();

		const rows = screen.getAllByRole('row').slice(1);
		expect(rows).toHaveLength(2);
		expect(within(rows[0]).getAllByRole('cell').map((c) => c.textContent?.trim())).toEqual([
			'20240001',
			'학생1',
			'7 / 10',
			'3',
			'2',
			'85.7점',
			'3 / 4',
			'75%'
		]);
		expect(within(rows[1]).getAllByRole('cell').map((c) => c.textContent?.trim())).toEqual([
			'20240002',
			'학생2',
			'10 / 10',
			'0',
			'0',
			'100점',
			'0 / 4',
			'0%'
		]);
	});

	it('미산정(S=0 또는 Q=0)은 보이는 "-"와 낭독용 "미산정"을 함께 제공한다', () => {
		render(ParticipationTable, {
			started: 0,
			dailyOpened: 0,
			students: [student(1, { attended: 0, absent: 0, exempted: 0, score: null, daily_answered: 0, daily_rate: null })]
		});
		const cells = screen.getAllByRole('cell').map((c) => c.textContent?.trim());
		expect(cells).toEqual(['20240001', '학생1', '0 / 0', '0', '0', '-미산정', '-미산정', '-미산정']);
		const marks = screen.getAllByText('미산정');
		expect(marks).toHaveLength(3);
		for (const mark of marks) {
			expect(mark.classList.contains('sr-only')).toBe(true);
			expect(mark.previousElementSibling?.getAttribute('aria-hidden')).toBe('true');
			expect(mark.previousElementSibling?.textContent).toBe('-');
		}
	});

	it('수강생이 0명이면 안내 문구를 보이고 표가 없다', () => {
		render(ParticipationTable, { started: 3, dailyOpened: 1, students: [] });
		expect(screen.getByText('수강생이 없습니다. 수강생 탭에서 명단을 올려 주세요.')).toBeTruthy();
		expect(screen.queryByRole('table')).toBeNull();
	});

	it('200명 시드에서 모든 줄이 같은 고정 높이(h-11)이고 가로 스크롤 컨테이너 안에 있다', () => {
		const students = Array.from({ length: 200 }, (_, i) => student(i + 1));
		const { container } = render(ParticipationTable, { started: 10, dailyOpened: 4, students });
		const rows = screen.getAllByRole('row').slice(1);
		expect(rows).toHaveLength(200);
		for (const row of rows) expect(row.className).toContain('h-11');
		const table = screen.getByRole('table');
		expect(table.parentElement?.className).toContain('overflow-x-auto');
		expect(table.parentElement?.className).toContain('min-w-0');
		expect(container.querySelector('[aria-live]')).toBeNull();
	});
});
