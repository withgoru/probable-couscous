/**
 * 조교 화면이 부를 수 있는 서버 주소의 허용 목록(007 plan 위험 8). 시험 전용이다(앱 코드가 읽지 않는다).
 *
 * 서버의 조교 허용 목록(`authz._ASSISTANT_ALLOWED`: attendance.control·operate, items.send, chat.moderate·post, quiz.run·read,
 * class.live)이 여는 경로만 적는다. 이 밖의 주소(출석코드, 작성자 확인, 퀴즈 만들기·고치기, 강좌 정보 등)를 조교 화면이
 * 부르면 서버는 403 "이 강좌에 대한 권한이 없습니다."로 거절한다. 시험은 화면이 보낸 모든 요청이 여기에 있는지 본다.
 */

export type AssistantCall = { method: string; url: string; headers?: Record<string, string> };

const ID = '\\d+';
const CLASS = `/api/class/${ID}`;
const ROOM = `/api/classrooms/${ID}`;
const SESSION = `${ROOM}/sessions/${ID}`;

const ALLOWED: [method: string, pattern: RegExp][] = [
	// class.live: 회차 목록, 수업 상태
	['GET', new RegExp(`^${CLASS}/sessions$`)],
	['GET', new RegExp(`^${CLASS}/sessions/${ID}/live$`)],
	// chat.post: 조교는 "조교"로 쓴다
	['POST', new RegExp(`^${CLASS}/sessions/${ID}/chat$`)],
	// chat.moderate: 숨김·복원·승인, 모드·프로젝터 표시
	['POST', new RegExp(`^${SESSION}/chat/${ID}/(hide|restore|approve)$`)],
	['PUT', new RegExp(`^${SESSION}/chat-settings$`)],
	// attendance.control: 5분 연장·마감·다시 받기
	['POST', new RegExp(`^${SESSION}/attendance/(extend|close|reopen)$`)],
	// attendance.operate: 현황, 수기 보정, 수기 요청 처리
	['GET', new RegExp(`^${SESSION}/attendance$`)],
	['PUT', new RegExp(`^${SESSION}/attendance/${ID}$`)],
	['POST', new RegExp(`^${ROOM}/attendance-requests/${ID}/(approve|reject)$`)],
	// items.send: 보내기·거두기
	['POST', new RegExp(`^${SESSION}/items$`)],
	['POST', new RegExp(`^${SESSION}/items/${ID}/retract$`)],
	// quiz.run: 열기·마감·결과 보이기·내리기 (quiz.read 목록은 `live`에 실려 오므로 따로 부르지 않는다)
	['POST', new RegExp(`^${SESSION}/quizzes/${ID}/(open|close|show|dismiss)$`)]
];

/** 쿼리·해시를 뗀 경로. 절대 주소도 받는다. */
export function pathOf(url: string): string {
	return new URL(url, 'http://localhost').pathname;
}

export function isAssistantCallAllowed(method: string, url: string): boolean {
	const path = pathOf(url);
	return ALLOWED.some(([m, pattern]) => m === method.toUpperCase() && pattern.test(path));
}

/** 허용 목록 밖의 호출만 골라 사람이 읽는 줄로 돌려준다. 비어 있어야 한다. */
export function disallowedCalls(calls: AssistantCall[]): string[] {
	return calls.filter((c) => !isAssistantCallAllowed(c.method, c.url)).map((c) => `${c.method.toUpperCase()} ${pathOf(c.url)}`);
}

/** 조교 요청에는 모두 `X-Actor: assistant`가 붙어야 한다. 빠진 호출을 돌려준다. */
export function callsWithoutActor(calls: AssistantCall[]): string[] {
	return calls
		.filter((c) => new Headers(c.headers).get('X-Actor') !== 'assistant')
		.map((c) => `${c.method.toUpperCase()} ${pathOf(c.url)}`);
}
