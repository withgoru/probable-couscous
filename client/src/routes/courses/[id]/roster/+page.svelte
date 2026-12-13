<script lang="ts">
	import { onMount } from 'svelte';
	import { invalidate } from '$app/navigation';
	import { connectAdmin, type AdminEvent, type LiveStatus } from '#lib/adminLive.js';
	import { fetchJoinRequests, fetchPendingAuth, type JoinRequest, type PendingAuth } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import JoinRequestsSection from '#lib/components/JoinRequestsSection.svelte';
	import PendingAuthSection from '#lib/components/PendingAuthSection.svelte';
	import RosterSection from '#lib/components/RosterSection.svelte';
	import UnsavedDialog from '#lib/components/UnsavedDialog.svelte';
	import { unsavedGuard } from '#lib/unsavedGuard.svelte.js';
	import type { Classroom, Roster } from '#lib/api.js';

	// 009 T014. 수강생 탭: 명단, 입장 요청, 대기 중인 인증. 동작은 기존 관리 페이지와 같다(001).
	let { data }: { data: { classroom?: Classroom | null; roster: Roster | null; rosterFailed: boolean } } = $props();

	const RETRY_HINT = '다시 연결되면 자동으로 다시 불러옵니다.';

	// 입장 요청과 대기 중인 인증은 이 탭이 열렸고 실시간 연결이 준비된 뒤에 불러온다.
	// 대기 중인 인증은 부를 때마다 코드 열람이 기록되므로(009 AC12) 그 목록이 바뀌었다는 이벤트가 올 때만 다시 부른다
	let requests = $state<JoinRequest[] | null>(null);
	let pending = $state<PendingAuth[] | null>(null);
	let requestsError = $state<string | null>(null);
	let pendingError = $state<string | null>(null);
	let live = $state<LiveStatus | 'connecting'>('connecting');
	let now = $state(new Date()); // 대기 중인 인증의 만료 표시를 위한 시계
	let retrying = $state(false);

	// 학생 추가 칸에 입력이 남아 있으면 나갈 때 묻는다. 폼 컴포넌트를 바꾸지 않고 화면의 값으로 판단한다
	let body = $state<HTMLElement | undefined>();
	const guard = unsavedGuard(() =>
		Array.from(body?.querySelectorAll<HTMLInputElement>('form[aria-label="학생 추가"] input') ?? []).some((i) => i.value !== '')
	);

	async function loadRequests(id: number) {
		try {
			requests = await fetchJoinRequests(id);
			requestsError = null;
		} catch {
			requestsError = `입장 요청을 불러오지 못했습니다. ${RETRY_HINT}`;
		}
	}

	async function loadPending(id: number) {
		try {
			pending = await fetchPendingAuth(id);
			pendingError = null;
		} catch {
			pendingError = `대기 중인 인증을 불러오지 못했습니다. ${RETRY_HINT}`;
		}
	}

	function onEvent(id: number, event: AdminEvent) {
		if (event.type.startsWith('join_request.')) loadRequests(id);
		else if (event.type.startsWith('pending_auth.')) loadPending(id);
		else if (event.type === 'roster.updated') invalidate('app:roster');
		else if (event.type === 'resync') {
			loadRequests(id);
			loadPending(id);
			invalidate('app:roster');
		}
	}

	onMount(() => {
		const id = data.classroom?.id;
		if (id === undefined) return;
		const clock = setInterval(() => (now = new Date()), 15_000);
		const stop = connectAdmin(id, {
			onReady: () => {
				loadRequests(id);
				loadPending(id);
			},
			onEvent: (event) => onEvent(id, event),
			onStatus: (status) => {
				live = status;
				if (status === 'never-connected') {
					// 실시간 연결이 안 돼도 목록은 한 번 보여 준다
					loadRequests(id);
					loadPending(id);
				}
			}
		});
		return () => {
			clearInterval(clock);
			stop();
		};
	});

	function onDecided(outcome: 'approved' | 'rejected' | 'stale') {
		const id = data.classroom?.id;
		if (id === undefined) return;
		loadRequests(id);
		if (outcome !== 'rejected') invalidate('app:roster'); // 승인하면 명단에 추가된다(001 AC41)
	}

	async function retry() {
		retrying = true;
		try {
			await invalidate('app:roster');
		} finally {
			retrying = false;
		}
	}
</script>

<svelte:head><title>수강생 · 강의 상호작용 도구</title></svelte:head>

<div class="flex flex-col gap-4" bind:this={body}>
	<h1 class="text-2xl font-bold tracking-tight">수강생</h1>
	{#if live === 'reconnecting' || live === 'never-connected'}
		<div role="status" class="alert alert-warning">
			<Icon name="warning-circle" />
			<div class="alert-title leading-6 font-medium">
				실시간 연결이 끊겼습니다. 다시 연결하는 중입니다. 그동안 새 요청은 자동으로 나타나지 않습니다.
			</div>
		</div>
	{/if}
	{#if data.classroom}
		<!-- 수업 중에 학생이 기다리는 일이라 명단 위에 둔다 -->
		<div class="grid gap-4 lg:grid-cols-2">
			<JoinRequestsSection classroomId={data.classroom.id} {requests} loadError={requestsError} {onDecided} />
			<PendingAuthSection items={pending} {now} loadError={pendingError} />
		</div>
		{#if data.roster}
			<RosterSection classroomId={data.classroom.id} roster={data.roster} onChanged={() => invalidate('app:roster')} />
		{:else if data.rosterFailed}
			<ErrorNotice title="명단을 불러오지 못했습니다." hint="네트워크를 확인하고 다시 시도해 주세요." />
			<button type="button" class="btn btn-outline self-start" disabled={retrying} onclick={retry}>다시 시도</button>
		{/if}
	{/if}
</div>
<UnsavedDialog {guard} />
