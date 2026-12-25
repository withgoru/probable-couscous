/**
 * 채팅 목록 계산(004 T014). 연결(`classLive`)과 화면이 함께 쓴다. 상태를 갖지 않고 새 배열을 돌려준다.
 *
 * - 같은 번호의 글은 한 번만 있다. 이미 있으면 그 자리에서 바꿔 넣는다(plan 인터페이스).
 * - 목록은 글 번호 순서다. 서버가 쓴 순서(번호)로 주므로, 늦게 온 공개 알림도 원래 자리에 들어간다.
 *   숨긴 내 글 항목은 시각이 없어서 시각 대신 번호로 맞춘다.
 */

/**
 * 보는 사람마다 모양이 다르다(서버 `chat_messages.view`).
 * - 학생 글 `{id, author: 'student', nickname, body, at}`, 교수 글 `{id, author: 'professor', body, at}`,
 *   조교 글 `{id, author: 'assistant', body, at}`(화면에는 '조교' 배지로 보인다, 007 AC27).
 * - 쓴 학생 본인: `mine`, 공개 전이면 `pending_until`, 승인 대기면 `review: 'pending'`(`pending_until` 없음).
 *   숨겨진 내 글은 `{id, seq, hidden: true, mine: true}`(내용 없음, AC17).
 * - 교수 화면: 학생 글에 `pending_until`(자유 모드 공개 대기)·`hidden`·`review`(`pending` 승인 대기, `approved` 승인됨).
 */
export type ChatMessage = {
	id: number;
	/** 공개 순서 번호(`chat_listing.id`, 007 T005). 없으면(옛 테스트) `id`로 대신한다. */
	seq?: number;
	/** 조교 글은 몇 명이 써도 모두 'assistant'이고 조교 번호·이름이 없다(007 AC27). */
	author?: 'student' | 'professor' | 'assistant';
	nickname?: string;
	body?: string;
	at?: string;
	mine?: boolean;
	pending_until?: string;
	hidden?: boolean;
	review?: 'pending' | 'approved';
};
/** 채팅 모드(007 AC1): 자유 · 승인제 · 읽기 전용. 서버 `class_sessions.chat_mode`와 같은 값이다. */
export type ChatMode = 'free' | 'approval' | 'read_only';
export const CHAT_MODES: readonly ChatMode[] = ['free', 'approval', 'read_only'];
export const isChatMode = (value: unknown): value is ChatMode => CHAT_MODES.includes(value as ChatMode);

export type LiveChat = {
	mode: ChatMode;
	on_projector: boolean;
	messages: ChatMessage[];
	/**
	 * 학생·프로젝터: 목록보다 오래된 보이는 글이 더 있는가(004 AC34, AC21). 다시 받을 때는 최근 30개만 온다.
	 * 교수 화면은 모든 글이라 늘 거짓이다(AC12).
	 */
	has_more?: boolean;
	/**
	 * 화면 쪽 값(서버는 주지 않는다): 지금까지 받은 가장 오래된 쪽의 경계 번호. '이전 글 더 보기'의 `before`이고,
	 * 이보다 오래된 모르는 글은 알림으로 와도 넣지 않는다. 숨김 알림으로 맨 위 글이 빠지거나 목록이 비어도 그대로다.
	 * `has_more`가 참일 때만 뜻이 있다(`windowed`, `mergeOlder`가 정한다).
	 */
	floor?: number;
	/**
	 * 서버가 주는 값(학생, 007 T008): 본인의 승인 대기·숨김 글이 최근 30개 바깥에서 목록 앞에 함께 올 때, 진짜 최근 30개의
	 * 가장 작은 `seq`. 이전 글 경계(`floor`)는 목록의 가장 작은 `seq`가 아니라 이 값이다(`windowed`가 옮기고 지운다).
	 */
	window_seq?: number;
	/** 서버 시각. 공개까지 남은 초를 셀 때 쓴다. */
	server_now?: string;
};
/** 이전 글 한 쪽(`chat/older`, AC34). */
export type OlderChat = { messages: ChatMessage[]; has_more: boolean };
export type ChatRole = 'professor' | 'projector' | 'student';

