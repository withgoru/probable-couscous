/**
 * 조교 "다시 입장" 링크 기억(007 T026). 로그인이 끊기거나 이 기기의 세션이 끝나면 조교는 입장 링크로 다시 들어와야 한다.
 * 서버는 입장 링크를 교수에게만 알려 주므로(`assistant.manage`), 조교 화면이 이 기기에서 입장에 쓴 링크를 강좌별로 기억한다.
 * 개인 정보가 아니라 강좌 번호와 링크 토큰뿐이다. 링크가 다시 만들어졌으면 열었을 때 "사용할 수 없습니다"가 보인다.
 */

const key = (classroomId: number) => `assistant-join:${classroomId}`;
// 서버 토큰(`secrets.token_urlsafe`)이 쓰는 글자만. 주소로 쓰므로 그 밖의 값은 버린다
const TOKEN = /^[A-Za-z0-9_-]{1,128}$/;

export function rememberAssistantLink(classroomId: number, token: string): void {
	if (!TOKEN.test(token)) return;
	try {
		localStorage.setItem(key(classroomId), token);
	} catch {
		/* 저장소를 못 쓰면 링크를 기억하지 못할 뿐이다 */
	}
}

/** 이 강좌의 조교 입장 주소. 기억한 것이 없거나 읽을 수 없으면 null. */
export function assistantLinkFor(classroomId: number): string | null {
	try {
		const token = localStorage.getItem(key(classroomId));
		return token && TOKEN.test(token) ? `/assistant/join/${token}` : null;
	} catch {
		return null;
	}
}
