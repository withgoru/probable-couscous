import { redirect } from '@sveltejs/kit';
import type { PageLoad } from './$types';

// 임시 경로(009 T003). GitHub 연결을 마치면 서버가 `/courses/{id}/publish?publish=…`로 돌려보내는데,
// 이 주소의 화면(수업 후 공개 탭)은 T016이 만든다. 그때까지는 연결 결과(`?publish=`)를 읽는 옛 관리 페이지로 넘긴다.
// T008이 이 폴더에 탭 라우트를 만들 때 이 파일과 `+page.svelte`는 함께 지운다.
export const load: PageLoad = ({ params, url }) => {
	redirect(302, `/courses/${encodeURIComponent(params.id)}/admin${url.search}`);
};
