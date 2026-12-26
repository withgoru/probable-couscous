import { ApiError, fetchParticipation, type ParticipationData } from '#lib/api.js';
import type { PageLoad } from './$types';

// 008 T027: 참여 탭 초기 데이터 불러오기. 강좌 자체 오류 안내(403/404)는 레이아웃이 맡는다.
export const load: PageLoad = async ({
	fetch,
	params
}): Promise<{ participation: ParticipationData | null; participationFailed: boolean }> => {
	if (!/^\d+$/.test(params.id)) return { participation: null, participationFailed: false };
	try {
		return { participation: await fetchParticipation(Number(params.id), fetch), participationFailed: false };
	} catch (e) {
		if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
			return { participation: null, participationFailed: false };
		}
		if (e instanceof ApiError && e.status === 401) throw e;
		return { participation: null, participationFailed: true };
	}
};
