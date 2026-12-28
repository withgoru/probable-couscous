// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
	fetchPublishCard: vi.fn(),
	fetchPublishRepos: vi.fn(),
	linkPublishRepo: vi.fn(),
	disconnectPublishRepo: vi.fn(),
	fetchPdfInfo: vi.fn(async () => null),
	fetchCoursePdfs: vi.fn(async () => []),
	fetchUnpublishInfo: vi.fn(),
	startUnpublish: vi.fn(),
	fetchPublishAttempt: vi.fn(),
	fetchPublishRecords: vi.fn()
}));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError, type ClassSession, type PublishCard } from '#lib/api.js';
import PublishCardView from './PublishCard.svelte';

const INSTALL = '/api/publish/github/install?classroom_id=7';
const SETTINGS = 'https://github.com/settings/installations/1';
const CONNECTED = (over: Partial<NonNullable<PublishCard['connection']>> = {}) => ({
	repo: 'me/notes',
	status: 'connected' as const,
	visibility: 'public' as const,
	message: null,
	...over
});
const card = (over: Partial<PublishCard> = {}): PublishCard => ({
	configured: true,
	message: null,
	connection: CONNECTED(),
	settings_url: SETTINGS,
	sessions: [
		{ session_id: 3, state: 'none', last_published_at: null, commit_url: null, folder_url: null },
		{ session_id: 4, state: 'none', last_published_at: null, commit_url: null, folder_url: null }
	],
	...over
});
const sessions = (): ClassSession[] =>
	[
		{ id: 3, title: '3주차 1회차', status: 'ended' },
		{ id: 4, title: '4주차 1회차', status: 'live' }
	].map((s, i) => ({ ...s, sort_order: i, created_at: 'x', can_delete: false, deck: null }) as ClassSession);

function setup(props: { archived?: boolean; returned?: string | null } = {}) {
	const onPublish = vi.fn();
	const onReturnedHandled = vi.fn();
	const navigate = vi.fn();
	render(PublishCardView, {
		classroomId: 7,
		archived: props.archived ?? false,
		sessions: sessions(),
		returned: props.returned ?? null,
		onPublish,
		onReturnedHandled,
		navigate
	});
	return { onPublish, onReturnedHandled, navigate };
}
const connectLinks = () => screen.queryAllByRole('link', { name: /^저장소 연결$/ });

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.fetchPdfInfo.mockResolvedValue(null);
	api.fetchCoursePdfs.mockResolvedValue([]);
	api.fetchPublishCard.mockResolvedValue(card());
	api.fetchPublishRecords.mockResolvedValue([]);
});
afterEach(cleanup);

