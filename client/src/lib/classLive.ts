/**
 * 수업 연결(`/ws/class/{강좌}`, 002 T014). 교수 수업 화면, 프로젝터, 학생 수업 화면이 함께 쓴다.
 *
 * 진실은 서버 DB다(C13). 이 모듈은 다음을 따른다(plan "놓친 것 채우기").
 *  1. 연결하면 서버가 구독을 먼저 걸고 `ready`를 보낸다.
 *  2. 그 뒤 HTTP로 회차 목록과 상태(`…/live`)를 통째로 받는다.
 *  3. 발행은 받은 `version`의 바로 다음 것만 적용한다. 건너뛴 것이 있으면 통째로 다시 받는다.
 *
 * 다시 받는 때: 다시 연결했을 때, `resync`를 받았을 때, 화면이 다시 보였을 때(`visibilitychange`), 회차 상태가 바뀌었을 때.
 * 끊기면 1·2·5·10초 간격으로 다시 붙고, 그동안 마지막 상태는 그대로 둔다(C12).
 * `goodbye`를 받거나 4403으로 닫히면(명단에서 빠짐, 로그인 끊김, 조교 해제·로그인 끊김·강좌 보관) 다시 붙지 않는다.
 * 조교(`role: 'assistant'`, 007 T023)는 `?as=assistant`로 붙고 모든 요청에 `X-Actor: assistant`를 단다.
 */

import { asAssistant, fetchOlderChat } from './api';
import { hideMessage, holdMessages, isChatMode, mergeOlder, putInWindow, windowed, type ChatMessage, type LiveChat } from './chat';
import type { Position } from './deckBridge';
import { isProfessorQuiz, type LiveQuiz, type MyAnswer, type Quiz, type QuizResult, type ShownQuiz } from './quiz';

export type Role = 'professor' | 'projector' | 'student' | 'assistant';
export type LiveItem = {
	id: number;
	body: string | null;
	url: string | null;
	created_at: string;
	retracted_at?: string | null; // 교수에게만 온다
};
export type LiveState = {
	session: {
		id: number;
		title: string;
		status: 'scheduled' | 'live' | 'ended';
		version: number;
		/** 마지막으로 시작(또는 이어서)한 시각. 교수 화면의 경과 시간(AC12). */
		started_at?: string | null;
	};
	/** `public`: 학생에게 공개한 묶음(AC47). 공개 묶음은 처음부터 끝까지 넘겨 본다. */
	deck: LiveDeck | null;
	current: Position;
	items: LiveItem[];
	/** 003 출석. 교수는 창과 수까지, 학생은 창과 자기 상태만 온다. */
	attendance?: LiveAttendance;
	/** 004 채팅: 모드와 글 목록. 보는 사람마다 다르다(`chat.ts`). */
	chat?: LiveChat;
	/** 005 퀴즈. 교수는 모든 퀴즈와 실제 숫자, 학생·프로젝터는 보이는 퀴즈 하나(`quiz.ts`). */
	quiz?: LiveQuiz;
};
/** 화면에 보이는 마지막 출석 창(003). 한 번도 열지 않았으면 null. */
export type AttendanceWindow = { open: boolean; opened_at: string; closes_at: string; closed_at: string | null };
export type LiveAttendance = {
	window: AttendanceWindow | null;
	/** 교수: 출석 N / M과 처리할 요청 수(AC6, AC18). */
	present?: number;
	roster?: number;
	pending?: number;
	/** 학생: 자기 상태(AC15). */
	status?: string;
	request?: string;
	server_now?: string;
};
export type LiveDeck = { id: number; kind?: 'slidev' | 'pdf'; slide_count: number; available: boolean; public: boolean; size_bytes?: number | null };
export type ClassStatus = 'connecting' | 'live' | 'reconnecting' | 'gone';
export type ClassSnapshot = {
	status: ClassStatus;
	liveSessionId: number | null;
	state: LiveState | null;
	presence: { follow: number; browse: number } | null;
	goodbye: { reason: string; message: string } | null;
	loadError: string | null;
	/** 처음 불러오기를 마쳤는가. 거짓이면 아직 "수업 없음"인지 모른다. */
	loaded: boolean;
	/** 회차 목록에서 받은 끝난 회차의 번호. 모르면(목록을 받기 전, 낡은 서버) 없다. 사라진 회차가 끝났는지 취소됐는지 가른다. */
	endedSessionIds?: number[];
};
export type GotoFailure = { reason: string; message: string };

type Where = { protocol: string; host: string };
type Doc = Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & { visibilityState: string };
type Options = {
	role: Role;
	/** 정한 회차(다시 보기). 없으면 진행 중인 회차를 따라간다. */
	sessionId?: number | null;
	fetchFn?: typeof fetch;
	location?: Where;
	Socket?: typeof WebSocket;
	document?: Doc;
	/** 받은 알림을 그대로 알려 준다. 따라가는 회차가 아닌 회차의 알림도 온다(학생 다시 보기가 쓴다). */
	onEvent?: (event: Record<string, unknown> & { type: string }) => void;
	/** 넘기기 응답 제한 시간(ms). 기본 `GOTO_TIMEOUT_MS`. */
	gotoTimeoutMs?: number;
	/** heartbeat watchdog 제한 시간(ms). 기본 `HEARTBEAT_TIMEOUT_MS`. */
	heartbeatTimeoutMs?: number;
};
type Incoming = Record<string, unknown> & { type: string };
/** 보내기 응답을 미뤄 둔 것. 서버가 보낸 JSON과 섞이지 않게 클래스로 가린다. */
class LocalPut {
	constructor(
		readonly local: ChatMessage,
		readonly session_id: number
	) {}
}

