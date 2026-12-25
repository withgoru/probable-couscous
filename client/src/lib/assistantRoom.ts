/**
 * 조교 화면이 함께 쓰는 수업 연결(007 T026). `/assistant/[id]` 레이아웃이 연결 하나를 열고 대기·수업·출석 화면이 이 맥락으로 받는다.
 * 대기 ↔ 수업 화면을 오가도 연결을 다시 열지 않고, 연결이 끝났을 때(로그인 끊김·해제·보관) 어느 화면에서든 같은 안내가 보인다.
 */
import { getContext, setContext } from 'svelte';
import type { ClassLive, ClassSnapshot } from './classLive';

export type AssistantRoom = {
	readonly classroomId: number;
	/** 연결 전에는 null. */
	readonly snapshot: ClassSnapshot | null;
	readonly live: ClassLive | null;
};

export const ROOM_KEY = Symbol('assistant-room');

export const provideAssistantRoom = (room: AssistantRoom) => setContext(ROOM_KEY, room);
export const useAssistantRoom = () => getContext<AssistantRoom>(ROOM_KEY);
