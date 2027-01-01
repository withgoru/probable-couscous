import type { AttendanceWindow, LiveState } from './classLive';
import type { ChatMessage, ChatMode, OlderChat } from './chat';
import type { MyAnswer, Quiz, ShownQuiz } from './quiz';


export type Me = { github_id: number; login: string };

type FetchFn = typeof fetch;

/** 일반 요청의 시간 제한(ms). */
export const REQUEST_TIMEOUT_MS = 15_000;

/**
 * 시간 제한을 두지 않는 요청. 파일 올리기·받기와 복제·삭제, GitHub를 거치는 공개(006)는 15초를 넘을 수 있고,
 * 출석 창 제어(연장은 누를 때마다 늘어난다)와 작성자 확인(부를 때마다 기록한다)은 결과를 모른 채 다시 누르게 하면 안 된다.
 */
const NO_LIMIT = null;

/**
 * 조교 모드(007 T023, plan "조교 화면"). 조교는 교수·학생과 같은 브라우저에 쿠키를 함께 가질 수 있어서, 서버는 요청이 스스로 밝힌
 * 역할(`X-Actor: assistant`)로 행위자를 정한다. `/assistant/…` 화면에서 나가는 모든 요청에 이 헤더를 붙이고, 교수·학생 화면의
 * 요청에는 붙이지 않는다(붙이면 교수 요청이 조교로 판정된다). 화면 주소로 정하므로 패널 컴포넌트가 따로 신경 쓰지 않아도 된다.
 */
export const ACTOR_HEADER = 'X-Actor';
export const ASSISTANT_ROLE = 'assistant';
export const isAssistantScreen = (pathname: string): boolean => /^\/assistant(\/|$)/.test(pathname);
let assistantOverride: boolean | null = null;
/** 시험용: 주소와 상관없이 조교 모드를 켜거나 끈다. null이면 주소로 정한다. */
export function setAssistantMode(value: boolean | null): void {
	assistantOverride = value;
}
export function assistantMode(): boolean {
	if (assistantOverride !== null) return assistantOverride;
	return typeof location !== 'undefined' && isAssistantScreen(location.pathname);
}
function withActor(init: RequestInit): RequestInit {
	const headers = new Headers(init.headers);
	headers.set(ACTOR_HEADER, ASSISTANT_ROLE);
	return { ...init, headers };
}
/** `fetch`를 감싸 모든 요청에 조교 헤더를 붙인다. 수업 연결(`classLive`)처럼 `request()`를 거치지 않는 호출이 쓴다. */
export function asAssistant(fetchFn: FetchFn): FetchFn {
	return (input, init) => fetchFn(input, withActor(init ?? {}));
}

/** 서버가 제한 시간 안에 답하지 않았다. 처리됐는지는 알 수 없으므로 `ApiError`(서버의 거절)가 아니다. */
export class RequestTimeoutError extends Error {
	constructor() {
		super('서버 응답이 늦습니다. 연결을 확인하고 다시 시도해 주세요.');
		this.name = 'RequestTimeoutError';
	}
}

/**
 * `fetch`에 시간 제한을 건다. 본문까지 다 받아야 끝난 것으로 본다(머리말만 오고 멈추는 것도 막는다).
 * `headersOnly`는 본문을 받지 않고 버리는 호출이다(PDF 정보). 머리말까지만 기다린다.
 */
async function request(
	fetchFn: FetchFn,
	url: string,
	init: RequestInit,
	timeoutMs: number | null = REQUEST_TIMEOUT_MS,
	headersOnly = false
): Promise<Response> {
	if (assistantMode()) init = withActor(init);
	if (timeoutMs === null) return fetchFn(url, init);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const res = await fetchFn(url, { ...init, signal: controller.signal });
		if (!res.body || (headersOnly && res.ok)) return res;
		const received = await res.arrayBuffer();
		// Chrome은 204에도 빈 본문 흐름을 준다. 204·304 응답은 본문(빈 것도)을 넣어 만들 수 없다
		return new Response(received.byteLength ? received : null, { status: res.status, statusText: res.statusText, headers: res.headers });
	} catch (e) {
		throw controller.signal.aborted ? new RequestTimeoutError() : e;
	} finally {
		clearTimeout(timer);
	}
}

/** 로그인한 교수의 정보. 로그인하지 않았으면(401) null. 서버 오류와 연결 실패는 오류로 올린다. */
export async function fetchMe(fetchFn: FetchFn): Promise<Me | null> {
	const res = await request(fetchFn, '/api/me', {
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (res.status === 401) return null;
	if (!res.ok) throw new Error(`내 정보를 불러오지 못했습니다 (${res.status})`);
	return (await res.json()) as Me;
}

/** 서버의 로그인 상태를 지운다. 브라우저가 같은 출처의 POST에 Origin 헤더를 붙인다. */
export async function logout(fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, '/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
	if (!res.ok) throw new Error(`로그아웃하지 못했습니다 (${res.status})`);
}

export type Classroom = {
	id: number;
	name: string;
	section_name: string | null;
	status: 'active' | 'archived';
	student_count: number;
	/** 한 번이라도 시작한 회차 수(002 AC8). */
	session_count: number;
	created_at: string;
	/** 003 출석 받는 시간(분, 5·10·15). 다음에 시작하는 수업부터 쓰인다(AC1). */
	attendance_minutes?: number;
	/** 채팅 시작 모드(004 AC11, 007 AC1). 새 수업이 이 모드로 시작한다. 서버가 주지 않으면 자유. */
	chat_start_mode?: ChatMode;
	/** 결석 자동 면제 횟수(008 AC24). 교수 강좌 조회에만 온다(학생·조교는 받지 못한다). */
	absence_exemption_limit?: number;
	/** 보관된 강좌를 다시 열 수 있는가(보관 후 6개월 안, 001 AC52·AC53). 서버가 주지 않으면 없다. */
	can_unarchive?: boolean;
	/** 삭제할 수 없는 이유(서버 문구 그대로, 001 AC60·AC64). 삭제할 수 있으면 null. */
	delete_blocked_reason?: string | null;
};
export type ClassroomList = {
	classrooms: Classroom[];
	counts: { active: number; archived: number };
};

/** 서버가 오류로 답했을 때. message는 서버가 준 한국어 안내라서 화면에 그대로 보여 줄 수 있다. */
export class ApiError extends Error {
	status: number;
	/** 입력 칸에 대한 오류면 그 칸 이름, 칸과 무관한 오류(예: 200명 초과)면 null, 칸 개념이 없는 오류면 undefined. */
	field?: string | null;
	/** 안내 말고 서버가 함께 준 값(예: 코드 확인의 outcome·remaining, 다시 받기의 wait_seconds). */
	data?: Record<string, unknown>;
	constructor(status: number, message: string, field?: string | null, data?: Record<string, unknown>) {
		super(message);
		this.name = 'ApiError';
		this.status = status;
		this.field = field;
		this.data = data;
	}
}

async function failure(res: Response): Promise<ApiError> {
	let detail: unknown;
	let extra: Record<string, unknown> = {};
	try {
		({ detail, ...extra } = (await res.json()) as { detail?: unknown });
	} catch {
		// 본문이 JSON이 아니면 안내 없이 상태 번호만 쓴다
	}
	// 안내 옆에 서버가 함께 준 값(예: 보관 거절의 live_session_id)은 data에 담는다
	if (typeof detail === 'string') return new ApiError(res.status, detail, undefined, Object.keys(extra).length ? extra : undefined);
	// 명단 API는 {field, message}로 어느 입력 칸의 오류인지 알려 준다
	if (detail && typeof detail === 'object' && typeof (detail as { message?: unknown }).message === 'string') {
		const { field, message, ...rest } = detail as { field?: string | null; message: string };
		return new ApiError(res.status, message, field ?? null, Object.keys(rest).length ? rest : undefined);
	}
	return new ApiError(res.status, `요청을 처리하지 못했습니다 (${res.status})`);
}

async function getJson<T>(fetchFn: FetchFn, url: string, timeoutMs?: number | null): Promise<T> {
	const res = await request(fetchFn, url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }, timeoutMs);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as T;
}

export function fetchClassrooms(fetchFn: FetchFn): Promise<ClassroomList> {
	return getJson<ClassroomList>(fetchFn, '/api/classrooms');
}

export function fetchClassroom(id: number, fetchFn: FetchFn): Promise<Classroom> {
	return getJson<Classroom>(fetchFn, `/api/classrooms/${id}`);
}

export type ClassroomInput = { name: string; section_name?: string | null; materials?: 'include' | 'exclude' };

async function postClassroom(fetchFn: FetchFn, url: string, input: ClassroomInput, timeoutMs?: number | null): Promise<Classroom> {
	const res = await request(fetchFn, url, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(input)
	}, timeoutMs);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Classroom;
}

export function createClassroom(input: ClassroomInput, fetchFn: FetchFn = fetch): Promise<Classroom> {
	return postClassroom(fetchFn, '/api/classrooms', input);
}

/** 분반 만들기, 새 학기로 복제. 이름과 분반만 가져오고 명단과 기록은 새로 시작한다. */
export function cloneClassroom(
	sourceId: number,
	input: ClassroomInput,
	fetchFn: FetchFn = fetch
): Promise<Classroom> {
	return postClassroom(fetchFn, `/api/classrooms/${sourceId}/clone`, input, NO_LIMIT);
}

