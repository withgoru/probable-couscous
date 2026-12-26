import { describe, expect, it } from 'vitest';
import { bandLabel, barText, protectedRows, realRows, shortChoices, verdict, type Quiz, type ShownQuiz } from './quiz';

const CHOICES = [
	{ id: 11, label: 'GET', correct: true },
	{ id: 12, label: 'POST', correct: false },
	{ id: 13, label: 'PUT', correct: false }
];
const QUIZ: Quiz = {
	id: 1,
	kind: 'choice',
	prompt: '안전한 메서드는?',
	state: 'closed',
	daily: false,
	choices: CHOICES,
	result: {
		total: 10,
		choices: [
			{ choice_id: 11, count: 6, percent: 60 },
			{ choice_id: 12, count: 3, percent: 30 },
			{ choice_id: 13, count: 1, percent: 10 }
		],
		correct_percent: 60
	}
};
const SHOWN: ShownQuiz = {
	id: 1,
	kind: 'choice',
	prompt: '안전한 메서드는?',
	choices: CHOICES.map(({ id, label }) => ({ id, label })),
	state: 'closed',
	result_shown: true,
	result: {
		correct_choice_id: 11,
		distribution: [{ choice_id: 11, percent: 50 }],
		other: { choice_ids: [12, 13], percent: 50 },
		correct_percent: 50,
		correct_band: null
	}
};

describe('정답률 구간 문구(T003 넘길 것, 화면 한 곳)', () => {
	it('아래 끝 0·25·50·75를 스펙의 네 구간 문구로 바꾼다', () => {
		expect([0, 25, 50, 75].map(bandLabel)).toEqual(['25% 미만', '25~50%', '50~75%', '75% 이상']);
	});
});

describe('실제 숫자 막대(교수 화면·관리 페이지, AC12)', () => {
	it('선택지 순서대로 이름·수·비율·정답 표시', () => {
		expect(realRows(QUIZ)).toEqual([
			{ key: '11', label: 'GET', count: 6, percent: 60, correct: true },
			{ key: '12', label: 'POST', count: 3, percent: 30, correct: false },
			{ key: '13', label: 'PUT', count: 1, percent: 10, correct: false }
		]);
	});

	it('결과에 빠진 선택지는 0명 · 0%', () => {
		const partial: Quiz = { ...QUIZ, result: { total: 10, choices: [{ choice_id: 11, count: 10, percent: 100 }], correct_percent: 100 } };
		expect(realRows(partial).map((r) => [r.key, r.count, r.percent])).toEqual([
			['11', 10, 100],
			['12', 0, 0],
			['13', 0, 0]
		]);
	});

	it('응답이 없으면 막대가 없다(화면은 "응답이 없습니다.", AC12)', () => {
		expect(realRows({ ...QUIZ, result: { total: 0, choices: [], correct_percent: null } })).toEqual([]);
	});

	it('결과가 없거나 단답이면 막대가 없다', () => {
		expect(realRows({ ...QUIZ, result: null })).toEqual([]);
		expect(realRows({ ...QUIZ, kind: 'short', choices: [], result: { total: 2, groups: [{ text: '서울', count: 2 }] } })).toEqual([]);
	});

	it('숫자 글은 "N명 · P%"(사용자 결정)', () => {
		expect(barText({ key: '11', label: 'GET', count: 12, percent: 40, correct: true })).toBe('12명 · 40%');
	});
});

