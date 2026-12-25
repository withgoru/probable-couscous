import { redirect } from '@sveltejs/kit';
import { rememberAssistantLink } from '#lib/assistantReentry.js';
import { ApiError, fetchAssistantState, openAssistantLink, type AssistantState } from '#lib/api.js';
import type { PageLoad } from './$types';

export type AssistantInviteView = { open: true; name: string; me: AssistantState } | { open: false; message: string };

const closed = (e: unknown) => e instanceof ApiError && (e.status === 404 || e.status === 403);

// 조교 입장 링크(007 T025). 폐기·삭제된 링크(404)와 보관된 강좌(403)는 오류 화면이 아니라 이유를 알려 주는 화면으로 보인다.
// 링크를 열면 기기 쿠키가 심기므로 그 다음에 이 기기의 상태를 묻는다. 로그인 유지 중인 기기는 이메일 없이 바로 조교 화면으로 간다(AC20).
export const load: PageLoad = async ({ fetch, params }) => {
	const token = params.token;
	try {
		const { name } = await openAssistantLink(token, fetch);
		let me: AssistantState;
		try {
			me = await fetchAssistantState(token, fetch);
		} catch (e) {
			if (closed(e)) throw e;
			me = { state: 'login' }; // 상태를 모르면 막지 않고 이메일 단계부터 시작한다
		}
		if (me.state === 'entered') {
			rememberAssistantLink(me.classroom_id, token); // 로그인 유지 기기가 링크로 들어왔다. 다음에 끊겨도 다시 입장할 수 있게 기억한다
			redirect(307, `/assistant/${me.classroom_id}`);
		}
		return { token, invite: { open: true, name, me } as AssistantInviteView };
	} catch (e) {
		if (closed(e)) return { token, invite: { open: false, message: (e as ApiError).message } as AssistantInviteView };
		throw e;
	}
};
