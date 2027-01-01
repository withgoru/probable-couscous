// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	fetchSlidevSource: vi.fn(),
	fetchSlidevSourceRepos: vi.fn(),
	linkSlidevSourceRepo: vi.fn(),
	disconnectSlidevSourceRepo: vi.fn(),
	previewSlidevSourceSync: vi.fn(),
	runSlidevSourceSync: vi.fn()
}));

vi.mock('#lib/api.js', async (original) => ({
	...(await original<object>()),
	...api
}));

import { ApiError, type SlidevSourceCardData, type SlidevSyncPreview, type SlidevSyncResult } from '#lib/api.js';
import SlidevSourceCard from './SlidevSourceCard.svelte';

const BASE_CARD: SlidevSourceCardData = {
	configured: true,
	message: null,
	connection: null,
	settings_url: 'https://github.com/settings/installations',
	runs: []
};

const CONNECTED_CARD: SlidevSourceCardData = {
	...BASE_CARD,
	connection: { repo: 'prof/slides-src', status: 'connected', message: null },
	runs: [
		{
			id: 1,
			commit_sha: 'abcdef1234567890',
			status: 'partial',
			added_count: 1,
			updated_count: 0,
			deferred_count: 1,
			blocked_count: 1,
			error_kind: null,
			created_at: '2026-12-30T01:00:00+00:00',
			items: []
		}
	]
};

const PREVIEW: SlidevSyncPreview = {
	commit_sha: '1234567890abcdef',
	artifact_run_id: 42,
	counts: { added: 1, updated: 1, deferred: 2, blocked: 2, unchanged: 1 },
	items: [
		{ source_key: '01-intro', title: '소개', action: 'added', session_id: null, reason: null, message: null },
		{ source_key: '02-api', title: 'API', action: 'updated', session_id: 2, reason: null, message: null },
		{
			source_key: '03-live',
			title: '진행 중',
			action: 'deferred_live',
			session_id: 3,
			reason: null,
			message: '수업 중인 회차라 갱신을 보류했습니다.'
		},
		{
			source_key: '04-pdf',
			title: 'PDF',
			action: 'deferred_pdf',
			session_id: 4,
			reason: null,
			message: 'PDF를 수업 슬라이드로 쓰는 회차라 갱신을 보류했습니다.'
		},
		{
			source_key: '05-notes',
			title: '노트 유출',
			action: 'blocked_notes',
			session_id: null,
			reason: 'notes_detected',
			message: '발표자 노트가 포함된 묶음은 가져올 수 없습니다.'
		},
		{
			source_key: '06-bad',
			title: '오류',
			action: 'blocked_invalid',
			session_id: null,
			reason: 'bad_zip',
			message: 'zip 파일 오류'
		},
		{ source_key: '07-same', title: '동일', action: 'unchanged', session_id: 7, reason: null, message: null }
	]
};

beforeEach(() => {
	Object.values(api).forEach((fn) => fn.mockReset());
});
afterEach(cleanup);

