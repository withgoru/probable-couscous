import { ApiError, fetchRoster, type Roster } from '#lib/api.js';
import type { PageLoad } from './$types';

// 009 T014. 수강생 탭의 명단. 강좌 자체의 오류 안내(없는 강좌·남의 강좌)는 레이아웃이 하므로 여기서는 명단만 비워 둔다.
export const load: PageLoad = async ({ fetch, params, depends }): Promise<{ roster: Roster | null; rosterFailed: boolean }> => {
	depends('app:roster'); // 학생을 추가하거나 CSV를 올린 뒤 invalidate('app:roster')로 명단을 다시 불러온다
	if (!/^\d+$/.test(params.id)) return { roster: null, rosterFailed: false };
	try {
		return { roster: await fetchRoster(Number(params.id), fetch), rosterFailed: false };
	} catch (e) {
		if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return { roster: null, rosterFailed: false };
		if (e instanceof ApiError && e.status === 401) throw e; // 로그인이 풀렸다: 로그인 가드가 맡는다
		return { roster: null, rosterFailed: true };
	}
};
