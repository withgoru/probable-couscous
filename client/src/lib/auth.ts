import { redirect } from '@sveltejs/kit';
import { fetchMe, type Me } from './api';
import { rememberReturn, takeReturn } from './loginReturn';
import { isViewerScreen } from './routes';

/** 로그인하지 않아도 열리는 화면. 나머지는 모두 로그인이 필요하다(없는 주소도 로그인 화면으로 보낸다). */
const PUBLIC_PATHS = new Set(['/login']);

/** 학생이 초대 링크로 여는 화면(/join/{토큰}). 교수 로그인과 무관하고 교수 메뉴도 붙이지 않는다. */
const STUDENT_PATH = /^\/join\/[^/]+$/;

export function isStudentPath(pathname: string): boolean {
	return STUDENT_PATH.test(pathname);
}

/**
 * 조교가 입장 링크·수업 화면으로 여는 화면(/assistant/…, 007). 조교는 교수 GitHub 로그인이 아니라 이메일 코드로 들어오므로
 * 교수 로그인을 묻지 않고 교수 메뉴도 붙이지 않는다(조교 쿠키로만 판단하고 요청마다 `X-Actor: assistant`를 단다).
 */
const ASSISTANT_PATH = /^\/assistant(\/.*)?$/;

export function isAssistantPath(pathname: string): boolean {
	return ASSISTANT_PATH.test(pathname);
}

export function isPublic(pathname: string): boolean {
	return PUBLIC_PATHS.has(pathname) || isStudentPath(pathname) || isAssistantPath(pathname) || isViewerScreen(pathname);
}

/** 모든 화면이 열릴 때 부른다. 로그인하지 않았는데 보호된 화면이면 로그인 화면으로 보낸다(AC3). */
export async function loadSession(
	fetchFn: typeof fetch,
	url: URL
): Promise<{ me: Me | null }> {
	if (isStudentPath(url.pathname) || isAssistantPath(url.pathname) || isViewerScreen(url.pathname)) return { me: null }; // 학생·조교·독립 뷰어 화면은 교수 로그인을 묻지 않는다
	const me = await fetchMe(fetchFn);
	if (!me && !isPublic(url.pathname)) {
		rememberReturn(url); // 로그인한 뒤 가려던 강좌 화면으로 돌아온다(009)
		redirect(302, '/login');
	}
	if (me) {
		// 로그인 뒤 첫 화면(/courses)이면 적어 둔 곳으로 간다. 어디서든 한 번 보면 지운다(오래된 값이 나중에 튀지 않게)
		const back = takeReturn();
		if (back && url.pathname === '/courses') redirect(302, back);
	}
	return { me };
}

/**
 * 화면에 보이는 주소(SvelteKit이 아는 주소)와 브라우저 주소창이 다른가.
 * 로그아웃한 뒤 뒤로 가기를 누르면 브라우저는 이전 주소(/courses)로 돌아가고 가드가 로그인 화면으로 보낸다.
 * 이때 SvelteKit은 화면이 이미 로그인 화면이라 주소를 고치지 않으므로 어긋남을 찾아 맞춘다.
 */
type PathAndQuery = { pathname: string; search: string };

export function urlOutOfSync(shown: PathAndQuery, current: PathAndQuery): boolean {
	return shown.pathname + shown.search !== current.pathname + current.search;
}
