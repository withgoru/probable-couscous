// 공개 시도 번호를 이 탭의 sessionStorage에 적어 둔다. 새로고침해도 진행 중인 시도를 이어서 보기 위해서다(006 T024).
// 서버에는 "이 회차의 진행 중 시도"를 묻는 API가 없어(notes/T024) 다른 기기·탭에서는 이어 볼 수 없다.
const key = (classroomId: number, sessionId: number) => `publish-attempt:${classroomId}:${sessionId}`;

function store(): Storage | null {
	try {
		return typeof sessionStorage === 'undefined' ? null : sessionStorage;
	} catch {
		return null; // 저장소를 막은 브라우저
	}
}

export function rememberAttempt(classroomId: number, sessionId: number, attemptId: number): void {
	try {
		store()?.setItem(key(classroomId, sessionId), String(attemptId));
	} catch {
		/* 못 적어도 공개는 계속된다 */
	}
}

export function forgetAttempt(classroomId: number, sessionId: number): void {
	try {
		store()?.removeItem(key(classroomId, sessionId));
	} catch {
		/* 무시 */
	}
}

/** 이 강좌에서 적어 둔 진행 중 시도 하나(회차 번호, 시도 번호). 없으면 null. */
export function rememberedAttempt(classroomId: number): { sessionId: number; attemptId: number } | null {
	const s = store();
	if (!s) return null;
	const prefix = `publish-attempt:${classroomId}:`;
	try {
		for (let i = 0; i < s.length; i++) {
			const k = s.key(i);
			if (!k?.startsWith(prefix)) continue;
			const sessionId = Number(k.slice(prefix.length));
			const attemptId = Number(s.getItem(k));
			if (Number.isInteger(sessionId) && Number.isInteger(attemptId) && attemptId > 0) return { sessionId, attemptId };
		}
	} catch {
		/* 무시 */
	}
	return null;
}
