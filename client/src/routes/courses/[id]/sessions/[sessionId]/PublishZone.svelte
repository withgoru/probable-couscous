<script lang="ts">
	import { tick, untrack } from 'svelte';
	import type { ClassSession } from '#lib/api.js';
	import PublishCard from '#lib/components/PublishCard.svelte';
	import PublishPrepare from '#lib/components/PublishPrepare.svelte';
	import { rememberedAttempt } from '#lib/publishAttemptStore.js';

	// 수업 후 공개 구역(009 AC26): 이 회차의 공개 상태와 공개·다시 공개·내리기(006 그대로)만 둔다.
	// 저장소 연결·바꾸기·끊기와 공개 기록은 강좌의 수업 후 공개 탭에만 있고, 연결이 없으면 그 탭으로 가는 링크가 보인다.
	let { classroomId, session, archived }: { classroomId: number; session: ClassSession; archived: boolean } = $props();

	// 공개 준비는 이 구역 안에서 열린다. 새로고침 전에 이 회차를 공개하던 시도가 있으면 이어서 보인다(006 T024)
	const resumed = untrack(() => rememberedAttempt(classroomId));
	const resumedHere = resumed !== null && resumed.sessionId === untrack(() => session.id);
	let preparing = $state(resumedHere);
	let resumeAttempt = $state<number | null>(resumedHere ? resumed.attemptId : null);
	let again = $state(false);
	let title = $state<HTMLHeadingElement | undefined>();

	async function closePrepare() {
		preparing = false;
		again = false;
		resumeAttempt = null;
		await tick();
		title?.focus(); // 돌아온 구역의 처음으로 초점을 돌려 낭독기가 어디인지 알린다
	}
</script>

<section class="flex flex-col gap-3" aria-labelledby="zone-publish">
	<h2 id="zone-publish" bind:this={title} tabindex="-1" class="text-2xl font-semibold tracking-tight">수업 후 공개</h2>
	{#if preparing}
		<PublishPrepare
			{classroomId}
			sessionId={session.id}
			sessionTitle={session.title}
			backLabel="회차 화면으로"
			onBack={closePrepare}
			resumeAttemptId={resumeAttempt}
			republish={again}
		/>
	{:else}
		<PublishCard
			{classroomId}
			{archived}
			sessions={[session]}
			only={session.id}
			onPublish={(_, republish) => {
				again = republish === true;
				preparing = true;
			}}
		/>
	{/if}
</section>
