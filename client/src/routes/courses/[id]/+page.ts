import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// 009 T007. 강좌 주소를 그대로 열면 회차 탭으로 보낸다(탭 라우트는 T008이 만든다).
export const load: PageLoad = ({ params }) => {
	redirect(302, `/courses/${encodeURIComponent(params.id)}/sessions`);
};
