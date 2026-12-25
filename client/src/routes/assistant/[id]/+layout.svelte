<script lang="ts">
	import { provideAssistantRoom } from '#lib/assistantRoom.js';
	import { connectClass, type ClassLive, type ClassSnapshot } from '#lib/classLive.js';
	import AssistantGone from '#lib/components/AssistantGone.svelte';

	// 조교 수업 연결 하나(007 AC24, T026). 대기 화면·수업 화면·회차 출석 화면이 같은 연결을 쓴다. 조교는 `?as=assistant`로 붙고
	// 모든 요청에 `X-Actor: assistant`가 붙는다(주소가 /assistant/…라서, api.ts). 연결이 끝나면(로그인 끊김·권한 해제·강좌 보관)
	// 어느 화면에서든 안내로 바꾸고 다시 붙지 않는다.
	let { data, children }: { data: { classroomId: number | null }; children: import('svelte').Snippet } = $props();

	// 강좌 번호만 본다. 화면을 옮길 때마다 루트 레이아웃이 다시 읽혀 `data`가 새 객체로 오는데, 값이 같은 번호는 파생 값이 알리지 않으므로
	// 연결을 닫고 다시 열지 않는다(대기 ↔ 수업 ↔ 출석 화면을 오가도 한 연결을 쓴다)
	const classroomId = $derived(data.classroomId);
	let snapshot = $state.raw<ClassSnapshot | null>(null);
	let live = $state.raw<ClassLive | null>(null);

	provideAssistantRoom({
		get classroomId() {
			return classroomId ?? 0;
		},
		get snapshot() {
			return snapshot;
		},
		get live() {
			return live;
		}
	});

	$effect(() => {
		const id = classroomId;
		if (id === null) return;
		const connection = connectClass(id, { role: 'assistant' });
		live = connection;
		const unsubscribe = connection.subscribe((s) => (snapshot = s));
		return () => {
			unsubscribe();
			connection.stop();
			live = null;
			snapshot = null;
		};
	});
</script>

{#if classroomId === null}
	<main class="mx-auto flex min-h-dvh w-full max-w-md min-w-0 flex-col gap-4 px-6 pt-10 pb-8">
		<h1 class="text-2xl leading-tight font-bold">찾을 수 없는 주소입니다</h1>
		<p class="text-sm text-muted-foreground">교수님께 받은 조교 입장 링크를 열어 주세요.</p>
	</main>
{:else if snapshot?.status === 'gone'}
	<AssistantGone {classroomId} goodbye={snapshot.goodbye} />
{:else}
	{@render children()}
{/if}
