import { connectAdmin } from './adminLive.js';
import { fetchWaiting, type Waiting } from './api.js';

/**
 * 수강생 탭 이름 옆의 대기 건수(009 T009, AC12). 레이아웃이 강좌마다 한 번 시작한다.
 *
 * 실시간 연결(`connectAdmin`)로 입장 요청·대기 인증 이벤트를 받으면 `waiting` API로 개수만 다시 받는다.
 * 대기 인증 목록(`pending-auth`)은 부를 때마다 코드 열람이 기록되므로 여기서는 부르지 않는다(C9).
 * 연결이 끊겼다 다시 붙으면 서버가 `ready`를 다시 보내므로 그때도 다시 받는다.
 */
export const waitingTotal = (w: Waiting | null): number => (w ? w.join_requests + w.pending_auth : 0);
/** 설정 탭 옆에 보일 건수(007 AC21): 조교가 '교수님께 알리기'를 눌러 쓸 수 있는 코드가 있는 수. 수강생 탭 건수와 따로 센다. */
export const assistantCodeTotal = (w: Waiting | null): number => (w ? (w.assistant_codes ?? 0) : 0);

type Deps = { connect: typeof connectAdmin; fetchWaiting: (id: number) => Promise<Waiting> };

/**
 * 시작하고, 멈추는 함수를 돌려준다. 건수를 새로 받을 때마다 `onTotal(수강생 탭 건수, 설정 탭 조교 코드 건수)`를 부른다
 * (받기에 실패하면 이전 숫자를 그대로 둔다).
 */
export function startCourseWaiting(
	classroomId: number,
	onTotal: (total: number, assistantCodes: number) => void,
	deps: Deps = { connect: connectAdmin, fetchWaiting }
): () => void {
	let stopped = false;
	let latest = 0; // 늦게 온 옛 응답이 나중 응답을 덮지 않게 한다
	async function refresh() {
		const mine = ++latest;
		try {
			const w = await deps.fetchWaiting(classroomId);
			if (!stopped && mine === latest) onTotal(waitingTotal(w), assistantCodeTotal(w));
		} catch {
			// 이전 숫자를 그대로 둔다. 다음 이벤트나 다시 연결될 때 다시 받는다
		}
	}
	const close = deps.connect(classroomId, {
		onReady: refresh,
		onEvent: (event) => {
			const waits = ['join_request.', 'pending_auth.', 'assistant_pending.'].some((prefix) => event.type.startsWith(prefix));
			if (waits || event.type === 'resync') void refresh();
		},
		onStatus: (status) => {
			if (status === 'never-connected') void refresh(); // 실시간 연결이 안 돼도 개수는 한 번 보여 준다
		}
	});
	return () => {
		stopped = true;
		close();
	};
}