describe('카드 상태 (AC1~AC5)', () => {
	it('강좌 번호로 카드를 불러오고 제목 "수업 후 공개"가 있다', async () => {
		setup();
		expect(await screen.findByRole('heading', { name: '수업 후 공개', level: 2 })).toBeTruthy();
		expect(api.fetchPublishCard).toHaveBeenCalledWith(7);
	});

	it('연결 전: 안내 문구와 저장소 연결(GitHub로 가는 링크)이 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		setup();
		expect(await screen.findByText('공개할 GitHub 저장소를 연결하세요. 연결하면 저장소의 published 폴더에만 올라갑니다.')).toBeTruthy();
		const link = connectLinks()[0];
		expect(link.getAttribute('href')).toBe(INSTALL);
		expect(link.hasAttribute('data-sveltekit-reload')).toBe(true); // 클라이언트 라우터가 가로채면 404다
		expect(screen.queryByRole('button', { name: /저장소 바꾸기|연결 끊기/ })).toBeNull();
	});

	it('연결됨: 저장소 이름, 연결됨, 누구나 볼 수 있는 저장소입니다., 바꾸기·끊기', async () => {
		setup();
		expect(await screen.findByText('me/notes')).toBeTruthy();
		expect(screen.getByText('연결됨')).toBeTruthy();
		expect(screen.getByText('누구나 볼 수 있는 저장소입니다.')).toBeTruthy();
		expect(screen.getByRole('button', { name: '저장소 바꾸기' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '연결 끊기' })).toBeTruthy();
		expect(connectLinks()).toHaveLength(0);
	});

	it('비공개 저장소와 알 수 없을 때 문구', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: CONNECTED({ visibility: 'private' }) }));
		setup();
		expect(await screen.findByText('비공개 저장소입니다.')).toBeTruthy();
		cleanup();
		api.fetchPublishCard.mockResolvedValue(card({ connection: CONNECTED({ visibility: 'unknown' }) }));
		setup();
		expect(await screen.findByText('저장소 공개 여부를 확인하지 못했습니다.')).toBeTruthy();
	});

	it('접근 불가: 배지와 안내, 공개 버튼은 꺼지고 바꾸기·끊기는 남는다(AC4)', async () => {
		api.fetchPublishCard.mockResolvedValue(
			card({
				connection: CONNECTED({
					status: 'unreachable',
					visibility: 'unknown',
					message: '저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요.'
				})
			})
		);
		setup();
		expect(await screen.findByText('접근 불가')).toBeTruthy();
		expect(screen.getByRole('alert').textContent).toContain('저장소에 접근할 수 없습니다. GitHub에서 설치 상태를 확인하고 다시 연결해 주세요.');
		expect((screen.getByRole('button', { name: /^공개: 3주차/ }) as HTMLButtonElement).disabled).toBe(true);
		expect(screen.getByRole('button', { name: '저장소 바꾸기' })).toBeTruthy();
		expect(screen.queryByText('연결됨')).toBeNull();
	});

	it('GitHub를 확인하지 못했으면(unknown) 서버 안내를 경고로 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(
			card({ connection: CONNECTED({ status: 'unknown', visibility: 'unknown', message: '저장소 상태를 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요.' }) })
		);
		setup();
		expect(await screen.findByText('저장소 상태를 확인하지 못했습니다. 잠시 뒤 다시 열어 주세요.')).toBeTruthy();
		expect(screen.queryByText('연결됨')).toBeNull();
	});

	it('설정이 없으면 서버 안내가 보이고 공개 버튼은 꺼진다. 수업 기능과 무관하다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ configured: false, message: '공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요.', connection: null }));
		setup();
		expect(await screen.findByText('공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요.')).toBeTruthy();
		expect(connectLinks()).toHaveLength(0);
		expect((screen.getByRole('button', { name: /^공개: 3주차/ }) as HTMLButtonElement).disabled).toBe(true);
	});

	it('보관된 강좌: 연결 상태는 보이고 연결·바꾸기·끊기·공개 버튼은 없다(AC5)', async () => {
		setup({ archived: true });
		expect(await screen.findByText('me/notes')).toBeTruthy();
		expect(screen.getByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeTruthy();
		expect(screen.queryByRole('button', { name: /저장소 바꾸기|연결 끊기|^공개/ })).toBeNull();
		expect(connectLinks()).toHaveLength(0);
	});

	it('보관된 강좌에 연결이 없어도 연결 버튼이 없다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		setup({ archived: true });
		expect(await screen.findByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeTruthy();
		expect(connectLinks()).toHaveLength(0);
	});

	it('카드를 불러오지 못해도 회차와 PDF 줄은 쓸 수 있다', async () => {
		api.fetchPublishCard.mockRejectedValue(new Error('network'));
		setup();
		expect((await screen.findByRole('alert')).textContent).toContain('수업 후 공개 정보를 불러오지 못했습니다.');
		expect(screen.getByText('3주차 1회차')).toBeTruthy();
		expect(await screen.findAllByLabelText('강좌 PDF')).toHaveLength(2);
		expect(screen.queryByRole('button', { name: /^공개: / })).toBeNull();
	});
});