/** 강좌 보관(AC9). 학생 입장을 닫는다. 수업 중이면 409(data.live_session_id, 002 AC46). */
export async function archiveClassroom(id: number, fetchFn: FetchFn = fetch): Promise<Classroom> {
	const res = await request(fetchFn, `/api/classrooms/${id}/archive`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Classroom;
}

/** 강좌 삭제(001 AC59~AC62). 입력한 강좌 이름을 함께 보낸다. 거절 문구는 서버가 정해 ApiError.message로 온다. */
export async function deleteClassroom(id: number, name: string, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${id}/delete`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
		body: JSON.stringify({ name })
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
}

/** 보관된 강좌 다시 열기(001 AC52). 보관 후 6개월이 지났거나 진행 중이면 409. */
export async function unarchiveClassroom(id: number, fetchFn: FetchFn = fetch): Promise<Classroom> {
	const res = await request(fetchFn, `/api/classrooms/${id}/unarchive`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Classroom;
}

export type MySummary = {
	github_id: number;
	login: string;
	counts: { active: number; archived: number };
	active_students: number;
	active_classrooms: Classroom[];
};

export function fetchMySummary(fetchFn: FetchFn): Promise<MySummary> {
	return getJson<MySummary>(fetchFn, '/api/me/summary');
}

export type RosterEntry = { id: number; student_no: string; name: string; email: string; entered: boolean };
export type Roster = { entries: RosterEntry[]; count: number; limit: number };
export type NewStudent = { student_no: string; name: string; email: string };
export type ImportResult = { added: number; skipped: number; skipped_lines: { line: number; reason: string }[] };

export function fetchRoster(classroomId: number, fetchFn: FetchFn): Promise<Roster> {
	return getJson<Roster>(fetchFn, `/api/classrooms/${classroomId}/roster`);
}

/** 학생 한 명 추가. 실패하면 ApiError(field가 있으면 그 입력 칸의 오류). */
export async function addStudent(
	classroomId: number,
	input: NewStudent,
	fetchFn: FetchFn = fetch
): Promise<Omit<RosterEntry, 'entered'>> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/roster`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(input)
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Omit<RosterEntry, 'entered'>;
}

/** CSV 올리기. 파일 내용을 그대로 본문으로 보낸다(서버가 1MB까지 받는다). */
export async function importRoster(classroomId: number, file: File, fetchFn: FetchFn = fetch): Promise<ImportResult> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/roster/import`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'text/csv', Accept: 'application/json' },
		body: file
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as ImportResult;
}

export type Invite = { token: string; url: string };

export function fetchInvite(classroomId: number, fetchFn: FetchFn): Promise<Invite> {
	return getJson<Invite>(fetchFn, `/api/classrooms/${classroomId}/invite`);
}

/** 링크를 새로 만든다. 이전 링크는 바로 쓸 수 없게 된다. */
export async function regenerateInvite(classroomId: number, fetchFn: FetchFn = fetch): Promise<Invite> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/invite/regenerate`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Invite;
}

// --- 학생 입장 (초대 링크) -------------------------------------------------------------------------------------------

export type InviteClassroom = { name: string; section_name: string | null };

/** 서버가 알려 주는 다음 단계. code면 코드 입력, 나머지는 안내 문구(message)를 보여 준다. */
export type JoinAnswer =
	| { next: 'code'; wait_seconds: number; maskedEmail?: string } // 가린 주소(AC54)
	| { next: 'request_access' | 'already_requested' | 'rejected' | 'requested' | 'already_on_roster'; message: string };

const joinUrl = (token: string, rest = '') => `/api/join/${encodeURIComponent(token)}${rest}`;

/** 초대 링크를 연다. 강좌 이름만 받고, 이 기기의 기기 쿠키를 받는다. 폐기(404)·보관(403)은 서버의 안내를 담은 ApiError. */
export function openInvite(token: string, fetchFn: FetchFn = fetch): Promise<InviteClassroom> {
	return getJson<InviteClassroom>(fetchFn, joinUrl(token));
}

async function postJoin<T = JoinAnswer>(fetchFn: FetchFn, url: string, body: unknown): Promise<T> {
	const res = await request(fetchFn, url, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(body)
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as T;
}

/** 이메일을 확인한다. 명단에 있으면 코드 메일을 요청하고(next: code), 없으면 입장 요청 안내를 받는다. */
export function submitJoinEmail(token: string, email: string, fetchFn: FetchFn = fetch): Promise<JoinAnswer> {
	return postJoin(fetchFn, joinUrl(token, '/email'), { email });
}

export type AccessRequest = { email: string; name: string; student_no: string };

/** 명단에 없는 이메일로 입장 요청을 보낸다. 새 요청이면 requested, 그 밖에는 지금 상태의 안내를 받는다. */
export function requestAccess(token: string, input: AccessRequest, fetchFn: FetchFn = fetch): Promise<JoinAnswer> {
	return postJoin(fetchFn, joinUrl(token, '/request-access'), input);
}

export type CodeInput = { email: string; code: string; keep_login: boolean };
/** 코드가 맞으면 닉네임(notice), 코드를 받은 뒤 명단에서 빠졌으면 명단 밖 안내. */
export type CodeAnswer = { next: 'notice'; nickname: string } | { next: 'request_access'; message: string };

/** 코드를 확인한다. 맞으면 서버가 이 기기에 로그인 쿠키를 심는다. 틀리면 ApiError(422, data: outcome·remaining). */
export function verifyCode(token: string, input: CodeInput, fetchFn: FetchFn = fetch): Promise<CodeAnswer> {
	return postJoin<CodeAnswer>(fetchFn, joinUrl(token, '/code'), input);
}

/** 코드 다시 받기(직전 요청 60초 뒤부터). 너무 빠르면 ApiError(429, data: wait_seconds). */
export function resendCode(token: string, email: string, fetchFn: FetchFn = fetch): Promise<JoinAnswer> {
	return postJoin(fetchFn, joinUrl(token, '/resend'), { email });
}

/** '교수님께 알리기'. 교수의 대기 중인 인증 목록에 이 학생의 코드가 오른다. */
export function notifyProfessor(
	token: string,
	email: string,
	fetchFn: FetchFn = fetch
): Promise<{ next: 'notified'; message: string }> {
	return postJoin(fetchFn, joinUrl(token, '/notify-professor'), { email });
}

/** 이 기기의 이 강좌 상태. login: 이메일 인증 필요, notice: 인증됨·안내 확인 전, entered: 입장함. */
export type JoinState =
	| { state: 'login' }
	| { state: 'notice'; nickname: string; classroom: string }
	/** 입장했으면 수업 화면이 쓰는 강좌 번호도 온다(002). */
	| { state: 'entered'; nickname: string; classroom: string; classroom_id: number };

/** 로그인 유지 중인 기기면 이메일 없이 안내나 입장 완료로 간다(AC35, AC37). 링크를 연 뒤(기기 쿠키를 받은 뒤)에 부른다. */
export function fetchJoinState(token: string, fetchFn: FetchFn = fetch): Promise<JoinState> {
	return getJson<JoinState>(fetchFn, joinUrl(token, '/me'));
}

export type Entered = { next: 'entered'; nickname: string; classroom: string; classroom_id: number };

/** '확인하고 입장'(AC28). 채팅 이용 안내를 확인했다고 기록하고 이 기기를 이 강좌에 입장한 기기로 남긴다. */
export function enterClassroom(token: string, fetchFn: FetchFn = fetch): Promise<Entered> {
	return postJoin<Entered>(fetchFn, joinUrl(token, '/enter'), {});
}

// --- 교수 관리 화면: 입장 요청과 대기 중인 인증 ------------------------------------------------------------------------

export type JoinRequest = { id: number; name: string; student_no: string; email: string; created_at: string };

/** 처리 전 입장 요청(오래된 것부터). 이름, 학번, 이메일, 요청 시각만 온다(AC40). */
export async function fetchJoinRequests(classroomId: number, fetchFn: FetchFn = fetch): Promise<JoinRequest[]> {
	return (await getJson<{ requests: JoinRequest[] }>(fetchFn, `/api/classrooms/${classroomId}/join-requests`)).requests;
}

async function decide(fetchFn: FetchFn, classroomId: number, requestId: number, action: 'approve' | 'reject') {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/join-requests/${requestId}/${action}`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; status: 'approved' | 'rejected' };
}

/** 승인: 명단에 추가한다. 입장은 되지 않고 학생은 이메일 인증부터 한다(AC41). 명단 규칙에 걸리면 ApiError(409). */
export function approveJoinRequest(classroomId: number, requestId: number, fetchFn: FetchFn = fetch) {
	return decide(fetchFn, classroomId, requestId, 'approve');
}

/** 거절: 학생이 다시 열면 거절 안내가 보인다(AC42). */
export function rejectJoinRequest(classroomId: number, requestId: number, fetchFn: FetchFn = fetch) {
	return decide(fetchFn, classroomId, requestId, 'reject');
}

export type PendingAuth = {
	id: number;
	student_no: string;
	name: string;
	notified_at: string;
} & (
	| { status: 'waiting'; code: string; expires_at: string }
	| { status: 'used'; used_at: string }
	| { status: 'expired' }
);

/** '교수님께 알리기'를 누른 학생의 코드(AC45). **부를 때마다 서버가 코드 열람을 기록한다**(AC48). 꼭 필요할 때만 부른다. */
export async function fetchPendingAuth(classroomId: number, fetchFn: FetchFn = fetch): Promise<PendingAuth[]> {
	return (await getJson<{ items: PendingAuth[] }>(fetchFn, `/api/classrooms/${classroomId}/pending-auth`)).items;
}

/** 수강생 탭 이름 옆에 보일 대기 건수(009 AC12). 개수만 오고 코드 열람 기록은 남지 않는다. */
export type Waiting = {
	join_requests: number;
	pending_auth: number;
	/** 조교가 '교수님께 알리기'를 눌러 쓸 수 있는 코드 수(007 AC21). 설정 탭 옆에 보인다. 낡은 서버는 주지 않는다. */
	assistant_codes?: number;
};
export async function fetchWaiting(classroomId: number, fetchFn: FetchFn = fetch): Promise<Waiting> {
	return getJson<Waiting>(fetchFn, `/api/classrooms/${classroomId}/waiting`);
}

// --- 명단에서 빼기와 로그인 끊기 (AC19, AC20) ---------------------------------------------------------------------------

/** 명단에서 뺀다. 그 학생은 이 강좌에 입장할 수 없고 이 강좌의 로그인 유지도 끝난다(AC19). */
export async function removeStudent(classroomId: number, entryId: number, fetchFn: FetchFn = fetch) {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/roster/${entryId}`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; removed: true };
}

