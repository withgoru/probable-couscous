// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ fetchPublishPreview: vi.fn(), startPublish: vi.fn(), fetchPublishAttempt: vi.fn() }));
vi.mock('#lib/api.js', async (original) => ({ ...(await original<object>()), ...api }));

import { ApiError, type PublishPreview } from '#lib/api.js';
import PublishPrepare from './PublishPrepare.svelte';

const MB = 1024 * 1024;
const LIMIT = '한 번에 파일 300개, 60MB까지 공개할 수 있습니다. 항목을 줄여 주세요.';
const ACK = '공개하면 저장소 기록에 남아 지우거나 되돌리기 어렵습니다. 학생이 만든 채팅과 응답은 포함되지 않습니다.';
const PDF_ASK = 'PDF에 발표자 노트가 없는지 확인해 주세요.';
const PDF_BOX = '이 PDF에 발표자 노트가 없음을 확인했습니다';

const cand = (id: number, preview: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
	id,
	checked: false,
	is_new: false,
	warning: null,
	blocked: null,
	file_count: 0,
	bytes: 0,
	preview,
	...over
});
function makePreview(over: Record<string, unknown> = {}): PublishPreview {
	return {
		session: { id: 3, title: '3주차 1회차', status: 'ended', version: 1, started_at: null },
		state: 'none',
		republish: false,
		last_published_at: null,
		blocked: null,
		repo: { name: 'me/notes', status: 'connected', visibility: 'public', message: null },
		repo_url: 'https://github.com/me/notes',
		pages: { state: 'on' },
		limits: { max_files: 300, max_bytes: 60 * MB },
		document: { file_count: 1, bytes: 4096 },
		items: {
			empty_message: null,
			candidates: [
				cand(1, { text: '실습 프롬프트: fetch로 불러오기', url: null }, { checked: true, bytes: 1024 }),
				cand(2, { text: '수강생 07님이 물어본 내용', url: 'https://example.com/a' }, { warning: '학생 개인 정보로 보이는 내용이 있습니다.', bytes: 512 })
			]
		},
		pdf: {
			empty_message: null,
			candidates: [cand(9, { name: 'week03.pdf', size_bytes: 2 * MB }, { file_count: 1, bytes: 2 * MB, needs_notes_confirmation: true })]
		},
		deck: {
			empty_message: null,
			message: null,
			candidates: [
				cand(5, { name: '3주차 슬라이드', slide_count: 30, file_count: 40, size_bytes: 10 * MB }, { file_count: 40, bytes: 10 * MB }),
				cand(6, { name: '이전 빌드', slide_count: 10, file_count: 0, size_bytes: 0 }, { blocked: '이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다.' })
			]
		},
		quizzes: {
			empty_message: null,
			candidates: [
				cand(
					21,
					{
						kind: 'choice',
						prompt: 'HTTP 404는?',
						choices: [
							{ text: '서버 오류', correct: false },
							{ text: '찾을 수 없음', correct: true }
						],
						distribution: [
							{ text: '서버 오류', percent: 30 },
							{ text: '찾을 수 없음', percent: 70 }
						],
						other: { percent: 10 },
						correct_percent: null,
						correct_band: '60~80%'
					},
					{ bytes: 300 }
				),
				cand(22, { kind: 'short', prompt: '요청과 응답의 차이는?', total: 31 }, { bytes: 100 })
			]
		},
		snapshot: 'snap-1',
		...over
	} as unknown as PublishPreview;
}