/**
 * 채팅 이용 안내(007 AC13, C10). 입장 안내(`NoticeStep`)가 줄마다, 학생 채팅 아래 안내가 이어서 쓴다.
 * 조교의 역할을 포함해 실제 구조를 그대로 알린다. '익명'이라는 말은 쓰지 않는다.
 */
export const CHAT_NOTICE_LINES = [
	'다른 학생에게는 닉네임으로만 보입니다.',
	'교수님과 조교가 채팅을 관리하며, 작성자 확인은 심각한 사안에 한해 교수님만 사유를 기록하고 할 수 있습니다.',
	'채팅 내용은 참여 점수에 반영되지 않고 공개되지 않습니다.'
] as const;

/** 글 길이 상한(AC3). 서버 `chat_core.MAX_BODY`와 같다. */
export const CHAT_MAX = 200;

/**
 * 서버와 같은 규칙으로 센 글자 수: NFC로 정규화하고 앞뒤 공백을 뺀 뒤 코드 포인트 수(서버 `chat_core.clean_body`).
 * 서버는 브라우저 `trim()`이 자르는 공백과 같은 문자를 자른다.
 */
export function chatLength(text: string): number {
	return [...text.normalize('NFC').trim()].length;
}

/** 목록 정렬·경계에 쓰는 공개 순서 번호. 서버 `seq`가 없으면 `id`로 대신한다. */
export function orderOf(m: ChatMessage): number {
	return m.seq ?? m.id;
}

function compareOrder(a: ChatMessage, b: ChatMessage): number {
	return orderOf(a) - orderOf(b) || a.id - b.id;
}