describe('SlidevSourceCard', () => {
	it('연결 전 읽기 전용 안내와 쓰기 권한 저장소 안내, 연결 버튼(44px 이상)이 보인다', async () => {
		api.fetchSlidevSource.mockResolvedValue(BASE_CARD);
		render(SlidevSourceCard, { classroomId: 7 });

		const link = await screen.findByRole('link', { name: '소스 저장소 연결' });
		expect(link.getAttribute('href')).toBe('/api/classrooms/7/slidev-source/github/install');
		expect(link.className).toMatch(/min-h-11/);
		expect(screen.getByText(/읽기 전용 권한/)).toBeTruthy();
		expect(screen.getByText(/본인이 쓰기 권한을 가진 저장소만 표시됩니다/)).toBeTruthy();
	});

	it('?source=choose 복귀 시 저장소 목록을 보이고 선택한 저장소를 연결한다', async () => {
		const onReturnedHandled = vi.fn();
		api.fetchSlidevSource.mockResolvedValue(BASE_CARD);
		api.fetchSlidevSourceRepos.mockResolvedValue({
			repos: [
				{ id: 10, name: 'prof/repo-a', visibility: 'private' },
				{ id: 20, name: 'prof/repo-b', visibility: 'public' }
			],
			settings_url: 'https://github.com/settings/installations'
		});
		api.linkSlidevSourceRepo.mockResolvedValue({ repo: 'prof/repo-a' });

		render(SlidevSourceCard, { classroomId: 7, returned: 'choose', onReturnedHandled });
		expect(onReturnedHandled).toHaveBeenCalled();

		const list = await screen.findByRole('list', { name: '연결 가능한 저장소' });
		expect(within(list).getByText('prof/repo-a')).toBeTruthy();
		expect(within(list).getByText('prof/repo-b')).toBeTruthy();

		const buttons = within(list).getAllByRole('button', { name: '연결' });
		expect(buttons[0].className).toMatch(/min-h-11/);
		await fireEvent.click(buttons[0]);

		await waitFor(() => expect(api.linkSlidevSourceRepo).toHaveBeenCalledWith(7, 10));
		expect(await screen.findByText('prof/repo-a 저장소를 연결했습니다.')).toBeTruthy();
	});

	it('미리 보기와 동기화하기가 상태 배지와 기록을 표시하고 onSynced를 호출한다', async () => {
		const onSynced = vi.fn();
		const syncResult: SlidevSyncResult = { ...PREVIEW, run: { id: 2, status: 'partial', error_kind: null } };
		api.fetchSlidevSource.mockResolvedValue(CONNECTED_CARD);
		api.previewSlidevSourceSync.mockResolvedValue(PREVIEW);
		api.runSlidevSourceSync.mockResolvedValue(syncResult);

		render(SlidevSourceCard, { classroomId: 7, onSynced });
		expect(await screen.findByText('prof/slides-src')).toBeTruthy();
		expect(screen.getByText('연결됨')).toBeTruthy();
		expect(screen.getByText('일부 반영')).toBeTruthy();

		const previewBtn = screen.getByRole('button', { name: '동기화 미리 보기' });
		expect(previewBtn.className).toMatch(/min-h-11/);
		await fireEvent.click(previewBtn);

		expect(await screen.findByRole('heading', { name: '동기화 미리 보기' })).toBeTruthy();
		expect(screen.getByText('추가')).toBeTruthy();
		expect(screen.getByText('갱신')).toBeTruthy();
		expect(screen.getByText('수업 중 보류')).toBeTruthy();
		expect(screen.getByText('PDF 보류')).toBeTruthy();
		expect(screen.getByText('노트 검출 차단')).toBeTruthy();
		expect(screen.getByText('형식 오류 차단')).toBeTruthy();
		expect(screen.getByText('변경 없음')).toBeTruthy();

		const syncBtn = screen.getByRole('button', { name: '동기화하기' });
		await fireEvent.click(syncBtn);

		await waitFor(() => expect(api.runSlidevSourceSync).toHaveBeenCalledWith(7));
		expect(await screen.findByText('동기화를 마쳤습니다(일부 반영).')).toBeTruthy();
		expect(onSynced).toHaveBeenCalled();
	});

	it('Actions 권한 필요·접근 불가 오류 문구와 직접 zip 대체 안내를 표시한다', async () => {
		api.fetchSlidevSource.mockResolvedValue({
			...BASE_CARD,
			connection: {
				repo: 'prof/slides-src',
				status: 'permission',
				message: 'GitHub 앱에서 Actions 읽기 권한을 승인해 주세요.'
			}
		});
		render(SlidevSourceCard, { classroomId: 7 });

		expect(await screen.findByText('권한 필요')).toBeTruthy();
		const alert = screen.getByRole('alert');
		expect(alert.textContent).toContain('GitHub 앱에서 Actions 읽기 권한을 승인해 주세요.');
		expect(alert.textContent).toContain('직접 zip');
		const settingsLink = screen.getByRole('link', { name: 'GitHub 설치 설정' });
		expect(settingsLink.getAttribute('href')).toBe('https://github.com/settings/installations');
		expect(settingsLink.className).toMatch(/min-h-11/);
	});

	it('동기화 기록의 error_kind는 원시 코드 대신 한국어 문구로 표시한다', async () => {
		api.fetchSlidevSource.mockResolvedValue({
			...CONNECTED_CARD,
			runs: [
				{ ...CONNECTED_CARD.runs[0], id: 1, status: 'failed', error_kind: 'actions_permission' },
				{ ...CONNECTED_CARD.runs[0], id: 2, status: 'failed', error_kind: 'some_unknown_code' }
			]
		});
		render(SlidevSourceCard, { classroomId: 7 });

		expect(await screen.findByText(/오류 Actions 읽기 권한 필요/)).toBeTruthy();
		expect(screen.getByText(/오류 실행 실패/)).toBeTruthy();
		expect(screen.queryByText(/actions_permission/)).toBeNull();
		expect(screen.queryByText(/some_unknown_code/)).toBeNull();
	});

	it('연결 끊기 확인 창을 거쳐 disconnect를 호출한다', async () => {
		api.fetchSlidevSource.mockResolvedValue(CONNECTED_CARD);
		api.disconnectSlidevSourceRepo.mockResolvedValue(undefined);

		render(SlidevSourceCard, { classroomId: 7 });
		await fireEvent.click(await screen.findByRole('button', { name: '연결 끊기' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '연결 끊기' }));

		await waitFor(() => expect(api.disconnectSlidevSourceRepo).toHaveBeenCalledWith(7));
	});

	it.each(['저장소 바꾸기', '연결 끊기'])('%s 확인 창을 취소·Esc로 닫으면 누른 버튼으로 초점이 돌아온다', async (name) => {
		api.fetchSlidevSource.mockResolvedValue(CONNECTED_CARD);
		render(SlidevSourceCard, { classroomId: 7 });
		const trigger = await screen.findByRole('button', { name });

		for (const close of ['취소', 'Escape']) {
			await fireEvent.click(trigger);
			const dialog = await screen.findByRole('alertdialog');
			if (close === '취소') await fireEvent.click(within(dialog).getByRole('button', { name: '취소' }));
			else await fireEvent.keyDown(dialog, { key: 'Escape' });
			await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
			await waitFor(() => expect(document.activeElement, close).toBe(trigger));
		}
	});

	it('연결을 끊으면 버튼이 사라지므로 카드 제목으로 초점을 옮긴다', async () => {
		api.fetchSlidevSource.mockResolvedValueOnce(CONNECTED_CARD).mockResolvedValue(BASE_CARD);
		api.disconnectSlidevSourceRepo.mockResolvedValue(undefined);
		render(SlidevSourceCard, { classroomId: 7 });
		await fireEvent.click(await screen.findByRole('button', { name: '연결 끊기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '연결 끊기' }));

		const heading = screen.getByRole('heading', { name: 'Slidev 소스 저장소' });
		await waitFor(() => expect(document.activeElement).toBe(heading));
	});

	it('기록의 오류 문구 앞 가운뎃점 양쪽을 띄운다', async () => {
		api.fetchSlidevSource.mockResolvedValue({
			...CONNECTED_CARD,
			runs: [{ ...CONNECTED_CARD.runs[0], status: 'failed', error_kind: 'no_artifact' }]
		});
		render(SlidevSourceCard, { classroomId: 7 });
		const line = await screen.findByText(/오류 산출물 없음/);
		expect(line.textContent).toContain('차단 1 · 오류 산출물 없음');
	});

	it('동기화 실패(422/502/409) 시 서버 오류 문구를 표시한다', async () => {
		api.fetchSlidevSource.mockResolvedValue(CONNECTED_CARD);
		api.previewSlidevSourceSync.mockRejectedValue(
			new ApiError(502, '소스 저장소에 접근할 수 없습니다. GitHub에서 앱 설치와 읽기 권한을 확인하고 다시 연결해 주세요.')
		);

		render(SlidevSourceCard, { classroomId: 7 });
		await fireEvent.click(await screen.findByRole('button', { name: '동기화 미리 보기' }));
		expect((await screen.findByRole('alert')).textContent).toContain('소스 저장소에 접근할 수 없습니다.');
	});

	it('보관된 강좌에서는 동기화·연결 변경 버튼을 숨기고 기록만 보여 준다', async () => {
		api.fetchSlidevSource.mockResolvedValue(CONNECTED_CARD);
		render(SlidevSourceCard, { classroomId: 7, archived: true });

		expect(await screen.findByText('prof/slides-src')).toBeTruthy();
		expect(screen.queryByRole('button', { name: '동기화하기' })).toBeNull();
		expect(screen.queryByRole('button', { name: '연결 끊기' })).toBeNull();
		expect(screen.getByText(/보관된 강좌에서는 동기화를 실행할 수 없습니다/)).toBeTruthy();
	});
});
