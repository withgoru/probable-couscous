// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchCoursePdfs: vi.fn(async () => []) }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), fetchCoursePdfs: api.fetchCoursePdfs }));

import type { PublishConnection, PublishSessionState } from '#lib/api.js';
import PublishSessionRow from './PublishSessionRow.svelte';

const CONNECTED: PublishConnection = { repo: 'me/notes', status: 'connected', visibility: 'public', message: null };
const NONE: PublishSessionState = { session_id: 3, state: 'none', last_published_at: null, commit_url: null, folder_url: null };
const PUBLISHED: PublishSessionState = {
	...NONE,
	state: 'published',
	last_published_at: new Date(2026, 11, 3, 16, 42).toISOString(),
	commit_url: 'https://github.com/me/notes/commit/' + 'a'.repeat(40),
	folder_url: 'https://github.com/me/notes/tree/' + 'a'.repeat(40) + '/published/c7-s3'
};

type Props = Partial<{
	status: 'scheduled' | 'live' | 'ended';
	card: PublishSessionState | null;
	connection: PublishConnection | null;
	configured: boolean;
	archived: boolean;
	busy: boolean;
}>;
function setup(props: Props = {}) {
	const onPublish = vi.fn();
	const onNeedConnect = vi.fn();
	const onRepublish = vi.fn();
	const onUnpublish = vi.fn();
	render(PublishSessionRow, {
		classroomId: 7,
		session: { id: 3, title: '3주차 1회차', status: props.status ?? 'ended' },
		card: props.card === undefined ? NONE : props.card,
		connection: props.connection === undefined ? CONNECTED : props.connection,
		configured: props.configured ?? true,
		archived: props.archived ?? false,
		onPublish,
		onRepublish,
		onUnpublish,
		busy: props.busy ?? false,
		onNeedConnect
	});
	return { onPublish, onNeedConnect, onRepublish, onUnpublish };
}
const republishButton = () => screen.queryByRole('button', { name: /^다시 공개/ }) as HTMLButtonElement | null;
const unpublishButton = () => screen.queryByRole('button', { name: /^내리기/ }) as HTMLButtonElement | null;
const publishButton = () => screen.queryByRole('button', { name: /^공개$|^공개: / }) as HTMLButtonElement | null;

beforeEach(() => api.fetchCoursePdfs.mockClear());
afterEach(cleanup);

describe('공개 버튼 (AC8)', () => {
	it('종료된 회차에는 공개 버튼이 있고 누르면 그 회차로 공개 준비를 요청한다', async () => {
		const { onPublish } = setup();
		await fireEvent.click(publishButton()!);
		expect(onPublish).toHaveBeenCalledWith(3);
		expect(screen.getByText('공개 안 함')).toBeTruthy();
	});

	it('예정·진행 중 회차에는 버튼 대신 안내가 보인다', () => {
		for (const status of ['scheduled', 'live'] as const) {
			setup({ status });
			expect(publishButton()).toBeNull();
			expect(screen.getByText('수업이 끝난 뒤 공개할 수 있습니다.')).toBeTruthy();
			cleanup();
		}
	});

	it('연결 전에 누르면 공개 준비 대신 저장소 연결 안내를 요청한다', async () => {
		const { onPublish, onNeedConnect } = setup({ connection: null });
		await fireEvent.click(publishButton()!);
		expect(onNeedConnect).toHaveBeenCalled();
		expect(onPublish).not.toHaveBeenCalled();
	});

	it('연결 전에도 예정·진행 중이면 같은 안내가 보인다', () => {
		setup({ status: 'live', connection: null });
		expect(screen.getByText('수업이 끝난 뒤 공개할 수 있습니다.')).toBeTruthy();
	});

	it('저장소에 접근할 수 없으면 공개 버튼이 꺼진다(AC4)', () => {
		setup({ connection: { ...CONNECTED, status: 'unreachable' } });
		expect(publishButton()!.disabled).toBe(true);
	});

	it('공개 기능이 설정되지 않았으면 공개 버튼이 꺼진다', () => {
		setup({ configured: false });
		expect(publishButton()!.disabled).toBe(true);
	});

	it('GitHub를 확인하지 못해도(unknown) 공개 버튼은 쓸 수 있다', async () => {
		const { onPublish } = setup({ connection: { ...CONNECTED, status: 'unknown', visibility: 'unknown', message: 'x' } });
		await fireEvent.click(publishButton()!);
		expect(onPublish).toHaveBeenCalled();
	});

	it('보관된 강좌에는 공개 버튼도 안내도 없다(AC5)', () => {
		setup({ archived: true });
		expect(publishButton()).toBeNull();
		setup({ archived: true, status: 'live' });
		expect(screen.queryByText('수업이 끝난 뒤 공개할 수 있습니다.')).toBeNull();
	});

	it('공개 상태를 아직 모르면(카드를 불러오는 중이거나 실패) 상태와 공개 버튼을 보이지 않는다', () => {
		setup({ card: null });
		expect(publishButton()).toBeNull();
		expect(screen.queryByText('공개 안 함')).toBeNull();
		expect(screen.getByText('3주차 1회차')).toBeTruthy();
		expect(screen.getByText('슬라이드 PDF (공개용)')).toBeTruthy();
	});
});

