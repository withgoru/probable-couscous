import type { PageLoad } from './$types';

// 조교 회차별 출석 화면(007 T027). 주소의 회차 번호만 읽는다. 숫자가 아니면 null(없는 회차와 같은 안내).
export const load: PageLoad = ({ params }) => ({
	sessionId: /^\d+$/.test(params.sessionId) ? Number(params.sessionId) : null
});
