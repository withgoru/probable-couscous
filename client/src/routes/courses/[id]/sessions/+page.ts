import { fetchPublishCard, type PublishCard } from '#lib/api.js';
import type { PageLoad } from './$types';

// 회차 탭(009 T010). 회차 목록은 레이아웃이 불러온다. 줄의 공개 상태만 006의 공개 카드 API로 따로 받는다.
// 못 받아도 목록은 보이고 줄의 공개 상태만 "확인하지 못함"이 된다.
export const load: PageLoad = async ({ fetch, params, depends }) => {
	depends('app:sessions');
	let publish: PublishCard | null = null;
	if (/^\d+$/.test(params.id)) {
		try {
			publish = await fetchPublishCard(Number(params.id), fetch);
		} catch {
			publish = null;
		}
	}
	return { publish };
};
