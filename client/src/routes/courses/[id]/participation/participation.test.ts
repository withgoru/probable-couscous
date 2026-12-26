// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ParticipationData } from '#lib/api.js';

const api = vi.hoisted(() => ({ fetchParticipation: vi.fn(), downloadParticipationCsv: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import Page from './+page.svelte';

const CLASSROOM = {
	id: 7,
	name: '자료구조',
	section_name: 'A반',
	status: 'active' as const,
	student_count: 1,
	session_count: 2,
	created_at: ''
};
const DATA = (over: Partial<ParticipationData> = {}): ParticipationData => ({
	started: 10,
	exemption_limit: 2,
	daily_opened: 4,
	live: false,
	students: [
		{
			roster_entry_id: 1,
			student_no: '20240001',
			name: '김일',
			attended: 7,
			absent: 3,
			exempted: 2,
			score: '90',
			daily_answered: 3,
			daily_rate: '75'
		}
	],
	server_now: '2026-03-01T09:00:00+00:00',
	...over
});
const show = (participation: ParticipationData | null = DATA(), participationFailed = false) =>
	render(Page, {
		data: {
			me: { github_id: 1, login: 'prof' },
			classroom: CLASSROOM,
			sessions: [],
			sessionsFailed: false,
			notice: null,
			participation,
			participationFailed
		}
	} as never);

beforeEach(() => {
	api.fetchParticipation.mockReset();
	api.downloadParticipationCsv.mockReset();
	vi.useFakeTimers();
	Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('참여 탭 페이지 (008 T027, AC8·AC14~AC19·AC34)', () => {
	it('요약·안내 문구·설정 링크·CSV 버튼·다시 불러오기를 보인다', () => {
		const { container } = show();
		expect(screen.getByRole('heading', { level: 1, name: '참여' })).toBeTruthy();
		expect(screen.getByText('시작한 회차 10회 · 결석 자동 면제 2회')).toBeTruthy();
		expect(screen.getByText(/참여 점수는 출석으로만 계산합니다\. 채팅과 오늘의 퀴즈 응답은 점수에 들어가지 않습니다\./)).toBeTruthy();
		expect(screen.getByRole('link', { name: '결석 자동 면제 횟수 설정' }).getAttribute('href')).toBe('/courses/7/settings');
		expect(screen.getByRole('button', { name: '참여 점수 CSV 내려받기' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeTruthy();
		expect(screen.getByRole('table').closest('[aria-live]')).toBeNull();
		expect(container.querySelector('table')?.getAttribute('aria-live')).toBeNull();
	});

	it('S=0 및 Q=0 안내 문구를 보인다', () => {
		show(DATA({ started: 0, daily_opened: 0, students: [] }));
		expect(screen.getByText('아직 시작한 회차가 없어 참여 점수를 계산하지 않습니다.')).toBeTruthy();
		expect(
			screen.getByText('아직 열린 오늘의 퀴즈가 없습니다. 회차 화면에서 퀴즈를 오늘의 퀴즈로 지정하고 수업 중에 열어 보세요.')
		).toBeTruthy();
		expect(screen.getByText('수강생이 없습니다. 수강생 탭에서 명단을 올려 주세요.')).toBeTruthy();
	});

	it('live=false이면 자동 갱신하지 않는다', async () => {
		show(DATA({ live: false }));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(api.fetchParticipation).not.toHaveBeenCalled();
	});

	it('live=true이면 안내와 함께 10초마다 갱신하고 hidden일 때 멈추며 unmount 시 정리한다', async () => {
		let hidden = false;
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
		api.fetchParticipation.mockResolvedValue(DATA({ live: true, started: 11 }));

		const view = show(DATA({ live: true }));
		expect(screen.getByText('진행 중인 회차가 포함되어 있습니다. 출석을 마감하기 전에는 점수가 달라질 수 있습니다.')).toBeTruthy();

		await vi.advanceTimersByTimeAsync(10_000);
		expect(api.fetchParticipation).toHaveBeenCalledTimes(1);
		expect(api.fetchParticipation).toHaveBeenCalledWith(7);

		// 화면이 숨겨지면 멈춘다
		hidden = true;
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(20_000);
		expect(api.fetchParticipation).toHaveBeenCalledTimes(1);

		// 다시 보이면 재개한다
		hidden = false;
		document.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(api.fetchParticipation).toHaveBeenCalledTimes(2);

		// unmount 시 타이머 정리
		view.unmount();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(api.fetchParticipation).toHaveBeenCalledTimes(2);
	});

	it('다시 불러오기 실패 시 기존 값을 유지하고 "마지막으로 받은 값입니다."를 보인다', async () => {
		api.fetchParticipation.mockRejectedValue(new TypeError('network'));
		show(DATA());
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
		await waitFor(() =>
			expect(screen.getByText('참여 점수를 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 불러와 주세요.')).toBeTruthy()
		);
		expect(screen.getByText('마지막으로 받은 값입니다.')).toBeTruthy();
		expect(screen.getByText('김일')).toBeTruthy();
		expect(screen.getByText('90점')).toBeTruthy();
	});

	it('불러오는 중에 강좌를 바꾸면 앞 강좌의 늦은 응답을 버리고 버튼이 다시 눌린다(C5)', async () => {
		let finish!: (d: ParticipationData) => void;
		api.fetchParticipation.mockReturnValueOnce(new Promise<ParticipationData>((r) => (finish = r)));
		const view = show(DATA());
		await fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));

		const other = DATA({ students: [{ ...DATA().students[0], roster_entry_id: 2, name: '박다른' }] });
		await view.rerender({
			data: {
				me: { github_id: 1, login: 'prof' },
				classroom: { ...CLASSROOM, id: 8 },
				sessions: [],
				sessionsFailed: false,
				notice: null,
				participation: other,
				participationFailed: false
			}
		} as never);
		expect(screen.getByRole('button', { name: '다시 불러오기' }).getAttribute('aria-disabled')).toBe('false');

		finish(DATA());
		await vi.advanceTimersByTimeAsync(0);
		expect(screen.getByText('박다른')).toBeTruthy();
		expect(screen.queryByText('김일')).toBeNull();
	});

	it('불러오는 중에 다시 눌러도 요청은 한 번이다', async () => {
		api.fetchParticipation.mockReturnValue(new Promise(() => {}));
		show(DATA());
		const button = screen.getByRole('button', { name: '다시 불러오기' });
		await fireEvent.click(button);
		await fireEvent.click(button);
		expect(api.fetchParticipation).toHaveBeenCalledTimes(1);
	});
});
