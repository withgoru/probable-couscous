<script lang="ts">
	import { untrack } from 'svelte';
	import { fetchParticipation, type ParticipationData } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import ParticipationDownload from '#lib/components/ParticipationDownload.svelte';
	import ParticipationTable from '#lib/components/ParticipationTable.svelte';
	import type { CourseLayoutData } from '../+layout.js';

	// 008 T027: 참여 탭(AC8, AC14~AC20, AC34).
	// 수업 중인 회차가 있으면(`live === true`) 10초마다 다시 불러오고, 화면이 숨겨지면(`document.hidden`) 멈춘다.
	// 실패해도 마지막으로 받은 값을 지우지 않고 "마지막으로 받은 값입니다."와 함께 남긴다.
	const POLL_MS = 10_000;
	const LOAD_FAILED = '참여 점수를 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 불러와 주세요.';
	const LIVE_NOTICE = '진행 중인 회차가 포함되어 있습니다. 출석을 마감하기 전에는 점수가 달라질 수 있습니다.';
	const ZERO_STARTED = '아직 시작한 회차가 없어 참여 점수를 계산하지 않습니다.';
	const ZERO_DAILY = '아직 열린 오늘의 퀴즈가 없습니다. 회차 화면에서 퀴즈를 오늘의 퀴즈로 지정하고 수업 중에 열어 보세요.';

	type PageData = CourseLayoutData & {
		participation: ParticipationData | null;
		participationFailed: boolean;
	};
	let { data }: { data: PageData } = $props();
	const classroom = $derived(data.classroom);

	let current = $state<ParticipationData | null>(untrack(() => data.participation));
	let failed = $state(untrack(() => data.participationFailed));
	let loading = $state(false);
	let requestSeq = 0;

	let lastDataRef = untrack(() => data.participation);
	let lastClassroomId = untrack(() => data.classroom?.id);
	$effect(() => {
		const next = data.participation;
		const nextFailed = data.participationFailed;
		const nextCid = data.classroom?.id;
		untrack(() => {
			if (nextCid !== lastClassroomId) {
				lastClassroomId = nextCid;
				dropInFlight(); // 앞 강좌의 늦은 응답이 새 강좌 표를 덮지 않게 한다(C5)
				lastDataRef = next;
				current = next;
				failed = nextFailed;
				return;
			}
			if (next !== lastDataRef) {
				lastDataRef = next;
				current = next;
				failed = nextFailed;
			}
		});
	});

	/** 진행 중인 요청의 응답을 버리고 버튼을 다시 누를 수 있게 한다. */
	function dropInFlight() {
		requestSeq++;
		loading = false;
	}
	$effect(() => dropInFlight); // 화면을 떠날 때

	async function reload() {
		const cid = classroom?.id;
		if (!cid || loading) return;
		const mine = ++requestSeq;
		loading = true;
		try {
			const next = await fetchParticipation(cid);
			if (mine !== requestSeq) return;
			current = next;
			failed = false;
		} catch {
			if (mine !== requestSeq) return;
			failed = true; // 이미 받은 값(current)은 유지한다
		} finally {
			if (mine === requestSeq) loading = false;
		}
	}

	const isLive = $derived(current?.live === true);
	$effect(() => {
		const cid = classroom?.id;
		if (!cid || !isLive) return;
		let timer: ReturnType<typeof setInterval> | null = null;
		const stop = () => {
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
		};
		const start = () => {
			if (document.hidden || timer !== null) return;
			timer = setInterval(() => {
				if (!document.hidden) void reload();
			}, POLL_MS);
		};
		const onVisibility = () => {
			if (document.hidden) stop();
			else start();
		};
		start();
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			stop();
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});
</script>

<svelte:head><title>참여 · 강의 상호작용 도구</title></svelte:head>

<div class="flex min-w-0 flex-col gap-4 pt-4">
	<h1 tabindex="-1" class="text-2xl font-bold tracking-tight">참여</h1>

	{#if !classroom}
		<ErrorNotice title="강좌 정보를 불러오지 못했습니다." hint="내 강좌에서 다시 열어 주세요." />
	{:else}
		<section class="card min-w-0 gap-4 py-5" aria-label="참여 점수 요약">
			<div class="card-content flex min-w-0 flex-col gap-3">
				{#if current}
					<p class="text-base font-semibold tabular-nums">
						시작한 회차 {current.started}회 · 결석 자동 면제 {current.exemption_limit}회
					</p>
				{/if}
				<p class="text-sm text-muted-foreground">
					참여 점수는 출석으로만 계산합니다. 채팅과 오늘의 퀴즈 응답은 점수에 들어가지 않습니다.
					<a
						href="/courses/{classroom.id}/settings"
						class="ml-1 inline-flex min-h-11 items-center underline underline-offset-4 hover:text-foreground focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
					>
						결석 자동 면제 횟수 설정
					</a>
				</p>
				<div class="flex min-w-0 flex-wrap items-start gap-2">
					<ParticipationDownload classroomId={classroom.id} />
					<button
						type="button"
						class="btn btn-outline min-h-11 aria-disabled:opacity-50"
						aria-disabled={loading}
						onclick={reload}
					>
						<Icon name="refresh" class="size-4" />{loading ? '불러오는 중…' : '다시 불러오기'}
					</button>
				</div>
			</div>
		</section>

		{#if failed}
			<div class="flex min-w-0 flex-col gap-2">
				<ErrorNotice
					title={LOAD_FAILED}
					hint={current ? '마지막으로 받은 값입니다.' : undefined}
				/>
			</div>
		{/if}

		{#if current}
			{#if current.live}
				<p class="alert alert-info min-w-0">
					<Icon name="info-circle" class="size-4 shrink-0" />
					<span>{LIVE_NOTICE}</span>
				</p>
			{/if}
			{#if current.started === 0}
				<p class="alert alert-info min-w-0">
					<Icon name="info-circle" class="size-4 shrink-0" />
					<span>{ZERO_STARTED}</span>
				</p>
			{/if}
			{#if current.daily_opened === 0}
				<p class="alert alert-info min-w-0">
					<Icon name="info-circle" class="size-4 shrink-0" />
					<span>{ZERO_DAILY}</span>
				</p>
			{/if}
			<ParticipationTable
				started={current.started}
				dailyOpened={current.daily_opened}
				students={current.students}
			/>
		{:else if !failed}
			<p role="status" class="text-sm text-muted-foreground">참여 점수를 불러오는 중…</p>
		{/if}
	{/if}
</div>
