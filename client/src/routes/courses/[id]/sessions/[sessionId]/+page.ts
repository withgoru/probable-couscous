import type { PageLoad } from './$types';

// 009 T012. 회차 화면. 강좌와 회차 목록은 레이아웃이 불러오므로 여기서는 주소의 회차 번호만 읽는다.
// 숫자가 아니면 null(없는 회차와 같은 안내).
export const load: PageLoad = ({ params }) => ({
	sessionId: /^\d+$/.test(params.sessionId) ? Number(params.sessionId) : null
});
