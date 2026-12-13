<script lang="ts">
	import SessionRow from '#lib/components/SessionRow.svelte';
	import { publishStatus } from '#lib/sessionList.js';
	import type { CourseLayoutData } from '../+layout.js';
	import type { PublishCard } from '#lib/api.js';

	// 회차 탭(009 T010): 회차를 순서대로 한 줄씩. 새 회차 만들기는 T011이 목록 위 자리에 붙인다.
	let { data }: { data: CourseLayoutData & { publish: PublishCard | null } } = $props();

	const sessions = $derived(data.sessions ?? []);
</script>

<svelte:head><title>회차 · 강의 상호작용 도구</title></svelte:head>

{#if data.classroom}
	<div class="flex flex-col gap-4">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h1 class="text-xl font-semibold">회차</h1>
			<!-- 새 회차 버튼 자리(T011) -->
			<div data-slot="session-list-actions" class="flex flex-wrap items-center gap-2"></div>
		</div>
		{#if data.sessions && sessions.length === 0}
			<p class="text-muted-foreground">아직 회차가 없습니다. 첫 회차를 만들어 수업을 준비하세요.</p>
		{:else if sessions.length > 0}
			<ul aria-label="회차 목록" class="flex flex-col border-b">
				{#each sessions as s (s.id)}
					<SessionRow classroomId={data.classroom.id} session={s} publish={publishStatus(data.publish, s.id)} />
				{/each}
			</ul>
		{/if}
	</div>
{/if}
