// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchUnpublishInfo: vi.fn(), startUnpublish: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError, type UnpublishInfo } from '#lib/api.js';
import UnpublishFlow from './UnpublishFlow.svelte';

const SPEC_TEXT =
	'저장소에서 이 회차 폴더를 지우는 새 기록을 남깁니다. 이전에 올린 내용은 저장소 기록에 계속 남아 있습니다.';
const INFO: UnpublishInfo = {
	repo: 'me/notes',
	repo_url: 'https://github.com/me/notes',
	folder: 'published/c7/s3-week3',
	folder_url: 'https://github.com/me/notes/tree/abc/published/c7/s3-week3',
	file_count: 4,
	last_published_at: '2026-12-03T07:42:00+00:00',
	blocked: null
};

function setup() {
	const onStarted = vi.fn();
	const onClose = vi.fn();
	const onProblem = vi.fn();
	render(UnpublishFlow, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onStarted, onClose, onProblem });
	return { onStarted, onClose, onProblem };
}
const dialog = () => screen.findByRole('alertdialog');

beforeEach(() => {
	api.fetchUnpublishInfo.mockReset().mockResolvedValue(INFO);
	api.startUnpublish.mockReset().mockResolvedValue({ attempt_id: 21 });
});
afterEach(cleanup);

describe('내리기 확인 (AC22)', () => {
	it('서버에서 받은 값(저장소, 폴더, 지울 파일 수)과 스펙 확인 문구를 보인다', async () => {
		setup();
		const box = await dialog();
		expect(api.fetchUnpublishInfo).toHaveBeenCalledWith(7, 3);
		expect(within(box).getByRole('heading', { name: '내리기' })).toBeTruthy();
		expect(within(box).getByText(SPEC_TEXT)).toBeTruthy();
		expect(box.textContent).toContain('me/notes');
		expect(box.textContent).toContain('published/c7/s3-week3');
		expect(box.textContent).toContain('최대 4개');
		expect(within(box).getByRole('button', { name: '취소' })).toBeTruthy();
		expect(within(box).getByRole('button', { name: '내리기' })).toBeTruthy();
	});

	it('열리면 초점은 취소에 있어 Enter를 잘못 눌러도 내려가지 않는다', async () => {
		setup();
		const box = await dialog();
		await waitFor(() => expect(document.activeElement).toBe(within(box).getByRole('button', { name: '취소' })));
		expect(api.startUnpublish).not.toHaveBeenCalled();
	});

	it('확인하면 내리기를 시작하고 시도 번호를 넘긴 뒤 닫는다', async () => {
		const { onStarted, onClose } = setup();
		await fireEvent.click(within(await dialog()).getByRole('button', { name: '내리기' }));
		await waitFor(() => expect(onStarted).toHaveBeenCalledWith(21));
		expect(api.startUnpublish).toHaveBeenCalledWith(7, 3);
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});

	it('취소하면 아무것도 보내지 않고 닫는다', async () => {
		const { onStarted, onClose } = setup();
		await fireEvent.click(within(await dialog()).getByRole('button', { name: '취소' }));
		await waitFor(() => expect(onClose).toHaveBeenCalled());
		expect(api.startUnpublish).not.toHaveBeenCalled();
		expect(onStarted).not.toHaveBeenCalled();
	});

	it('시작이 거절되면(409) 서버 문구를 창 안에 보이고 창은 그대로 둔다', async () => {
		api.startUnpublish.mockRejectedValue(new ApiError(409, '다른 화면에서 공개하는 중입니다.', undefined, { code: 'publishing' }));
		const { onStarted, onClose } = setup();
		const box = await dialog();
		await fireEvent.click(within(box).getByRole('button', { name: '내리기' }));
		expect(await within(box).findByText('다른 화면에서 공개하는 중입니다.')).toBeTruthy();
		expect(onStarted).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it('네트워크 오류면 짧은 안내를 창 안에 보인다', async () => {
		api.startUnpublish.mockRejectedValue(new TypeError('network'));
		setup();
		const box = await dialog();
		await fireEvent.click(within(box).getByRole('button', { name: '내리기' }));
		expect(await within(box).findByText('내리기를 시작하지 못했습니다.')).toBeTruthy();
	});
});

describe('내릴 수 없을 때', () => {
	it('blocked 이유가 있으면 창을 열지 않고 이유를 알린 뒤 닫는다(보관, 공개 중)', async () => {
		api.fetchUnpublishInfo.mockResolvedValue({ ...INFO, blocked: '다른 화면에서 공개하는 중입니다.' });
		const { onProblem, onClose } = setup();
		await waitFor(() => expect(onProblem).toHaveBeenCalledWith({ title: '다른 화면에서 공개하는 중입니다.' }));
		expect(onClose).toHaveBeenCalled();
		expect(screen.queryByRole('alertdialog')).toBeNull();
	});

	it('정보를 못 받으면 서버 문구(409 not_published)를 알린다', async () => {
		api.fetchUnpublishInfo.mockRejectedValue(new ApiError(409, '공개된 회차가 아닙니다.', undefined, { code: 'not_published' }));
		const { onProblem, onClose } = setup();
		await waitFor(() => expect(onProblem).toHaveBeenCalledWith({ title: '공개된 회차가 아닙니다.' }));
		expect(onClose).toHaveBeenCalled();
	});

	it('서버 문구가 없는 오류는 짧은 안내로 알린다', async () => {
		api.fetchUnpublishInfo.mockRejectedValue(new TypeError('network'));
		const { onProblem } = setup();
		await waitFor(() =>
			expect(onProblem).toHaveBeenCalledWith({ title: '내리기 정보를 불러오지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' })
		);
	});

	it('정보를 기다리다 닫히면(언마운트) 늦게 온 응답이 아무것도 부르지 않는다', async () => {
		let resolve!: (v: UnpublishInfo) => void;
		api.fetchUnpublishInfo.mockReturnValue(new Promise((r) => (resolve = r)));
		const { onProblem, onClose } = setup();
		cleanup();
		resolve({ ...INFO, blocked: '보관' });
		await Promise.resolve();
		expect(onProblem).not.toHaveBeenCalled();
		expect(onClose).not.toHaveBeenCalled();
	});

	it('정보 조회가 실패한 채 언마운트돼도 처리되지 않은 거부가 없다', async () => {
		let reject!: (e: unknown) => void;
		api.fetchUnpublishInfo.mockReturnValue(new Promise((_, r) => (reject = r)));
		const { onProblem } = setup();
		cleanup();
		reject(new TypeError('x'));
		await Promise.resolve();
		expect(onProblem).not.toHaveBeenCalled();
	});
});