describe('회차 행 (AC8)', () => {
	it('모든 회차가 나온다: 종료된 회차에는 공개 버튼, 진행 중에는 안내', async () => {
		setup();
		await screen.findByText('me/notes');
		const items = screen.getAllByRole('listitem');
		expect(items).toHaveLength(2);
		expect(within(items[0]).getByRole('button', { name: /^공개: 3주차/ })).toBeTruthy();
		expect(within(items[1]).getByText('수업이 끝난 뒤 공개할 수 있습니다.')).toBeTruthy();
		expect(screen.getByRole('heading', { name: '회차', level: 3 })).toBeTruthy();
	});

	it('연결된 뒤 공개를 누르면 공개 준비를 요청한다', async () => {
		const { onPublish } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: /^공개: 3주차/ }));
		expect(onPublish).toHaveBeenCalledWith(3);
	});

	it('연결 전에 공개를 누르면 안내와 저장소 연결 링크가 나온다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		const { onPublish } = setup();
		await screen.findByText(/공개할 GitHub 저장소를 연결하세요/);
		expect(screen.queryByText('공개하려면 먼저 저장소를 연결하세요.')).toBeNull();
		await fireEvent.click(screen.getByRole('button', { name: /^공개: 3주차/ }));
		const notice = screen.getByText('공개하려면 먼저 저장소를 연결하세요.').closest('[role="status"]') as HTMLElement;
		expect(within(notice).getByRole('link', { name: '저장소 연결' }).getAttribute('href')).toBe(INSTALL);
		expect(onPublish).not.toHaveBeenCalled();
	});
});

describe('저장소 바꾸기·연결 끊기 확인 (AC3)', () => {
	const WARN = "연결을 끊거나 바꾸면 이 강좌의 모든 회차가 '공개 안 함'으로 표시됩니다. 이전 저장소에 올린 자료는 지워지지 않습니다.";

	it('저장소 바꾸기: 확인 문구를 거치고 확인하면 GitHub로 간다', async () => {
		const { navigate } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: '저장소 바꾸기' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText(WARN)).toBeTruthy();
		expect(navigate).not.toHaveBeenCalled();
		await fireEvent.click(within(dialog).getByRole('button', { name: '저장소 바꾸기' }));
		await waitFor(() => expect(navigate).toHaveBeenCalledWith(INSTALL));
	});

	it('저장소 바꾸기를 취소하면 아무 일도 없다', async () => {
		const { navigate } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: '저장소 바꾸기' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(navigate).not.toHaveBeenCalled();
		expect(api.disconnectPublishRepo).not.toHaveBeenCalled();
	});

	it('연결 끊기: 확인 문구를 거치고 끊으면 카드를 다시 받아 연결 전이 된다', async () => {
		api.disconnectPublishRepo.mockResolvedValue(undefined);
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '연결 끊기' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText(WARN)).toBeTruthy();
		expect(api.disconnectPublishRepo).not.toHaveBeenCalled();
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		await fireEvent.click(within(dialog).getByRole('button', { name: '연결 끊기' }));
		await waitFor(() => expect(api.disconnectPublishRepo).toHaveBeenCalledWith(7));
		expect(await screen.findByText(/공개할 GitHub 저장소를 연결하세요/)).toBeTruthy();
		await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
		expect(screen.queryByText('me/notes')).toBeNull();
	});

	it('끊기가 실패하면 창 안에 이유가 보이고 연결은 그대로다', async () => {
		api.disconnectPublishRepo.mockRejectedValue(new ApiError(403, '이 강좌에 대한 권한이 없습니다.'));
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '연결 끊기' }));
		const dialog = await screen.findByRole('alertdialog');
		await fireEvent.click(within(dialog).getByRole('button', { name: '연결 끊기' }));
		expect((await within(dialog).findByRole('alert')).textContent).toContain('이 강좌에 대한 권한이 없습니다.');
		expect(screen.getByText('me/notes')).toBeTruthy();
	});
});