function setup(preview: PublishPreview = makePreview()) {
	api.fetchPublishPreview.mockResolvedValue(preview);
	const onBack = vi.fn();
	const onStarted = vi.fn();
	const view = render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack, onStarted });
	return { onBack, onStarted, view };
}
const ready = async () => {
	await screen.findByRole('heading', { level: 3, name: '올라갈 내용' }); // 미리보기를 받은 뒤
	return screen.getByRole('heading', { name: '공개 준비 · 3주차 1회차' });
};
const box = (name: string | RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const publishBtn = () => screen.getByRole('button', { name: '공개하기' }) as HTMLButtonElement;
const ack = () => box(/^공개하면 저장소 기록에 남아/);

beforeEach(() => {
	api.fetchPublishPreview.mockReset();
	api.startPublish.mockReset();
	api.fetchPublishAttempt.mockReset();
	api.fetchPublishAttempt.mockResolvedValue({ state: 'running' });
	sessionStorage.clear();
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe('네 구역과 기본 체크 (AC9)', () => {
	it('미리보기를 한 번만 받고 네 구역을 보인다', async () => {
		setup();
		await ready();
		expect(api.fetchPublishPreview).toHaveBeenCalledTimes(1);
		expect(api.fetchPublishPreview).toHaveBeenCalledWith(7, 3);
		for (const name of ['보낸 항목', '슬라이드 PDF', '슬라이드 묶음', '퀴즈 결과']) {
			expect(screen.getByRole('heading', { level: 3, name })).toBeTruthy();
		}
	});

	it('보낸 항목은 기본 체크, 경고가 있는 항목·PDF·묶음·퀴즈는 해제', async () => {
		setup();
		await ready();
		expect(box(/실습 프롬프트/).checked).toBe(true);
		expect(box(/수강생 07님/).checked).toBe(false);
		expect(box(/week03\.pdf/).checked).toBe(false);
		expect(box(/3주차 슬라이드/).checked).toBe(false);
		expect(box(/HTTP 404는/).checked).toBe(false);
	});

	it('후보가 없는 구역은 서버가 준 "이 회차에는 ○○가 없습니다."를 보인다', async () => {
		const p = makePreview({
			pdf: { empty_message: '이 회차에는 슬라이드 PDF가 없습니다.', candidates: [] },
			quizzes: { empty_message: '이 회차에는 퀴즈 결과가 없습니다.', candidates: [] }
		});
		setup(p);
		await ready();
		expect(screen.getByText('이 회차에는 슬라이드 PDF가 없습니다.')).toBeTruthy();
		expect(screen.getByText('이 회차에는 퀴즈 결과가 없습니다.')).toBeTruthy();
	});

	it('제목에 초점이 간다(화면이 바뀌었음을 알린다)', async () => {
		setup();
		const h = await ready();
		expect(document.activeElement).toBe(h);
	});
});

describe('미리보기 (AC10)', () => {
	it('버튼은 aria-expanded로 펼치고 다시 누르면 접는다', async () => {
		setup();
		await ready();
		const btn = screen.getByRole('button', { name: /^미리보기: 실습 프롬프트/ });
		expect(btn.getAttribute('aria-expanded')).toBe('false');
		await fireEvent.click(btn);
		expect(btn.getAttribute('aria-expanded')).toBe('true');
		expect(btn.textContent).toContain('미리보기 접기');
		const region = document.getElementById(btn.getAttribute('aria-controls')!)!;
		expect(region.textContent).toContain('실습 프롬프트: fetch로 불러오기');
		await fireEvent.click(btn);
		expect(btn.getAttribute('aria-expanded')).toBe('false');
		expect(document.getElementById(btn.getAttribute('aria-controls')!)).toBeNull();
	});

	it('글과 링크가 그대로, 링크는 글자로 보인다', async () => {
		setup();
		await ready();
		await fireEvent.click(screen.getByRole('button', { name: /^미리보기: 수강생 07님/ }));
		expect(screen.getByText(/수강생 07님이 물어본 내용/, { selector: 'pre' }).textContent).toContain('https://example.com/a');
		expect(screen.queryByRole('link', { name: /example\.com/ })).toBeNull();
	});

	it('파일은 이름과 크기, 묶음은 이름·파일 수·크기', async () => {
		setup();
		await ready();
		await fireEvent.click(screen.getByRole('button', { name: /^미리보기: week03\.pdf/ }));
		expect(screen.getByText(/^파일 이름 week03\.pdf/, { selector: 'pre' }).textContent).toContain('2.0MB');
		await fireEvent.click(screen.getByRole('button', { name: /^미리보기: 3주차 슬라이드/ }));
		expect(screen.getByText(/^묶음 이름 3주차 슬라이드/, { selector: 'pre' }).textContent).toMatch(/파일 40개.*10\.0MB/);
	});

	it('객관식은 문제·선택지·정답·분포·기타·정답률 구간, 단답은 응답 N명만', async () => {
		setup();
		await ready();
		await fireEvent.click(screen.getByRole('button', { name: /^미리보기: 객관식 · HTTP 404는/ }));
		const text = screen.getByText(/^문제 HTTP 404는\?/, { selector: 'pre' }).textContent!;
		expect(text).toContain('찾을 수 없음 (정답)');
		expect(text).toContain('찾을 수 없음 70%');
		expect(text).toContain('기타 10%');
		expect(text).toContain('정답률 60~80%');
		await fireEvent.click(screen.getByRole('button', { name: /^미리보기: 단답 · 요청과 응답/ }));
		const short = screen.getByText(/^문제 요청과 응답의 차이는\?/, { selector: 'pre' }).textContent!;
		expect(short).toContain('응답 31명');
		expect(short).not.toContain('정답');
	});
});

describe('경고와 막힌 묶음 (AC12, AC13)', () => {
	it('경고는 아이콘과 문구, 기본 해제이고 직접 체크하면 포함된다', async () => {
		setup();
		await ready();
		const row = box(/수강생 07님/).closest('li')!;
		const warn = within(row).getByText('학생 개인 정보로 보이는 내용이 있습니다.');
		expect(warn.closest('p')!.querySelector('svg')).toBeTruthy();
		await fireEvent.click(box(/수강생 07님/));
		expect(box(/수강생 07님/).checked).toBe(true);
	});

	it('발표자 노트를 뺄 수 없는 묶음은 체크할 수 없고 이유가 자물쇠와 보인다', async () => {
		setup();
		await ready();
		const b = box(/이전 빌드/);
		expect(b.disabled).toBe(true);
		const note = within(b.closest('li')!).getByText('이 묶음은 발표자 노트를 뺄 수 없어 공개할 수 없습니다.');
		expect(note.closest('p')!.querySelector('svg')).toBeTruthy();
	});

	it('Pages가 꺼져 있으면 묶음 구역에 안내가 보이고 체크와 공개는 할 수 있다', async () => {
		const p = makePreview();
		(p.deck as { message: string | null }).message = '저장소에서 GitHub Pages를 켜야 묶음이 열립니다.';
		setup(p);
		await ready();
		const section = screen.getByRole('heading', { level: 3, name: '슬라이드 묶음' }).closest('section')!;
		expect(within(section).getByText('저장소에서 GitHub Pages를 켜야 묶음이 열립니다.')).toBeTruthy();
		await fireEvent.click(box(/3주차 슬라이드/));
		await fireEvent.click(ack());
		expect(publishBtn().disabled).toBe(false);
	});
});

describe('PDF 발표자 노트 확인 (AC12)', () => {
	it('PDF를 체크하면 확인 상자가 나오고 누르기 전엔 공개할 수 없다', async () => {
		setup();
		await ready();
		expect(screen.queryByRole('checkbox', { name: PDF_BOX })).toBeNull();
		await fireEvent.click(box(/week03\.pdf/));
		const confirm = box(PDF_BOX);
		expect(confirm.checked).toBe(false);
		await fireEvent.click(ack());
		expect(publishBtn().disabled).toBe(true);
		expect(screen.getByText(PDF_ASK)).toBeTruthy();
		await fireEvent.click(confirm);
		expect(publishBtn().disabled).toBe(false);
		expect(screen.queryByText(PDF_ASK)).toBeNull();
	});

	it('PDF 체크를 풀었다 다시 체크하면 확인 상자를 다시 눌러야 한다', async () => {
		setup();
		await ready();
		await fireEvent.click(box(/week03\.pdf/));
		await fireEvent.click(box(PDF_BOX));
		await fireEvent.click(box(/week03\.pdf/));
		expect(screen.queryByRole('checkbox', { name: PDF_BOX })).toBeNull();
		await fireEvent.click(box(/week03\.pdf/));
		expect(box(PDF_BOX).checked).toBe(false);
	});
});

describe('막힘 문구와 합계 (AC14, AC15)', () => {
	it('고른 항목이 없으면 문구가 보이고 공개하기는 꺼져 있다', async () => {
		setup();
		await ready();
		await fireEvent.click(box(/실습 프롬프트/));
		expect(screen.getByText('공개할 항목을 하나 이상 고르세요.')).toBeTruthy();
		await fireEvent.click(ack());
		expect(publishBtn().disabled).toBe(true);
		expect(publishBtn().getAttribute('aria-describedby')).toBeTruthy();
	});

	it('저장소 이름·공개 여부·항목 수·파일 수·전체 크기를 보인다', async () => {
		setup();
		await ready();
		const sum = screen.getByRole('heading', { level: 3, name: '올라갈 내용' }).closest('section')!;
		expect(sum.textContent).toContain('me/notes');
		expect(sum.textContent).toContain('published/');
		expect(within(sum).getByText('누구나 볼 수 있는 저장소입니다.')).toBeTruthy();
		expect(within(sum).getByText('항목 1개 · 파일 1개 · 5KB')).toBeTruthy(); // 문서 4096 + 항목 1024
		await fireEvent.click(box(/3주차 슬라이드/));
		expect(within(sum).getByText(/^항목 2개 · 파일 41개 · 10\.0MB$/)).toBeTruthy();
	});

	it('비공개·알 수 없음 문구도 그대로 보인다', async () => {
		const p = makePreview();
		(p.repo as { visibility: string }).visibility = 'private';
		setup(p);
		await ready();
		expect(screen.getByText('비공개 저장소입니다.')).toBeTruthy();
	});

	it('확인 상자를 체크해야 공개하기가 켜진다', async () => {
		setup();
		await ready();
		expect(box(/^공개하면 저장소 기록에 남아/).closest('label')!.textContent).toContain(ACK);
		expect(publishBtn().disabled).toBe(true);
		await fireEvent.click(ack());
		expect(publishBtn().disabled).toBe(false);
	});

	it('합계가 300개를 넘으면 한도 문구와 함께 꺼지고 체크는 된다', async () => {
		const p = makePreview();
		(p.deck.candidates[0] as { file_count: number }).file_count = 320;
		setup(p);
		await ready();
		await fireEvent.click(box(/3주차 슬라이드/));
		expect(box(/3주차 슬라이드/).checked).toBe(true);
		await fireEvent.click(ack());
		expect(screen.getByText(LIMIT)).toBeTruthy();
		expect(publishBtn().disabled).toBe(true);
	});

	it('합계가 60MB를 넘어도 같다', async () => {
		const p = makePreview();
		(p.deck.candidates[0] as { bytes: number }).bytes = 61 * MB;
		setup(p);
		await ready();
		await fireEvent.click(box(/3주차 슬라이드/));
		await fireEvent.click(ack());
		expect(screen.getByText(LIMIT)).toBeTruthy();
		expect(publishBtn().disabled).toBe(true);
	});

	it('막힘 문구는 한 번에 한 가지만 보인다', async () => {
		const p = makePreview();
		(p.deck.candidates[0] as { bytes: number }).bytes = 61 * MB;
		setup(p);
		await ready();
		await fireEvent.click(box(/3주차 슬라이드/));
		await fireEvent.click(box(/week03\.pdf/));
		expect(screen.getByText(PDF_ASK)).toBeTruthy();
		expect(screen.queryByText(LIMIT)).toBeNull();
		await fireEvent.click(box(PDF_BOX));
		expect(screen.getByText(LIMIT)).toBeTruthy();
		expect(screen.queryByText(PDF_ASK)).toBeNull();
	});

	it('서버가 막은 회차(보관됨, 접근 불가, 공개 중)는 이유를 보이고 공개할 수 없다', async () => {
		setup(makePreview({ blocked: '다른 화면에서 공개하는 중입니다.' }));
		await ready();
		expect(screen.getByText('다른 화면에서 공개하는 중입니다.')).toBeTruthy();
		await fireEvent.click(ack());
		expect(publishBtn().disabled).toBe(true);
	});
});

describe('공개하기 (AC14, AC17)', () => {
	async function arm() {
		await ready();
		await fireEvent.click(ack());
	}

	it('고른 번호와 snapshot과 확인 값을 보내고 시도 번호를 넘긴다', async () => {
		api.startPublish.mockResolvedValue({ attempt_id: 11 });
		const { onStarted } = setup();
		await arm();
		await fireEvent.click(box(/수강생 07님/));
		await fireEvent.click(box(/week03\.pdf/));
		await fireEvent.click(box(PDF_BOX));
		await fireEvent.click(publishBtn());
		await waitFor(() => expect(onStarted).toHaveBeenCalledWith(11));
		expect(api.startPublish).toHaveBeenCalledWith(7, 3, {
			selection: { items: [1, 2], pdf: 9, deck: null, quizzes: [] },
			snapshot: 'snap-1',
			confirmed: true,
			pdf_notes_confirmed: true
		});
	});

	it('PDF를 고르지 않았으면 pdf_notes_confirmed는 거짓이다', async () => {
		api.startPublish.mockResolvedValue({ attempt_id: 1 });
		setup();
		await arm();
		await fireEvent.click(publishBtn());
		await waitFor(() => expect(api.startPublish).toHaveBeenCalled());
		expect(api.startPublish.mock.calls[0][2]).toMatchObject({ pdf_notes_confirmed: false });
	});

	it('두 번 눌러도 한 번만 보내고, 진행 문구는 role=status 한 곳에 보인다', async () => {
		let resolve!: (v: { attempt_id: number }) => void;
		api.startPublish.mockReturnValue(new Promise((r) => (resolve = r)));
		setup();
		await arm();
		const btn = publishBtn();
		await fireEvent.click(btn);
		await fireEvent.click(btn);
		expect(api.startPublish).toHaveBeenCalledTimes(1);
		expect(await screen.findAllByRole('status')).toHaveLength(1);
		expect(screen.getByRole('status').textContent).toContain('공개하는 중…');
		expect(publishBtn().disabled).toBe(true);
		resolve({ attempt_id: 4 });
		await waitFor(() => expect(screen.getByRole('status').textContent).toContain('공개하는 중…'));
	});

	it('목록이 바뀌었으면(409) 서버 문구를 보이고 고른 것과 확인 상자는 남는다', async () => {
		api.startPublish.mockRejectedValue(new ApiError(409, '내용이 바뀌었습니다. 목록을 다시 확인해 주세요.', null, { code: 'stale' }));
		const { onStarted } = setup();
		await arm();
		await fireEvent.click(box(/수강생 07님/));
		await fireEvent.click(publishBtn());
		expect((await screen.findByRole('alert')).textContent).toContain('내용이 바뀌었습니다. 목록을 다시 확인해 주세요.');
		expect(onStarted).not.toHaveBeenCalled();
		expect(box(/수강생 07님/).checked).toBe(true);
		expect(ack().checked).toBe(true);
		expect(publishBtn().disabled).toBe(false);
	});

	it('서버 문구가 없는 실패는 무엇이 잘못됐고 어떻게 하는지 알린다', async () => {
		api.startPublish.mockRejectedValue(new TypeError('network'));
		setup();
		await arm();
		await fireEvent.click(publishBtn());
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('공개를 시작하지 못했습니다.');
		expect(alert.textContent).toContain('잠시 뒤 다시 눌러 주세요.');
	});
});

describe('돌아가기와 불러오기 실패', () => {
	it('관리 페이지로, 취소는 돌아간다', async () => {
		const { onBack } = setup();
		await ready();
		await fireEvent.click(screen.getByRole('button', { name: '관리 페이지로' }));
		await fireEvent.click(screen.getByRole('button', { name: '취소' }));
		expect(onBack).toHaveBeenCalledTimes(2);
	});

	it('불러오지 못하면(409 종료 아님 등) 서버 문구와 돌아가기를 보인다', async () => {
		api.fetchPublishPreview.mockRejectedValue(new ApiError(409, '수업이 끝난 뒤 공개할 수 있습니다.', null, { code: 'not_ended' }));
		const onBack = vi.fn();
		render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack, onStarted: vi.fn() });
		expect((await screen.findByRole('alert')).textContent).toContain('수업이 끝난 뒤 공개할 수 있습니다.');
		await fireEvent.click(screen.getByRole('button', { name: '관리 페이지로' }));
		expect(onBack).toHaveBeenCalled();
	});

	it('문구 없는 실패는 일반 안내', async () => {
		api.fetchPublishPreview.mockRejectedValue(new TypeError('x'));
		render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack: vi.fn(), onStarted: vi.fn() });
		expect((await screen.findByRole('alert')).textContent).toContain('공개할 내용을 불러오지 못했습니다.');
	});
});

