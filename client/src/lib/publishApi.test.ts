import { describe, expect, it, vi } from 'vitest';
import {
	ApiError,
	disconnectPublishRepo,
	fetchPdfInfo,
	fetchPublishAttempt,
	fetchPublishCard,
	fetchPublishPreview,
	fetchPublishRecords,
	fetchPublishRepos,
	fetchUnpublishInfo,
	linkPublishRepo,
	publishInstallUrl,
	removePdf,
	startPublish,
	startUnpublish,
	uploadPdf
} from './api';

const json = (status: number, body: unknown) =>
	Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const call = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls[0] as unknown as [string, RequestInit];

describe('수업 후 공개 카드와 연결(T012 서버)', () => {
	it('fetchPublishCard: 카드 한 번에 연결과 회차별 상태를 받는다', async () => {
		const card = { configured: true, message: null, connection: null, settings_url: null, sessions: [] };
		const fetch = vi.fn(() => json(200, card));
		expect(await fetchPublishCard(7, fetch)).toEqual(card);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/publish');
	});

	it('fetchPublishRepos: 방금 인증에서 고를 수 있는 저장소', async () => {
		const body = { repos: [{ id: 5, name: 'me/notes', visibility: 'public' }], settings_url: 'https://github.com/x' };
		const fetch = vi.fn(() => json(200, body));
		expect(await fetchPublishRepos(7, fetch)).toEqual(body);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/publish/repos');
	});

	it('fetchPublishRepos: 시간이 지났으면(409) 서버 안내를 그대로 올린다', async () => {
		const err = await fetchPublishRepos(7, () => json(409, { detail: 'GitHub 확인 시간이 지났습니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.message]).toEqual([409, 'GitHub 확인 시간이 지났습니다.']);
	});

	it('linkPublishRepo: 저장소 번호를 POST하고 결과(빈 저장소 안내 포함)를 받는다', async () => {
		const body = { repo: 'me/notes', visibility: 'private', readme_created: true, message: '빈 저장소라 …' };
		const fetch = vi.fn(() => json(200, body));
		expect(await linkPublishRepo(7, 5, fetch)).toEqual(body);
		const [url, init] = call(fetch);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual(['/api/classrooms/7/publish/link', 'POST', { repo_id: 5 }]);
	});

	it('linkPublishRepo: 고를 수 없는 저장소(422)는 서버 안내를 올린다', async () => {
		const err = await linkPublishRepo(7, 5, () => json(422, { detail: '고를 수 없는 저장소입니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([422, '고를 수 없는 저장소입니다.']);
	});

	it('disconnectPublishRepo: DELETE, 204', async () => {
		const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		await disconnectPublishRepo(7, fetch);
		expect([call(fetch)[0], call(fetch)[1].method]).toEqual(['/api/classrooms/7/publish/link', 'DELETE']);
	});

	it('publishInstallUrl: GitHub로 가는 길은 강좌 번호를 질의로 받는다', () => {
		expect(publishInstallUrl(7)).toBe('/api/publish/github/install?classroom_id=7');
	});
});

describe('슬라이드 PDF(T009 서버, AC7)', () => {
	const file = new File(['%PDF-1.7 x'], '3주차 슬라이드.pdf', { type: 'application/pdf' });
	const PDF = { id: 9, original_name: '3주차 슬라이드.pdf', size_bytes: 10, uploaded_at: '2026-12-01T00:00:00+00:00' };

	it('uploadPdf: 파일 이름은 질의로, 몸은 파일 그대로 PUT하고 올린 PDF를 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, { pdf: PDF }));
		expect(await uploadPdf(7, 3, file, fetch)).toEqual(PDF);
		const [url, init] = call(fetch);
		expect(url).toBe(`/api/classrooms/7/sessions/3/pdf?filename=${encodeURIComponent('3주차 슬라이드.pdf')}`);
		expect(init.method).toBe('PUT');
		expect(init.body).toBe(file);
		expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/pdf');
	});

	it('uploadPdf: 형식·크기 거절(422, 413)은 서버 안내를 그대로 올린다', async () => {
		for (const status of [422, 413]) {
			const err = await uploadPdf(7, 3, file, () => json(status, { detail: 'PDF 파일만 올릴 수 있습니다(최대 30MB).' })).catch((e) => e);
			expect(err).toBeInstanceOf(ApiError);
			expect([err.status, err.message]).toEqual([status, 'PDF 파일만 올릴 수 있습니다(최대 30MB).']);
		}
	});

	it('removePdf: DELETE, 204', async () => {
		const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		await removePdf(7, 3, fetch);
		expect([call(fetch)[0], call(fetch)[1].method]).toEqual(['/api/classrooms/7/sessions/3/pdf', 'DELETE']);
	});

	it('removePdf: 이미 없으면(404) 서버 안내를 올린다', async () => {
		const err = await removePdf(7, 3, () => json(404, { detail: '이 회차에 올린 PDF가 없습니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([404, '이 회차에 올린 PDF가 없습니다.']);
	});

	describe('fetchPdfInfo: 올려 둔 PDF의 이름과 크기(서버에 목록 API가 없어 응답 머리글만 읽는다)', () => {
		const pdfResponse = (disposition: string, length: string | null = '2048') => {
			const cancel = vi.fn();
			const body = new ReadableStream({ cancel });
			const headers: Record<string, string> = { 'Content-Type': 'application/pdf', 'Content-Disposition': disposition };
			if (length !== null) headers['Content-Length'] = length;
			return { res: new Response(body, { status: 200, headers }), cancel };
		};

		it('영문 이름: filename 값과 Content-Length를 쓰고 본문은 받지 않고 닫는다', async () => {
			const { res, cancel } = pdfResponse('inline; filename="week3.pdf"');
			expect(await fetchPdfInfo(7, 3, () => Promise.resolve(res))).toEqual({ original_name: 'week3.pdf', size_bytes: 2048 });
			expect(cancel).toHaveBeenCalled();
		});

		it('한글 이름: filename* (UTF-8, 퍼센트 인코딩)을 읽는다', async () => {
			const { res } = pdfResponse(`inline; filename*=utf-8''${encodeURIComponent('3주차 슬라이드.pdf')}`);
			expect(await fetchPdfInfo(7, 3, () => Promise.resolve(res))).toEqual({ original_name: '3주차 슬라이드.pdf', size_bytes: 2048 });
		});

		it('크기를 알 수 없으면 size_bytes는 null이다', async () => {
			const { res } = pdfResponse('inline; filename="a.pdf"', null);
			expect(await fetchPdfInfo(7, 3, () => Promise.resolve(res))).toEqual({ original_name: 'a.pdf', size_bytes: null });
		});

		it('올린 PDF가 없으면(404) null', async () => {
			const fetch = vi.fn(() => json(404, { detail: '이 회차에 올린 PDF가 없습니다.' }));
			expect(await fetchPdfInfo(7, 3, fetch)).toBeNull();
			expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/3/pdf');
		});

		it('파일이 사라졌으면(410) 이름 없이 알 수 없는 상태로 오류를 올린다', async () => {
			const err = await fetchPdfInfo(7, 3, () => json(410, { detail: 'PDF 파일을 찾을 수 없습니다. 다시 올려 주세요.' })).catch((e) => e);
			expect([err.status, err.message]).toEqual([410, 'PDF 파일을 찾을 수 없습니다. 다시 올려 주세요.']);
		});
	});
});

describe('공개 준비 화면(T014·T015 서버)', () => {
	it('fetchPublishPreview: 회차의 미리보기를 한 번 받는다', async () => {
		const body = { snapshot: 'abc', items: { empty_message: null, candidates: [] } };
		const fetch = vi.fn(() => json(200, body));
		expect(await fetchPublishPreview(7, 3, fetch)).toEqual(body);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/3/publish/preview');
	});

	it('fetchPublishPreview: 거절은 서버의 문구와 코드를 그대로 올린다', async () => {
		const err = await fetchPublishPreview(7, 3, () =>
			json(409, { detail: { code: 'not_ended', message: '수업이 끝난 뒤 공개할 수 있습니다.' } })
		).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.message, err.data?.code]).toEqual([409, '수업이 끝난 뒤 공개할 수 있습니다.', 'not_ended']);
	});

	it('startPublish: 선택, snapshot, 확인을 POST하고 시도 번호를 받는다', async () => {
		const fetch = vi.fn(() => json(202, { attempt_id: 11 }));
		const input = {
			selection: { items: [1, 2], pdf: null, deck: null, quizzes: [] },
			snapshot: 'abc',
			confirmed: true,
			pdf_notes_confirmed: false
		};
		expect(await startPublish(7, 3, input, fetch)).toEqual({ attempt_id: 11 });
		const [url, init] = call(fetch);
		expect(url).toBe('/api/classrooms/7/sessions/3/publish');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual(input);
	});

	it('startPublish: 목록이 바뀌었으면(409 stale) 서버 문구와 코드를 올린다', async () => {
		const err = await startPublish(
			7,
			3,
			{ selection: { items: [1], pdf: null, deck: null, quizzes: [] }, snapshot: 'x', confirmed: true, pdf_notes_confirmed: false },
			() => json(409, { detail: { code: 'stale', message: '내용이 바뀌었습니다. 목록을 다시 확인해 주세요.' } })
		).catch((e) => e);
		expect([err.status, err.message, err.data?.code]).toEqual([409, '내용이 바뀌었습니다. 목록을 다시 확인해 주세요.', 'stale']);
	});

	it('fetchPublishAttempt: 시도 상태를 GET으로 묻는다', async () => {
		const body = { state: 'succeeded', commit_url: 'https://github.com/me/notes/commit/a', folder_url: 'https://github.com/me/notes/tree/a/published/w' };
		const fetch = vi.fn(() => json(200, body));
		expect(await fetchPublishAttempt(7, 3, 11, fetch)).toEqual(body);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/3/publish/attempts/11');
	});

	it('fetchPublishAttempt: 없는 시도(404)는 서버 문구를 올린다', async () => {
		const err = await fetchPublishAttempt(7, 3, 99, () => json(404, { detail: '공개 시도를 찾을 수 없습니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([404, '공개 시도를 찾을 수 없습니다.']);
	});
});

describe('내리기와 공개 기록(T017·T018 서버)', () => {
	it('fetchUnpublishInfo: 확인 문구에 쓸 값을 GET으로 받는다', async () => {
		const body = {
			repo: 'me/notes',
			repo_url: 'https://github.com/me/notes',
			folder: 'published/c7-s3-week3',
			folder_url: null,
			file_count: 4,
			last_published_at: '2026-12-03T07:42:00+00:00',
			blocked: null
		};
		const fetch = vi.fn(() => json(200, body));
		expect(await fetchUnpublishInfo(7, 3, fetch)).toEqual(body);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/3/unpublish');
	});

	it('fetchUnpublishInfo: 공개 안 함이면(409) 서버 문구와 코드를 올린다', async () => {
		const err = await fetchUnpublishInfo(7, 3, () =>
			json(409, { detail: { code: 'not_published', message: '공개된 회차가 아닙니다.' } })
		).catch((e) => e);
		expect([err.status, err.message, err.data?.code]).toEqual([409, '공개된 회차가 아닙니다.', 'not_published']);
	});

	it('startUnpublish: confirmed를 POST하고 시도 번호를 받는다', async () => {
		const fetch = vi.fn(() => json(202, { attempt_id: 21 }));
		expect(await startUnpublish(7, 3, fetch)).toEqual({ attempt_id: 21 });
		const [url, init] = call(fetch);
		expect(url).toBe('/api/classrooms/7/sessions/3/unpublish');
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({ confirmed: true });
	});

	it('fetchPublishRecords: records 배열을 그대로 돌려준다', async () => {
		const fetch = vi.fn(() => json(200, { records: [{ kind: 'publish' }] }));
		expect(await fetchPublishRecords(7, fetch)).toEqual([{ kind: 'publish' }]);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/publish/records');
	});

	it('fetchPublishRecords: 권한이 없으면 서버 문구를 올린다', async () => {
		const err = await fetchPublishRecords(7, () => json(403, { detail: '이 강좌에 대한 권한이 없습니다.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([403, '이 강좌에 대한 권한이 없습니다.']);
	});
});