describe('GitHub에서 돌아온 뒤 저장소 고르기 (AC2)', () => {
	const REPO = { id: 5, name: 'me/notes', visibility: 'public' as const };

	it('고를 수 있는 저장소가 하나면 바로 연결하고 카드에 연결됨이 보인다', async () => {
		api.fetchPublishCard.mockResolvedValueOnce(card({ connection: null }));
		api.fetchPublishRepos.mockResolvedValue({ repos: [REPO], settings_url: SETTINGS });
		api.linkPublishRepo.mockResolvedValue({ repo: 'me/notes', visibility: 'public', readme_created: false, message: null });
		api.fetchPublishCard.mockResolvedValueOnce(card());
		const { onReturnedHandled } = setup({ returned: 'choose' });
		await waitFor(() => expect(api.linkPublishRepo).toHaveBeenCalledWith(7, 5));
		expect(await screen.findByText('연결됨')).toBeTruthy();
		expect(onReturnedHandled).toHaveBeenCalled();
	});

	it('빈 저장소면 안내 파일을 만들었다는 알림이 카드에 보인다(AC2)', async () => {
		api.fetchPublishCard.mockResolvedValueOnce(card({ connection: null }));
		api.fetchPublishRepos.mockResolvedValue({ repos: [REPO], settings_url: SETTINGS });
		api.linkPublishRepo.mockResolvedValue({
			repo: 'me/notes',
			visibility: 'public',
			readme_created: true,
			message: '빈 저장소라 published/README.md를 만들었습니다.'
		});
		api.fetchPublishCard.mockResolvedValueOnce(card());
		setup({ returned: 'choose' });
		const notice = await screen.findByText('빈 저장소라 published/README.md를 만들었습니다.');
		expect(notice.closest('[role="status"]')).toBeTruthy();
		expect(await screen.findByText('연결됨')).toBeTruthy();
	});

	it('여러 개면 목록에서 고르고, 고른 저장소를 연결한다', async () => {
		api.fetchPublishCard.mockResolvedValueOnce(card({ connection: null }));
		api.fetchPublishRepos.mockResolvedValue({
			repos: [REPO, { id: 6, name: 'me/private-notes', visibility: 'private' }],
			settings_url: SETTINGS
		});
		api.linkPublishRepo.mockResolvedValue({ repo: 'me/private-notes', visibility: 'private', readme_created: false, message: null });
		api.fetchPublishCard.mockResolvedValueOnce(card({ connection: CONNECTED({ repo: 'me/private-notes', visibility: 'private' }) }));
		setup({ returned: 'choose' });
		const list = await screen.findByRole('list', { name: '저장소 연결' });
		expect(api.linkPublishRepo).not.toHaveBeenCalled();
		expect(within(list).getByText('me/notes')).toBeTruthy();
		expect(within(list).getByText('비공개 저장소입니다.')).toBeTruthy();
		await fireEvent.click(within(list).getByRole('button', { name: '저장소 연결: me/private-notes' }));
		await waitFor(() => expect(api.linkPublishRepo).toHaveBeenCalledWith(7, 6));
		expect(await screen.findByText('비공개 저장소입니다.')).toBeTruthy();
		await waitFor(() => expect(screen.queryByRole('list', { name: '저장소 연결' })).toBeNull());
	});

	it('고를 수 있는 저장소가 없으면 GitHub 설정으로 가는 링크와 안내가 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		api.fetchPublishRepos.mockResolvedValue({ repos: [], settings_url: SETTINGS });
		setup({ returned: 'choose' });
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toMatch(/연결할 수 있는 저장소가 없습니다/);
		expect(within(alert).getByRole('link', { name: /GitHub 설치 설정/ }).getAttribute('href')).toBe(SETTINGS);
	});

	it('시간이 지났으면(409) 서버 안내와 저장소 연결 링크가 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		api.fetchPublishRepos.mockRejectedValue(new ApiError(409, "GitHub 확인 시간이 지났습니다. '저장소 연결'을 다시 눌러 주세요."));
		setup({ returned: 'choose' });
		expect((await screen.findByRole('alert')).textContent).toContain("GitHub 확인 시간이 지났습니다. '저장소 연결'을 다시 눌러 주세요.");
		expect(connectLinks()).toHaveLength(1);
	});

	it('고를 수 없는 저장소(422)면 서버 안내와 GitHub 설정 링크가 보인다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		api.fetchPublishRepos.mockResolvedValue({ repos: [REPO, { id: 6, name: 'me/b', visibility: 'public' }], settings_url: SETTINGS });
		api.linkPublishRepo.mockRejectedValue(new ApiError(422, '고를 수 없는 저장소입니다. GitHub 설치 설정에서 저장소를 추가한 뒤 다시 골라 주세요.'));
		setup({ returned: 'choose' });
		await fireEvent.click(await screen.findByRole('button', { name: '저장소 연결: me/notes' }));
		expect((await screen.findByRole('alert')).textContent).toContain('고를 수 없는 저장소입니다.');
	});

	it.each([
		['cancelled', /취소/],
		['github', /마치지 못했습니다/],
		['not_installed', /설치된 저장소가 없습니다/],
		['refused', /연결할 수 없습니다/]
	])('돌아온 결과 %s: 이유와 다시 하는 길을 알리고 저장소 목록은 부르지 않는다', async (code, text) => {
		api.fetchPublishCard.mockResolvedValue(card({ connection: null }));
		const { onReturnedHandled } = setup({ returned: code });
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toMatch(text);
		expect(api.fetchPublishRepos).not.toHaveBeenCalled();
		expect(onReturnedHandled).toHaveBeenCalled();
		await waitFor(() => expect(connectLinks().length).toBeGreaterThan(0));
	});

	it('알 수 없는 값이면 아무것도 하지 않는다', async () => {
		const { onReturnedHandled } = setup({ returned: 'xyz' });
		await screen.findByText('me/notes');
		expect(api.fetchPublishRepos).not.toHaveBeenCalled();
		expect(screen.queryByRole('alert')).toBeNull();
		expect(onReturnedHandled).toHaveBeenCalled();
	});
});

