<script lang="ts">
	import { goto } from '$app/navigation';
	import { fetchClassSessions, type ClassSessionSummary } from '#lib/api.js';
	import { useAssistantRoom } from '#lib/assistantRoom.js';
	import AssistantOffline from '#lib/components/AssistantOffline.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';

	// 조교 대기 화면(007 AC24, AC26, T026). 진행 중인 수업이 있으면 수업 화면으로 가고, 없으면 안내와 지난 회차의 출석 현황 링크를 보인다.
	// 수업이 시작되면 수업 연결(레이아웃)이 알려 주므로 새로 고치지 않아도 따라간다. 로그아웃 단추는 없다(C16, 사용자 결정 2026-12-21).
	const room = useAssistantRoom();
	const snapshot = $derived(room.snapshot);
	const id = $derived(room.classroomId);

	const loaded = $derived(!!snapshot?.loaded);
	const running = $derived(loaded && snapshot?.liveSessionId != null);

	$effect(() => {
		if (running) void goto(`/assistant/${id}/live`, { replaceState: true });
	});

	// 끝난 회차 목록. 수업이 끝나 끝난 회차가 달라지면(연결이 알려 준다) 다시 받는다
	let ended = $state<ClassSessionSummary[] | null>(null);
	let failed = $state(false);
	const endedKey = $derived((snapshot?.endedSessionIds ?? []).join(','));
	let seq = 0;

	async function load() {
		const mine = ++seq;
		failed = false;
		try {
			const { items } = await fetchClassSessions(id);
			if (mine !== seq) return; // 늦게 온 낡은 응답은 버린다
			ended = items
				.filter((s) => s.status === 'ended')
				.sort((a, b) => Date.parse(b.ended_at ?? '') - Date.parse(a.ended_at ?? '') || b.id - a.id);
		} catch {
			if (mine === seq) failed = true;
		}
	}

	$effect(() => {
		void endedKey;
		void load();
	});
</script>

<svelte:head><title>대기 · 조교 · 강의 상호작용 도구</title></svelte:head>

<main class="mx-auto flex w-full max-w-md min-w-0 flex-col gap-6 px-6 pt-10 pb-8">
	<AssistantOffline />
	{#if !loaded}
		<p role="status" class="text-muted-foreground">수업 상태를 불러오는 중…</p>
		{#if snapshot?.loadError}<ErrorNotice title={snapshot.loadError} hint="잠시 뒤 자동으로 다시 불러옵니다." />{/if}
	{:else if !running}
		<div class="flex flex-col gap-2">
			<span class="flex items-center gap-1.5 text-sm text-muted-foreground"><Icon name="shield-check" class="size-4" />조교 화면</span>
			<h1 class="text-2xl leading-tight font-bold break-words">진행 중인 수업이 없습니다.</h1>
			<p class="text-sm text-muted-foreground">교수님이 수업을 시작하면 이 화면이 저절로 수업 화면으로 바뀝니다.</p>
		</div>
		<section class="flex flex-col gap-3" aria-labelledby="past-heading">
			<h2 id="past-heading" class="text-lg font-semibold">회차별 출석 현황</h2>
			{#if failed}
				<ErrorNotice title="회차 목록을 불러오지 못했습니다." hint="네트워크 연결을 확인하고 다시 눌러 주세요." />
				<button type="button" class="btn btn-outline self-start" onclick={load}><Icon name="refresh" />다시 불러오기</button>
			{:else if ended === null}
				<p role="status" class="text-sm text-muted-foreground">회차를 불러오는 중…</p>
			{:else if ended.length === 0}
				<p class="text-sm text-muted-foreground">아직 끝난 회차가 없습니다.</p>
			{:else}
				<ul aria-label="회차별 출석 현황" class="flex flex-col gap-2">
					{#each ended as s (s.id)}
						<li class="min-w-0">
							<a
								href="/assistant/{id}/sessions/{s.id}"
								class="btn btn-outline min-h-11 w-full min-w-0 justify-start break-words whitespace-normal"
							>
								{s.title}
							</a>
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}
</main>