describe('보호한 값의 막대(학생·프로젝터, AC22)', () => {
	it('보이는 칸은 선택지 순서, 합친 칸은 맨 끝의 "기타"', () => {
		expect(protectedRows(SHOWN)).toEqual([
			{ key: '11', label: 'GET', percent: 50, correct: true },
			{ key: 'other', label: '기타', percent: 50, correct: false }
		]);
	});

	it('숫자 글은 비율만', () => {
		expect(barText({ key: '11', label: 'GET', percent: 50, correct: true })).toBe('50%');
	});

	it('정답 칸이 "기타"에 합쳐졌으면 어느 막대에도 정답 표시가 없다', () => {
		const merged: ShownQuiz = {
			...SHOWN,
			result: {
				correct_choice_id: 12,
				distribution: [{ choice_id: 11, percent: 60 }],
				other: { choice_ids: [12, 13], percent: 40 },
				correct_percent: null,
				correct_band: 25
			}
		};
		expect(protectedRows(merged)!.map((r) => r.correct)).toEqual([false, false]);
	});

	it('분포가 없으면(10명 미만·0명) null, 결과가 없거나 단답이면 null', () => {
		const few: ShownQuiz = {
			...SHOWN,
			result: { correct_choice_id: 11, distribution: null, other: null, correct_percent: null, correct_band: 50 }
		};
		expect(protectedRows(few)).toBeNull();
		expect(protectedRows({ ...SHOWN, result_shown: false, result: undefined })).toBeNull();
		expect(protectedRows({ ...SHOWN, kind: 'short', choices: [], result: { total: 3 } })).toBeNull();
	});

	it('서버가 보낸 칸 순서와 상관없이 선택지 순서로 놓는다', () => {
		const shuffled: ShownQuiz = {
			...SHOWN,
			result: {
				correct_choice_id: 11,
				distribution: [
					{ choice_id: 13, percent: 20 },
					{ choice_id: 11, percent: 50 },
					{ choice_id: 12, percent: 30 }
				],
				other: null,
				correct_percent: 50,
				correct_band: null
			}
		};
		expect(protectedRows(shuffled)!.map((r) => r.key)).toEqual(['11', '12', '13']);
	});

	it('모르는 구간 값은 빈 글', () => {
		expect(bandLabel(10)).toBe('');
	});

	it('"기타"가 없으면 보이는 칸만', () => {
		const all: ShownQuiz = {
			...SHOWN,
			result: {
				correct_choice_id: 11,
				distribution: [
					{ choice_id: 11, percent: 50 },
					{ choice_id: 12, percent: 50 }
				],
				other: null,
				correct_percent: 50,
				correct_band: null
			}
		};
		expect(protectedRows(all)!.map((r) => r.key)).toEqual(['11', '12']);
	});
});

describe('shortChoices: 두 칸으로 보일 만큼 짧은가 (T013)', () => {
	it('모두 폭 12 이하(한글·한자 2, 그 밖 1)면 참, 하나라도 넘으면 거짓', () => {
		expect(shortChoices(['GET', 'DELETE', '가나다라마바', 'a'.repeat(12)])).toBe(true);
		expect(shortChoices(['GET', 'a'.repeat(13)])).toBe(false);
		expect(shortChoices(['가나다라마바사'])).toBe(false);
		expect(shortChoices(['漢字漢字漢字漢'])).toBe(false);
		expect(shortChoices(['😀'.repeat(7)])).toBe(false);
		expect(shortChoices(['가나다라마바'.normalize('NFD')])).toBe(true);
	});
});

describe('shortChoices의 글자 폭', () => {
	it('가나와 전각 영문도 두 칸 폭이고, 코드 포인트로 센다', () => {
		for (const ch of ['あ', 'ア', 'Ａ']) expect(shortChoices([ch.repeat(7)])).toBe(false);
		expect(shortChoices(['𝐀'.repeat(12)])).toBe(true);
	});
});

describe('verdict: 내 답이 맞았는가 (T021)', () => {
	const base: ShownQuiz = {
		id: 1,
		kind: 'choice',
		prompt: 'q',
		choices: [
			{ id: 11, label: 'GET' },
			{ id: 12, label: 'POST' }
		],
		state: 'closed',
		result_shown: true,
		result: { correct_choice_id: 11, distribution: null, other: null, correct_percent: null, correct_band: 25 }
	};
	it('정답이면 correct, 다른 선택지면 wrong, 답이 없으면 none', () => {
		expect(verdict({ ...base, mine: { choice_id: 11, text: null } })).toBe('correct');
		expect(verdict({ ...base, mine: { choice_id: 12, text: null } })).toBe('wrong');
		expect(verdict({ ...base, mine: null })).toBe('none');
	});
	it('내 답을 모르거나(확인 중) 결과가 없거나 단답이면 null', () => {
		expect(verdict({ ...base, mine: undefined })).toBeNull();
		expect(verdict({ ...base, result: undefined, mine: { choice_id: 11, text: null } })).toBeNull();
		expect(verdict({ ...base, kind: 'short', result: { total: 2 }, mine: { choice_id: null, text: 'a' } })).toBeNull();
	});
});
