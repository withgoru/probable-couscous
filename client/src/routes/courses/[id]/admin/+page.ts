import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// 009 T021. 옛 관리 페이지 주소. 화면은 없고 새 주소로만 보낸다(북마크·메일 속 링크·GitHub 돌아오기 주소를 위해 남긴다).
// GitHub에서 돌아오는 `?publish=`는 수업 후 공개 탭이 처리한다(006 AC2).
export const load: PageLoad = ({ params, url }) => {
	const base = `/courses/${encodeURIComponent(params.id)}`;
	const publish = url.searchParams.get('publish');
	redirect(302, publish === null ? `${base}/sessions` : `${base}/publish?publish=${encodeURIComponent(publish)}`);
};