/** 로그인 끊기. 그 학생의 모든 기기가 이 강좌에서 로그아웃된다(AC20). 입장한 적 없으면 ApiError(409). */
export async function revokeStudentLogin(classroomId: number, entryId: number, fetchFn: FetchFn = fetch) {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/roster/${entryId}/revoke-login`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; revoked: true };
}

// --- 회차(002) ---------------------------------------------------------------------------

export type SessionDeck = {
	id: number;
	/** 슬라이드 종류(011 T017). 없으면 Slidev 묶음이다. */
	kind?: 'slidev' | 'pdf';
	original_name: string;
	slide_count: number;
	size_bytes: number;
	uploaded_at: string;
	available: boolean;
	/** 학생에게 공개(AC47). 새로 올린 묶음은 비공개다. */
	public: boolean;
};
export type ClassSession = {
	id: number;
	title: string;
	status: 'scheduled' | 'live' | 'ended';
	sort_order: number;
	created_at: string;
	can_delete: boolean;
	deck: SessionDeck | null;
	/** 슬라이드 PDF(없으면 null). 회차 목록 응답에만 온다(009 T001, 011 T010). */
	pdf?: SessionPdfLink | { original_name: string; size_bytes: number } | null;
	/** 회차의 퀴즈 개수(상태와 상관없이 모두). */
	quiz_count?: number;
};

async function sendSession(fetchFn: FetchFn, url: string, method: string, title: string): Promise<ClassSession> {
	const res = await request(fetchFn, url, {
		method,
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ title })
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as ClassSession;
}

/** 강좌의 회차 목록(관리 페이지, 교수만). 순서대로 온다. */
export async function fetchSessions(classroomId: number, fetchFn: FetchFn = fetch): Promise<ClassSession[]> {
	return (await getJson<{ items: ClassSession[] }>(fetchFn, `/api/classrooms/${classroomId}/sessions`)).items;
}

/** 회차 만들기(AC2). '예정'으로 목록 끝에 생긴다. 이름이 잘못되면 서버 안내를 담은 ApiError(422). */
export function createSession(classroomId: number, title: string, fetchFn: FetchFn = fetch): Promise<ClassSession> {
	return sendSession(fetchFn, `/api/classrooms/${classroomId}/sessions`, 'POST', title);
}

/** 회차 이름 바꾸기(AC4). 어느 상태든 된다. */
export function renameSession(
	classroomId: number,
	sessionId: number,
	title: string,
	fetchFn: FetchFn = fetch
): Promise<ClassSession> {
	return sendSession(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}`, 'PATCH', title);
}

/** 회차 삭제(AC4). 한 번이라도 시작한 회차면 ApiError(409). */
export async function deleteSession(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

/** 슬라이드 묶음 올리기·바꾸기(AC5, AC6). zip을 본문 그대로 보낸다. 거절되면 서버 안내를 담은 ApiError(422, 413, 409). */
export async function uploadDeck(
	classroomId: number,
	sessionId: number,
	file: File,
	fetchFn: FetchFn = fetch
): Promise<SessionDeck> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/deck?filename=${encodeURIComponent(file.name)}`;
	const res = await request(fetchFn, url, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/zip', Accept: 'application/json' },
		body: file
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { deck: SessionDeck }).deck;
}

/** 슬라이드 묶음 지우기(AC7). 수업 중이면 ApiError(409). */
export async function removeDeck(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/deck`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

/** 학생에게 공개·비공개(AC47). 회차 상태와 관계없이 바꾼다. 바뀐 묶음을 돌려준다. */
export async function setDeckVisibility(
	classroomId: number,
	sessionId: number,
	isPublic: boolean,
	fetchFn: FetchFn = fetch
): Promise<SessionDeck> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/deck/visibility`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ public: isPublic })
	});
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { deck: SessionDeck }).deck;
}

export type StartedSession = ClassSession & { version: number };

async function postSession(fetchFn: FetchFn, url: string): Promise<StartedSession> {
	const res = await request(fetchFn, url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
	if (!res.ok) throw await failure(res);
	return (await res.json()) as StartedSession;
}

/** 수업 시작(AC9). 다른 회차가 진행 중이면 ApiError(409, data.live_session_id), 보관된 강좌면 ApiError(409). */
export function startSession(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<StartedSession> {
	return postSession(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/start`);
}

/** 이어서 수업하기(AC40). 거절은 수업 시작과 같다. */
export function resumeSession(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<StartedSession> {
	return postSession(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/resume`);
}

export type DeckNotes = { deck_id: number; slide_count: number; slides: { no: number; title: string; note: string }[] };

/** 슬라이드 묶음의 발표자 노트(교수 전용, AC13·AC30). 파일이 사라졌으면 ApiError(410). */
export function fetchDeckNotes(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<DeckNotes> {
	return getJson<DeckNotes>(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/deck/notes`);
}

// --- 메시지·자료 보내기(002 AC31~AC35) ---------------------------------------------------------

export type SentItem = { id: number; body: string | null; url: string | null; created_at: string; retracted_at: string | null };
export type NewItem = { body: string | null; url: string | null; client_key: string };

/** 진행 중인 회차에 글·링크를 보낸다. 같은 client_key로 다시 보내면 처음 저장한 항목을 돌려준다(두 번 저장되지 않음). */
export async function sendItem(
	classroomId: number,
	sessionId: number,
	input: NewItem,
	fetchFn: FetchFn = fetch
): Promise<SentItem> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/items`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(input)
	});
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { item: SentItem }).item;
}

/** 보낸 항목 거두기(AC35). 학생 화면에서 사라지고 되살리지 않는다. */
export async function retractItem(
	classroomId: number,
	sessionId: number,
	itemId: number,
	fetchFn: FetchFn = fetch
): Promise<SentItem> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/items/${itemId}/retract`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { item: SentItem }).item;
}

export type AttendanceAction = 'extend' | 'close' | 'reopen';
export type AttendanceControlResult = { window: AttendanceWindow | null; version: number; server_now: string };

/**
 * 003 출석 조작: 5분 연장·출석 마감(AC4), 출석 다시 받기(AC5, AC7). 진행 중인 회차에서만 된다.
 * 거절(409: 이미 끝남, 이미 받는 중, 진행 중이 아님)은 서버의 안내로 ApiError가 된다.
 */
export async function controlAttendance(
	classroomId: number,
	sessionId: number,
	action: AttendanceAction,
	fetchFn: FetchFn = fetch,
	expectedClosesAt?: string
): Promise<AttendanceControlResult> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/attendance/${action}`;
	const init: RequestInit = { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } };
	if (action === 'extend' && expectedClosesAt !== undefined) {
		init.headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
		init.body = JSON.stringify({ expected_closes_at: expectedClosesAt });
	}
	const res = await request(fetchFn, url, init, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as AttendanceControlResult;
}

/** 003 수기 출석 요청(대기 중). 지금 명단 학생의 것만, 먼저 온 요청부터. */
export type AttendanceRequest = {
	id: number;
	roster_entry_id: number;
	student_no: string;
	name: string;
	reason: string;
	created_at: string;
};

export type AttendanceStatus = 'present' | 'manual' | 'absent';

/** 출석 현황의 한 학생(지금 명단 순서). `at`은 출석을 만든 기록의 시각이고 결석이면 없다. */
export type AttendanceRow = {
	roster_entry_id: number;
	student_no: string;
	name: string;
	status: AttendanceStatus;
	at: string | null;
	/** 마지막 기록의 출처. 코드 출석을 결석으로 바꿀 때 확인하는 데 쓴다(AC21). 기록이 없으면 null. */
	source: 'code' | 'request' | 'manual' | null;
};

/** 회차의 출석 현황(AC20, AC22, AC25). 한 번도 시작하지 않은 회차면 `started: false`뿐이다(AC23). */
export type AttendanceTable =
	| { started: false }
	| {
			started: true;
			present: number;
			roster: number;
			pending: number;
			students: AttendanceRow[];
			requests: AttendanceRequest[];
	  };

export async function fetchAttendanceTable(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<AttendanceTable> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/attendance`, {
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as AttendanceTable;
}

