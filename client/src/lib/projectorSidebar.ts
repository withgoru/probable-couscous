import type { LiveState } from '#lib/classLive.js';

// 프로젝터 사이드바의 나타남·숨김 규칙(010 AC6~AC10, AC14). 화면 없이 닫히는 순수 함수다.
// - 사이드바 내용은 `shown` 퀴즈와 채팅 표시(`on_projector`)뿐이다. 출석은 배너라 내용이 아니다(AC4).
// - 새 액션: 퀴즈 `(id, result_shown)`이 바뀌어 비어 있지 않게 됨, 채팅 표시가 꺼짐→켜짐.
//   마감, 새 채팅 글, 응답 인원 변화는 액션이 아니다(AC8).
// - 직접 숨기면 그 시점의 내용이 모두 없어질 때까지 유지하고, 새 액션이 오면 다시 나타난다(AC9).
// - 상태는 이 창의 메모리에만 있고 서버에 보내지 않는다(AC12).

export type SidebarInput = {
	/** `shown` 퀴즈의 `${id}:${result_shown}`. 없으면 null. */
	quiz: string | null;
	/** 채팅을 프로젝터에 표시하는 중(글이 없어도 내용이다, AC7). */
	chat: boolean;
};

export type SidebarState = {
	visible: boolean;
	/** 교수가 직접 숨긴 상태. 내용이 모두 없어지거나 새 액션이 오면 풀린다. */
	dismissed: boolean;
	/** 마지막으로 본 입력(액션 판정의 기준). */
	last: SidebarInput;
};

const EMPTY: SidebarInput = { quiz: null, chat: false };
export const INITIAL_SIDEBAR: SidebarState = { visible: false, dismissed: false, last: EMPTY };

const hasContent = (input: SidebarInput) => input.quiz !== null || input.chat;

/** 수업 상태에서 입력을 뽑는다. 입력은 `ClassSnapshot.state`에서 얻는 값뿐이다. */
export function sidebarInput(state: LiveState | null | undefined): SidebarInput {
	const shown = state?.quiz?.shown;
	return {
		quiz: shown ? `${shown.id}:${shown.result_shown === true}` : null,
		chat: state?.chat?.on_projector === true
	};
}

/** 지금 입력을 반영한다. 처음 불러온 상태와 재연결도 같은 함수다(AC14). */
export function nextSidebar(prev: SidebarState, input: SidebarInput): SidebarState {
	if (!hasContent(input)) return { visible: false, dismissed: false, last: input };
	const action = (input.quiz !== null && input.quiz !== prev.last.quiz) || (input.chat && !prev.last.chat);
	const dismissed = action ? false : prev.dismissed;
	return { visible: !dismissed, dismissed, last: input };
}

/** 숨기기·보이기(AC9, AC10). 내용이 없으면 무시한다(같은 객체를 돌려준다). */
export function toggleSidebar(prev: SidebarState): SidebarState {
	if (!hasContent(prev.last)) return prev;
	return prev.visible ? { ...prev, visible: false, dismissed: true } : { ...prev, visible: true, dismissed: false };
}
