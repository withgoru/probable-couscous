import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// 임시 경로(009 T003, T008). GitHub 연결을 마치면 서버가 `/courses/{id}/publish?publish=…`로 돌려보내는데,
// 연결 결과를 읽는 화면은 아직 옛 관리 페이지뿐이다. 연결 결과(`?publish=`)가 오면 그리로 넘기고, 그 밖에는 탭 화면(빈 본문)을 연다.
// T016(수업 후 공개 탭)이 결과를 직접 읽게 되면 이 파일은 지운다.
export const load: PageLoad = ({ params, url }) => {
	if (url.searchParams.has('publish')) redirect(302, `/courses/${encodeURIComponent(params.id)}/admin${url.search}`);
};