/** 회차의 대기 중인 수기 출석 요청(AC18). 출석 현황에서 가져온다. 한 번도 시작하지 않은 회차면 빈 목록이다. */
export async function fetchAttendanceRequests(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<AttendanceRequest[]> {
	const table = await fetchAttendanceTable(classroomId, sessionId, fetchFn);
	return table.started ? (table.requests ?? []) : [];
}

/**
 * 교수가 상태를 직접 바꾼다(AC21). 결석 → 출석은 "출석 (수기)"가 된다. 끝난 회차도 된다.
 * 시작하지 않은 회차(409), 명단에 없음(404)은 서버의 안내로 ApiError가 된다.
 */
export async function changeAttendance(
	classroomId: number,
	sessionId: number,
	rosterEntryId: number,
	status: 'present' | 'absent',
	fetchFn: FetchFn = fetch
): Promise<Pick<AttendanceRow, 'roster_entry_id' | 'status' | 'at' | 'source'>> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/attendance/${rosterEntryId}`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ status })
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as Pick<AttendanceRow, 'roster_entry_id' | 'status' | 'at' | 'source'>;
}

/** 수기 출석 요청 승인·거절(AC19). 한 번뿐이다. 이미 처리했으면 409, 찾을 수 없으면 404(서버 안내로 ApiError). */
export async function decideAttendanceRequest(
	classroomId: number,
	requestId: number,
	decision: 'approve' | 'reject',
	fetchFn: FetchFn = fetch
): Promise<{ id: number; decision: 'approved' | 'rejected'; status: string }> {
	const url = `/api/classrooms/${classroomId}/attendance-requests/${requestId}/${decision}`;
	const res = await request(fetchFn, url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; decision: 'approved' | 'rejected'; status: string };
}

/**
 * 학생 코드 출석(003 AC12~AC16). `clientKey`는 이 누름의 난수다. 같은 누름을 다시 보내면 서버가 처음과 같은 답을 준다.
 * 틀림(422), 잠김(429, data.retry_after), 마감(409), 명단에 없음(403)은 서버의 안내로 ApiError가 된다.
 */
export async function checkInAttendance(
	classroomId: number,
	sessionId: number,
	code: string,
	clientKey: string,
	fetchFn: FetchFn = fetch
): Promise<{ status: string; already: boolean }> {
	const res = await request(fetchFn, `/api/class/${classroomId}/sessions/${sessionId}/attendance`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ code, client_key: clientKey })
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { status: string; already: boolean };
}

/**
 * 학생 수기 출석 요청(003 AC17). 진행 중인 회차에서 회차마다 한 번. 사유는 1~200자(서버가 앞뒤 공백을 지운다).
 * 이미 보냄·이미 출석·진행 중이 아님(409), 사유 형식(422), 명단에 없음(403)은 서버의 안내로 ApiError가 된다.
 */
export async function requestAttendance(
	classroomId: number,
	sessionId: number,
	reason: string,
	fetchFn: FetchFn = fetch
): Promise<{ id: number; request: 'pending' }> {
	const res = await request(fetchFn, `/api/class/${classroomId}/sessions/${sessionId}/attendance-requests`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ reason })
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; request: 'pending' };
}

/** 강좌의 출석 받는 시간(003 AC1). 5·10·15분만 된다(아니면 422). 저장된 분을 돌려준다. */
export async function saveAttendanceMinutes(classroomId: number, minutes: number, fetchFn: FetchFn = fetch): Promise<number> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/attendance-settings`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ minutes })
	});
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { attendance_minutes: number }).attendance_minutes;
}

/** 응답의 파일 이름. `filename*=UTF-8''…`(한글)을 먼저, 없거나 읽을 수 없으면 `filename="…"`, 그것도 없으면 기본 이름. */
function fileNameOf(res: Response, fallback: string): string {
	const header = res.headers.get('Content-Disposition') ?? '';
	const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)?.[1];
	if (encoded) {
		try {
			return decodeURIComponent(encoded.trim());
		} catch {
			// 읽을 수 없으면 아래의 filename="…"으로 간다
		}
	}
	return /filename="([^"]+)"/i.exec(header)?.[1] ?? fallback;
}

/**
 * 강좌 전체 출석부 CSV(003 AC24). 한 번이라도 시작한 회차마다 한 칸, 마지막 칸은 출석 횟수. 이메일은 없다(서버).
 * 파일 이름은 서버가 강좌 이름으로 정한다. 거절(403 등)은 서버의 안내로 ApiError가 된다.
 */
export async function downloadAttendanceCsv(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<{ blob: Blob; fileName: string }> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/attendance.csv`, {
		credentials: 'same-origin',
		headers: { Accept: 'text/csv' }
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return { blob: await res.blob(), fileName: fileNameOf(res, 'attendance.csv') };
}

/** 수업 종료(AC37). 회차가 '종료'가 된다. 이미 끝났으면 그대로 돌려준다. */
export function endSession(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<StartedSession> {
	return postSession(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/end`);
}

export type CancelStartCheck = { cancellable: boolean; reason: string | null };

