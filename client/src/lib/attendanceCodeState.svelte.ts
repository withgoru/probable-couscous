/**
 * 화면이 출석 창을 따라 출석코드를 받는 부분(003). 교수 수업 화면의 상자(T016)와 프로젝터 카드(T019)가 함께 쓴다.
 *
 * - 창이 열려 있는 동안 그 회차의 코드를 받는다(T015 `connectAttendanceCode`). 회차가 바뀌거나 창이 닫히거나
 *   화면을 떠나면 멈춘다. 연결은 (강좌, 회차, 열림)이 바뀔 때만 다시 만든다.
 * - 받는 동안 창 요약이 바뀌면(연장, 다시 받기: `attendance.updated`) 같은 연결로 다시 받는다. 처음 연 때와
 *   닫혔다 다시 열린 때는 새로 연결하며 이미 받으므로 다시 받기를 겹쳐 하지 않는다.
 * - 남은 시간을 그리도록 서버 시각을 0.25초마다 갱신한다.
 *
 * 컴포넌트를 처음 만들 때(초기화 중에) 불러야 한다($effect를 건다). 값은 읽을 때마다 지금 값이다.
 */
import { untrack } from 'svelte';
import { connectAttendanceCode, type AttendanceCode, type AttendanceCodeSnapshot } from './attendanceCode';
import type { AttendanceWindow } from './classLive';

export type AttendanceCodeInput = {
	classroomId: number;
	sessionId: number;
	/** `live`의 출석 창 요약. 열려 있을 때만 받는다. */
	attendanceWindow: AttendanceWindow | null;
	/** 마감 시각이 되어 닫혔다(또는 서버가 창이 없다고 했다). */
	onClosed: () => void;
};

const TICK_MS = 250;

export function trackAttendanceCode(input: () => AttendanceCodeInput) {
	let snap = $state<AttendanceCodeSnapshot | null>(null);
	let serverNow = $state(0);
	let connection: AttendanceCode | null = null;
	let lastWindow = '';

	const active = $derived(input().attendanceWindow?.open === true);
	const target = $derived(active ? `${input().classroomId}:${input().sessionId}` : null);

	function start(classroomId: number, sessionId: number) {
		const live = connectAttendanceCode(classroomId, sessionId, { onClosed: () => input().onClosed() });
		connection = live;
		const unsubscribe = live.subscribe((s) => {
			snap = s;
			serverNow = live.serverNow();
		});
		const timer = setInterval(() => (serverNow = live.serverNow()), TICK_MS);
		return () => {
			clearInterval(timer);
			unsubscribe();
			live.stop();
			connection = null;
			snap = null;
			lastWindow = ''; // 새 연결은 처음부터 받으므로 다음 창 요약 바뀜을 다시 받기로 세지 않는다
		};
	}

	$effect(() => {
		if (target === null) return;
		return untrack(() => start(input().classroomId, input().sessionId));
	});

	// 창 요약만 본다(강좌·회차·콜백이 바뀌어도 다시 계산하지 않는다)
	const windowKey = $derived.by(() => {
		const w = input().attendanceWindow;
		return w ? `${w.opened_at}|${w.closes_at}|${w.closed_at}` : '';
	});
	$effect(() => {
		const key = windowKey;
		if (connection && lastWindow && key !== lastWindow) connection.refresh();
		lastWindow = connection ? key : '';
	});

	return {
		/** 지금 코드 상태. 받는 중이 아니면(창이 닫혀 있음) null. 마감 시각이나 409로 닫히면 `status: 'closed'`. */
		get snap() {
			return snap;
		},
		/** 서버 시각 추정(ms). 0.25초마다 갱신된다. */
		get serverNow() {
			return serverNow;
		},
		/** 창이 열려 있다. */
		get active() {
			return active;
		}
	};
}