describe('진행·결과·실패 (AC16, AC17, T024)', () => {
	const FAILED = '공개하지 못했습니다. 저장소에는 아무것도 올라가지 않았습니다. 잠시 뒤 다시 눌러 주세요.';
	const OK_URL = 'https://github.com/me/notes/tree/abc/published/w3';

	async function start() {
		api.startPublish.mockResolvedValue({ attempt_id: 11 });
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const s = setup();
		await ready();
		await fireEvent.click(ack());
		await fireEvent.click(publishBtn());
		await waitFor(() => expect(api.startPublish).toHaveBeenCalled());
		return s;
	}
	const tick = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);
	const status = () => screen.getByRole('status');

	it('1초마다 그 시도의 상태를 묻고 진행 중에는 "공개하는 중…"만 보인다', async () => {
		await start();
		expect(status().textContent).toContain('공개하는 중…');
		await tick(); await tick(); await tick();
		expect(api.fetchPublishAttempt.mock.calls.length).toBeGreaterThanOrEqual(3);
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 3, 11);
		expect(status().textContent).toContain('공개하는 중…');
		expect(screen.getAllByRole('status')).toHaveLength(1);
	});

	it('성공하면 "공개했습니다."와 올라간 위치 링크를 같은 status 안에 보이고 더 묻지 않는다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: 'https://github.com/me/notes/commit/abc', folder_url: OK_URL });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
		const link = within(status()).getByRole('link', { name: /저장소에서 보기/ }) as HTMLAnchorElement;
		expect(link.href).toBe(OK_URL);
		expect(link.rel).toContain('noopener');
		expect(status().textContent).not.toContain('공개하는 중…');
		expect(screen.getAllByRole('status')).toHaveLength(1);
		const n = api.fetchPublishAttempt.mock.calls.length;
		await tick(3000);
		expect(api.fetchPublishAttempt.mock.calls.length).toBe(n);
		expect(publishBtn().disabled).toBe(true); // 한 번 올라간 뒤에는 같은 화면에서 또 올리지 않는다
	});

	it('폴더 링크가 없으면 커밋 링크를 쓴다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: 'https://github.com/me/notes/commit/abc', folder_url: null });
		await start();
		await tick();
		const link = (await within(status()).findByRole('link', { name: /저장소에서 보기/ })) as HTMLAnchorElement;
		expect(link.href).toBe('https://github.com/me/notes/commit/abc');
	});

	it('성공이어도 링크 주소가 없으면 링크 없이 "공개했습니다."만 보인다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: null });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
		expect(within(status()).queryByRole('link')).toBeNull();
	});

	it('실패하면 서버 문구를 status 안에 보이고 고른 항목과 확인 상자가 남으며 다시 누를 수 있다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'failed', error_code: 'unknown', message: FAILED });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain(FAILED));
		expect(status().textContent).not.toContain('공개하는 중…');
		expect(screen.getAllByRole('status')).toHaveLength(1);
		expect(box(/실습 프롬프트/).checked).toBe(true);
		expect(ack().checked).toBe(true);
		expect(publishBtn().disabled).toBe(false);
		expect(box(/실습 프롬프트/).disabled).toBe(false);
	});

	it('속도 제한 문구도 서버가 준 그대로 보인다', async () => {
		const msg = 'GitHub가 잠시 요청을 막았습니다. 잠시 뒤 다시 눌러 주세요.';
		api.fetchPublishAttempt.mockResolvedValue({ state: 'failed', error_code: 'rate_limit', message: msg });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain(msg));
	});

	it('실패 뒤 다시 누르면 새 시도를 만들고 다시 "공개하는 중…"이 보인다', async () => {
		api.fetchPublishAttempt.mockResolvedValueOnce({ state: 'failed', error_code: 'unknown', message: FAILED });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain(FAILED));
		api.startPublish.mockResolvedValue({ attempt_id: 12 });
		api.fetchPublishAttempt.mockResolvedValue({ state: 'running' });
		await fireEvent.click(publishBtn());
		await waitFor(() => expect(status().textContent).toContain('공개하는 중…'));
		expect(status().textContent).not.toContain(FAILED);
		await tick();
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 3, 12);
	});

	it('결과를 확인하는 중(checking)이면 "공개 결과를 확인하는 중…"을 보이고 계속 묻는다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'checking' });
		await start();
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개 결과를 확인하는 중…'));
		expect(status().textContent).not.toContain('공개하는 중…');
		expect(publishBtn().disabled).toBe(true); // 확인이 끝나기 전에는 새 공개를 막는다
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: OK_URL });
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
	});

	it('물어보다 네트워크가 끊겨도 진행 문구를 지키고 다시 묻는다', async () => {
		api.fetchPublishAttempt.mockRejectedValueOnce(new TypeError('network'));
		await start();
		await tick();
		expect(status().textContent).toContain('공개하는 중…');
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: OK_URL });
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
	});

	it('조회가 아무것도 돌려주지 않아도(undefined) 오류 없이 진행 문구를 지키고 다시 묻는다', async () => {
		const errors: unknown[] = [];
		const onRej = (e: unknown) => errors.push(e);
		process.on('unhandledRejection', onRej);
		api.fetchPublishAttempt.mockResolvedValue(undefined);
		await start();
		await tick(); await tick();
		await Promise.resolve();
		process.off('unhandledRejection', onRej);
		expect(errors).toEqual([]);
		expect(status().textContent).toContain('공개하는 중…');
		expect(api.fetchPublishAttempt.mock.calls.length).toBeGreaterThanOrEqual(2);
	});

	it('화면을 닫으면 더 묻지 않는다', async () => {
		await start();
		await tick();
		cleanup();
		const n = api.fetchPublishAttempt.mock.calls.length;
		await tick(3000);
		expect(api.fetchPublishAttempt.mock.calls.length).toBe(n);
	});

	it('다른 화면에서 공개 중(409)이면 경고를 보이고 시도를 묻지 않으며 선택은 남는다', async () => {
		api.startPublish.mockRejectedValue(new ApiError(409, '다른 화면에서 공개하는 중입니다.', null, { code: 'publishing' }));
		vi.useFakeTimers({ shouldAdvanceTime: true });
		setup();
		await ready();
		await fireEvent.click(ack());
		await fireEvent.click(publishBtn());
		const alert = await screen.findByRole('alert');
		expect(alert.textContent).toContain('다른 화면에서 공개하는 중입니다.');
		expect(alert.className).toContain('alert-warning');
		await tick(2000);
		expect(api.fetchPublishAttempt).not.toHaveBeenCalled();
		expect(box(/실습 프롬프트/).checked).toBe(true);
		expect(ack().checked).toBe(true);
	});

	it('시도 번호를 브라우저에 적어 두고 끝나면 지운다(새로고침해도 이어 본다)', async () => {
		api.fetchPublishAttempt.mockResolvedValueOnce({ state: 'running' });
		await start();
		expect(sessionStorage.getItem('publish-attempt:7:3')).toBe('11');
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: OK_URL });
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
		expect(sessionStorage.getItem('publish-attempt:7:3')).toBeNull();
	});

	it('진행 중이던 시도로 다시 열면 미리보기 없이 이어서 "공개하는 중…"을 보이고 끝나면 결과를 보인다', async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		api.fetchPublishAttempt.mockResolvedValue({ state: 'running' });
		render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack: vi.fn(), resumeAttemptId: 11 });
		await waitFor(() => expect(status().textContent).toContain('공개하는 중…'));
		expect(api.fetchPublishPreview).not.toHaveBeenCalled();
		expect(api.fetchPublishAttempt).toHaveBeenCalledWith(7, 3, 11);
		api.fetchPublishAttempt.mockResolvedValue({ state: 'succeeded', commit_url: null, folder_url: OK_URL });
		await tick();
		await waitFor(() => expect(status().textContent).toContain('공개했습니다.'));
		expect(screen.getAllByRole('status')).toHaveLength(1);
	});

	it('이어 보기에서 실패였으면 실패 문구를 보이고 미리보기를 새로 받는다', async () => {
		api.fetchPublishAttempt.mockResolvedValue({ state: 'failed', error_code: 'unknown', message: FAILED });
		api.fetchPublishPreview.mockResolvedValue(makePreview());
		render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack: vi.fn(), resumeAttemptId: 11 });
		await screen.findByRole('heading', { level: 3, name: '올라갈 내용' });
		await waitFor(() => expect(status().textContent).toContain(FAILED));
	});
});

