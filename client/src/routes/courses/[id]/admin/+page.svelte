<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { invalidate, replaceState } from '$app/navigation';
	import { connectAdmin, type AdminEvent, type LiveStatus } from '#lib/adminLive.js';
	import {
		fetchJoinRequests,
		fetchPendingAuth,
		type ClassSession,
		type JoinRequest,
		type PendingAuth
	} from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import InviteCard from '#lib/components/InviteCard.svelte';
	import JoinRequestsSection from '#lib/components/JoinRequestsSection.svelte';
	import PendingAuthSection from '#lib/components/PendingAuthSection.svelte';
	import RosterSection from '#lib/components/RosterSection.svelte';
	import ClassStart from '#lib/components/ClassStart.svelte';
	import AttendanceSettings from '#lib/components/AttendanceSettings.svelte';
	import ChatStartModeSettings from '#lib/components/ChatStartModeSettings.svelte';
	import AttendanceTable from '#lib/components/AttendanceTable.svelte';
	import AttendanceDownload from '#lib/components/AttendanceDownload.svelte';
	import DeckSection from '#lib/components/DeckSection.svelte';
	import IdentityLookupCard from '#lib/components/IdentityLookupCard.svelte';
	import LookupHistory from '#lib/components/LookupHistory.svelte';
	import SessionPicker from '#lib/components/SessionPicker.svelte';
	import QuizCard from '#lib/components/QuizCard.svelte';
	import PublishCard from '#lib/components/PublishCard.svelte';
	import { rememberedAttempt } from '#lib/publishAttemptStore.js';
	import PublishPrepare from '#lib/components/PublishPrepare.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const HINTS: Record<number, string> = {
		403: '다른 교수님의 강좌입니다. 내 강좌 목록에서 열어 주세요.',
		404: '주소를 확인하거나 내 강좌 목록에서 열어 주세요.'
	};
	const RETRY_HINT = '다시 연결되면 자동으로 다시 불러옵니다.';

	// 입장 요청과 대기 중인 인증은 실시간 연결이 준비된 뒤에 불러온다(T023의 ready). 대기 중인 인증은 부를 때마다
	// 코드 열람이 기록되므로 그 목록이 바뀌었다는 이벤트가 올 때만 다시 부른다
	let requests = $state<JoinRequest[] | null>(null);
	let pending = $state<PendingAuth[] | null>(null);
	let requestsError = $state<string | null>(null);
	let pendingError = $state<string | null>(null);
	let live = $state<LiveStatus | 'connecting'>('connecting');
	let now = $state(new Date()); // 대기 중인 인증의 만료 표시를 위한 시계

	// 회차 선택(002). 고르지 않았으면 진행 중인 회차, 없으면 아직 시작하지 않은 첫 회차, 그것도 없으면 마지막 회차
	let chosenId = $state<number | null>(null);
	const sessions = $derived<ClassSession[]>(data.sessions ?? []);
	function defaultSession(list: ClassSession[]): number | null {
		const pick = list.find((s) => s.status === 'live') ?? list.find((s) => s.status === 'scheduled') ?? list.at(-1);
		return pick?.id ?? null;
	}
	const selectedId = $derived(
		chosenId !== null && sessions.some((s) => s.id === chosenId) ? chosenId : defaultSession(sessions)
	);
	const selected = $derived(sessions.find((s) => s.id === selectedId) ?? null);
	const reloadSessions = () => invalidate('app:sessions');
	// GitHub에서 돌아오면 주소에 `?publish=`가 붙는다(006 AC2). 카드가 한 번 처리한 뒤 주소에서 지운다
	const returnedPublish = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('publish');
	function clearReturned() {
		if (returnedPublish !== null) replaceState(location.pathname, {});
	}
	// 공개 준비 화면(006 T023): 열려 있으면 관리 페이지의 카드들을 가리고 그 회차의 준비 화면만 보인다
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
	let lookupsVersion = $state(0); // 작성자 확인을 시도할 때마다 올려 조회 기록을 다시 받게 한다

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
		if (outcome !== 'rejected') invalidate('app:roster'); // 승인하면 명단에 추가된다(AC41)
	}
</script>

<svelte:head><title>관리 페이지 · 강의 상호작용 도구</title></svelte:head>

