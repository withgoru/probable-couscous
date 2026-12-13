<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { replaceState } from '$app/navigation';
	import PublishCard from '#lib/components/PublishCard.svelte';
	import PublishPrepare from '#lib/components/PublishPrepare.svelte';
	import { rememberedAttempt } from '#lib/publishAttemptStore.js';
	import type { PageProps } from './$types';

	// 009 T016. 수업 후 공개 탭. 저장소 연결(연결·바꾸기·끊기), 회차별 공개 상태, 공개 기록은 006의 PublishCard가 그대로 보인다.
	// 강좌와 회차 목록은 강좌 레이아웃이 불러온다. 레이아웃이 오류 안내를 맡으므로 강좌가 없으면 아무것도 그리지 않는다.
	let { data }: PageProps = $props();
	const sessions = $derived(data.sessions ?? []);

	// GitHub에서 돌아오면 서버가 주소에 `?publish=`를 붙여 이 탭으로 보낸다(006 AC2, 009 T003). 카드가 한 번 처리한 뒤 주소에서 지운다
	const returnedPublish = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('publish');
	function clearReturned() {
		if (returnedPublish !== null) replaceState(location.pathname, {});
	}

	// 공개 준비 구역(006 T023): 열려 있으면 이 탭의 카드를 가리고 그 회차의 준비 화면만 보인다.
	// 새로고침 전에 이 탭에서 공개하던 시도가 있으면 그 회차의 준비 화면을 열어 이어서 보인다(T024)
	const resumed = untrack(() => (data.classroom ? rememberedAttempt(data.classroom.id) : null));
	const resumedOk = resumed !== null && untrack(() => sessions.some((s) => s.id === resumed.sessionId));
	let preparing = $state<number | null>(resumedOk ? resumed.sessionId : null);
	let resumeAttempt = $state<number | null>(resumedOk ? resumed.attemptId : null);
	let preparingAgain = $state(false); // 다시 공개로 열었는지
	const preparingSession = $derived(sessions.find((s) => s.id === preparing) ?? null);
	let pageTitle = $state<HTMLHeadingElement | undefined>();
	async function closePrepare() {
		preparing = null;
		preparingAgain = false;
		resumeAttempt = null;
		await tick();
		pageTitle?.focus(); // 돌아온 화면의 처음으로 초점을 돌려 낭독기가 어디인지 알린다
	}
</script>

<svelte:head><title>수업 후 공개 · 강의 상호작용 도구</title></svelte:head>

{#if data.classroom}
	<div class="flex flex-col gap-4 pt-4">
		<h1 bind:this={pageTitle} tabindex="-1" class="text-2xl font-bold tracking-tight">수업 후 공개</h1>
		{#if preparing !== null && preparingSession}
			{#key preparing}
				<PublishPrepare
					classroomId={data.classroom.id}
					sessionId={preparing}
					sessionTitle={preparingSession.title}
					backLabel="수업 후 공개로"
					onBack={closePrepare}
					resumeAttemptId={resumeAttempt}
					republish={preparingAgain}
				/>
			{/key}
		{:else}
			{#key data.classroom.id}
				<PublishCard
					classroomId={data.classroom.id}
					archived={data.classroom.status === 'archived'}
					{sessions}
					returned={returnedPublish}
					onReturnedHandled={clearReturned}
					onPublish={(id, republish) => {
						preparingAgain = republish === true;
						preparing = id;
					}}
				/>
			{/key}
		{/if}
	</div>
{/if}
