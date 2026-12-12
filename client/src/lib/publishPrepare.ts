import type { PublishPreview, PublishSelection } from './api';
import { PREPARE } from './publishText';

// 공개 준비 화면의 계산(006 AC9, AC12, AC14, AC15). 화면 없이 시험할 수 있게 순수 함수로 둔다.
// 체크 상태는 `종류:번호` → 체크 여부다.
export type Checks = Record<string, boolean>;
type Kind = 'items' | 'pdf' | 'deck' | 'quizzes';
const KINDS: Kind[] = ['items', 'pdf', 'deck', 'quizzes'];

export const checkKey = (kind: Kind, id: number) => `${kind}:${id}`;

/** 서버가 정한 기본 체크를 그대로 쓴다. 막힌 후보는 어떤 경우에도 체크하지 않는다. */
export function initialChecks(p: PublishPreview): Checks {
	const checks: Checks = {};
	for (const kind of KINDS) {
		for (const c of p[kind].candidates) checks[checkKey(kind, c.id)] = c.checked && c.blocked === null;
	}
	return checks;
}

function picked(p: PublishPreview, checks: Checks) {
	return KINDS.flatMap((kind) =>
		p[kind].candidates.filter((c) => c.blocked === null && checks[checkKey(kind, c.id)] === true).map((c) => ({ kind, c }))
	);
}

/** 고른 항목 수, 올라갈 파일 수(회차 문서 1개 포함), 전체 크기. 아무것도 안 골랐으면 모두 0이다. */
export function summarize(p: PublishPreview, checks: Checks): { count: number; files: number; bytes: number } {
	const chosen = picked(p, checks);
	if (chosen.length === 0) return { count: 0, files: 0, bytes: 0 };
	return {
		count: chosen.length,
		files: p.document.file_count + chosen.reduce((n, { c }) => n + c.file_count, 0),
		bytes: p.document.bytes + chosen.reduce((n, { c }) => n + c.bytes, 0)
	};
}

export function pdfPicked(p: PublishPreview, checks: Checks): boolean {
	return p.pdf.candidates.some((c) => checks[checkKey('pdf', c.id)] === true);
}

/** 공개하기를 막는 이유. 한 번에 한 가지: 고른 항목 없음 → PDF 확인 → 한도. 막을 이유가 없으면 null. */
export function blockMessage(p: PublishPreview, checks: Checks, pdfConfirmed: boolean): string | null {
	const sum = summarize(p, checks);
	if (sum.count === 0) return PREPARE.pickOne;
	if (pdfPicked(p, checks) && !pdfConfirmed) return PREPARE.pdfNotes;
	if (sum.files > p.limits.max_files || sum.bytes > p.limits.max_bytes) return PREPARE.limit;
	return null;
}

/** 서버로 보낼 선택(번호만). */
export function buildSelection(p: PublishPreview, checks: Checks): PublishSelection {
	const ids = (kind: Kind) =>
		p[kind].candidates.filter((c) => c.blocked === null && checks[checkKey(kind, c.id)] === true).map((c) => c.id);
	return { items: ids('items'), pdf: ids('pdf')[0] ?? null, deck: ids('deck')[0] ?? null, quizzes: ids('quizzes') };
}

/** 항목 줄의 제목: 글의 첫 줄(길면 줄임), 글이 없으면 링크. */
export function itemTitle(preview: { text: string | null; url: string | null }): string {
	const first = (preview.text ?? '').split('\n')[0].trim();
	const text = first.length > 60 ? `${first.slice(0, 60)}…` : first;
	return text || preview.url || '(내용 없음)';
}

/** 항목 줄의 종류 표시: 글, 링크, 글 · 링크. */
export function itemKind(preview: { text: string | null; url: string | null }): string {
	const text = (preview.text ?? '').trim() !== '';
	return text && preview.url ? '글 · 링크' : text ? '글' : '링크';
}

export function quizTitle(preview: PublishQuizPreviewLike): string {
	return `${preview.kind === 'choice' ? '객관식' : '단답'} · ${preview.prompt}`;
}
type PublishQuizPreviewLike = { kind: 'short' | 'choice'; prompt: string };

/** 올라갈 모양 그대로의 글. 보낸 항목은 글과 링크, 파일은 이름과 크기, 퀴즈는 보호 규칙을 거친 값만이다(AC10). */
export function itemPreviewText(preview: { text: string | null; url: string | null }): string {
	return [preview.text, preview.url].filter((s) => s && s.trim() !== '').join('\n');
}
export function quizPreviewText(q: import('./api').PublishQuizPreview): string {
	if (q.kind === 'short') return `문제 ${q.prompt}\n응답 ${q.total}명\n(답 글은 올라가지 않습니다.)`;
	const lines = [`문제 ${q.prompt}`, '선택지', ...q.choices.map((c) => `  ${c.text}${c.correct ? ' (정답)' : ''}`)];
	if (q.distribution) {
		lines.push('분포', ...q.distribution.map((d) => `  ${d.text} ${d.percent}%`));
		if (q.other) lines.push(`  기타 ${q.other.percent}%`);
	}
	if (q.correct_band) lines.push(`정답률 ${q.correct_band}`);
	else if (q.correct_percent !== null) lines.push(`정답률 ${q.correct_percent}%`);
	return lines.join('\n');
}
