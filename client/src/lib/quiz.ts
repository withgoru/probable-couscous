/**
 * 005 퀴즈의 화면 쪽 모양과 결과 막대 칸.
 *
 * - 교수 화면·관리 페이지는 실제 숫자(`QuizResult`)를 받는다(AC9, AC12, AC25).
 * - 학생·프로젝터는 보이는 퀴즈 하나(`ShownQuiz`)만 받고, 결과는 서버의 보호 규칙을 거친 값(`PublicResult`)이다(C4).
 *   화면은 받은 값을 그대로 그린다. 보호 규칙을 화면에서 다시 계산하지 않는다.
 */

export type QuizKind = 'choice' | 'short';
export type QuizState = 'ready' | 'open' | 'closed';

/** 객관식 실제 숫자. 응답이 없으면 `correct_percent`가 null(AC12 "응답이 없습니다."). */
export type ChoiceResult = {
	total: number;
	choices: { choice_id: number; count: number; percent: number }[];
	correct_percent: number | null;
};
/** 단답 실제 숫자. 묶음은 많은 것부터(AC15). */
export type ShortResult = { total: number; groups: { text: string; count: number }[] };
export type QuizResult = ChoiceResult | ShortResult;

/** 교수 화면·관리 페이지의 퀴즈. 정답 표시와 실제 숫자가 있다. */
export type Quiz = {
	id: number;
	kind: QuizKind;
	prompt: string;
	state: QuizState;
	/** 오늘의 퀴즈 지정 여부(008 AC1, AC4). 교수·조교 운영 모양에만 있고 학생·프로젝터 `ShownQuiz`에는 없다. */
	daily: boolean;
	choices: { id: number; label: string; correct: boolean }[];
	result: QuizResult | null;
};

/** 학생·프로젝터에 나가는 객관식 결과(보호 규칙을 거친 값, T011). 응답 0명이면 정답 번호 말고 모두 null. */
export type ChoicePublicResult = {
	correct_choice_id: number;
	distribution: { choice_id: number; percent: number }[] | null;
	other: { choice_ids: number[]; percent: number } | null;
	correct_percent: number | null;
	/** 정답률 구간의 아래 끝(0, 25, 50, 75). 정답률이 숫자로 보이면 null. */
	correct_band: number | null;
};
/** 단답은 응답 인원만(AC15, AC19). */
export type ShortPublicResult = { total: number };
export type PublicResult = ChoicePublicResult | ShortPublicResult;
export type MyAnswer = { choice_id: number | null; text: string | null };

/** 학생·프로젝터 화면에 보이는 퀴즈. 정답 표시가 없고, 결과는 결과를 보였을 때만 있다. */
export type ShownQuiz = {
	id: number;
	kind: QuizKind;
	prompt: string;
	choices: { id: number; label: string }[];
	state: 'open' | 'closed';
	result_shown: boolean;
	result?: PublicResult;
	/** 학생: 내 최종 답(없으면 null). undefined는 아직 모름(늦게 들어와 다시 받는 중, 맞음·틀림을 그리지 않는다). */
	mine?: MyAnswer | null;
	/** 프로젝터: 응답 인원. 다른 마감 퀴즈의 결과로 바뀐 직후에는 뒤따르는 `quiz.count`까지 null. */
	count?: number | null;
};

export type ProfessorQuizLive = {
	quizzes: Quiz[];
	shown: { id: number; result_shown: boolean } | null;
	/** 따라가기 + 직접 넘겨 보기 학생 수(AC9 접속 M명). `presence` 알림이 올 때마다 바뀐다. */
	connected: number;
};
export type ScreenQuizLive = { shown: ShownQuiz | null };
export type LiveQuiz = ProfessorQuizLive | ScreenQuizLive;

export const isProfessorQuiz = (quiz: LiveQuiz): quiz is ProfessorQuizLive => 'quizzes' in quiz;
export const isChoiceResult = (result: QuizResult): result is ChoiceResult => 'choices' in result;
export const isChoicePublic = (result: PublicResult): result is ChoicePublicResult => 'correct_choice_id' in result;

const BANDS: Record<number, string> = { 0: '25% 미만', 25: '25~50%', 50: '50~75%', 75: '75% 이상' };

/** 정답률 구간 문구(스펙 '보호 규칙'). 학생·프로젝터 화면이 이 함수 하나를 쓴다(T003 넘길 것). */
export function bandLabel(lower: number): string {
	return BANDS[lower] ?? '';
}

