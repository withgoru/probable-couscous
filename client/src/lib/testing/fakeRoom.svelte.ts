import { vi } from 'vitest';
import type { AssistantRoom } from '../assistantRoom';
import { ROOM_KEY } from '../assistantRoom';
import type { ClassLive, ClassSnapshot, LiveState } from '../classLive';

/** 조교 화면 시험용 수업 연결. 화면은 맥락으로 연결을 받으므로 시험은 상태를 바꿔 가며 화면의 반응을 본다. */
export function createFakeRoom(classroomId: number, initial: ClassSnapshot | null) {
	let snapshot = $state.raw<ClassSnapshot | null>(initial);
	const live = { reload: vi.fn(), putChat: vi.fn(), stop: vi.fn(), loadOlder: vi.fn() } as unknown as ClassLive & {
		reload: ReturnType<typeof vi.fn>;
		putChat: ReturnType<typeof vi.fn>;
	};
	const room: AssistantRoom = {
		get classroomId() {
			return classroomId;
		},
		get snapshot() {
			return snapshot;
		},
		get live() {
			return live;
		}
	};
	return {
		room,
		live,
		/** `render(Page, { context: fake.context })` */
		context: new Map<unknown, unknown>([[ROOM_KEY, room]]),
		set: (next: ClassSnapshot | null) => (snapshot = next),
		patch: (over: Partial<ClassSnapshot>) => (snapshot = { ...snapshot!, ...over })
	};
}

export const snapshotOf = (over: Partial<ClassSnapshot> = {}): ClassSnapshot => ({
	status: 'live',
	liveSessionId: null,
	state: null,
	presence: null,
	goodbye: null,
	loadError: null,
	loaded: true,
	...over
});

/** 진행 중인 회차가 있는 상태. 조교의 `live`에는 `deck`·`current`가 없다(T020). */
export const liveStateOf = (over: Record<string, unknown> = {}): LiveState => {
	const now = new Date().toISOString();
	return {
		session: { id: 5, title: '12주차', status: 'live', version: 3, started_at: now },
		items: [],
		attendance: { window: null, present: 1, roster: 2, pending: 0 },
		chat: { mode: 'free', on_projector: false, messages: [], server_now: now },
		quiz: { quizzes: [], shown: null, connected: 0 },
		...over
	} as unknown as LiveState;
};
