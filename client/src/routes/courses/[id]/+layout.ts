import { ApiError, fetchClassroom, fetchSessions, type Classroom, type ClassSession } from '#lib/api.js';
import { COURSE_LOAD_FAILED, DELETED_COURSE_MESSAGE, NOT_FOUND_MESSAGE } from '#lib/courseNotice.js';
import { isClassScreen } from '#lib/routes.js';
import type { LayoutLoad } from './$types';

// 009 T007. 강좌 화면 전체의 틀이 쓰는 강좌와 회차 목록을 한 곳에서 불러온다.
// 남의 강좌(403)와 없는 강좌(404)와 숫자가 아닌 주소는 같은 문구다. 서버가 막는다는 사실만 알리고 그 강좌가 있는지는 알리지 않는다.
export type CourseNotice = { status: number; message: string };
export type CourseLayoutData = {
	classroom: Classroom | null;
	// 선택 값: 쪽 데이터에 합쳐지는 PageData가 이 값을 요구해 기존 화면(live·projector·admin)의 시험 데이터가 깨지지 않게 한다
	sessions?: ClassSession[] | null;
	/** 강좌는 불러왔지만 회차 목록만 못 불러왔다. 이동 경로는 그대로 두고 목록 자리에 다시 시도를 보인다. */
	sessionsFailed?: boolean;
	notice: CourseNotice | null;
};

const none = (notice: CourseNotice | null): CourseLayoutData => ({ classroom: null, sessions: null, sessionsFailed: false, notice });

export const load: LayoutLoad = async ({ fetch, params, url, depends }): Promise<CourseLayoutData> => {
	depends('app:sessions'); // 회차를 만들거나 바꾸거나 지운 뒤, 그리고 다시 시도에서 invalidate('app:sessions')로 다시 불러온다
	// 수업 중 화면(live, projector)은 자기 화면에서 강좌를 받고 이동 경로를 쓰지 않는다. 여기서는 아무것도 부르지 않는다
	if (isClassScreen(url.pathname)) return none(null);
	if (!/^\d+$/.test(params.id)) return none({ status: 404, message: NOT_FOUND_MESSAGE });
	const id = Number(params.id);
	let classroom: Classroom;
	try {
		classroom = await fetchClassroom(id, fetch);
	} catch (e) {
		// 삭제한 강좌는 소유 교수에게만 이 문구가 온다(남의 강좌는 403/404 그대로 같은 안내)
		if (e instanceof ApiError && e.status === 404 && e.message === DELETED_COURSE_MESSAGE) return none({ status: 404, message: DELETED_COURSE_MESSAGE });
		if (e instanceof ApiError && (e.status === 403 || e.status === 404)) return none({ status: 404, message: NOT_FOUND_MESSAGE });
		if (e instanceof ApiError && e.status === 401) throw e; // 로그인이 풀렸다: 로그인 가드가 맡는다
		return none({ status: e instanceof ApiError ? e.status : 0, message: COURSE_LOAD_FAILED });
	}
	try {
		return { classroom, sessions: await fetchSessions(id, fetch), sessionsFailed: false, notice: null };
	} catch {
		return { classroom, sessions: null, sessionsFailed: true, notice: null };
	}
};