/** 수업 시작을 취소할 수 있는지(AC55, AC57). 못 하면 이유가 함께 온다. */
export function checkCancelStart(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<CancelStartCheck> {
	return getJson<CancelStartCheck>(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/cancel-start`);
}

/** 수업 시작 취소(AC55). 그 사이 기록이 생겼으면 ApiError(409, 이유). */
export function cancelStart(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<StartedSession> {
	return postSession(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/cancel-start`);
}

// --- 학생 수업 화면(002) ---------------------------------------------------------------------

export type ClassSessionSummary = {
	id: number;
	title: string;
	status: 'scheduled' | 'live' | 'ended';
	started_at: string | null;
	ended_at: string | null;
	deck: { id: number; kind?: 'slidev' | 'pdf'; slide_count: number; available: boolean; public: boolean; size_bytes?: number | null } | null;
};

/** 강좌의 회차 목록(class.view). 학생에게는 진행 중과 종료 회차만, 진행 중이 먼저, 그다음 최근에 끝난 것부터 온다. */
export function fetchClassSessions(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<{ items: ClassSessionSummary[]; live_session_id: number | null }> {
	return getJson(fetchFn, `/api/class/${classroomId}/sessions`);
}

/** 회차 하나의 상태(class.view). 학생 다시 보기(AC39)가 쓴다. 학생에게는 거둔 항목이 없다. */
export function fetchClassLive(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<LiveState> {
	return getJson<LiveState>(fetchFn, `/api/class/${classroomId}/sessions/${sessionId}/live`);
}

// --- 004 채팅과 작성자 확인 -----------------------------------------------------------------------

async function sendJson<T>(fetchFn: FetchFn, url: string, method: string, body: unknown, timeoutMs?: number | null): Promise<T> {
	const res = await request(fetchFn, url, {
		method,
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(body)
	}, timeoutMs);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as T;
}

export type NewChat = { body: string; client_key: string };

/**
 * 채팅 보내기(학생·교수, AC2, AC14). `client_key`는 누름마다 새로 만들고, 다시 보낼 때는 같은 값을 쓴다(두 번 기록 막기).
 * 거절은 서버 안내를 담은 ApiError: 422 길이(AC3), 429 보내기 간격(`data.retry_after`, AC4), 409 읽기 전용·진행 중 아님.
 */
export async function postChat(
	classroomId: number,
	sessionId: number,
	input: NewChat,
	fetchFn: FetchFn = fetch
): Promise<ChatMessage> {
	const url = `/api/class/${classroomId}/sessions/${sessionId}/chat`;
	return (await sendJson<{ message: ChatMessage }>(fetchFn, url, 'POST', input)).message;
}

async function moderateChat(
	classroomId: number,
	sessionId: number,
	messageId: number,
	action: 'hide' | 'restore' | 'approve',
	fetchFn: FetchFn
): Promise<ChatMessage> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/chat/${messageId}/${action}`;
	const res = await request(fetchFn, url, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' } });
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { message: ChatMessage }).message;
}

/** 학생 글 숨기기(AC15). 이미 숨겼으면 그대로 돌려준다. 바뀐 글(교수 보기, `hidden` 포함)을 돌려준다. */
export function hideChat(classroomId: number, sessionId: number, messageId: number, fetchFn: FetchFn = fetch) {
	return moderateChat(classroomId, sessionId, messageId, 'hide', fetchFn);
}

/** 승인 대기 글 승인(007 AC4). 이미 승인됐거나 숨겼으면 변화 없이 현재 상태를 돌려준다. 진행 중인 수업에서만 된다(409). */
export function approveChat(classroomId: number, sessionId: number, messageId: number, fetchFn: FetchFn = fetch) {
	return moderateChat(classroomId, sessionId, messageId, 'approve', fetchFn);
}

/** 숨긴 글 복원(AC18). */
export function restoreChat(classroomId: number, sessionId: number, messageId: number, fetchFn: FetchFn = fetch) {
	return moderateChat(classroomId, sessionId, messageId, 'restore', fetchFn);
}

export type ChatSettings = { mode: ChatMode; on_projector: boolean; version: number };

/** 채팅 모드(자유·승인제·읽기 전용)·프로젝터 표시(AC9, AC20, 007 AC1). 바꿀 값만 보낸다. 진행 중인 수업이 아니면 409. */
export function saveChatSettings(
	classroomId: number,
	sessionId: number,
	change: { mode?: ChatMode; on_projector?: boolean },
	fetchFn: FetchFn = fetch
): Promise<ChatSettings> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/chat-settings`;
	return sendJson<ChatSettings>(fetchFn, url, 'PUT', change);
}

/** 강좌의 채팅 시작 모드(AC11, 007 AC1). 다음에 시작하는 수업부터 쓰인다. 저장된 값을 돌려준다. */
export async function saveChatStartMode(classroomId: number, mode: ChatMode, fetchFn: FetchFn = fetch): Promise<ChatMode> {
	const url = `/api/classrooms/${classroomId}/chat-start-mode`;
	return (await sendJson<{ chat_start_mode: ChatMode }>(fetchFn, url, 'PUT', { mode })).chat_start_mode;
}

/** 채팅 금칙어 한 개(007 AC14). */
export type ChatWord = { id: number; word: string };

/** 강좌의 금칙어 목록(등록 순서). 교수 전용이고 보관된 강좌도 읽을 수 있다. */
export async function fetchChatWords(classroomId: number, fetchFn: FetchFn = fetch): Promise<ChatWord[]> {
	return (await getJson<{ words: ChatWord[] }>(fetchFn, `/api/classrooms/${classroomId}/chat-words`)).words;
}

/** 금칙어 추가(AC14). 2~50자 아니면 422, 중복·100개 초과·보관된 강좌는 409다. 서버 안내를 ApiError로 올린다. */
export async function addChatWord(classroomId: number, word: string, fetchFn: FetchFn = fetch): Promise<ChatWord> {
	return (await sendJson<{ word: ChatWord }>(fetchFn, `/api/classrooms/${classroomId}/chat-words`, 'POST', { word })).word;
}

/** 금칙어 삭제(AC17: 바로 적용). 이미 지웠거나 없으면 404다. */
export async function removeChatWord(classroomId: number, wordId: number, fetchFn: FetchFn = fetch) {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/chat-words/${wordId}`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; removed: true };
}

/** 끝난 회차 다시 보기의 채팅(AC8). 공개되고 숨기지 않은 글, 내 글은 `mine`. */
export async function fetchChatReplay(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<ChatMessage[]> {
	return (await getJson<{ messages: ChatMessage[] }>(fetchFn, `/api/class/${classroomId}/sessions/${sessionId}/chat`))
		.messages;
}

/**
 * 이전 글 더 보기(AC34). `before`보다 번호가 작은 보이는 글 30개(번호 순)와 그보다 오래된 글이 남았는지.
 * 실패는 서버 안내를 담은 ApiError다. 화면은 이 안내 대신 스펙 문구를 보인다(T032).
 */
export function fetchOlderChat(
	classroomId: number,
	sessionId: number,
	before: number,
	fetchFn: FetchFn = fetch
): Promise<OlderChat> {
	return getJson<OlderChat>(fetchFn, `/api/class/${classroomId}/sessions/${sessionId}/chat/older?before=${before}`);
}

/** 관리 페이지의 회차 글 한 줄(AC24). 닉네임만 있고 학번·이름은 없다(C7). */
/** `review: 'pending'`은 아직 승인되지 않은 글이다(007 AC12). 자유 모드 글에는 없다. */
export type SessionChatRow = { id: number; nickname: string; at: string; body: string; hidden: boolean; review?: 'pending' | 'approved' };

/** 관리 페이지의 회차 글 목록(학생 글만, 쓴 순서, AC24). 작성자 확인에서 글 하나를 고른다. */
export async function fetchSessionChat(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<SessionChatRow[]> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/chat/messages`;
	return (await getJson<{ messages: SessionChatRow[] }>(fetchFn, url)).messages;
}

/** 작성자 확인 사유(AC25). 순서와 값은 서버 `identity_lookups.REASONS`와 같다. 직접 쓰는 사유는 없다. */
export const LOOKUP_REASONS = [
	{ value: 'threat', label: '협박·위해 예고' },
	{ value: 'harassment', label: '심한 괴롭힘·혐오 표현' },
	{ value: 'self_harm', label: '자해·위기 신호' },
	{ value: 'illegal', label: '불법 정보' },
	{ value: 'cheating', label: '부정행위' }
] as const;
export type LookupReason = (typeof LOOKUP_REASONS)[number]['value'];
/** 작성자 확인 결과(AC26). 이메일은 없다. `removed`면 "명단에서 빠진 학생". */
export type LookupResult = { student_no: string; name: string; removed: boolean };

/** 작성자 확인(AC26, C9). 서버가 조회 기록을 남긴 뒤 학번·이름을 준다. 사유가 없으면 422, 남의 글이면 404. */
export function lookupAuthor(
	classroomId: number,
	input: { message_id: number; reason: LookupReason },
	fetchFn: FetchFn = fetch
): Promise<LookupResult> {
	return sendJson<LookupResult>(fetchFn, `/api/classrooms/${classroomId}/identity-lookups`, 'POST', input, NO_LIMIT);
}

/** 조회 기록 한 줄(AC28). 학번·이름은 없다. `excerpt`는 내용 앞부분. */
export type LookupRecord = {
	id: number;
	at: string;
	reason: LookupReason;
	session_id: number;
	session_title: string;
	message_id: number;
	nickname: string | null;
	excerpt: string;
	viewer: string | null;
};

/** 강좌의 조회 기록(최근 것부터, AC28). */
export async function fetchLookups(classroomId: number, fetchFn: FetchFn = fetch): Promise<LookupRecord[]> {
	return (await getJson<{ lookups: LookupRecord[] }>(fetchFn, `/api/classrooms/${classroomId}/identity-lookups`)).lookups;
}

// --- 005 퀴즈 ------------------------------------------------------------------------------------

/** 만들기·고치기 입력. 단답은 `choices`·`correct`를 보내도 서버가 버린다. */
export type QuizInput = { kind: 'choice' | 'short'; prompt: string; choices?: string[]; correct?: number | null };

const quizBase = (classroomId: number, sessionId: number) => `/api/classrooms/${classroomId}/sessions/${sessionId}/quizzes`;

/** 회차의 퀴즈 목록(관리 페이지, AC25). 마감한 퀴즈는 실제 숫자 결과가 있다. 보관된 강좌도 읽는다. */
export async function fetchQuizzes(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<Quiz[]> {
	return (await getJson<{ quizzes: Quiz[] }>(fetchFn, quizBase(classroomId, sessionId))).quizzes;
}

/**
 * 퀴즈 만들기(AC2). 칸 오류는 422 ApiError: `field`(prompt·choices·correct·kind)와 몇째 선택지인지(`data.index`)를 준다(AC3).
 * 끝난 회차·보관된 강좌는 409.
 */
export async function createQuiz(classroomId: number, sessionId: number, input: QuizInput, fetchFn: FetchFn = fetch): Promise<Quiz> {
	return (await sendJson<{ quiz: Quiz }>(fetchFn, quizBase(classroomId, sessionId), 'POST', input)).quiz;
}

/** 준비됨 퀴즈 고치기. 이미 연 퀴즈·끝난 회차는 409. */
export async function editQuiz(
	classroomId: number,
	sessionId: number,
	quizId: number,
	input: QuizInput,
	fetchFn: FetchFn = fetch
): Promise<Quiz> {
	return (await sendJson<{ quiz: Quiz }>(fetchFn, `${quizBase(classroomId, sessionId)}/${quizId}`, 'PUT', input)).quiz;
}

/** 준비됨 퀴즈 지우기(204). 이미 연 퀴즈는 409. */
export async function deleteQuiz(classroomId: number, sessionId: number, quizId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `${quizBase(classroomId, sessionId)}/${quizId}`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

export type QuizAction = 'open' | 'close' | 'show' | 'dismiss';
/** 조작 뒤 프로젝터·학생 화면에 보이는 퀴즈와 회차 version. 같은 내용이 `quiz.shown`으로도 온다. */
export type QuizRunResult = { shown: ShownQuiz | null; version: number };

/** 교수 수업 화면의 열기·마감·결과 보이기·내리기(AC8, AC10, AC13). 두 번 눌러도 같은 결과다. 거절은 서버 안내의 ApiError. */
export async function runQuiz(
	classroomId: number,
	sessionId: number,
	quizId: number,
	action: QuizAction,
	fetchFn: FetchFn = fetch
): Promise<QuizRunResult> {
	const res = await request(fetchFn, `${quizBase(classroomId, sessionId)}/${quizId}/${action}`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as QuizRunResult;
}

/** 학생 답(객관식 `choice_id`, 단답 `text`). `client_key`는 누름마다 새로, 다시 보낼 때는 같은 값(AC28). 내 최종 답을 돌려준다. */
export type QuizAnswerInput = { choice_id?: number; text?: string; client_key: string };

export async function answerQuiz(
	classroomId: number,
	sessionId: number,
	quizId: number,
	input: QuizAnswerInput,
	fetchFn: FetchFn = fetch
): Promise<MyAnswer> {
	const url = `/api/class/${classroomId}/sessions/${sessionId}/quizzes/${quizId}/answers`;
	return (await sendJson<{ mine: MyAnswer }>(fetchFn, url, 'POST', input)).mine;
}

// ---- 수업 후 공개(006) ----

export type PublishVisibility = 'public' | 'private' | 'unknown';
export type PublishConnection = {
	/** 소유자/이름. GitHub에서 이름을 바꿨으면 지금 이름이다. */
	repo: string;
	/** `connected` 연결됨, `unreachable` 저장소에 닿을 수 없음(AC4), `unknown` GitHub를 확인하지 못함(공개 여부는 `message`). */
	status: 'connected' | 'unreachable' | 'unknown';
	visibility: PublishVisibility;
	message: string | null;
};
export type PublishSessionState = {
	session_id: number;
	state: 'none' | 'published' | 'publishing' | 'checking';
	last_published_at: string | null;
	commit_url: string | null;
	folder_url: string | null;
};
export type PublishCard = {
	/** 서버에 GitHub 앱 설정이 없으면 false(`message`가 안내). 수업 기능과 무관하다. */
	configured: boolean;
	message: string | null;
	connection: PublishConnection | null;
	settings_url: string | null;
	sessions: PublishSessionState[];
};
export type PublishRepo = { id: number; name: string; visibility: PublishVisibility };
export type PublishLinked = {
	repo: string;
	visibility: PublishVisibility;
	readme_created: boolean;
	/** 빈 저장소에 안내 파일을 만들었을 때의 안내(AC2). */
	message: string | null;
};

/** 수업 후 공개 카드: 연결, 연결 상태, 회차별 공개 상태(AC1~AC4). 서버가 GitHub를 두 번 부르므로 느릴 수 있다. */
export function fetchPublishCard(classroomId: number, fetchFn: FetchFn = fetch): Promise<PublishCard> {
	return getJson<PublishCard>(fetchFn, `/api/classrooms/${classroomId}/publish`, NO_LIMIT);
}

/** GitHub 인증을 마치고 돌아온 직후 고를 수 있는 저장소. 시간이 지났으면 ApiError(409). */
export function fetchPublishRepos(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<{ repos: PublishRepo[]; settings_url: string | null }> {
	return getJson(fetchFn, `/api/classrooms/${classroomId}/publish/repos`, NO_LIMIT);
}

/** 저장소 연결(AC2). 빈 저장소면 서버가 안내 파일을 만들고 `message`를 준다. 고를 수 없는 저장소면 ApiError(422). */
export async function linkPublishRepo(
	classroomId: number,
	repoId: number,
	fetchFn: FetchFn = fetch
): Promise<PublishLinked> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/publish/link`, {
		method: 'POST',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify({ repo_id: repoId })
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as PublishLinked;
}

/** 연결 끊기(AC3). 모든 회차가 '공개 안 함'이 된다. */
export async function disconnectPublishRepo(classroomId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/publish/link`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
}

/** GitHub로 가는 길(저장소 연결, 저장소 바꾸기). 다른 주소로 이동하므로 `<a data-sveltekit-reload>`나 `location.assign`으로 연다. */
export function publishInstallUrl(classroomId: number): string {
	return `/api/publish/github/install?classroom_id=${classroomId}`;
}

/** 강좌 PDF 상태(011 T009). */
export type CoursePdfStatus = 'ready' | 'pending' | 'unreadable';
export type CoursePdfLinkStatus = 'ready' | 'pending' | 'unreadable' | 'out_of_range';

/** 강좌 PDF를 쓰는 회차 정보(011 T009). */
export type CoursePdfSessionUse = {
	session_id: number;
	title: string;
	status: 'scheduled' | 'live' | 'ended';
	link_id: number;
	first_page: number;
	last_page: number | null;
	as_slides: boolean;
	public: boolean;
	link_status: CoursePdfLinkStatus;
};

/** 강좌 단위 PDF 자료(011 T009). */
export type CoursePdf = {
	id: number;
	original_name: string;
	size_bytes: number;
	page_count: number | null;
	status: CoursePdfStatus;
	uploaded_at: string;
	sessions: CoursePdfSessionUse[];
};

/** 회차 공개용/수업용 PDF 연결(011 T010). */
export type SessionPdfLink = {
	link_id: number;
	pdf_id: number;
	original_name: string;
	first_page: number;
	last_page: number | null;
	page_count: number | null;
	as_slides: boolean;
	public: boolean;
	size_bytes: number | null;
	status: CoursePdfLinkStatus;
};

export type SessionPdfLinkInput = {
	pdf_id: number;
	first_page?: number;
	last_page?: number | null;
	as_slides?: boolean;
	replace_deck?: boolean;
};

/** 강좌 PDF 목록(011 T009). */
export async function fetchCoursePdfs(classroomId: number, fetchFn: FetchFn = fetch): Promise<CoursePdf[]> {
	const data = await getJson<{ items: CoursePdf[] }>(fetchFn, `/api/classrooms/${classroomId}/pdfs`);
	return data.items;
}

/** 강좌 PDF 올리기(011 T009). */
export async function uploadCoursePdf(classroomId: number, file: File, fetchFn: FetchFn = fetch): Promise<CoursePdf> {
	const url = `/api/classrooms/${classroomId}/pdfs?filename=${encodeURIComponent(file.name)}`;
	const res = await request(
		fetchFn,
		url,
		{
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/pdf', Accept: 'application/json' },
			body: file
		},
		NO_LIMIT
	);
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { pdf: CoursePdf }).pdf;
}

/** 강좌 PDF 교체(011 T009). 쓰는 회차가 있으면 confirmed=true가 필요하다. */
export async function replaceCoursePdf(
	classroomId: number,
	pdfId: number,
	file: File,
	confirmed = false,
	fetchFn: FetchFn = fetch
): Promise<{ pdf: CoursePdf; sessions: CoursePdfSessionUse[] }> {
	const q = new URLSearchParams({ filename: file.name });
	if (confirmed) q.set('confirmed', 'true');
	const res = await request(
		fetchFn,
		`/api/classrooms/${classroomId}/pdfs/${pdfId}?${q.toString()}`,
		{
			method: 'PUT',
			credentials: 'same-origin',
			headers: { 'Content-Type': 'application/pdf', Accept: 'application/json' },
			body: file
		},
		NO_LIMIT
	);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { pdf: CoursePdf; sessions: CoursePdfSessionUse[] };
}

/** 강좌 PDF 삭제(011 T009). 쓰는 회차가 있으면 confirmed=true가 필요하다. */
export async function deleteCoursePdf(
	classroomId: number,
	pdfId: number,
	confirmed = false,
	fetchFn: FetchFn = fetch
): Promise<void> {
	const q = confirmed ? '?confirmed=true' : '';
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/pdfs/${pdfId}${q}`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

/** 회차에 강좌 PDF 연결·범위 저장(011 T010). */
export async function linkSessionPdf(
	classroomId: number,
	sessionId: number,
	input: SessionPdfLinkInput,
	fetchFn: FetchFn = fetch
): Promise<SessionPdfLink> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/pdf`, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
		body: JSON.stringify(input)
	});
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { pdf: SessionPdfLink }).pdf;
}

/** 회차 PDF 연결 해제(011 T010). */
export async function unlinkSessionPdf(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/pdf`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

/** 회차의 슬라이드 PDF(AC7). `size_bytes`는 알 수 없으면 null. */
export type SessionPdf = { original_name: string; size_bytes: number | null };

/** PDF 올리기·바꾸기(AC7). PDF가 아니거나 크면 ApiError(422, 413)와 서버의 안내 문구. */
export async function uploadPdf(
	classroomId: number,
	sessionId: number,
	file: File,
	fetchFn: FetchFn = fetch
): Promise<SessionPdf> {
	const url = `/api/classrooms/${classroomId}/sessions/${sessionId}/pdf?filename=${encodeURIComponent(file.name)}`;
	const res = await request(fetchFn, url, {
		method: 'PUT',
		credentials: 'same-origin',
		headers: { 'Content-Type': 'application/pdf', Accept: 'application/json' },
		body: file
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return ((await res.json()) as { pdf: SessionPdf }).pdf;
}

/** PDF 지우기(AC7). 이미 없으면 ApiError(404). */
export async function removePdf(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/pdf`, {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
}

function dispositionName(header: string | null): string | null {
	if (!header) return null;
	const star = /filename\*\s*=\s*(?:utf-8|UTF-8)''([^;]+)/.exec(header);
	if (star) {
		try {
			return decodeURIComponent(star[1].trim());
		} catch {
			// 깨진 인코딩이면 아래 일반 이름을 쓴다
		}
	}
	const plain = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/.exec(header) ?? /filename\s*=\s*([^;]+)/.exec(header);
	return plain ? plain[1].replace(/\\(.)/g, '$1').trim() : null;
}

/**
 * 올려 둔 PDF의 이름과 크기. 없으면 null.
 * 서버에 PDF 정보만 주는 API가 없어 내려받기 응답의 머리글(Content-Disposition, Content-Length)만 읽고 본문은 받지 않고 닫는다.
 */
export async function fetchPdfInfo(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<SessionPdf | null> {
	const res = await request(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/pdf`, {
		credentials: 'same-origin',
		headers: { Accept: 'application/pdf' }
	}, REQUEST_TIMEOUT_MS, true);
	if (res.status === 404) return null;
	if (!res.ok) throw await failure(res);
	void res.body?.cancel().catch(() => {});
	const length = Number(res.headers.get('Content-Length'));
	return {
		original_name: dispositionName(res.headers.get('Content-Disposition')) ?? 'slides.pdf',
		size_bytes: res.headers.has('Content-Length') && Number.isFinite(length) ? length : null
	};
}

// ---- 수업 후 공개: 공개 준비 화면(006 T014·T015) ----

export type PublishCandidate<P = Record<string, unknown>> = {
	id: number;
	/** 서버가 정한 기본 체크(개인 정보 경고, 막힌 묶음, 이전 선택을 이미 반영했다). */
	checked: boolean;
	is_new: boolean;
	warning: string | null;
	blocked: string | null;
	/** 올라갈 파일 수. 보낸 항목과 퀴즈는 0이고 `bytes`는 회차 문서에 더하는 크기다. */
	file_count: number;
	bytes: number;
	preview: P;
	needs_notes_confirmation?: boolean;
};
export type PublishSection<P = Record<string, unknown>> = {
	/** 후보가 없을 때의 "이 회차에는 ○○가 없습니다." */
	empty_message: string | null;
	candidates: PublishCandidate<P>[];
	/** 슬라이드 묶음 구역만: GitHub Pages 안내(AC18). */
	message?: string | null;
};
export type PublishQuizPreview =
	| { kind: 'short'; prompt: string; total: number }
	| {
			kind: 'choice';
			prompt: string;
			choices: { text: string; correct: boolean }[];
			distribution: { text: string; percent: number }[] | null;
			other: { percent: number } | null;
			correct_percent: number | null;
			correct_band: string | null;
	  };
export type PublishPreview = {
	session: { id: number; title: string; status: string; version: number; started_at: string | null };
	state: 'none' | 'published' | 'publishing' | 'checking';
	republish: boolean;
	last_published_at: string | null;
	/** 지금은 공개할 수 없는 이유(보관됨, 저장소 접근 불가, 다른 화면에서 공개 중). */
	blocked: string | null;
	repo: PublishConnection & { name: string };
	repo_url: string;
	pages: { state: 'on' | 'off' | 'unknown' };
	limits: { max_files: number; max_bytes: number };
	document: { file_count: number; bytes: number };
	items: PublishSection<{ text: string | null; url: string | null }>;
	pdf: PublishSection<{ name: string; size_bytes: number | null; first_page?: number; last_page?: number | null }>;
	deck: PublishSection<{ name: string; slide_count: number; file_count: number; size_bytes: number }>;
	quizzes: PublishSection<PublishQuizPreview>;
	snapshot: string;
};
export type PublishSelection = { items: number[]; pdf: number | null; deck: number | null; quizzes: number[] };
export type PublishRequest = {
	selection: PublishSelection;
	snapshot: string;
	confirmed: boolean;
	pdf_notes_confirmed: boolean;
};

/** 공개 준비 화면의 후보와 미리보기. 서버가 GitHub를 세 번 부르므로 화면을 열 때 한 번만 부른다. 거절(409)은 서버 문구와 `data.code`. */
export function fetchPublishPreview(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<PublishPreview> {
	return getJson<PublishPreview>(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/publish/preview`, NO_LIMIT);
}

/** 공개하기(AC14~AC17). 시도를 만들고 번호를 돌려준다(202). 올리는 일은 서버가 이어서 한다. */
export function startPublish(
	classroomId: number,
	sessionId: number,
	input: PublishRequest,
	fetchFn: FetchFn = fetch
): Promise<{ attempt_id: number }> {
	return sendJson(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/publish`, 'POST', input, NO_LIMIT);
}

/** 공개 시도의 상태(T015·T016). `running`은 올리는 중, `checking`은 올렸는지 확인하는 중이다. 실패 문구는 서버가 준다. */
export type PublishAttempt =
	| { state: 'running' | 'checking' }
	| { state: 'succeeded'; commit_url: string | null; folder_url: string | null }
	| { state: 'failed'; error_code: string | null; message: string };

/** 공개 시도 하나의 상태. 화면이 1초마다 묻는다. 없는 시도나 다른 회차의 시도는 404. */
export function fetchPublishAttempt(
	classroomId: number,
	sessionId: number,
	attemptId: number,
	fetchFn: FetchFn = fetch
): Promise<PublishAttempt> {
	return getJson<PublishAttempt>(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/publish/attempts/${attemptId}`, NO_LIMIT);
}

// ---- 수업 후 공개: 내리기와 공개 기록(006 T017·T018) ----

/** 내리기 확인 상자에 쓸 값. 지금 내릴 수 없으면 `blocked`에 이유가 있다. `file_count`는 지울 파일의 최대 수다. */
export type UnpublishInfo = {
	repo: string;
	repo_url: string;
	folder: string | null;
	folder_url: string | null;
	file_count: number;
	last_published_at: string | null;
	blocked: string | null;
};

export function fetchUnpublishInfo(classroomId: number, sessionId: number, fetchFn: FetchFn = fetch): Promise<UnpublishInfo> {
	return getJson<UnpublishInfo>(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/unpublish`, NO_LIMIT);
}

/** 내리기(AC22). 확인 창에서 확인한 뒤에만 부른다. 시도를 만들고 번호를 돌려준다(202). 상태는 `fetchPublishAttempt`로 묻는다. */
export function startUnpublish(
	classroomId: number,
	sessionId: number,
	fetchFn: FetchFn = fetch
): Promise<{ attempt_id: number }> {
	return sendJson(fetchFn, `/api/classrooms/${classroomId}/sessions/${sessionId}/unpublish`, 'POST', { confirmed: true }, NO_LIMIT);
}

export type PublishRecordKind = 'connect' | 'disconnect' | 'change' | 'publish' | 'republish' | 'unpublish';
/** 공개 기록 한 줄(AC24). 학생 정보는 없다(C7). 서버가 시각 내림차순(최신이 위)으로 준다. */
export type PublishRecord = {
	kind: PublishRecordKind | (string & {});
	at: string;
	session_id: number | null;
	session_title: string | null;
	repo: string;
	repo_url: string;
	previous_repo: string | null;
	/** 올린 파일 수. 결과 없는 시도와 연결 줄은 null. */
	file_count: number | null;
	/** 올린 항목의 번호들. 연결 줄은 null. */
	selection: PublishSelection | null;
	commit_url: string | null;
	result: { state: 'succeeded' | 'failed' | 'running'; error_code: string | null; message: string | null };
};

export async function fetchPublishRecords(classroomId: number, fetchFn: FetchFn = fetch): Promise<PublishRecord[]> {
	return (await getJson<{ records: PublishRecord[] }>(fetchFn, `/api/classrooms/${classroomId}/publish/records`, NO_LIMIT)).records;
}


// --- 조교 관리(교수, 007 T017·T024) -----------------------------------------------------------------------------------

export type Assistant = { id: number; name: string; email: string; signed_in: boolean; created_at: string };
export type NewAssistant = { name: string; email: string };

const assistantsUrl = (classroomId: number, rest = '') => `/api/classrooms/${classroomId}/assistants${rest}`;

/** 활성 조교 목록(등록 순서). 보관된 강좌도 읽을 수 있다. */
export async function fetchAssistants(classroomId: number, fetchFn: FetchFn = fetch): Promise<Assistant[]> {
	return (await getJson<{ items: Assistant[] }>(fetchFn, assistantsUrl(classroomId))).items;
}

/** 조교 등록(AC18). 이름 1~50자·이메일 형식은 422(field), 이미 등록된 이메일·5명 초과·보관된 강좌는 409다. 서버 안내를 ApiError로 올린다. */
export function addAssistant(classroomId: number, input: NewAssistant, fetchFn: FetchFn = fetch): Promise<Assistant> {
	return sendJson<Assistant>(fetchFn, assistantsUrl(classroomId), 'POST', input);
}

/** 조교 해제(AC22). 권한과 모든 기기 세션이 바로 끝난다. 이미 해제했거나 없으면 404. */
export async function removeAssistant(classroomId: number, assistantId: number, fetchFn: FetchFn = fetch) {
	const res = await request(fetchFn, assistantsUrl(classroomId, `/${assistantId}`), {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; removed: true };
}

/** 로그인 끊기(AC22). 그 조교의 모든 기기 세션이 끝난다. 로그인 중이 아니면 409. */
export async function signOutAssistant(classroomId: number, assistantId: number, fetchFn: FetchFn = fetch) {
	const res = await request(fetchFn, assistantsUrl(classroomId, `/${assistantId}/logout`), {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as { id: number; revoked: true };
}

/** 조교 입장 링크(학생 초대 링크와 별개). 아직 만들지 않았으면 둘 다 null. */
export type AssistantInvite = { token: string | null; url: string | null };

export function fetchAssistantInvite(classroomId: number, fetchFn: FetchFn = fetch): Promise<AssistantInvite> {
	return getJson<AssistantInvite>(fetchFn, assistantsUrl(classroomId, '/invite'));
}

/** 링크를 새로 만든다. 이전 조교 링크는 바로 쓸 수 없게 된다. 학생 초대 링크는 그대로다. */
export async function regenerateAssistantInvite(classroomId: number, fetchFn: FetchFn = fetch): Promise<AssistantInvite> {
	const res = await request(fetchFn, assistantsUrl(classroomId, '/invite/regenerate'), {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	});
	if (!res.ok) throw await failure(res);
	return (await res.json()) as AssistantInvite;
}

/** '교수님께 알리기'를 누른 조교의 코드(AC21). 이메일은 없다. */
export type PendingAssistantCode = {
	id: number;
	assistant_id: number;
	name: string;
	notified_at: string;
} & (
	| { status: 'waiting'; code: string; expires_at: string }
	| { status: 'used'; used_at: string }
	| { status: 'expired' }
);

/** **부를 때마다 서버가 코드 열람을 기록한다**(C12, AC29). 꼭 필요할 때만 부른다. 개수만 필요하면 `fetchWaiting`. */
export async function fetchAssistantPendingCodes(classroomId: number, fetchFn: FetchFn = fetch): Promise<PendingAssistantCode[]> {
	return (await getJson<{ items: PendingAssistantCode[] }>(fetchFn, assistantsUrl(classroomId, '/pending-codes'))).items;
}

// --- 조교 입장(조교 입장 링크, 007 T018·T025) ---------------------------------------------------------------------------

const assistantEntryUrl = (token: string, rest = '') => `/api/assistant/${encodeURIComponent(token)}${rest}`;

/** 조교 입장 링크를 연다. 강좌 이름만 받고 이 기기의 기기 쿠키를 받는다. 폐기·삭제(404)·보관(403)은 서버 안내를 담은 ApiError. */
export function openAssistantLink(token: string, fetchFn: FetchFn = fetch): Promise<{ name: string }> {
	return getJson<{ name: string }>(fetchFn, assistantEntryUrl(token));
}

export type AssistantCodeAsked = { next: 'code'; wait_seconds: number; maskedEmail?: string };

/** 이메일을 확인한다. 등록된 조교면 코드 메일을 보낸다. 등록되지 않았거나 해제된 이메일은 ApiError(422, field 'email'). */
export function submitAssistantEmail(token: string, email: string, fetchFn: FetchFn = fetch): Promise<AssistantCodeAsked> {
	return postJoin<AssistantCodeAsked>(fetchFn, assistantEntryUrl(token, '/email'), { email });
}

export function resendAssistantCode(token: string, email: string, fetchFn: FetchFn = fetch): Promise<AssistantCodeAsked> {
	return postJoin<AssistantCodeAsked>(fetchFn, assistantEntryUrl(token, '/resend'), { email });
}

/** '교수님께 알리기'. 교수의 설정 탭 조교 구역에 코드가 보인다. */
export function notifyProfessorOfAssistant(
	token: string,
	email: string,
	fetchFn: FetchFn = fetch
): Promise<{ next: 'notified'; message: string }> {
	return postJoin(fetchFn, assistantEntryUrl(token, '/notify-professor'), { email });
}

/** 코드가 맞으면 이 기기에 이 강좌의 조교 쿠키가 심기고 강좌 번호가 온다. 틀리면 ApiError(422, data: outcome·remaining). */
export function verifyAssistantCode(token: string, input: CodeInput, fetchFn: FetchFn = fetch): Promise<{ classroom_id: number }> {
	return postJoin<{ classroom_id: number }>(fetchFn, assistantEntryUrl(token, '/code'), input);
}

export type AssistantState = { state: 'login' } | { state: 'entered'; classroom_id: number };

/** 이 기기가 이미 조교로 들어와 있는지. 로그인 유지 중이면 이메일 없이 바로 간다. 링크를 연 뒤에 부른다. */
export function fetchAssistantState(token: string, fetchFn: FetchFn = fetch): Promise<AssistantState> {
	return getJson<AssistantState>(fetchFn, assistantEntryUrl(token, '/me'));
}

// --- 008 오늘의 퀴즈와 참여 점수 (교수 전용) ---------------------------------------------------------------------------

export type ParticipationStudent = {
	roster_entry_id: number;
	student_no: string;
	name: string;
	attended: number;
	absent: number;
	exempted: number;
	/** 서버가 반올림한 문자열(예: "90", "85.7"). 시작한 회차가 없으면 null(미산정). */
	score: string | null;
	daily_answered: number;
	/** 서버가 반올림한 문자열. 열린 오늘의 퀴즈가 없으면 null(미산정). */
	daily_rate: string | null;
};

export type ParticipationData = {
	started: number;
	exemption_limit: number;
	daily_opened: number;
	live: boolean;
	students: ParticipationStudent[];
	server_now: string;
};

/** 강좌의 참여 점수와 오늘의 퀴즈 응답 현황(008 AC14~AC19). 보관된 강좌에서도 읽는다. */
export function fetchParticipation(classroomId: number, fetchFn: FetchFn = fetch): Promise<ParticipationData> {
	return getJson<ParticipationData>(fetchFn, `/api/classrooms/${classroomId}/participation`);
}

/** 결석 자동 면제 횟수 설정(008 AC24~AC26). 0~100 정수만. 보관된 강좌에서도 바꾼다. */
export async function setAbsenceExemption(
	classroomId: number,
	limit: number,
	fetchFn: FetchFn = fetch
): Promise<number> {
	const data = await sendJson<{ absence_exemption_limit: number }>(
		fetchFn,
		`/api/classrooms/${classroomId}/participation/settings`,
		'PUT',
		{ absence_exemption_limit: limit }
	);
	return data.absence_exemption_limit;
}

/** 오늘의 퀴즈 지정·해제(008 AC1~AC3). 준비됨 퀴즈만, 한 회차에 최대 1개. */
export async function setQuizDaily(
	classroomId: number,
	sessionId: number,
	quizId: number,
	daily: boolean,
	fetchFn: FetchFn = fetch
): Promise<Quiz> {
	const data = await sendJson<{ quiz: Quiz }>(
		fetchFn,
		`${quizBase(classroomId, sessionId)}/${quizId}/daily`,
		'PUT',
		{ daily }
	);
	return data.quiz;
}

/** 참여 점수 CSV 내려받기 주소(008 AC21). */
export const participationCsvUrl = (classroomId: number): string => `/api/classrooms/${classroomId}/participation.csv`;

/** 참여 점수 CSV를 받아 저장한다(008 AC21~AC23). 실패하면 이유를 보일 수 있게 ApiError를 올린다. */
export async function downloadParticipationCsv(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<{ blob: Blob; fileName: string }> {
	const res = await request(
		fetchFn,
		participationCsvUrl(classroomId),
		{
			credentials: 'same-origin',
			headers: { Accept: 'text/csv' }
		},
		NO_LIMIT
	);
	if (!res.ok) throw await failure(res);
	return { blob: await res.blob(), fileName: fileNameOf(res, 'participation.csv') };
}

// --- 012 Slidev 소스 저장소 연동과 비파괴 동기화 (교수 전용) ---------------------------------------------------------------

export type SlidevSourceConnectionStatus = 'connected' | 'permission' | 'unreachable' | 'unknown';
export type SlidevSourceConnection = {
	repo: string;
	status: SlidevSourceConnectionStatus;
	message: string | null;
};
export type SlidevSyncAction =
	| 'added'
	| 'updated'
	| 'deferred_live'
	| 'deferred_pdf'
	| 'blocked_notes'
	| 'blocked_invalid'
	| 'unchanged';
export type SlidevSyncCounts = {
	added: number;
	updated: number;
	deferred: number;
	blocked: number;
	unchanged: number;
};
export type SlidevSyncRunItem = {
	source_key: string;
	session_id: number | null;
	action: SlidevSyncAction;
	reason: string | null;
};
export type SlidevSyncRun = {
	id: number;
	commit_sha: string | null;
	status: 'ok' | 'partial' | 'failed';
	added_count: number;
	updated_count: number;
	deferred_count: number;
	blocked_count: number;
	error_kind: string | null;
	created_at: string;
	items: SlidevSyncRunItem[];
};
export type SlidevSourceCardData = {
	configured: boolean;
	message: string | null;
	connection: SlidevSourceConnection | null;
	settings_url: string | null;
	runs: SlidevSyncRun[];
};
export type SlidevSourceRepo = { id: number; name: string; visibility: PublishVisibility };
export type SlidevSyncPreviewItem = {
	source_key: string;
	title: string;
	action: SlidevSyncAction;
	session_id: number | null;
	reason: string | null;
	message: string | null;
};
export type SlidevSyncPreview = {
	commit_sha: string | null;
	artifact_run_id: number | null;
	items: SlidevSyncPreviewItem[];
	counts: SlidevSyncCounts;
};
export type SlidevSyncResult = SlidevSyncPreview & {
	run: { id: number; status: 'ok' | 'partial' | 'failed'; error_kind: string | null };
};

const slidevSourceBase = (classroomId: number, rest = '') => `/api/classrooms/${classroomId}/slidev-source${rest}`;

export const slidevSourceInstallUrl = (classroomId: number): string => slidevSourceBase(classroomId, '/github/install');

export function fetchSlidevSource(classroomId: number, fetchFn: FetchFn = fetch): Promise<SlidevSourceCardData> {
	return getJson<SlidevSourceCardData>(fetchFn, slidevSourceBase(classroomId), NO_LIMIT);
}

export function fetchSlidevSourceRepos(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<{ repos: SlidevSourceRepo[]; settings_url: string | null }> {
	return getJson(fetchFn, slidevSourceBase(classroomId, '/repos'), NO_LIMIT);
}

export function linkSlidevSourceRepo(
	classroomId: number,
	repoId: number,
	fetchFn: FetchFn = fetch
): Promise<{ repo: string }> {
	return sendJson(fetchFn, slidevSourceBase(classroomId, '/link'), 'POST', { repo_id: repoId }, NO_LIMIT);
}

export async function disconnectSlidevSourceRepo(classroomId: number, fetchFn: FetchFn = fetch): Promise<void> {
	const res = await request(fetchFn, slidevSourceBase(classroomId, '/link'), {
		method: 'DELETE',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
}

export async function previewSlidevSourceSync(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<SlidevSyncPreview> {
	const res = await request(fetchFn, slidevSourceBase(classroomId, '/preview'), {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as SlidevSyncPreview;
}

export async function runSlidevSourceSync(
	classroomId: number,
	fetchFn: FetchFn = fetch
): Promise<SlidevSyncResult> {
	const res = await request(fetchFn, slidevSourceBase(classroomId, '/sync'), {
		method: 'POST',
		credentials: 'same-origin',
		headers: { Accept: 'application/json' }
	}, NO_LIMIT);
	if (!res.ok) throw await failure(res);
	return (await res.json()) as SlidevSyncResult;
}