/** 답 응답의 내 최종 답(005 setMine)을 미뤄 둔 것. */
class LocalMine {
	constructor(
		readonly quizId: number,
		readonly mine: MyAnswer | null
	) {}
}

export const RETRY_DELAYS = [1_000, 2_000, 5_000, 10_000];
/** 005 내 답을 모르는 마감 퀴즈가 보였을 때 다시 받기를 학생마다 흩는 폭(ms). 한꺼번에 몰리지 않게 한다. */
export const MINE_JITTER_MS = 600;
/** 이전 글 더 보기의 결과. none: 더 볼 글이 없음, stale: 그사이 다시 받아 응답을 버림. */
export type OlderResult = 'loaded' | 'stale' | 'none';
export const GOODBYE_CODE = 4403;
/** 서버 heartbeat(20초)의 2배 + 여유(5초). 이 시간 동안 아무 유효 메시지도 오지 않으면 half-open으로 보고 재연결한다(이슈 #11). */
export const HEARTBEAT_TIMEOUT_MS = 45_000;
/** 넘기기의 `ack`를 기다리는 시간(ms). 연결이 닫히지 않은 채 멈추면 응답도 `close`도 오지 않는다. */
export const GOTO_TIMEOUT_MS = 10_000;
const SLOW: GotoFailure = { reason: 'timeout', message: '서버 응답이 늦습니다. 다시 눌러 주세요.' };
const OFFLINE: GotoFailure = { reason: 'offline', message: '연결이 끊겼습니다. 다시 연결되면 넘겨 주세요.' };

/** 조교는 `?as=assistant`로 스스로 밝히고 그 강좌의 조교 쿠키로만 연결된다(007 T021). 프로젝터는 `?role=projector`. */
export function classSocketUrl(classroomId: number, role: Role, where: Where): string {
	const scheme = where.protocol === 'https:' ? 'wss' : 'ws';
	const query = role === 'projector' ? '?role=projector' : role === 'assistant' ? '?as=assistant' : '';
	return `${scheme}://${where.host}/ws/class/${classroomId}${query}`;
}

const isWindow = (value: unknown): value is AttendanceWindow => {
	const w = value as AttendanceWindow | undefined;
	return (
		!!w &&
		typeof w.open === 'boolean' &&
		typeof w.opened_at === 'string' &&
		typeof w.closes_at === 'string' &&
		(w.closed_at === null || typeof w.closed_at === 'string')
	);
};
const isPosition = (value: unknown): value is Position =>
	!!value &&
	typeof value === 'object' &&
	Number.isInteger((value as Position).slide) &&
	Number.isInteger((value as Position).click);

