import type { ClassSession, PublishCard } from '#lib/api.js';
import type { IconName } from '#lib/components/Icon.svelte';
import { publishDate } from '#lib/publishFormat.js';

// 회차 탭 목록의 줄에 쓰는 글(009 AC18~AC20).

export const SESSION_STATUS: Record<ClassSession['status'], string> = { scheduled: '수업 전', live: '수업 중', ended: '수업 종료' };
export const sessionStatusText = (status: ClassSession['status']): string => SESSION_STATUS[status];

/** "슬라이드 묶음 있음 · PDF 없음 · 퀴즈 2개". 아무것도 없으면 "자료 없음"(AC19). */
export function materialsText(s: Pick<ClassSession, 'deck'> & Partial<Pick<ClassSession, 'pdf' | 'quiz_count'>>): string {
	const quizzes = s.quiz_count ?? 0;
	if (!s.deck && !s.pdf && quizzes === 0) return '자료 없음';
	return `슬라이드 묶음 ${s.deck ? '있음' : '없음'} · PDF ${s.pdf ? '있음' : '없음'} · 퀴즈 ${quizzes}개`;
}

export type PublishTone = 'secondary' | 'success' | 'info' | 'warning';
export type PublishStatus = { label: string; icon: IconName; tone: PublishTone };

/** 006의 공개 상태를 줄에 보일 글·아이콘·색으로 옮긴다. 저장소 연결이 없으면 "저장소 미연결"(AC20). */
export function publishStatus(card: PublishCard | null, sessionId: number): PublishStatus {
	if (!card) return { label: '확인하지 못함', icon: 'warning-circle', tone: 'warning' };
	if (!card.connection) return { label: '저장소 미연결', icon: 'github', tone: 'secondary' };
	const entry = card.sessions.find((x) => x.session_id === sessionId);
	switch (entry?.state) {
		case 'published':
			return {
				label: `공개됨${entry.last_published_at ? ` · ${publishDate(entry.last_published_at)}` : ''}`,
				icon: 'check',
				tone: 'success'
			};
		case 'publishing':
			return { label: '공개 중', icon: 'refresh', tone: 'info' };
		case 'checking':
			return { label: '확인 중', icon: 'clock', tone: 'warning' };
		default:
			return { label: '공개 안 함', icon: 'lock', tone: 'secondary' };
	}
}
