<script lang="ts">
	import { invalidate } from '$app/navigation';
	import AttendanceDownload from '#lib/components/AttendanceDownload.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import NewSessionForm from '#lib/components/NewSessionForm.svelte';
	import SessionRow from '#lib/components/SessionRow.svelte';
	import { publishStatus } from '#lib/sessionList.js';
	import type { CourseLayoutData } from '../+layout.js';
	import type { ClassSession, PublishCard } from '#lib/api.js';

	// 회차 탭(009 T010): 회차를 순서대로 한 줄씩. 새 회차 만들기는 목록 위(T011). 출석부 CSV는 강좌 단위라 목록 위쪽에 둔다(plan, T021).
	let { data }: { data: CourseLayoutData & { publish: PublishCard | null } } = $props();

	const sessions = $derived(data.sessions ?? []);

	let creating = $state(false);
	let createdTitle = $state<string | null>(null);
	let newButton = $state<HTMLButtonElement | null>(null);

	function open() {
		createdTitle = null;
		creating = true;
	}

	// 회차 화면으로 이동하지 않고 목록만 다시 받아 맨 아래에 줄이 생기게 한다
	async function onCreated(created: ClassSession) {
		await invalidate('app:sessions');
		createdTitle = created.title;
		creating = false;
	}
</script>

<svelte:head><title>회차 · 강의 상호작용 도구</title></svelte:head>

{#if data.classroom}
	<div class="flex flex-col gap-4">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h1 class="text-xl font-semibold">회차</h1>
			<div data-slot="session-list-actions" class="flex flex-wrap items-center gap-2">
				{#if data.sessions && sessions.length > 0 && !creating}
					<button type="button" class="btn btn-default" bind:this={newButton} onclick={open}>
						<Icon name="plus" />새 회차
					</button>
				{/if}
			</div>
		</div>
		<div role="status">
			{#if createdTitle}
				<p class="alert alert-info">회차를 만들었습니다: {createdTitle}</p>
			{/if}
		</div>
		<AttendanceDownload classroomId={data.classroom.id} />
		{#if creating}
			<NewSessionForm classroomId={data.classroom.id} {onCreated} onCancel={() => (creating = false)} />
		{/if}
		{#if data.sessions && sessions.length === 0}
			<div class="flex flex-col items-start gap-3">
				<p class="text-muted-foreground">아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.</p>
				{#if !creating}
					<button type="button" class="btn btn-default" onclick={open}><Icon name="plus" />첫 회차 만들기</button>
				{/if}
			</div>
		{:else if sessions.length > 0}
			<ul aria-label="회차 목록" class="flex flex-col border-b">
				{#each sessions as s (s.id)}
					<SessionRow classroomId={data.classroom.id} session={s} publish={publishStatus(data.publish, s.id)} />
				{/each}
			</ul>
		{/if}
	</div>
{/if}