/** 결과 막대 한 칸. `count`가 있으면 실제 숫자(교수 화면), 없으면 보호한 비율(학생·프로젝터). */
export type BarRow = { key: string; label: string; percent: number; count?: number; correct: boolean };

/** 막대 옆 숫자 글. 실제 숫자는 "12명 · 40%"(사용자 결정, T014), 보호한 값은 "40%". */
export function barText(row: BarRow): string {
	return row.count === undefined ? `${row.percent}%` : `${row.count}명 · ${row.percent}%`;
}

/** 마감한 퀴즈의 막대(AC12). 결과가 없거나, 응답이 없거나("응답이 없습니다."), 단답이면 빈 목록. */
export function realRows(quiz: Quiz): BarRow[] {
	if (!quiz.result || !isChoiceResult(quiz.result) || quiz.result.total === 0) return [];
	return tallyRows(quiz);
}

/** 선택지마다 한 칸(AC9 열린 퀴즈: 답이 없거나 숫자가 아직 없어도 선택지와 정답이 0명으로 보인다). 단답이면 빈 목록. */
export function tallyRows(quiz: Quiz): BarRow[] {
	if (quiz.kind !== 'choice') return [];
	const counted = new Map(quiz.result && isChoiceResult(quiz.result) ? quiz.result.choices.map((c) => [c.choice_id, c]) : []);
	return quiz.choices.map((c) => ({
		key: String(c.id),
		label: c.label,
		count: counted.get(c.id)?.count ?? 0,
		percent: counted.get(c.id)?.percent ?? 0,
		correct: c.correct
	}));
}

/**
 * 학생·프로젝터의 막대(AC22). 보이는 칸은 선택지 순서, 합친 칸은 맨 끝의 "기타" 하나.
 * 분포가 없으면(10명 미만·0명) null. 정답 칸이 "기타"에 들어갔으면 어느 막대에도 정답 표시가 없다(정답은 카드가 따로 보인다).
 */
export function protectedRows(shown: ShownQuiz): BarRow[] | null {
	const result = shown.result;
	if (shown.kind !== 'choice' || !result || !isChoicePublic(result) || !result.distribution) return null;
	const labels = new Map(shown.choices.map((c) => [c.id, c.label]));
	const order = new Map(shown.choices.map((c, i) => [c.id, i]));
	const rows: BarRow[] = [...result.distribution]
		.sort((a, b) => (order.get(a.choice_id) ?? 0) - (order.get(b.choice_id) ?? 0))
		.map((cell) => ({
			key: String(cell.choice_id),
			label: labels.get(cell.choice_id) ?? '',
			percent: cell.percent,
			correct: cell.choice_id === result.correct_choice_id
		}));
	if (result.other) rows.push({ key: 'other', label: '기타', percent: result.other.percent, correct: false });
	return rows;
}

// 한글 음절·자모, 한자, 가나, 전각, 그림 문자는 두 칸 폭으로 센다
const WIDE = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}！-｠]/u;
/** 반 칸(390px 휴대폰, 프로젝터 사이드바에서 약 150px)에 한 줄로 들어가는 폭: 한글 6자, 영문 12자. */
export const SHORT_CHOICE_WIDTH = 12;

/** 선택지가 모두 짧은가. 짧으면 학생 화면과 프로젝터에서 두 칸으로 보인다(T013 사용자 결정). */
export function shortChoices(labels: string[]): boolean {
	return labels.every(
		(label) => [...label.normalize('NFC')].reduce((sum, ch) => sum + (WIDE.test(ch) ? 2 : 1), 0) <= SHORT_CHOICE_WIDTH
	);
}

/**
 * 학생 카드: 내 답이 맞았는가(AC19). 객관식 결과가 있고 내 답을 알 때만 값이 있다.
 * `none`: 답을 내지 않았다. `null`: 아직 모른다(내 답을 확인하는 중, `mine`이 undefined)이거나 맞음·틀림이 없는 카드(단답, 결과 전).
 */
export function verdict(shown: ShownQuiz): 'correct' | 'wrong' | 'none' | null {
	const result = shown.result;
	if (shown.kind !== 'choice' || !result || !isChoicePublic(result) || shown.mine === undefined) return null;
	if (shown.mine === null) return 'none';
	return shown.mine.choice_id === result.correct_choice_id ? 'correct' : 'wrong';
}