describe('다시 공개 (AC21)', () => {
	const again = () =>
		makePreview({
			state: 'published',
			republish: true,
			last_published_at: '2026-12-03T07:42:00+00:00',
			items: {
				empty_message: null,
				candidates: [
					cand(1, { text: '실습 프롬프트: fetch로 불러오기', url: null }, { checked: true, bytes: 1024 }),
					cand(3, { text: '새로 보낸 링크 안내', url: null }, { is_new: true, bytes: 256 })
				]
			}
		});
	const againHeading = () => screen.getByRole('heading', { name: '다시 공개 · 3주차 1회차' });

	it('제목이 "다시 공개 · {회차}"이고 같은 화면(네 구역, 올라갈 내용)이다', async () => {
		setup(again());
		await screen.findByRole('heading', { level: 3, name: '올라갈 내용' });
		expect(againHeading()).toBeTruthy();
		for (const name of ['보낸 항목', '슬라이드 PDF', '슬라이드 묶음', '퀴즈 결과']) {
			expect(screen.getByRole('heading', { level: 3, name })).toBeTruthy();
		}
	});

	it('이전에 올린 선택은 체크되어 있고 새로 생긴 항목은 "새 항목" 배지와 함께 해제되어 있다', async () => {
		setup(again());
		await screen.findByRole('heading', { level: 3, name: '올라갈 내용' });
		expect(box(/실습 프롬프트/).checked).toBe(true);
		expect(box(/새로 보낸 링크 안내/).checked).toBe(false);
		const row = box(/새로 보낸 링크 안내/).closest('li') as HTMLElement;
		const badge = within(row).getByText('새 항목');
		expect(badge.className).toContain('badge-info');
		expect(within(screen.getByText(/^실습 프롬프트/).closest('li') as HTMLElement).queryByText('새 항목')).toBeNull();
	});

	it('확인 문구에 "이전 내용은 저장소 기록에 남습니다."가 더해진다', async () => {
		setup(again());
		await screen.findByRole('heading', { level: 3, name: '올라갈 내용' });
		expect(
			screen.getByRole('checkbox', {
				name: '공개하면 저장소 기록에 남아 지우거나 되돌리기 어렵습니다. 이전 내용은 저장소 기록에 남습니다. 학생이 만든 채팅과 응답은 포함되지 않습니다.'
			})
		).toBeTruthy();
	});

	it('처음 공개에는 새 항목 배지도 추가 문구도 없다', async () => {
		setup();
		await ready();
		expect(screen.queryByText('새 항목')).toBeNull();
		expect(ack().closest('label')!.textContent).not.toContain('이전 내용은');
	});

	it('republish prop이 있으면 미리보기를 받기 전에도 제목이 "다시 공개"다(제목이 바뀌며 낭독되지 않게)', () => {
		api.fetchPublishPreview.mockReturnValue(new Promise(() => {}));
		render(PublishPrepare, { classroomId: 7, sessionId: 3, sessionTitle: '3주차 1회차', onBack: vi.fn(), republish: true });
		expect(againHeading()).toBeTruthy();
	});

	it('다시 공개를 보내면 같은 공개하기 요청이 간다(선택과 snapshot)', async () => {
		api.startPublish.mockResolvedValue({ attempt_id: 31 });
		setup(again());
		await screen.findByRole('heading', { level: 3, name: '올라갈 내용' });
		await fireEvent.click(ack());
		await fireEvent.click(publishBtn());
		await waitFor(() => expect(api.startPublish).toHaveBeenCalled());
		const input = api.startPublish.mock.calls[0][2];
		expect(input.selection.items).toEqual([1]);
		expect(input.snapshot).toBe('snap-1');
		expect(input.confirmed).toBe(true);
	});
});