<main class="mx-auto flex max-w-5xl flex-col gap-4 px-6 py-8 sm:px-8">
	{#if data.notice}
		<ErrorNotice title={data.notice.message} hint={HINTS[data.notice.status]} />
		<a href="/courses" class="btn btn-outline self-start">내 강좌로 돌아가기</a>
	{:else if data.classroom}
		<div class="flex flex-wrap items-start justify-between gap-4">
			<div class="flex flex-col gap-1">
				<h1 bind:this={pageTitle} tabindex="-1" class="text-3xl font-bold tracking-tight">관리 페이지</h1>
				<p class="text-muted-foreground">{data.classroom.name}</p>
			</div>
			{#if preparing === null}
				<SessionPicker
					classroomId={data.classroom.id}
					{sessions}
					{selectedId}
					onChanged={reloadSessions}
					onSelect={(id) => (chosenId = id)}
				/>
			{/if}
		</div>
		{#if preparing !== null && preparingSession}
			{#key preparing}
				<PublishPrepare
					classroomId={data.classroom.id}
					sessionId={preparing}
					sessionTitle={preparingSession.title}
					onBack={closePrepare}
					resumeAttemptId={resumeAttempt}
					republish={preparingAgain}
				/>
			{/key}
		{:else}
		{#if selected}
			<!-- 회차를 바꾸면 안의 상태(오류, 확인 창)를 새로 시작한다 -->
			{#key selected.id}
				<ClassStart
					classroomId={data.classroom.id}
					archived={data.classroom.status === 'archived'}
					session={selected}
					{sessions}
					onChanged={reloadSessions}
					onSelect={(id) => (chosenId = id)}
				/>
				<DeckSection classroomId={data.classroom.id} session={selected} onChanged={reloadSessions} />
				<!-- 이 회차의 퀴즈(005 AC1~AC5). 자료 옆의 수업 준비물이다 -->
				<QuizCard classroomId={data.classroom.id} session={selected} archived={data.classroom.status === 'archived'} onChanged={reloadSessions} />
				<!-- 이 회차의 출석 현황(003 AC20~AC23). 회차를 바꾸면 그 회차의 현황을 새로 받는다 -->
				<AttendanceTable classroomId={data.classroom.id} sessionId={selected.id} status={selected.status} />
				<!-- 이 회차의 학생 글에서 작성자 확인(004 AC23~AC27). 회차를 바꾸면 고른 글과 결과를 새로 시작한다 -->
				<IdentityLookupCard classroomId={data.classroom.id} session={selected} onAttempted={() => (lookupsVersion += 1)} />
			{/key}
		{/if}
		<!-- 강좌의 조회 기록(004 AC28). 회차와 상관없이 작성자 확인 바로 아래에 두고, 확인할 때마다 다시 받는다 -->
		{#key data.classroom.id}
			<LookupHistory classroomId={data.classroom.id} version={lookupsVersion} />
		{/key}
		{#if live === 'reconnecting' || live === 'never-connected'}
			<div role="status" class="alert alert-warning">
				<Icon name="warning-circle" />
				<div class="alert-title leading-6 font-medium">
					실시간 연결이 끊겼습니다. 다시 연결하는 중입니다. 그동안 새 요청은 자동으로 나타나지 않습니다.
				</div>
			</div>
		{/if}
		<!-- 수업 중에 학생이 기다리는 일이라 맨 위에 둔다 -->
		<div class="grid gap-4 lg:grid-cols-2">
			<JoinRequestsSection classroomId={data.classroom.id} {requests} loadError={requestsError} {onDecided} />
			<PendingAuthSection items={pending} {now} loadError={pendingError} />
		</div>
		<!-- 강좌 설정: 출석 받는 시간(003 AC1)과 그 옆의 채팅 시작 모드(004 AC11). 강좌가 바뀌면 새로 시작한다 -->
		{#key data.classroom.id}
			<div class="grid gap-4 lg:grid-cols-2">
				<AttendanceSettings classroomId={data.classroom.id} minutes={data.classroom.attendance_minutes} archived={data.classroom.status === 'archived'} />
				<ChatStartModeSettings classroomId={data.classroom.id} readOnly={data.classroom.chat_start_read_only} archived={data.classroom.status === 'archived'} />
			</div>
		{/key}
		<!-- 수업 후 공개(006). 연결은 강좌 단위라 회차와 상관없이 강좌 설정 아래에 두고, 회차 행에서 공개 상태와 슬라이드 PDF를 다룬다 -->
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
		<!-- 강좌 전체 출석부 CSV(003 AC24). 회차와 상관없이 강좌 설정 옆에 둔다 -->
		<AttendanceDownload classroomId={data.classroom.id} />
		{#if data.invite}
			<InviteCard
				classroomId={data.classroom.id}
				invite={data.invite}
				onChanged={() => invalidate('app:invite')}
			/>
		{/if}
		{#if data.roster}
			<RosterSection
				classroomId={data.classroom.id}
				roster={data.roster}
				onChanged={() => invalidate('app:roster')}
			/>
		{/if}
		{/if}
	{/if}
</main>
