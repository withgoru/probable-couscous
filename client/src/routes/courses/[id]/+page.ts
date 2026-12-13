import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// 009 T007. 강좌 주소를 그대로 열면 회차 탭으로 보내야 한다.
// 임시(T018): 탭 라우트가 아직 없어 기존 관리 페이지로 보낸다. T008이 탭 라우트를 만들 때 `/sessions`로 되돌린다(layout.test.ts의 "강좌 주소" 시험도 함께).
export const load: PageLoad = ({ params }) => {
	redirect(302, `/courses/${encodeURIComponent(params.id)}/admin`);
};
