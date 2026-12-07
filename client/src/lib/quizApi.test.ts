import { describe, expect, it, vi } from 'vitest';
import { ApiError, answerQuiz, createQuiz, deleteQuiz, editQuiz, fetchQuizzes, runQuiz } from './api';

const json = (status: number, body: unknown) =>
	Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const noContent = () => Promise.resolve(new Response(null, { status: 204 }));
const call = (fetch: ReturnType<typeof vi.fn>) => fetch.mock.calls[0] as unknown as [string, RequestInit];

const QUIZ = { id: 3, kind: 'choice', prompt: '2 + 2는?', state: 'ready', choices: [], result: null };
const INPUT = { kind: 'choice' as const, prompt: '2 + 2는?', choices: ['3', '4'], correct: 1 };

describe('관리 페이지 퀴즈(quiz.manage)', () => {
	it('fetchQuizzes: 회차의 퀴즈 목록', async () => {
		const fetch = vi.fn(() => json(200, { quizzes: [QUIZ] }));
		expect(await fetchQuizzes(7, 5, fetch)).toEqual([QUIZ]);
		expect(call(fetch)[0]).toBe('/api/classrooms/7/sessions/5/quizzes');
	});

	it('createQuiz: 만들고 만든 퀴즈를 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { quiz: QUIZ }));
		expect(await createQuiz(7, 5, INPUT, fetch)).toEqual(QUIZ);
		const [url, init] = call(fetch);
		expect([url, init.method, JSON.parse(String(init.body))]).toEqual(['/api/classrooms/7/sessions/5/quizzes', 'POST', INPUT]);
	});

	it('editQuiz: PUT으로 고친다', async () => {
		const fetch = vi.fn(() => json(200, { quiz: QUIZ }));
		expect(await editQuiz(7, 5, 3, INPUT, fetch)).toEqual(QUIZ);
		expect([call(fetch)[0], call(fetch)[1].method]).toEqual(['/api/classrooms/7/sessions/5/quizzes/3', 'PUT']);
	});

	it('deleteQuiz: DELETE, 204', async () => {
		const fetch = vi.fn(noContent);
		await deleteQuiz(7, 5, 3, fetch);
		expect([call(fetch)[0], call(fetch)[1].method]).toEqual(['/api/classrooms/7/sessions/5/quizzes/3', 'DELETE']);
	});

	it('deleteQuiz: 거절(409)은 서버 안내를 그대로 올린다', async () => {
		const err = await deleteQuiz(7, 5, 3, () => json(409, { detail: '열린 퀴즈는 지울 수 없습니다.' })).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect(err.status).toBe(409);
	});

	it('칸 오류(422)는 칸 이름과 몇째 선택지인지(data.index)를 준다(AC3)', async () => {
		const err = await createQuiz(7, 5, INPUT, () =>
			json(422, { detail: { field: 'choices', index: 1, message: '같은 선택지가 있습니다. 하나를 고쳐 주세요.' } })
		).catch((e) => e);
		expect(err).toBeInstanceOf(ApiError);
		expect([err.status, err.field, err.data, err.message]).toEqual([
			422,
			'choices',
			{ index: 1 },
			'같은 선택지가 있습니다. 하나를 고쳐 주세요.'
		]);
	});
});

describe('수업 화면 조작(quiz.run)', () => {
	it('runQuiz: 열기·마감·결과 보이기·내리기 경로와 보이는 퀴즈·version', async () => {
		for (const action of ['open', 'close', 'show', 'dismiss'] as const) {
			const fetch = vi.fn(() => json(200, { shown: null, version: 9 }));
			expect(await runQuiz(7, 5, 3, action, fetch)).toEqual({ shown: null, version: 9 });
			const [url, init] = call(fetch);
			expect([url, init.method]).toEqual([`/api/classrooms/7/sessions/5/quizzes/3/${action}`, 'POST']);
		}
	});

	it('거절(409)은 서버 안내를 그대로 올린다', async () => {
		const err = await runQuiz(7, 5, 3, 'open', () => json(409, { detail: '열린 퀴즈를 먼저 마감해 주세요.' })).catch((e) => e);
		expect([err.status, err.message]).toEqual([409, '열린 퀴즈를 먼저 마감해 주세요.']);
	});
});

describe('학생 답(quiz.answer)', () => {
	it('answerQuiz: 학생 경로로 보내고 내 최종 답을 돌려준다', async () => {
		const fetch = vi.fn(() => json(201, { mine: { choice_id: 12, text: null } }));
		expect(await answerQuiz(7, 5, 3, { choice_id: 12, client_key: 'k1' }, fetch)).toEqual({ choice_id: 12, text: null });
		const [url, init] = call(fetch);
		expect(url).toBe('/api/class/7/sessions/5/quizzes/3/answers');
		expect(JSON.parse(String(init.body))).toEqual({ choice_id: 12, client_key: 'k1' });
	});

	it('마감 뒤 도착(409)은 서버 안내를 그대로 올린다', async () => {
		const err = await answerQuiz(7, 5, 3, { text: '서울', client_key: 'k' }, () =>
			json(409, { detail: '퀴즈가 마감되어 답을 받지 않았습니다.' })
		).catch((e) => e);
		expect([err.status, err.message]).toEqual([409, '퀴즈가 마감되어 답을 받지 않았습니다.']);
	});
});
