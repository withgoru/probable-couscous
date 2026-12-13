// 로그인이 끊겨 로그인 화면으로 보내질 때 가려던 강좌 화면을 적어 두었다가, 로그인한 뒤 돌아간다(009 오류와 예외, C8).
// 주소에 경로를 싣지 않고 이 탭의 sessionStorage에만 둔다(주소로 받으면 열린 리다이렉트가 된다).
// 돌아갈 곳은 우리 강좌 화면(`/courses/숫자…`) 모양일 때만 받는다. 외부 주소, `//host`, 역슬래시, 공백·줄바꿈은 모두 무시한다.

const KEY = 'login-return';
const RETURN_PATH = /^\/courses\/\d+(?:[/?#][^\s\\]*)?$/;

export function isReturnPath(path: string): boolean {
	return RETURN_PATH.test(path);
}

function storage(): Storage | null {
	try {
		return typeof sessionStorage === 'undefined' ? null : sessionStorage;
	} catch {
		return null; // 저장소를 쓸 수 없는 브라우저 설정
	}
}

/** 보호된 화면에서 로그인 화면으로 보내기 전에 부른다. 돌아갈 수 없는 모양이면 이전에 적어 둔 것도 지운다. */
export function rememberReturn(url: URL): void {
	try {
		const store = storage();
		if (!store) return;
		const path = url.pathname + url.search;
		if (isReturnPath(path)) store.setItem(KEY, path);
		else store.removeItem(KEY);
	} catch {
		// 적지 못해도 로그인 뒤 내 강좌로 가는 것뿐이다
	}
}

/** 적어 둔 경로를 꺼내고 지운다(한 번만 쓴다). 모양이 맞지 않으면 null. */
export function takeReturn(): string | null {
	try {
		const store = storage();
		if (!store) return null;
		const path = store.getItem(KEY);
		store.removeItem(KEY);
		return path !== null && isReturnPath(path) ? path : null;
	} catch {
		return null;
	}
}