describe('공개 상태 표시 (AC3, AC16의 표시)', () => {
	it('공개됨 · 날짜와 저장소에서 보기 링크, 공개 버튼은 없다', () => {
		setup({ card: PUBLISHED });
		expect(screen.getByText('공개됨 · 2026-12-03')).toBeTruthy();
		const link = screen.getByRole('link', { name: /저장소에서 보기/ });
		expect(link.getAttribute('href')).toBe(PUBLISHED.folder_url);
		expect(link.getAttribute('rel')).toContain('noopener');
		expect(publishButton()).toBeNull();
	});

	it('공개됨인 회차를 이어서 수업 중이면 "수업이 끝난 뒤 다시 공개할 수 있습니다."가 보인다(AC23)', () => {
		setup({ card: PUBLISHED, status: 'live' });
		expect(screen.getByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeTruthy();
	});

	it('공개 중: 정보 배지만 있고 버튼이 없다', () => {
		setup({ card: { ...NONE, state: 'publishing' } });
		expect(screen.getByText('공개 중')).toBeTruthy();
		expect(publishButton()).toBeNull();
	});

	it('확인 중: 경고 배지와 "공개 결과를 확인하는 중…"', () => {
		setup({ card: { ...NONE, state: 'checking' } });
		expect(screen.getByText('확인 중')).toBeTruthy();
		expect(screen.getByText('공개 결과를 확인하는 중…')).toBeTruthy();
		expect(publishButton()).toBeNull();
	});

	it('상태는 아이콘이나 글로 보인다(색만으로 말하지 않는다)', () => {
		setup({ card: PUBLISHED });
		const badge = screen.getByText('공개됨 · 2026-12-03');
		expect(badge.querySelector('svg')).toBeTruthy();
	});
});

describe('슬라이드 PDF 줄 (T022 연결)', () => {
	it('행 안에 PDF 연결 카드가 있고 강좌 PDF 목록을 확인한다', async () => {
		setup();
		expect(await screen.findByText('연결된 PDF 없음')).toBeTruthy();
		expect(api.fetchCoursePdfs).toHaveBeenCalledWith(7);
	});

	it('보관된 강좌에서는 PDF 연결 버튼이 없다(목업: canEditPdf)', async () => {
		setup({ archived: true });
		await screen.findByText('연결된 PDF 없음');
		expect(screen.queryByRole('button', { name: /PDF/ })).toBeNull();
	});

	it('행에 회차 이름이 있다', () => {
		setup();
		expect(within(screen.getByRole('listitem')).getByText('3주차 1회차')).toBeTruthy();
	});
});

describe('다시 공개와 내리기 (AC20, AC23)', () => {
	it('공개된 종료 회차: 마지막 공개 날짜, 저장소 링크, 다시 공개, 내리기가 보인다(AC20)', () => {
		setup({ card: PUBLISHED });
		expect(screen.getByText('공개됨 · 2026-12-03')).toBeTruthy();
		expect(screen.getByRole('link', { name: /저장소에서 보기/ }).getAttribute('href')).toBe(PUBLISHED.folder_url);
		expect(republishButton()).toBeTruthy();
		expect(unpublishButton()).toBeTruthy();
		expect(publishButton()).toBeNull();
	});

	it('버튼의 읽는 이름에 회차 이름이 붙고 보이는 글자로 시작한다', () => {
		setup({ card: PUBLISHED });
		expect(republishButton()!.getAttribute('aria-label')).toBe('다시 공개: 3주차 1회차');
		expect(unpublishButton()!.getAttribute('aria-label')).toBe('내리기: 3주차 1회차');
	});

	it('다시 공개를 누르면 그 회차로 다시 공개 준비를 요청한다', async () => {
		const { onRepublish, onPublish } = setup({ card: PUBLISHED });
		await fireEvent.click(republishButton()!);
		expect(onRepublish).toHaveBeenCalledWith(3);
		expect(onPublish).not.toHaveBeenCalled();
	});

	it('내리기를 누르면 그 회차로 내리기 확인을 요청한다', async () => {
		const { onUnpublish } = setup({ card: PUBLISHED });
		await fireEvent.click(unpublishButton()!);
		expect(onUnpublish).toHaveBeenCalledWith(3);
	});

	it('진행 중으로 되돌린 회차: 다시 공개 대신 안내 문구, 내리기는 쓸 수 있다(AC23)', async () => {
		const { onUnpublish } = setup({ card: PUBLISHED, status: 'live' });
		expect(republishButton()).toBeNull();
		expect(screen.getByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeTruthy();
		expect(screen.getByText('공개됨 · 2026-12-03')).toBeTruthy(); // 공개됨 표시는 그대로
		expect(unpublishButton()!.disabled).toBe(false);
		await fireEvent.click(unpublishButton()!);
		expect(onUnpublish).toHaveBeenCalledWith(3);
	});

	it('예정 회차도 공개됨이면 같은 안내와 내리기', () => {
		setup({ card: PUBLISHED, status: 'scheduled' });
		expect(republishButton()).toBeNull();
		expect(screen.getByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeTruthy();
		expect(unpublishButton()).toBeTruthy();
	});

	it('공개 안 함인 회차에는 다시 공개·내리기가 없다', () => {
		setup();
		expect(republishButton()).toBeNull();
		expect(unpublishButton()).toBeNull();
	});

	it('공개 중·확인 중에는 다시 공개·내리기가 없다', () => {
		for (const state of ['publishing', 'checking'] as const) {
			setup({ card: { ...PUBLISHED, state } });
			expect(republishButton()).toBeNull();
			expect(unpublishButton()).toBeNull();
			cleanup();
		}
	});

	it('보관된 강좌에서는 공개됨 표시만 보이고 버튼이 없다(AC5)', () => {
		setup({ card: PUBLISHED, archived: true });
		expect(screen.getByText('공개됨 · 2026-12-03')).toBeTruthy();
		expect(republishButton()).toBeNull();
		expect(unpublishButton()).toBeNull();
		expect(screen.queryByText('수업이 끝난 뒤 다시 공개할 수 있습니다.')).toBeNull();
	});

	it('내리는 중(busy)에는 두 버튼이 꺼진다', () => {
		setup({ card: PUBLISHED, busy: true });
		expect(republishButton()!.disabled).toBe(true);
		expect(unpublishButton()!.disabled).toBe(true);
	});

	it('저장소에 접근할 수 없거나 설정이 없으면 두 버튼이 꺼진다(AC4)', () => {
		setup({ card: PUBLISHED, connection: { ...CONNECTED, status: 'unreachable' } });
		expect(republishButton()!.disabled).toBe(true);
		expect(unpublishButton()!.disabled).toBe(true);
	});

	it('내리기 버튼은 위험색 테두리다(색만으로 말하지 않고 글자도 있다)', () => {
		setup({ card: PUBLISHED });
		expect(unpublishButton()!.className).toContain('border-destructive');
		expect(unpublishButton()!.textContent?.trim()).toBe('내리기');
	});
});
