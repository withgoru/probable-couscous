import { describe, expect, it, vi } from 'vitest';
import {
	ACTOR_HEADER,
	ApiError,
	fetchParticipation,
	participationCsvUrl,
	setAbsenceExemption,
	setAssistantMode,
	setQuizDaily
} from './api';

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('008 참여 점수·오늘의 퀴즈 API (T024)', () => {
	it('fetchParticipation은 교수 전용 경로로 조회하고 조교 헤더를 붙이지 않는다', async () => {
		setAssistantMode(false);
		const payload = {
			started: 2,
			exemption_limit: 2,
			daily_opened: 1,
			live: false,
			students: [],
			server_now: '2026-03-01T09:00:00+00:00'
		};
		const fetchFn = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json(payload));
		const data = await fetchParticipation(7, fetchFn);
		expect(data).toEqual(payload);
		const [url, init] = fetchFn.mock.calls[0];
		expect(url).toBe('/api/classrooms/7/participation');
		expect(init?.method ?? 'GET').toBe('GET');
		expect(new Headers(init?.headers).get(ACTOR_HEADER)).toBeNull();
	});

	it('setAbsenceExemption은 PUT JSON을 보내고 오류 본문을 ApiError로 올린다', async () => {
		setAssistantMode(false);
		const okFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json({ absence_exemption_limit: 3 }));
		expect(await setAbsenceExemption(7, 3, okFetch)).toBe(3);
		const [url, init] = okFetch.mock.calls[0];
		expect(url).toBe('/api/classrooms/7/participation/settings');
		expect(init?.method).toBe('PUT');
		expect(JSON.parse(String(init?.body))).toEqual({ absence_exemption_limit: 3 });
		expect(new Headers(init?.headers).get(ACTOR_HEADER)).toBeNull();

		const badFetch = vi.fn(async () => json({ detail: '0 이상 100 이하의 정수로 입력해 주세요.' }, 422));
		await expect(setAbsenceExemption(7, 101, badFetch)).rejects.toEqual(
			expect.objectContaining({ status: 422, message: '0 이상 100 이하의 정수로 입력해 주세요.' })
		);
	});

	it('setQuizDaily는 PUT .../daily를 보내고 갱신된 Quiz를 돌려주며 409를 ApiError로 올린다', async () => {
		setAssistantMode(false);
		const quiz = { id: 12, kind: 'choice', prompt: '문제', state: 'ready', daily: true, choices: [], result: null };
		const okFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => json({ quiz }));
		expect(await setQuizDaily(7, 5, 12, true, okFetch)).toEqual(quiz);
		const [url, init] = okFetch.mock.calls[0];
		expect(url).toBe('/api/classrooms/7/sessions/5/quizzes/12/daily');
		expect(init?.method).toBe('PUT');
		expect(JSON.parse(String(init?.body))).toEqual({ daily: true });
		expect(new Headers(init?.headers).get(ACTOR_HEADER)).toBeNull();

		const conflict = vi.fn(async () => json({ detail: '이미 연 퀴즈는 지정을 바꿀 수 없습니다.' }, 409));
		try {
			await setQuizDaily(7, 5, 12, false, conflict);
			expect.fail('409여야 한다');
		} catch (e) {
			expect(e).toBeInstanceOf(ApiError);
			expect((e as ApiError).status).toBe(409);
			expect((e as ApiError).message).toBe('이미 연 퀴즈는 지정을 바꿀 수 없습니다.');
		}
	});

	it('participationCsvUrl은 강좌별 참여 점수 CSV 경로를 돌려준다', () => {
		expect(participationCsvUrl(7)).toBe('/api/classrooms/7/participation.csv');
	});
});