/** 공개 순서(`seq`) 자리에 넣는다. 이미 있는 글이고 순서가 같으면 제자리 교체, 바뀌면(승인 등) 새 자리로 옮긴다. */
function place(list: ChatMessage[], item: ChatMessage): ChatMessage[] {
	const at = list.findIndex((m) => m.id === item.id);
	if (at >= 0 && compareOrder(list[at], item) === 0) return list.map((m, i) => (i === at ? item : m));
	const base = at >= 0 ? list.filter((_, i) => i !== at) : list;
	const after = base.findIndex((m) => compareOrder(m, item) > 0);
	if (after < 0) return [...base, item];
	return [...base.slice(0, after), item, ...base.slice(after)];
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
	if (item.seq === undefined && before?.seq !== undefined) item.seq = before.seq;
	if (before?.mine) item.mine = true;
	if (role === 'professor' && incoming.author === 'student') {
		item.hidden = incoming.hidden ?? false;
		// 승인 대기·승인됨으로 오는 글(chat.created)은 공개 시각이 없는 것이 맞다. 이전 값을 되살리지 않는다(007)
		const pending = incoming.review === undefined ? (incoming.pending_until ?? before?.pending_until) : undefined;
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
	if (role === 'student' && before.mine) {
		const placeholder: ChatMessage = before.seq !== undefined ? { id, seq: before.seq, hidden: true, mine: true } : { id, hidden: true, mine: true };
		return list.map((m) => (m.id === id ? placeholder : m));
	}
	return list.filter((m) => m.id !== id);
}

/**
 * 자유 → 승인제 전환으로 공개 대기 글이 승인 대기가 됐다(`chat.held`, 007 AC8). 번호만 온다.
 * - 교수: 목록의 그 글을 `review: 'pending'`으로 바꾸고 공개 시각을 지운다. 목록에 없는 번호가 있으면 놓친 것이 있으니 `null`
 *   (호출한 쪽이 다시 받는다). 숨긴 글은 숨긴 채로 둔다.
 * - 학생: 내 글만 같게 바꾼다. 남의 글(공개 전이라 목록에 없다)은 무시한다. 바뀐 것이 없으면 같은 배열.
 * - 프로젝터: 공개된 글만 있으니 바꿀 것이 없다.
 */
export function holdMessages(list: ChatMessage[], ids: number[], role: ChatRole): ChatMessage[] | null {
	if (role === 'projector') return list;
	const held = new Set(ids);
	if (role === 'professor' && ids.some((id) => !list.some((m) => m.id === id))) return null;
	let changed = false;
	const next = list.map((m) => {
		if (!held.has(m.id) || (role === 'student' && !m.mine)) return m;
		changed = true;
		const { pending_until: _gone, ...rest } = m;
		return { ...rest, review: 'pending' as const };
	});
	return changed ? next : list;
}

/**
 * 교수 채팅 탭 옆 `대기 N`(AC11): 승인 대기 글과 공개 시각이 아직 오지 않은 자유 글. 숨긴 글은 세지 않는다.
 * 공개 시각은 `<= now`면 공개다(서버 경계와 같다). `nowMs`는 서버 시각과의 차이를 더한 기기 시각이다.
 */
export function pendingCount(list: ChatMessage[], nowMs: number): number {
	let count = 0;
	for (const m of list) {
		if (m.author !== 'student' || m.hidden || typeof m.body !== 'string') continue;
		if (m.review === 'pending' || (m.pending_until !== undefined && Date.parse(m.pending_until) > nowMs)) count++;
	}
	return count;
}

/**
 * 알림의 글을 목록에 넣는다(004 T031, 007 T005). 새 글은 30개를 넘어도 쌓인다(AC35).
 * 더 오래된 글이 남아 있을 때(`has_more`) 경계(`seq`)보다 작은 모르는 글(복원)은 넣지 않는다. 맨 위에 끼우면
 * 그 사이의 글이 빠진 채 이어져 보이기 때문이다. 그 글은 '이전 글 더 보기'로 받을 때 그때의 상태로 온다.
 */
export function putInWindow(chat: LiveChat, incoming: ChatMessage, role: ChatRole): LiveChat {
	const floor = chat.has_more ? chat.floor : undefined;
	if (floor !== undefined && orderOf(incoming) < floor && !chat.messages.some((m) => m.id === incoming.id)) return chat;
	return { ...chat, messages: putMessage(chat.messages, incoming, role) };
}

/** 서버에서 통째로 받은 목록에 경계(`seq`)를 정한다(처음 열기, 새로 고침, 다시 연결). `window_seq`가 없으면 가장 작은 `seq`다. */
export function windowed(chat: LiveChat): LiveChat {
	const { floor: _old, window_seq: windowSeq, ...rest } = chat;
	if (!chat.has_more || chat.messages.length === 0) return rest;
	// 본인 승인 대기·숨김 글이 앞에 붙어 있으면 목록의 가장 작은 seq가 아니라 서버가 알려 준 경계다(007 T008)
	return { ...rest, floor: windowSeq ?? Math.min(...chat.messages.map(orderOf)) };
}

/** 이전 글 한 쪽을 위에 붙인다(AC34). 이미 있는 글 번호는 지금 목록 쪽(더 새 `seq`/상태)을 지킨다. */
export function mergeOlder(chat: LiveChat, page: OlderChat): LiveChat {
	const known = new Set(chat.messages.map((m) => m.id));
	const added = page.messages.filter((m) => !known.has(m.id));
	const messages = [...added, ...chat.messages].sort(compareOrder);
	const floor = page.messages.length > 0 ? Math.min(...page.messages.map(orderOf)) : chat.floor;
	const { floor: _old, ...rest } = chat;
	return page.has_more && floor !== undefined ? { ...rest, messages, has_more: true, floor } : { ...rest, messages, has_more: false };
}
