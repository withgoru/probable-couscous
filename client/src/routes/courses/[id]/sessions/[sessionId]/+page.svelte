<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto, invalidate, replaceState } from '$app/navigation';
	import { SESSION_NOT_FOUND_MESSAGE } from '#lib/courseNotice.js';
	import type { ClassSession } from '#lib/api.js';
	import ClassStart from '#lib/components/ClassStart.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import PrepSummary from '#lib/components/PrepSummary.svelte';
	import SessionActions from '#lib/components/SessionActions.svelte';
	import AttendanceZone from './AttendanceZone.svelte';
	import ChatZone from './ChatZone.svelte';
	import MaterialsZone from './MaterialsZone.svelte';
	import PublishZone from './PublishZone.svelte';
	import QuizZone from './QuizZone.svelte';
	import type { PageProps } from './$types';

	// 009 T012. 회차 화면: 위쪽에 회차 이름·수업 상태·주 버튼, 아래에 구역. 강좌와 회차 목록은 레이아웃이 준다.
	let { data }: PageProps = $props();

	const STATUS: Record<ClassSession['status'], string> = { scheduled: '수업 전', live: '수업 중', ended: '수업 종료' };
	const BADGE: Record<ClassSession['status'], string> = { scheduled: 'badge-outline', live: 'badge-default', ended: 'badge-secondary' };

	const classroom = $derived(data.classroom);
	const sessions = $derived<ClassSession[]>(data.sessions ?? []);
	const session = $derived(sessions.find((s) => s.id === data.sessionId) ?? null);
	const reload = () => invalidate('app:sessions');
	// 수업 시작을 취소하고 오면 주소에 `?cancelled=1`이 붙는다(002 T046). 한 번 알리고 주소에서 지운다.
	// 알린 회차를 기억해 두고, 다른 회차로 옮기거나 다시 시작해 '수업 전'이 아니게 되면 보이지 않는다
	let cancelledFor = $state<number | null>(
		typeof location !== 'undefined' && new URLSearchParams(location.search).get('cancelled') === '1' ? untrack(() => data.sessionId) : null
	);
	const showCancelled = $derived(cancelledFor !== null && cancelledFor === session?.id && session.status === 'scheduled');
	$effect(() => {
		// 다시 시작했거나 다른 회차로 옮겼으면 알림을 거둔다. 나중에 '수업 전'이 되어도 다시 보이지 않는다
		if (cancelledFor !== null && session && (session.id !== cancelledFor || session.status !== 'scheduled')) cancelledFor = null;
	});
	onMount(() => {
		if (cancelledFor !== null) replaceState(location.pathname, {});
	});
	const listHref = $derived(classroom ? `/courses/${classroom.id}/sessions` : '/courses');
</script>

<svelte:head><title>{session ? `${session.title} · ` : ''}회차 · 강의 상호작용 도구</title></svelte:head>

{#if classroom}
	{#if session}
		<div class="flex flex-col gap-6 pt-4">
			<header class="flex flex-col gap-3">
				<div class="flex flex-wrap items-center gap-3">
					<h1 class="text-3xl font-bold tracking-tight">{session.title}</h1>
					<span class="badge {BADGE[session.status]}">{STATUS[session.status]}</span>
				</div>
				<!-- 상태에 맞는 한 가지 주 버튼. 수업 시작·이어서 하기·수업 화면으로는 002 그대로다 -->
				{#key session.id}
					<ClassStart
						classroomId={classroom.id}
						archived={classroom.status === 'archived'}
						{session}
						{sessions}
						onChanged={reload}
						onSelect={(id) => goto(`/courses/${classroom.id}/sessions/${id}`)}
					/>
					<SessionActions
						classroomId={classroom.id}
						{session}
						onChanged={reload}
						onDeleted={() => goto(listHref)}
					/>
				{/key}
			</header>
			{#if showCancelled}
				<div role="status" class="alert alert-info">
					<Icon name="check" />
					<div class="alert-title">수업 시작을 취소했습니다.</div>
				</div>
			{/if}
			<!-- 수업 전 회차의 준비 요약(002 AC51) -->
			{#if session.status === 'scheduled'}
				<div class="flex flex-col gap-2"><PrepSummary {session} /></div>
			{/if}
			{#key session.id}
				<MaterialsZone classroomId={classroom.id} {session} archived={classroom.status === 'archived'} onChanged={reload} />
				<AttendanceZone classroomId={classroom.id} {session} />
				<QuizZone classroomId={classroom.id} {session} archived={classroom.status === 'archived'} onChanged={reload} />
				<ChatZone classroomId={classroom.id} {session} />
				<PublishZone classroomId={classroom.id} {session} archived={classroom.status === 'archived'} />
			{/key}
		</div>
	{:else if !data.sessionsFailed}
		<!-- 없는 회차와 다른 강좌의 회차는 같은 안내다. 목록을 못 불러온 경우의 안내는 레이아웃이 맡는다 -->
		<div class="flex flex-col gap-4 pt-4">
			<h1 class="sr-only">회차를 찾을 수 없습니다</h1>
			<ErrorNotice title={SESSION_NOT_FOUND_MESSAGE} />
			<a href={listHref} class="btn btn-outline self-start">회차 목록으로</a>
		</div>
	{/if}
{/if}
