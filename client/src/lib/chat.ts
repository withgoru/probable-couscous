/**
 * 채팅 목록 계산(004 T014). 연결(`classLive`)과 화면이 함께 쓴다. 상태를 갖지 않고 새 배열을 돌려준다.
 *
 * - 같은 번호의 글은 한 번만 있다. 이미 있으면 그 자리에서 바꿔 넣는다(plan 인터페이스).
 * - 목록은 글 번호 순서다. 서버가 쓴 순서(번호)로 주므로, 늦게 온 공개 알림도 원래 자리에 들어간다.
 *   숨긴 내 글 항목은 시각이 없어서 시각 대신 번호로 맞춘다.
 */

/**
 * 보는 사람마다 모양이 다르다(서버 `chat_messages.view`).
 * - 학생 글 `{id, author: 'student', nickname, body, at}`, 교수 글 `{id, author: 'professor', body, at}`.
 * - 쓴 학생 본인: `mine`, 공개 전이면 `pending_until`. 숨겨진 내 글은 `{id, hidden: true, mine: true}`(내용 없음, AC17).
 * - 교수 화면: 학생 글에 `pending_until`과 `hidden`.
 */
export type ChatMessage = {
	id: number;
	author?: 'student' | 'professor';
	nickname?: string;
	body?: string;
	at?: string;
	mine?: boolean;
	pending_until?: string;
	hidden?: boolean;
};
export type LiveChat = {
	read_only: boolean;
	on_projector: boolean;
	messages: ChatMessage[];
	/** 서버 시각. 공개까지 남은 초를 셀 때 쓴다. */
	server_now?: string;
};
export type ChatRole = 'professor' | 'projector' | 'student';

/** 글 길이 상한(AC3). 서버 `chat_core.MAX_BODY`와 같다. */
export const CHAT_MAX = 200;

/**
 * 서버와 같은 규칙으로 센 글자 수: NFC로 정규화하고 앞뒤 공백을 뺀 뒤 코드 포인트 수(서버 `chat_core.clean_body`).
 * 서버는 브라우저 `trim()`이 자르는 공백과 같은 문자를 자른다.
 */
export function chatLength(text: string): number {
	return [...text.normalize('NFC').trim()].length;
}

/** 번호 순서 자리에 넣는다. 이미 있으면 그 자리에서 바꿔 넣는다. */
function place(list: ChatMessage[], item: ChatMessage): ChatMessage[] {
	const at = list.findIndex((m) => m.id === item.id);
	if (at >= 0) return list.map((m, i) => (i === at ? item : m));
	const after = list.findIndex((m) => m.id > item.id);
	if (after < 0) return [...list, item];
	return [...list.slice(0, after), item, ...list.slice(after)];
}

/**
 * 받은 글 하나를 넣는다(`chat.created`, `chat.message`, 보내기 응답).
 *
 * - 내 글이었으면 `mine`을 지킨다. 공개 알림에는 `pending_until`이 없어서 "곧 모두에게 보입니다"가 사라지고,
 *   복원 알림은 숨김 안내를 원래 글로 되돌린다(AC2, AC18).
 * - 교수 화면의 학생 글: 받은 숨김 상태를 쓰고 없으면 숨기지 않은 글이다(`chat.message`는 숨기지 않은 글만 온다).
 *   공개 알림에 없는 `pending_until`은 갖고 있던 값을 지킨다.
 */
export function putMessage(list: ChatMessage[], incoming: ChatMessage, role: ChatRole): ChatMessage[] {
	const before = list.find((m) => m.id === incoming.id);
	const item: ChatMessage = { ...incoming };
	if (before?.mine) item.mine = true;
	if (role === 'professor' && incoming.author === 'student') {
		item.hidden = incoming.hidden ?? false;
		const pending = incoming.pending_until ?? before?.pending_until;
		if (pending !== undefined) item.pending_until = pending;
	}
	return place(list, item);
}

/**
 * 숨김 알림(`chat.hidden`). 교수는 숨김 표시(내용은 둔다, AC15), 학생은 남의 글을 빼고 내 글을 내용 없는 항목으로
 * 바꾸며(AC16, AC17), 프로젝터는 뺀다(AC21). 없는 번호면 같은 배열을 돌려준다.
 */
export function hideMessage(list: ChatMessage[], id: number, role: ChatRole): ChatMessage[] {
	const before = list.find((m) => m.id === id);
	if (!before) return list;
	if (role === 'professor') return list.map((m) => (m.id === id ? { ...m, hidden: true } : m));
	if (role === 'student' && before.mine) return list.map((m) => (m.id === id ? { id, hidden: true, mine: true } : m));
	return list.filter((m) => m.id !== id);
}
