<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import { materialsText, sessionStatusText, type PublishStatus } from '#lib/sessionList.js';

	// 회차 탭 목록의 한 줄(009 AC18~AC21). 이름을 누르면 회차 화면이 열린다(줄 전체가 눌린다).
	// 수업 시작 버튼은 없다. 수업 중인 줄에만 "수업 화면으로" 링크가 있다. 줄마다 높이와 글자 크기가 같다.
	let { classroomId, session, publish }: { classroomId: number; session: ClassSession; publish: PublishStatus } = $props();

	const statusBadge = { scheduled: 'badge-secondary', live: 'badge-success', ended: 'badge-secondary' } as const;
	const statusIcon = { scheduled: 'clock', live: 'presentation', ended: 'check' } as const;
	const publishBadge = {
		secondary: 'badge-secondary',
		success: 'badge-success',
		info: 'badge-info',
		warning: 'badge-warning'
	} as const;
</script>

<li class="relative flex min-h-20 flex-wrap items-center gap-x-4 gap-y-1 border-t px-2 py-2 text-sm hover:bg-muted/50 focus-within:bg-muted/50">
	<div class="flex min-w-0 flex-1 basis-60 flex-col">
		<a
			href={`/courses/${classroomId}/sessions/${session.id}`}
			class="truncate rounded-md font-medium text-primary underline-offset-4 after:absolute after:inset-0 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
			title={session.title}>{session.title}</a
		>
		<span class="truncate text-muted-foreground">{materialsText(session)}</span>
	</div>
	<div class="flex flex-wrap items-center gap-2">
		<span class="badge {statusBadge[session.status]}"><Icon name={statusIcon[session.status]} />{sessionStatusText(session.status)}</span>
		<span class="badge {publishBadge[publish.tone]}"><Icon name={publish.icon} />{publish.label}</span>
		{#if session.status === 'live'}
			<!-- 줄 전체를 덮는 링크보다 위에 둔다 -->
			<a href={`/courses/${classroomId}/live`} class="btn btn-outline relative h-11">수업 화면으로</a>
		{/if}
	</div>
</li>
