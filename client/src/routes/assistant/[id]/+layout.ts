import type { LayoutLoad } from './$types';

// 조교 화면(007 T026). 주소의 강좌 번호만 읽는다. 강좌 이름 같은 정보는 조교 API에 없다(교수 전용 `classroom.read`).
// 숫자가 아니면 null — `/assistant/join`처럼 토큰 없이 연 주소가 여기로 온다.
export const load: LayoutLoad = ({ params }) => ({
	classroomId: /^\d+$/.test(params.id) ? Number(params.id) : null
});
