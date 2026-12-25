<script lang="ts">
	import { fetchClassSessions, type ClassSessionSummary } from '#lib/api.js';
	import { useAssistantRoom } from '#lib/assistantRoom.js';
	import AssistantOffline from '#lib/components/AssistantOffline.svelte';
	import AttendanceTable from '#lib/components/AttendanceTable.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import type { PageProps } from './$types';

	// 조교 회차별 출석 화면(007 AC26, T027). 진행 중·지난 회차의 출석 현황과 수기 보정·수기 요청 처리뿐이다.
	// 작성자 확인·조회 기록·채팅 기록·공개·퀴즈 편집·로그아웃은 없다(AC28, C9, C16). 조교는 지난 회차의 채팅 기록을 볼 수 없다.
	let { data }: PageProps = $props();
	const room = useAssistantRoom();
	const id = $derived(room.classroomId);

	const STATUS: Record<string, { label: string; badge: string }> = {
		live: { label: '수업 중', badge: 'badge-default' },
		ended: { label: '수업 종료', badge: 'badge-secondary' }
	};

	let sessions = $state<ClassSessionSummary[] | null>(null);
	let failed = $state(false);
	let seq = 0;
	// 조교의 회차 목록에는 진행 중·종료 회차만 있다. 목록에 없는 번호(예정·다른 강좌·없는 번호)는 없는 회차로 본다
	const session = $derived(sessions?.find((s) => s.id === data.sessionId) ?? null);
	// 수업이 시작·종료되면(수업 연결이 알려 준다) 상태를 다시 받는다
	const stateKey = $derived(`${room.snapshot?.liveSessionId ?? ''}|${(room.snapshot?.endedSessionIds ?? []).join(',')}`);

	async function load() {
		const mine = ++seq;
		failed = false;
		try {
			const { items } = await fetchClassSessions(id);
			if (mine === seq) sessions = items;
		} catch {
			if (mine === seq) failed = true;
		}
	}

	$effect(() => {
		void stateKey;
		if (data.sessionId !== null) void load();
	});

	const linkClass =
		'inline-flex min-h-11 items-center gap-1 self-start rounded-md px-1 text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none';
</script>

<svelte:head><title>{session ? `${session.title} · ` : ''}출석 · 조교 · 강의 상호작용 도구</title></svelte:head>

<main class="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 px-4 py-6 sm:px-6">
	<AssistantOffline />
	<a href="/assistant/{id}" class={linkClass}><Icon name="nav-arrow-left" class="size-4" />조교 화면으로</a>
	{#if data.sessionId === null || (sessions !== null && !session)}
		<h1 class="text-2xl leading-tight font-bold">찾을 수 없는 회차입니다</h1>
		<p class="text-sm text-muted-foreground">지난 회차는 대기 화면의 회차별 출석 현황에서 열 수 있습니다.</p>
		<a href="/assistant/{id}" class="btn btn-outline self-start">대기 화면으로</a>
	{:else if failed}
		<ErrorNotice title="회차 정보를 불러오지 못했습니다." hint="네트워크 연결을 확인하고 다시 눌러 주세요." />
		<button type="button" class="btn btn-outline self-start" onclick={load}><Icon name="refresh" />다시 불러오기</button>
	{:else if !session}
		<p role="status" class="text-muted-foreground">회차를 불러오는 중…</p>
	{:else}
		<header class="flex flex-wrap items-center gap-3">
			<h1 class="text-2xl leading-tight font-bold break-words">{session.title}</h1>
			<span class="badge {STATUS[session.status]?.badge ?? 'badge-outline'}">{STATUS[session.status]?.label ?? session.status}</span>
		</header>
		<!-- 표의 학번·이름은 출석 현황 API에만 있다. 채팅 닉네임과 이어 주는 정보는 이 화면 어디에도 없다(C9) -->
		<AttendanceTable classroomId={id} sessionId={session.id} status={session.status} />
	{/if}
</main>