describe('접근성 (AC26)', () => {
	it('연결 상태는 아이콘과 글로 보인다', async () => {
		setup();
		const badge = (await screen.findByText('연결됨')).closest('.badge') as HTMLElement;
		expect(badge.querySelector('svg')).toBeTruthy();
	});

	it('카드는 제목으로 이름 붙은 구역이다', async () => {
		setup();
		expect(await screen.findByRole('region', { name: '수업 후 공개' })).toBeTruthy();
	});
});

const PUBLISHED_STATE = (id: number) => ({
	session_id: id,
	state: 'published' as const,
	last_published_at: new Date(2026, 11, 3, 16, 42).toISOString(),
	commit_url: null,
	folder_url: 'https://github.com/me/notes/tree/' + 'a'.repeat(40) + '/published/c7-s3'
});
const INFO = {
	repo: 'me/notes',
	repo_url: 'https://github.com/me/notes',
	folder: 'published/c7-s3',
	folder_url: null,
	file_count: 4,
	last_published_at: null,
	blocked: null
};
const publishedCard = (over: Partial<PublishCard> = {}) =>
	card({ sessions: [PUBLISHED_STATE(3), PUBLISHED_STATE(4)], ...over });

describe('다시 공개·내리기·공개 기록 (AC20~AC25)', () => {
	it('종료된 공개 회차: 다시 공개와 내리기, 진행 중 회차: 내리기와 안내(AC20, AC23)', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		setup();
		expect(await screen.findByRole('button', { name: '다시 공개: 3주차 1회차' })).toBeTruthy();
		expect(screen.getByRole('button', { name: '내리기: 3주차 1회차' })).toBeTruthy();
		expect(screen.queryByRole('button', { name: '다시 공개: 4주차 1회차' })).toBeNull();
		expect(screen.getByRole('button', { name: '내리기: 4주차 1회차' })).toBeTruthy();
		expect(screen.getByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeTruthy();
	});

	it('다시 공개를 누르면 그 회차를 다시 공개로 연다(공개 준비 화면 재사용, AC21)', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		const { onPublish } = setup();
		await fireEvent.click(await screen.findByRole('button', { name: '다시 공개: 3주차 1회차' }));
		expect(onPublish).toHaveBeenCalledWith(3, true);
	});

	it('내리기: 확인 문구 → 확인 → 내리는 중… → 내렸습니다. 그 뒤 카드와 기록을 다시 받는다(AC22)', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		api.fetchUnpublishInfo.mockResolvedValue(INFO);
		api.startUnpublish.mockResolvedValue({ attempt_id: 21 });
		api.fetchPublishAttempt.mockResolvedValueOnce({ state: 'running' }).mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: null });
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '내리기: 3주차 1회차' }));
		const dialog = await screen.findByRole('alertdialog');
		expect(within(dialog).getByText(/저장소에서 이 회차 폴더를 지우는 새 기록을 남깁니다/)).toBeTruthy();
		const cardCalls = api.fetchPublishCard.mock.calls.length;
		const recordCalls = api.fetchPublishRecords.mock.calls.length;
		await fireEvent.click(within(dialog).getByRole('button', { name: '내리기' }));
		expect(await screen.findByText('내리는 중…')).toBeTruthy();
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 3, 21);
		expect(await screen.findByText('내렸습니다.', undefined, { timeout: 4000 })).toBeTruthy();
		await waitFor(() => expect(api.fetchPublishCard.mock.calls.length).toBeGreaterThan(cardCalls));
		await waitFor(() => expect(api.fetchPublishRecords.mock.calls.length).toBeGreaterThan(recordCalls));
	}, 10_000);

	it('내리기 도중에는 두 버튼이 꺼진다', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		api.fetchUnpublishInfo.mockResolvedValue(INFO);
		api.startUnpublish.mockResolvedValue({ attempt_id: 21 });
		api.fetchPublishAttempt.mockResolvedValue({ state: 'running' });
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '내리기: 3주차 1회차' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '내리기' }));
		await screen.findByText('내리는 중…');
		for (const b of screen.getAllByRole('button', { name: /^(다시 공개|내리기)/ })) expect((b as HTMLButtonElement).disabled).toBe(true);
	});

	it('내리기가 실패하면 서버 문구를 보이고 버튼이 다시 켜진다', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		api.fetchUnpublishInfo.mockResolvedValue(INFO);
		api.startUnpublish.mockResolvedValue({ attempt_id: 21 });
		api.fetchPublishAttempt.mockResolvedValue({ state: 'failed', error_code: 'github', message: 'GitHub가 응답하지 않았습니다.' });
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '내리기: 3주차 1회차' }));
		await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '내리기' }));
		expect(await screen.findByText('GitHub가 응답하지 않았습니다.')).toBeTruthy();
		await waitFor(() => expect((screen.getByRole('button', { name: '내리기: 3주차 1회차' }) as HTMLButtonElement).disabled).toBe(false));
	});

	it('확인 상자 없이 내릴 수 없는 이유(blocked)는 카드 안에서 알린다', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		api.fetchUnpublishInfo.mockResolvedValue({ ...INFO, blocked: '다른 화면에서 공개하는 중입니다.' });
		setup();
		await fireEvent.click(await screen.findByRole('button', { name: '내리기: 3주차 1회차' }));
		expect(await screen.findByText('다른 화면에서 공개하는 중입니다.')).toBeTruthy();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('카드가 사라지면 시도 묻기를 멈춘다(타이머 정리)', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			api.fetchPublishCard.mockResolvedValue(publishedCard());
			api.fetchUnpublishInfo.mockResolvedValue(INFO);
			api.startUnpublish.mockResolvedValue({ attempt_id: 21 });
			api.fetchPublishAttempt.mockResolvedValue({ state: 'running' });
			setup();
			await fireEvent.click(await screen.findByRole('button', { name: '내리기: 3주차 1회차' }));
			await fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '내리기' }));
			await screen.findByText('내리는 중…');
			cleanup();
			const calls = api.fetchPublishAttempt.mock.calls.length;
			await vi.advanceTimersByTimeAsync(5000);
			expect(api.fetchPublishAttempt.mock.calls.length).toBe(calls);
		} finally {
			vi.useRealTimers();
		}
	});

	it('공개 기록이 카드에 있다', async () => {
		setup();
		expect(await screen.findByRole('heading', { name: '공개 기록' })).toBeTruthy();
		expect(api.fetchPublishRecords).toHaveBeenCalledWith(7);
	});

	it('보관된 강좌: 공개 기록과 공개됨 표시는 보이고 다시 공개·내리기·공개 버튼은 없다(AC5)', async () => {
		api.fetchPublishCard.mockResolvedValue(publishedCard());
		setup({ archived: true });
		expect(await screen.findByRole('heading', { name: '공개 기록' })).toBeTruthy();
		await screen.findAllByText(/공개됨 · 2026-12-03/);
		expect(screen.queryByRole('button', { name: /^(다시 공개|내리기|공개)/ })).toBeNull();
		expect(screen.getByText('보관된 강좌에서는 공개할 수 없습니다. 다시 열면 이어서 쓸 수 있습니다.')).toBeTruthy();
	});

	it('설정이 없는 서버에서는 공개 기록을 부르지 않는다', async () => {
		api.fetchPublishCard.mockResolvedValue(card({ configured: false, message: '공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요.', connection: null }));
		setup();
		await screen.findByText('공개 기능이 설정되지 않았습니다. 서버 설정을 확인해 주세요.');
		expect(screen.queryByRole('heading', { name: '공개 기록' })).toBeNull();
	});
});
