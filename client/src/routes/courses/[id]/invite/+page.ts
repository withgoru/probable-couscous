import { ApiError, fetchInvite, type Invite } from '#lib/api.js';
import type { PageLoad } from './$types';

// 009 T015. 초대 링크 탭이 쓰는 링크. 강좌는 강좌 틀(+layout.ts)이 불러오고 없는 강좌 안내도 그쪽이 맡는다.
export type InviteTabData = { invite: Invite | null; inviteFailed: boolean };

export const load: PageLoad = async ({ fetch, params, depends }): Promise<InviteTabData> => {
	depends('app:invite'); // 링크를 다시 만든 뒤 invalidate('app:invite')로 새 링크를 불러온다
	if (!/^\d+$/.test(params.id)) return { invite: null, inviteFailed: false };
	try {
		return { invite: await fetchInvite(Number(params.id), fetch), inviteFailed: false };
	} catch (e) {
		if (e instanceof ApiError && e.status === 401) throw e; // 로그인이 풀렸다: 로그인 가드가 맡는다
		return { invite: null, inviteFailed: true };
	}
};