async function getJson<T>(fetchFn: typeof fetch, url: string): Promise<T> {
	const res = await fetchFn(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
	if (!res.ok) {
		let detail: unknown;
		try {
			detail = ((await res.json()) as { detail?: unknown }).detail;
		} catch {
			// 본문이 JSON이 아니면 상태 번호만 쓴다
		}
		throw new Error(typeof detail === 'string' ? detail : `불러오지 못했습니다 (${res.status})`);
	}
	return (await res.json()) as T;
}

/** 연결을 연다. 화면을 떠날 때 `stop()`을 부른다. */
export function connectClass(classroomId: number, options: Options) {
	const { gotoTimeoutMs = GOTO_TIMEOUT_MS, heartbeatTimeoutMs = HEARTBEAT_TIMEOUT_MS } = options;
	// 조교 화면은 운영 화면이라 받은 알림과 상태를 교수 화면과 같이 다룬다(채팅 승인·숨김, 퀴즈, 출석). 연결 주소와 요청 머리말만 다르다
	// (조교의 `live`에는 슬라이드 묶음과 위치가 없고 서버가 슬라이드 알림도 보내지 않는다).
	const asRole = options.role;
	const role: Exclude<Role, 'assistant'> = asRole === 'assistant' ? 'professor' : asRole;
	const baseFetch = options.fetchFn ?? fetch;
	const fetchFn = asRole === 'assistant' ? asAssistant(baseFetch) : baseFetch;
	const where = options.location ?? window.location;
	const Socket = options.Socket ?? WebSocket;
	const doc = options.document ?? document;

	let snapshot: ClassSnapshot = {
		status: 'connecting',
		liveSessionId: null,
		state: null,
		presence: null,
		goodbye: null,
		loadError: null,
		loaded: false
	};
	const listeners = new Set<(s: ClassSnapshot) => void>();
	let socket: WebSocket | null = null;
	let ready = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
	let lastReceivedAt = Date.now();
	let reloadTimer: ReturnType<typeof setTimeout> | null = null;
	let failures = 0;
	let loadFailures = 0;
	let stopped = false;
	let loading: Promise<void> | null = null;
	let again = false; // 불러오는 동안 다시 받으라는 신호가 왔다
	// 불러오는 동안 온 발행과 보내기 응답(004 putChat). 받은 상태 위에 차례로 적용한다
	let queued: (Incoming | LocalPut | LocalMine)[] = [];
	// 숨김 알림을 받았고 그 뒤 복원 알림이 없는 글 번호. 숨김이 보내기 응답보다 먼저 온 내 글을 숨김 항목으로 넣는다(AC17)
	const hiddenSeen = new Set<number>();
	// 004 T031 이전 글 더 보기. 받은 상태가 바뀔 때마다(다시 받기) 세대가 오른다. 늦게 온 이전 글 응답은 세대로 가려 버린다
	let generation = 0;
	let older: Promise<OlderResult> | null = null;
	// 이전 글을 불러오는 동안 온 채팅 알림. 붙인 뒤 다시 적용해 그 사이의 숨김·복원을 붙인 글에도 반영한다
	let olderEvents: Incoming[] | null = null;
	// 005 교수 퀴즈 목록(`quiz.list`)의 마지막 seq. 목록에는 version이 없어 seq로 늦게 온 앞의 목록을 버린다.
	// seq는 서버의 기록 번호라 커밋 순서대로 늘기만 한다. 다시 받아도 되돌리지 않는다(되돌리면 다시 받는 동안 쌓인 낡은 목록이 받은 목록을 덮는다)
	let quizSeq = 0;
	// 005 학생의 퀴즈별 내 최종 답. 카드가 바뀌어도 지우지 않는다. 내린 퀴즈의 결과를 다시 보일 때
	// 학생 모두가 다시 받지 않게 한다(T014 리뷰: 결과 보이기 한 번에 수업 인원만큼의 요청)
	const mineByQuiz = new Map<number, MyAnswer | null>();
	let mineTimer: ReturnType<typeof setTimeout> | null = null;
	let mode: 'follow' | 'browse' = 'follow';
	let nextReq = 0;
	const pending = new Map<
		string,
		{ resolve: (v: number) => void; reject: (f: GotoFailure) => void; timer: ReturnType<typeof setTimeout> }
	>();

	function update(next: Partial<ClassSnapshot>) {
		snapshot = { ...snapshot, ...next };
		for (const listener of listeners) listener(snapshot);
	}

	function setState(state: LiveState) {
		update({ state });
	}

	async function fetchAll() {
		const list = await getJson<{ live_session_id: number | null; items?: { id: number; status: string }[] }>(fetchFn, `/api/class/${classroomId}/sessions`);
		const focus = options.sessionId ?? list.live_session_id;
		const state =
			focus == null
				? null
				: await getJson<LiveState>(
						fetchFn,
						// 프로젝터는 교수 로그인으로 열리므로 공개 보기를 고른다(숨긴 글·대기 글 없음, 004 AC21). 연결 주소와 같다
						`/api/class/${classroomId}/sessions/${focus}/live${role === 'projector' ? '?role=projector' : ''}`
					);
		// 학생·프로젝터의 최근 30개: 경계 번호를 정해 둔다(004 T031)
		if (state?.chat) state.chat = windowed(state.chat);
		// 끝난 회차는 학생·교수·프로젝터 목록에 늘 있다. 취소된 회차는 예정이거나 목록에 없다
		const endedSessionIds = Array.isArray(list.items) ? list.items.filter((i) => i.status === 'ended').map((i) => i.id) : undefined;
		return { liveSessionId: list.live_session_id, state, endedSessionIds };
	}

	function reload() {
		if (stopped) return;
		if (loading) {
			again = true;
			return;
		}
		if (reloadTimer) clearTimeout(reloadTimer);
		reloadTimer = null;
		loading = (async () => {
			try {
				const { liveSessionId, state, endedSessionIds } = await fetchAll();
				if (stopped) return;
				loadFailures = 0;
				generation += 1;
				rememberMine(state);
				update({ liveSessionId, state, endedSessionIds, loadError: null, loaded: true });
				const events = queued;
				queued = [];
				for (const event of events) {
					if (event instanceof LocalPut) putLocal(event);
					else if (event instanceof LocalMine) putMine(event);
					else apply(event);
				}
			} catch (err) {
				if (stopped) return;
				update({ loadError: err instanceof Error ? err.message : '불러오지 못했습니다.' });
				const wait = RETRY_DELAYS[Math.min(loadFailures, RETRY_DELAYS.length - 1)];
				loadFailures += 1;
				reloadTimer = setTimeout(reload, wait);
			} finally {
				loading = null;
				if (again) {
					again = false;
					reload();
				}
			}
		})();
	}

	/** 발행 하나를 적용한다. 바로 다음 version이면 적용, 건너뛰었으면 다시 받기, 지난 것이면 무시. */
	/**
	 * 출석 N / M과 처리할 요청 수(003 AC6, AC18). 교수에게만 온다. version과 상관없는 수라 받은 대로 바꾼다.
	 * 다시 받는 중에 온 것은 다른 발행처럼 미뤘다가 받은 상태 위에 적용한다(받은 상태가 더 오래된 수일 수 있다).
	 */
	function applyTally(event: Incoming) {
		const state = snapshot.state;
		if (!state || event.session_id !== state.session.id) return;
		const { present, roster, pending } = event;
		if (typeof present !== 'number' || typeof roster !== 'number' || typeof pending !== 'number') return;
		if (!state.attendance) return reload(); // 창을 모르는 채로 수만 넣지 않는다
		setState({ ...state, attendance: { ...state.attendance, present, roster, pending } });
	}

	/**
	 * 학생 자기 출석 상태(003 AC12, AC19, AC21). 그 학생에게만 온다. version과 상관없어 받은 대로 바꾼다(다시 받는 중이면
	 * 다른 발행처럼 미뤘다가 적용한다). 화면은 이것으로 출석코드 단계를 닫고 결과를 보인다.
	 */
	function applyMine(event: Incoming) {
		const state = snapshot.state;
		if (!state || event.session_id !== state.session.id) return;
		const { status, request } = event;
		if (typeof status !== 'string' || typeof request !== 'string') return;
		if (!state.attendance) return reload(); // 창을 모르는 채로 상태만 넣지 않는다
		setState({ ...state, attendance: { ...state.attendance, status, request } });
	}

	/** 채팅 목록을 바꾼다. 채팅 정보를 모르는 상태면 통째로 다시 받는다. */
	function setChat(state: LiveState, change: (chat: LiveChat) => LiveChat) {
		if (!state.chat) return reload();
		const chat = change(state.chat);
		if (chat !== state.chat) setState({ ...state, chat });
	}

	/**
	 * 채팅 글 알림(004). 글 알림에는 version이 없어 받은 대로 적용한다. 같은 번호는 바꿔 넣으므로 두 번 와도 같다.
	 * 다시 받는 중에 온 것은 다른 발행처럼 미뤘다가 받은 상태 위에 적용한다.
	 * - `chat.created`: 교수 화면만(대기 중 글, 공개 전 복원). 서버도 교수에게만 보낸다.
	 * - `chat.message`: 공개, 교수 글, 공개 뒤 복원.
	 * - `chat.hidden`: 교수 화면이 모르는 글이면 놓친 것이 있으니 다시 받는다.
	 * - `chat.held`(007): 자유 → 승인제 전환으로 공개 대기 글이 승인 대기가 됐다. 번호만 온다.
	 * - 승인·복원은 `chat.message`(학생·프로젝터, 새 `seq` 자리)와 `chat.created`(교수, 같은 번호 교체)로 온다.
	 */
	function applyChat(event: Incoming) {
		const state = snapshot.state;
		if (!state || event.session_id !== state.session.id) return;
		if (event.type === 'chat.created' && role !== 'professor') return;
		olderEvents?.push(event);
		if (event.type === 'chat.held') {
			// 자유 → 승인제 전환(007 AC8). 글 번호만 온다. version이 없어 글 알림처럼 받은 대로 적용한다
			const ids = event.message_ids;
			if (!Array.isArray(ids) || !ids.every((id) => typeof id === 'number')) return reload();
			return setChat(state, (chat) => {
				const messages = holdMessages(chat.messages, ids as number[], role);
				if (messages === null) {
					reload(); // 교수 화면이 모르는 글이 있다: 놓친 것이 있다
					return chat;
				}
				return messages === chat.messages ? chat : { ...chat, messages };
			});
		}
		if (event.type === 'chat.hidden') {
			const id = event.message_id;
			if (typeof id !== 'number') return reload();
			hiddenSeen.add(id);
			if (role === 'professor' && state.chat && !state.chat.messages.some((m) => m.id === id)) return reload();
			return setChat(state, (chat) => {
				const messages = hideMessage(chat.messages, id, role);
				return messages === chat.messages ? chat : { ...chat, messages };
			});
		}
		const message = event.message as ChatMessage | undefined;
		if (!message || typeof message !== 'object' || typeof message.id !== 'number') return reload();
		if (message.hidden !== true) hiddenSeen.delete(message.id); // 복원(공개 뒤 chat.message, 공개 전 chat.created)
		setChat(state, (chat) => putInWindow(chat, message, role));
	}

	/**
	 * 이전 글 더 보기(AC34). 지금 목록의 가장 작은 번호를 경계로 30개를 받아 위에 붙인다.
	 * - 불러오는 중에 다시 부르면 같은 요청을 기다린다(두 번 요청하지 않음).
	 * - 그사이 다시 받았거나 회차가 바뀌었으면 응답을 버린다('stale'). 다시 받은 목록이 더 새롭다.
	 * - 그사이 온 채팅 알림은 붙인 뒤 다시 적용한다. 쪽을 읽은 뒤의 숨김·복원도 붙인 글에 반영된다.
	 * - 실패하면 목록을 그대로 두고 거절한다. 다시 부르면 같은 경계로 요청한다.
	 * - `beforeMerge`는 붙이기 바로 전에 한 번 부른다. 화면이 그 순간만 낭독을 끈다(plan 위험 10, T032 리뷰).
	 */
	async function fetchOlder(beforeMerge?: () => void): Promise<OlderResult> {
		const state = snapshot.state;
		const chat = state?.chat;
		if (!state || !chat?.has_more || chat.floor === undefined) return 'none';
		const startedAt = generation;
		const sessionId = state.session.id;
		olderEvents = [];
		try {
			const page = await fetchOlderChat(classroomId, sessionId, chat.floor, fetchFn);
			const now = snapshot.state;
			// 다시 받는 중이면 곧 받은 목록이 덮으므로 붙이지 않는다(화면이 성공으로 알고 스크롤·초점을 옮기지 않게)
			if (stopped || loading || generation !== startedAt || !now?.chat || now.session.id !== sessionId) return 'stale';
			const events = olderEvents;
			olderEvents = null;
			beforeMerge?.();
			setState({ ...now, chat: mergeOlder(now.chat, page) });
			for (const event of events) applyChat(event);
			return 'loaded';
		} finally {
			olderEvents = null;
		}
	}

	/**
	 * 보내기 응답의 글(004). 알림이 이미 넣은 글은 그대로 두고 내 글 표시만 더한다: 같은 커밋의 알림이거나 그 뒤의
	 * 공개·숨김이라 더 새롭다.
	 * 숨김 알림이 응답보다 먼저 온 내 글은 내용 없는 숨김 항목으로 넣는다(AC17).
	 */
	function putLocal({ local: message, session_id }: LocalPut) {
		const state = snapshot.state;
		if (!state?.chat || state.session.id !== session_id) return;
		const existing = state.chat.messages.find((m) => m.id === message.id);
		if (existing) {
			// 공개 알림이 응답보다 먼저 와 남의 글처럼 들어갔으면 내 글 표시만 더한다
			if (!message.mine || existing.mine) return;
			const messages = state.chat.messages.map((m) => (m === existing ? { ...m, mine: true } : m));
			return setState({ ...state, chat: { ...state.chat, messages } });
		}
		const item: ChatMessage =
			role === 'student' && message.mine && hiddenSeen.has(message.id)
				? message.seq !== undefined
					? { id: message.id, seq: message.seq, hidden: true, mine: true }
					: { id: message.id, hidden: true, mine: true }
				: message;
		// 보내는 사이 다시 받아 내 글이 경계 밖이 됐으면 넣지 않는다(더 보기로 내 글 표시와 함께 온다)
		setState({ ...state, chat: putInWindow(state.chat, item, role) });
	}

	/** 005 내 최종 답을 기억하고, 그 퀴즈가 보이고 있으면 화면에도 넣는다. */
	function putMine({ quizId, mine }: LocalMine) {
		mineByQuiz.set(quizId, structuredClone(mine));
		const state = snapshot.state;
		const quiz = state?.quiz;
		if (!state || !quiz || isProfessorQuiz(quiz) || quiz.shown?.id !== quizId) return;
		setState({ ...state, quiz: { shown: { ...quiz.shown, mine: structuredClone(mine) } } });
	}

	/**
	 * 005 version 없는 퀴즈 알림. 지금 보는 회차의 것만 쓴다.
	 * - `quiz.list`(교수): 목록 통째로. 마지막으로 받은 seq보다 작거나 같으면 버린다(T005 노트).
	 * - `quiz.tally`(교수): 그 퀴즈의 실제 숫자(T010).
	 * - `quiz.count`(프로젝터): 보이는 퀴즈의 응답 인원. 다른 퀴즈의 늦게 온 수는 버린다(T010 넘길 것).
	 *   교수 연결도 이 알림을 받지만 교수는 `quiz.tally`를 쓴다.
	 */
	function applyQuizNotice(event: Incoming) {
		const state = snapshot.state;
		if (!state || event.session_id !== state.session.id) return;
		const quiz = state.quiz;
		if (event.type === 'quiz.count') {
			if (role !== 'projector' || !quiz || isProfessorQuiz(quiz)) return;
			const shown = quiz.shown;
			if (!shown || shown.id !== event.quiz_id || typeof event.n !== 'number') return;
			return setState({ ...state, quiz: { shown: { ...shown, count: event.n } } });
		}
		if (role !== 'professor') return;
		if (!quiz || !isProfessorQuiz(quiz)) return reload();
		if (event.type === 'quiz.list') {
			const quizzes = event.quizzes as Quiz[] | undefined;
			if (typeof event.seq !== 'number' || !Array.isArray(quizzes)) return reload();
			if (event.seq <= quizSeq) return;
			quizSeq = event.seq;
			return setState({ ...state, quiz: { ...quiz, quizzes: structuredClone(quizzes) } });
		}
		const tally = event.tally as QuizResult | undefined;
		if (!tally || typeof tally !== 'object') return reload();
		// 모르는 퀴즈의 수는 `quiz.list`를 놓쳤다는 뜻이다(교수 연결은 하나라 다시 받아도 싸다, T014 리뷰)
		if (!quiz.quizzes.some((q) => q.id === event.quiz_id)) return reload();
		const quizzes = quiz.quizzes.map((q) => (q.id === event.quiz_id ? { ...q, result: structuredClone(tally) } : q));
		setState({ ...state, quiz: { ...quiz, quizzes } });
	}

	/**
	 * 005 `quiz.shown`(열기·마감·결과 보이기·내리기). 회차 version을 올린 값이라 낡은 것은 이미 버렸다.
	 * 알림은 모두가 받는 한 가지 모양이라 학생의 내 답(`mine`)과 프로젝터의 응답 인원(`count`)이 없다.
	 * - 교수: 보이는 퀴즈 번호와 결과 보임만 바꾼다. 목록 상태는 함께 오는 `quiz.list`가 바꾼다.
	 * - 학생: 내 답은 퀴즈별로 기억한 값을 쓴다. 새로 연 퀴즈는 답이 없다. 기억에 없는 마감 퀴즈면 `mine`을 비워
	 *   (확인 중) 먼저 그리고, 조금 늦춰 다시 받는다.
	 * - 프로젝터: 같은 퀴즈면 응답 인원을 지킨다. 새로 연 퀴즈는 0명. 다른 마감 퀴즈는 뒤따르는 `quiz.count`까지 null.
	 */
	function rememberMine(state: LiveState | null) {
		const quiz = state?.quiz;
		if (role !== 'student' || !quiz || isProfessorQuiz(quiz) || !quiz.shown) return;
		if (quiz.shown.mine !== undefined) mineByQuiz.set(quiz.shown.id, structuredClone(quiz.shown.mine));
	}

	/** 내 답을 모르는 마감 퀴즈(늦게 들어온 학생). 막대와 정답을 먼저 그리고, 학생마다 조금씩 늦춰 다시 받는다. */
	function reloadForMine() {
		if (mineTimer) return;
		mineTimer = setTimeout(() => {
			mineTimer = null;
			reload();
		}, Math.floor(Math.random() * MINE_JITTER_MS));
	}

	function applyQuizShown(state: LiveState, session: LiveState['session'], event: Incoming) {
		const quiz = state.quiz;
		const incoming = event.shown as ShownQuiz | null | undefined;
		if (!quiz || (incoming !== null && (!incoming || typeof incoming.id !== 'number'))) return reload();
		if (role === 'professor') {
			if (!isProfessorQuiz(quiz)) return reload();
			const shown = incoming ? { id: incoming.id, result_shown: incoming.result_shown === true } : null;
			return setState({ ...state, session, quiz: { ...quiz, shown } });
		}
		if (isProfessorQuiz(quiz)) return reload();
		const before = quiz.shown;
		const next: ShownQuiz | null = incoming ? structuredClone(incoming) : null;
		if (next) {
			const same = before?.id === next.id;
			if (role === 'student') {
				if (same && before?.mine !== undefined) next.mine = before.mine;
				else if (mineByQuiz.has(next.id)) next.mine = structuredClone(mineByQuiz.get(next.id));
				else if (next.state === 'open') next.mine = null;
				else reloadForMine();
				if (next.mine !== undefined) mineByQuiz.set(next.id, structuredClone(next.mine));
			} else {
				next.count = same ? (before?.count ?? null) : next.state === 'open' ? 0 : null;
			}
		}
		setState({ ...state, session, quiz: { shown: next } });
	}

	function apply(event: Incoming) {
		if (event.type === 'quiz.list' || event.type === 'quiz.tally' || event.type === 'quiz.count')
			return applyQuizNotice(event);
		if (event.type === 'attendance.tally') return applyTally(event);
		if (event.type === 'attendance.mine') return applyMine(event);
		if (
			event.type === 'chat.created' ||
			event.type === 'chat.message' ||
			event.type === 'chat.hidden' ||
			event.type === 'chat.held'
		)
			return applyChat(event);
		const state = snapshot.state;
		const sessionEvent =
			event.type === 'position' ||
			event.type === 'deck.updated' ||
			event.type === 'item.created' ||
			event.type === 'item.retracted' ||
			event.type === 'attendance.updated' ||
			event.type === 'chat.settings' ||
			event.type === 'quiz.shown';
		if (!sessionEvent || !state || event.session_id !== state.session.id) return;
		const version = event.version;
		if (typeof version !== 'number' || version <= state.session.version) return;
		if (version > state.session.version + 1) return reload(); // 놓친 것이 있다
		const session = { ...state.session, version };
		if (event.type === 'quiz.shown') return applyQuizShown(state, session, event);
		if (event.type === 'position') {
			if (!isPosition(event.current)) return;
			setState({ ...state, session, current: { ...event.current } });
		} else if (event.type === 'deck.updated') {
			// 교수가 공개·비공개를 바꿨다(AC48). 묶음이 그대로라 위치는 둔다
			const deck = event.deck as LiveDeck | undefined;
			if (!deck || typeof deck.id !== 'number' || typeof deck.public !== 'boolean') return reload();
			setState({ ...state, session, deck: { ...deck } });
		} else if (event.type === 'attendance.updated') {
			// 연장·마감·다시 받기(003). 창 요약을 바로 바꾼다. 화면은 이것으로 출석코드 상자를 띄우고 내린다
			const window = event.window as AttendanceWindow | null | undefined;
			if (window !== null && !isWindow(window)) return reload();
			setState({ ...state, session, attendance: { ...state.attendance, window: window ? { ...window } : null } });
		} else if (event.type === 'chat.settings') {
			// 3단 모드·프로젝터 표시(004 AC9, AC20, 007 AC1). 회차 version을 올린 값이라 낡은 것은 위에서 버렸다
			const { mode, on_projector } = event;
			if (!state.chat || !isChatMode(mode) || typeof on_projector !== 'boolean') return reload();
			setState({ ...state, session, chat: { ...state.chat, mode, on_projector } });
		} else if (role === 'professor') {
			reload(); // 교수 목록은 거둔 시각까지 보여 주므로 다시 받는다
		} else if (event.type === 'item.created') {
			const item = event.item as LiveItem | undefined;
			if (!item || typeof item.id !== 'number') return;
			setState({ ...state, session, items: [...state.items, item] });
		} else {
			setState({ ...state, session, items: state.items.filter((i) => i.id !== event.item_id) });
		}
	}

	function onEvent(event: Incoming) {
		handle(event);
		// 받은 알림을 그대로 알린다. 이 모듈이 먼저 처리한 뒤에, 받는 쪽이 실패해도 연결은 그대로 이어 간다
		try {
			options.onEvent?.(event);
		} catch {
			/* 받는 쪽의 실패는 연결과 무관하다 */
		}
	}

	function handle(event: Incoming) {
		switch (event.type) {
			case 'ready':
				ready = true;
				failures = 0;
				update({ status: 'live' });
				if (role === 'student' && mode !== 'follow') send({ type: 'mode', mode });
				reload();
				return;
			case 'resync':
			case 'session.updated':
				return reload();
			case 'presence':
				if (typeof event.follow === 'number' && typeof event.browse === 'number') {
					const presence = { follow: event.follow, browse: event.browse };
					const state = snapshot.state;
					// 교수 화면의 접속 M명(005 AC9)은 live를 받은 뒤에도 학생이 들고 나는 대로 바뀐다(T014 리뷰)
					if (state?.quiz && isProfessorQuiz(state.quiz))
						update({ presence, state: { ...state, quiz: { ...state.quiz, connected: presence.follow + presence.browse } } });
					else update({ presence });
				}
				return;
			case 'goodbye':
				clearWatchdog();
				update({ goodbye: { reason: String(event.reason), message: String(event.message) }, status: 'gone' });
				return;
			case 'ack':
			case 'error': {
				const waiter = typeof event.req === 'string' ? pending.get(event.req) : undefined;
				if (!waiter) return;
				pending.delete(event.req as string);
				clearTimeout(waiter.timer);
				if (event.type === 'ack') waiter.resolve(Number(event.version));
				else waiter.reject({ reason: String(event.reason), message: String(event.message) });
				return;
			}
			default:
				if (loading) queued.push(event);
				else apply(event);
		}
	}

	function send(message: Record<string, unknown>): boolean {
		if (!socket || !ready || socket.readyState !== 1) return false;
		socket.send(JSON.stringify(message));
		return true;
	}

	function failPending() {
		for (const waiter of pending.values()) {
			clearTimeout(waiter.timer);
			waiter.reject(OFFLINE);
		}
		pending.clear();
	}

	function clearWatchdog() {
		if (watchdogTimer) {
			clearTimeout(watchdogTimer);
			watchdogTimer = null;
		}
	}

	function resetWatchdog() {
		clearWatchdog();
		if (stopped || !socket || snapshot.status === 'gone') return;
		const current = socket;
		lastReceivedAt = Date.now();
		watchdogTimer = setTimeout(() => {
			if (stopped || socket !== current || snapshot.status === 'gone') return;
			dropAndReconnect(current);
		}, heartbeatTimeoutMs);
	}

	function onDisconnect(wasReady: boolean) {
		update({ status: 'reconnecting' });
		// 붙기 전에 닫혔다. 끊긴 동안 명단에서 빠졌거나 로그인이 끊긴 학생은 서버가 연결을 받지 않아(코드 없이 닫힘)
		// goodbye를 받지 못한다. HTTP로 물어 거절(401·403)이면 내보낸 것으로 본다(AC44)
		if (!wasReady && (role === 'student' || asRole === 'assistant')) {
			void refused().then((no) => {
				if (stopped || socket) return;
				if (no) update({ status: 'gone' });
				else retryLater();
			});
			return;
		}
		retryLater();
	}

	function dropAndReconnect(s: WebSocket) {
		clearWatchdog();
		if (stopped || socket !== s || snapshot.status === 'gone') return;
		const wasReady = ready;
		socket = null;
		ready = false;
		failPending();
		try {
			s.close();
		} catch {
			/* 이미 닫힌 소켓이어도 재연결은 이어 간다 */
		}
		onDisconnect(wasReady);
	}

	function reconnectNow() {
		const s = socket;
		if (!s || stopped || snapshot.status === 'gone') return;
		clearWatchdog();
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		socket = null;
		ready = false;
		failPending();
		try {
			s.close();
		} catch {
			/* 이미 닫힌 소켓이어도 새 연결을 연다 */
		}
		update({ status: 'reconnecting' });
		open();
	}

	function open() {
		if (stopped) return;
		clearWatchdog();
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		const s = new Socket(classSocketUrl(classroomId, asRole, where));
		socket = s;
		ready = false;
		resetWatchdog();
		s.onmessage = (message) => {
			let event: unknown;
			try {
				event = JSON.parse(String(message.data));
			} catch {
				return;
			}
			if (event && typeof event === 'object' && typeof (event as Incoming).type === 'string') {
				resetWatchdog();
				if ((event as Incoming).type === 'heartbeat') return;
				onEvent(event as Incoming);
			}
		};
		s.onclose = (closing) => {
			if (stopped || socket !== s) return;
			clearWatchdog();
			const wasReady = ready;
			socket = null;
			ready = false;
			failPending();
			if (closing.code === GOODBYE_CODE || snapshot.goodbye) {
				update({ status: 'gone' });
				return; // 내보냈다: 다시 붙지 않는다
			}
			onDisconnect(wasReady);
		};
	}

	function retryLater() {
		if (timer) clearTimeout(timer);
		const wait = RETRY_DELAYS[Math.min(failures, RETRY_DELAYS.length - 1)];
		failures += 1;
		timer = setTimeout(open, wait);
	}

	/** 이 강좌를 볼 수 없게 됐는가(401·403). 연결 문제로 묻지 못하면 아니라고 보고 다시 붙는다. */
	async function refused(): Promise<boolean> {
		try {
			const res = await fetchFn(`/api/class/${classroomId}/sessions`, {
				credentials: 'same-origin',
				headers: { Accept: 'application/json' }
			});
			return res.status === 401 || res.status === 403;
		} catch {
			return false;
		}
	}

	function onVisible() {
		if (stopped || doc.visibilityState !== 'visible' || snapshot.status === 'gone') return;
		if (socket) {
			if (Date.now() - lastReceivedAt >= heartbeatTimeoutMs) {
				reconnectNow();
				return;
			}
			return reload();
		}
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
		open(); // 끊긴 채였다면 기다리지 않고 바로 붙는다(붙으면 ready에서 다시 받는다)
	}

	doc.addEventListener('visibilitychange', onVisible);
	open();

	return {
		subscribe(listener: (s: ClassSnapshot) => void): () => void {
			listeners.add(listener);
			listener(snapshot);
			return () => listeners.delete(listener);
		},
		/** 교수 넘기기. 서버가 DB에 쓴 뒤 `ack`의 version으로 끝나고, 거절하면 그 안내로 실패한다. */
		goto(position: Position): Promise<number> {
			const state = snapshot.state;
			if (!state) return Promise.reject(OFFLINE);
			nextReq += 1;
			const req = `g${nextReq}`;
			const message = { type: 'goto', session_id: state.session.id, slide: position.slide, click: position.click, req };
			return new Promise<number>((resolve, reject) => {
				if (!send(message)) return reject(OFFLINE);
				const timer = setTimeout(() => {
					pending.delete(req); // 늦게 온 응답은 버린다. 기록됐다면 발행한 위치가 따로 온다
					reject(SLOW);
				}, gotoTimeoutMs);
				pending.set(req, { resolve, reject, timer });
			});
		},
		/** 학생의 따라가기 상태. 다시 붙으면 다시 알린다(서버는 새 연결을 따라가는 중으로 센다). */
		setMode(next: 'follow' | 'browse') {
			mode = next;
			if (role === 'student') send({ type: 'mode', mode });
		},
		/**
		 * 보내기 응답의 글을 넣는다(004). 교수 글처럼 알림이 응답보다 먼저 와도 한 번만 있고, 이미 있으면 알림 쪽을 지킨다.
		 * 지금 보는 회차의 응답만 넣는다.
		 */
		putChat(sessionId: number, message: ChatMessage) {
			const put = new LocalPut(message, sessionId);
			// 다시 받는 중이면 받은 상태 위에 넣는다. 지금 넣으면 그 글이 없는 옛 스냅숏이 덮는다
			if (loading) queued.push(put);
			else putLocal(put);
		},
		/**
		 * 이전 글 더 보기(AC34). 학생 화면이 부른다. 실패하면 거절하고 목록은 그대로다.
		 * 불러오는 중에 다시 부르면 같은 요청을 기다리고, 붙이기 전 알림은 처음 부른 쪽 것만 쓴다.
		 */
		loadOlder(beforeMerge?: () => void): Promise<OlderResult> {
			if (!older) older = fetchOlder(beforeMerge).finally(() => (older = null));
			return older;
		},
		/**
		 * 학생의 답 응답으로 받은 내 최종 답(005 T020이 부른다). 그 퀴즈가 보이고 있으면 화면에도 넣는다.
		 * 알림에는 내 답이 없어서, 이것을 부르지 않으면 같은 퀴즈의 결과를 다시 보일 때 답이 없는 것으로 보인다.
		 */
		setMine(quizId: number, mine: MyAnswer | null) {
			const put = new LocalMine(quizId, mine);
			putMine(put);
			// 다시 받는 중이면 받은 상태 위에 한 번 더 넣는다. 서버가 답을 기록하기 전에 읽은 상태가 덮지 않게(T020 리뷰)
			if (loading) queued.push(put);
		},
		reload,
		stop() {
			stopped = true;
			doc.removeEventListener('visibilitychange', onVisible);
			clearWatchdog();
			if (timer) {
				clearTimeout(timer);
				timer = null;
			}
			if (reloadTimer) {
				clearTimeout(reloadTimer);
				reloadTimer = null;
			}
			if (mineTimer) {
				clearTimeout(mineTimer);
				mineTimer = null;
			}
			failPending();
			const s = socket;
			socket = null;
			s?.close();
			listeners.clear();
		}
	};
}

export type ClassLive = ReturnType<typeof connectClass>;
