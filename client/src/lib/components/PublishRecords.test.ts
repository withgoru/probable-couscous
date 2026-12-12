// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchPublishRecords: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError, type PublishRecord } from '#lib/api.js';
import PublishRecords from './PublishRecords.svelte';

const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();
const rec = (over: Partial<PublishRecord>): PublishRecord => ({
	kind: 'publish',
	at: at(3, 16, 42),
	session_id: 3,
	session_title: '2주차 2회차',
	repo: 'me/notes',
	repo_url: 'https://github.com/me/notes',
	previous_repo: null,
	file_count: 4,
	selection: { items: [1, 2], pdf: 9, deck: null, quizzes: [5] },
	commit_url: 'https://github.com/me/notes/commit/' + 'a'.repeat(40),
	result: { state: 'succeeded', error_code: null, message: null },
	...over
});
// 서버가 이미 최신순으로 준다
const RECORDS: PublishRecord[] = [
	rec({ kind: 'republish', at: at(3, 16, 42) }),
	rec({
		kind: 'publish',
		at: at(3, 16, 30),
		commit_url: null,
		result: { state: 'failed', error_code: 'rate_limit', message: 'GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요.' }
	}),
	rec({ kind: 'unpublish', at: at(2, 9, 0), selection: { items: [], pdf: null, deck: null, quizzes: [] }, file_count: 0 }),
	rec({ kind: 'publish', at: at(1, 12, 0), commit_url: null, file_count: null, result: { state: 'running', error_code: null, message: null } }),
	rec({ kind: 'change', at: at(1, 9, 30), session_id: null, session_title: null, previous_repo: 'me/old', selection: null, file_count: null, commit_url: null }),
	rec({ kind: 'connect', at: at(1, 9, 10), session_id: null, session_title: null, selection: null, file_count: null, commit_url: null })
];

const items = () => screen.getAllByRole('listitem');
beforeEach(() => {
	api.fetchPublishRecords.mockReset().mockResolvedValue(RECORDS);
});
afterEach(cleanup);

describe('공개 기록 (AC24, AC25)', () => {
	it('제목 "공개 기록"과 서버가 준 순서(최신이 위) 그대로의 목록', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		expect(await screen.findByRole('heading', { name: '공개 기록' })).toBeTruthy();
		await waitFor(() => expect(items()).toHaveLength(6));
		expect(api.fetchPublishRecords).toHaveBeenCalledWith(7);
		expect(items().map((li) => within(li).getByTestId('record-kind').textContent)).toEqual([
			'다시 공개',
			'공개',
			'내리기',
			'공개',
			'저장소 바꾸기',
			'연결'
		]);
	});

	it('한 줄에 시각, 종류, 회차, 항목 수, 결과, 링크가 있다', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		const first = items()[0];
		expect(within(first).getByText('2026-12-03 16:42')).toBeTruthy();
		expect(within(first).getByText('다시 공개')).toBeTruthy();
		expect(within(first).getByText('2주차 2회차')).toBeTruthy();
		expect(within(first).getByText('항목 4개')).toBeTruthy();
		expect(within(first).getByText('성공').querySelector('svg')).toBeTruthy(); // 색만으로 말하지 않는다
		const link = within(first).getByRole('link', { name: /저장소에서 보기/ });
		expect(link.getAttribute('href')).toBe('https://github.com/me/notes/commit/' + 'a'.repeat(40));
		expect(link.getAttribute('target')).toBe('_blank');
		expect(link.getAttribute('rel')).toContain('noopener');
	});

	it('실패한 시도도 남고 "실패 · 이유"를 서버 문구로 보이며 링크가 없다', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		const failed = items()[1];
		const result = within(failed).getByText(/^실패 · /);
		expect(result.textContent).toContain('GitHub가 잠시 요청을 막았습니다.');
		expect(result.querySelector('svg')).toBeTruthy();
		expect(within(failed).queryByRole('link')).toBeNull();
	});

	it('내리기는 항목 수를 보이지 않고 성공이면 커밋 링크가 있다', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		const unpublish = items()[2];
		expect(within(unpublish).queryByText(/^항목 /)).toBeNull();
		expect(within(unpublish).getByRole('link', { name: /저장소에서 보기/ })).toBeTruthy();
	});

	it('결과 없는 시도(running)는 진행 중으로 보인다', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		expect(within(items()[3]).getByText('결과 기다리는 중')).toBeTruthy();
		expect(within(items()[3]).queryByText('성공')).toBeNull();
	});

	it('연결 줄은 회차 칸이 "—"이고 항목 수가 없다. 저장소 바꾸기는 이전 저장소를 보인다', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		const change = items()[4];
		expect(within(change).getByText('—')).toBeTruthy();
		expect(change.textContent).toContain('me/old');
		expect(change.textContent).toContain('me/notes');
		expect(within(change).queryByText(/^항목 /)).toBeNull();
		const link = within(items()[5]).getByRole('link', { name: /저장소에서 보기/ });
		expect(link.getAttribute('href')).toBe('https://github.com/me/notes');
	});

	it('고치거나 지우는 버튼이 없다(AC25)', async () => {
		render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(items()).toHaveLength(6));
		expect(screen.queryAllByRole('button')).toHaveLength(0);
	});

	it('기록이 없으면 안내 문구', async () => {
		api.fetchPublishRecords.mockResolvedValue([]);
		render(PublishRecords, { classroomId: 7, version: 0 });
		expect(await screen.findByText('공개 기록이 없습니다.')).toBeTruthy();
	});

	it('받지 못하면 서버 문구 없이도 알리고 처리되지 않은 거부가 없다', async () => {
		api.fetchPublishRecords.mockRejectedValue(new TypeError('network'));
		render(PublishRecords, { classroomId: 7, version: 0 });
		expect(await screen.findByText('공개 기록을 불러오지 못했습니다.')).toBeTruthy();
	});

	it('모양이 틀린 응답이어도 화면이 깨지지 않고 불러오지 못했다고 알린다', async () => {
		api.fetchPublishRecords.mockResolvedValue(undefined);
		render(PublishRecords, { classroomId: 7, version: 0 });
		expect(await screen.findByText('공개 기록을 불러오지 못했습니다.')).toBeTruthy();
	});

	it('서버 문구가 있으면 그대로 보인다', async () => {
		api.fetchPublishRecords.mockRejectedValue(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		render(PublishRecords, { classroomId: 7, version: 0 });
		expect(await screen.findByText('이 강좌에 대한 권한이 없습니다.')).toBeTruthy();
	});

	it('version이 바뀌면 다시 받는다', async () => {
		const view = render(PublishRecords, { classroomId: 7, version: 0 });
		await waitFor(() => expect(api.fetchPublishRecords).toHaveBeenCalledTimes(1));
		await view.rerender({ classroomId: 7, version: 1 });
		await waitFor(() => expect(api.fetchPublishRecords).toHaveBeenCalledTimes(2));
	});

});
