<script lang="ts">
	import { goto } from '$app/navigation';
	import { useAssistantRoom } from '#lib/assistantRoom.js';
	import { pendingCount, type LiveChat } from '#lib/chat.js';
	import AssistantOffline from '#lib/components/AssistantOffline.svelte';
	import AttendancePanel from '#lib/components/AttendancePanel.svelte';
	import AttendanceRequests from '#lib/components/AttendanceRequests.svelte';
	import ChatSwitches from '#lib/components/ChatSwitches.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import ProfessorChat from '#lib/components/ProfessorChat.svelte';
	import ProfessorQuiz from '#lib/components/ProfessorQuiz.svelte';
	import SendPanel from '#lib/components/SendPanel.svelte';
	import * as Tabs from '#lib/components/ui/tabs/index.js';
	import { isProfessorQuiz } from '#lib/quiz.js';

	// 조교 수업 화면(007 AC25, AC30, AC31, T026). 교수 수업 화면의 오른쪽 카드와 위쪽 줄에서 조교 몫만 남긴 것이다:
	// 채팅(승인·숨김·복원, 모드, 프로젝터 표시, "조교"로 쓰기, 대기 N), 출석(5분 연장·마감·다시 받기, 수기 요청), 자료 보내기·거두기, 퀴즈(열기·마감·결과).
	// 없는 것: 슬라이드(묶음·넘기기·노트), 출석코드 상자, 수업 시작·종료·시작 취소, 프로젝터 화면 열기, 학생 초대 링크, 작성자 확인, 퀴즈 만들기·고치기, 로그아웃.
	// 교수 화면(`courses/[id]/live`)에는 조교를 위한 분기를 넣지 않고 패널 컴포넌트만 나눠 쓴다(plan).
	const room = useAssistantRoom();
	const snapshot = $derived(room.snapshot);
	const id = $derived(room.classroomId);
	const liveState = $derived(snapshot?.state ?? null);
	const running = $derived(liveState?.session.status === 'live');
	const offline = $derived(snapshot?.status === 'reconnecting');

	// 진행 중인 수업이 없으면(수업이 끝났거나 처음부터 없다) 대기 화면으로 돌아간다(AC24)
	$effect(() => {
		if (snapshot?.loaded && !running) void goto(`/assistant/${id}`, { replaceState: true });
	});

	const NO_CHAT: LiveChat = { mode: 'free', on_projector: false, messages: [] };
	const chat = $derived(liveState?.chat ?? NO_CHAT);
	const chatCount = $derived(chat.messages.filter((m) => typeof m.body === 'string').length);
	// 조교에게도 서버가 교수와 같은 운영 모양(목록·실제 숫자)을 준다. 다른 모양이 오면 없는 것으로 본다
	const quiz = $derived(liveState?.quiz && isProfessorQuiz(liveState.quiz) ? liveState.quiz : undefined);
	let sideTab = $state<'chat' | 'quiz' | 'send'>('chat');
	let switchProblem = $state<{ title: string; hint?: string } | null>(null);
	let attendanceDialog = $state(false);

	// 공개 대기 남은 초가 쓰는 서버 시각 차이. 화면이 다시 그려져도 처음 잰 값을 쓴다(교수 수업 화면과 같다)
	const chatClock: { serverNow: string | null; offset: number } = { serverNow: null, offset: 0 };
	let clockNow = $state(Date.now());
	$effect.pre(() => {
		const sent = chat.server_now ?? null;
		if (sent === chatClock.serverNow) return;
		const server = sent ? Date.parse(sent) : NaN;
		chatClock.serverNow = sent;
		chatClock.offset = Number.isFinite(server) ? server - Date.now() : 0;
		clockNow = Date.now();
	});
	$effect.pre(() => {
		void chat.messages;
		clockNow = Date.now();
	});
	// 다른 탭을 볼 때 채팅 탭 옆 `대기 N`(AC11): 승인 대기 글과 공개 시각이 오지 않은 자유 글. 숨긴 글은 세지 않는다.
	// 가장 이른 공개 시각에 한 번만 깨어 다시 센다(매초 갱신하지 않는다, AC31)
	const waiting = $derived(pendingCount(chat.messages, clockNow + chatClock.offset));
	$effect(() => {
		const now = Date.now() + chatClock.offset;
		const next = Math.min(
			...chat.messages
				.map((m) => (m.pending_until && !m.hidden ? Date.parse(m.pending_until) : NaN))
				.filter((at) => at > now)
		);
		if (!Number.isFinite(next)) return;
		const timer = setTimeout(() => (clockNow = Date.now()), next - now + 1);
		return () => clearTimeout(timer);
	});
	const waitingAway = $derived(sideTab === 'chat' ? 0 : waiting);
	// 배지(aria-live 끔)는 읽히지 않는다. 0건에서 1건 이상이 될 때 별도 상태 영역이 한 번만 알린다. 숫자가 바뀌어도 다시 읽지 않는다
	let waitingNotice = $state('');
	let wasWaiting = false;
	$effect(() => {
		const count = waitingAway;
		if (count === 0) waitingNotice = '';
		else if (!wasWaiting) waitingNotice = `대기 중인 글이 ${count}건 있습니다.`;
		wasWaiting = count > 0;
	});

	const reload = () => room.live?.reload();
	const linkClass =
		'inline-flex min-h-11 items-center rounded-md px-1 text-muted-foreground underline underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none';
</script>

<svelte:head><title>{liveState ? `${liveState.session.title} · 수업 중` : '수업 화면'} · 조교 · 강의 상호작용 도구</title></svelte:head>

{#if !snapshot?.loaded || !liveState}
	<main class="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 px-6 py-8">
		<AssistantOffline />
		{#if snapshot?.loadError && !liveState}
			<ErrorNotice title={snapshot.loadError} hint="잠시 뒤 자동으로 다시 불러옵니다." />
		{:else}
			<p role="status" class="text-muted-foreground">수업을 불러오는 중…</p>
		{/if}
	</main>
{:else if running}
	<header class="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
		<div class="flex min-w-0 flex-col">
			<p class="flex items-center gap-1.5 text-sm text-muted-foreground"><Icon name="shield-check" class="size-4" />조교 화면</p>
			<h1 class="text-xl font-bold break-words">{liveState.session.title}</h1>
		</div>
		<div class="flex min-w-0 flex-wrap items-center gap-3 text-sm">
			<!-- 출석 N / M, 5분 연장·출석 마감·다시 받기. 출석코드 상자는 없다(코드는 교수만 받는다). 마감 시각이 되면 수업 상태를 다시 받는다 -->
			<AttendancePanel
				classroomId={id}
				sessionId={liveState.session.id}
				attendance={liveState.attendance}
				{offline}
				assistant
				serverNow={() => Date.now() + chatClock.offset}
				onStale={reload}
				onDialogChange={(open) => (attendanceDialog = open)}
			/>
			<!-- 채팅 모드 3단·프로젝터에 채팅 표시. 회차가 바뀌면 바꾸던 값과 안내를 새로 시작한다 -->
			{#key liveState.session.id}
				<ChatSwitches
					classroomId={id}
					sessionId={liveState.session.id}
					{chat}
					version={liveState.session.version}
					{offline}
					offlineNotice="offline-notice"
					onProblem={(p) => (switchProblem = p)}
				/>
			{/key}
			<a href="/assistant/{id}/sessions/{liveState.session.id}" class={linkClass}>출석 현황</a>
		</div>
	</header>

	<main class="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 px-4 py-6 sm:px-6">
		<AssistantOffline />
		{#if switchProblem}<ErrorNotice title={switchProblem.title} hint={switchProblem.hint} />{/if}
		{#if liveState.attendance}
			<!-- 수기 출석 요청 N과 승인·거절(AC25). 회차가 바뀌면 펼친 목록을 새로 시작한다 -->
			{#key liveState.session.id}
				<AttendanceRequests classroomId={id} sessionId={liveState.session.id} pending={liveState.attendance.pending ?? null} onStale={reload} />
			{/key}
		{/if}
		<!-- 채팅 N / 퀴즈 / 메시지·자료 보내기. 패널은 모두 그려 둔다: 보내기 칸에 쓰던 글이 탭을 오가도 남는다. 회차가 바뀌면 새로 시작한다 -->
		<section class="card min-w-0 pt-2" aria-label="채팅·퀴즈·보내기">
			{#key liveState.session.id}
				<!-- 대기 N 알림: 0건에서 생길 때 한 번만 읽는다(배지 자체는 낭독하지 않는다, AC31) -->
				<div data-pending-notice role="status" class="sr-only">{waitingNotice}</div>
				<Tabs.Root bind:value={sideTab} class="card-content min-w-0 gap-3">
					<Tabs.List class="w-full">
						<Tabs.Trigger value="chat" class="flex-auto px-2 whitespace-nowrap">
							<Icon name="chat-bubble" class="size-4 max-sm:hidden" />채팅 <span class="tabular-nums">{chatCount}</span>
							{#if waitingAway > 0}
								<span data-pending-badge aria-live="off" class="badge badge-warning ml-1 gap-1 whitespace-nowrap"><Icon name="clock" class="size-3.5" />대기 <span class="tabular-nums">{waitingAway}</span></span>
							{/if}
						</Tabs.Trigger>
						<Tabs.Trigger value="quiz" class="flex-auto px-2 whitespace-nowrap"><Icon name="help-circle" class="size-4 max-sm:hidden" />퀴즈</Tabs.Trigger>
						<Tabs.Trigger value="send" class="flex-auto px-2 whitespace-nowrap"><Icon name="send" class="size-4 max-sm:hidden" />메시지·자료 보내기</Tabs.Trigger>
					</Tabs.List>
					<Tabs.Content value="chat" tabindex={-1}>
						<ProfessorChat
							{chat}
							active={sideTab === 'chat'}
							classroomId={id}
							sessionId={liveState.session.id}
							{offline}
							offlineNotice="offline-notice"
							assistant
							onPosted={(message, sent) => room.live?.putChat(sent, message)}
							clockSync={chatClock}
						/>
					</Tabs.Content>
					<Tabs.Content value="quiz">
						<ProfessorQuiz classroomId={id} sessionId={liveState.session.id} {quiz} {offline} assistant onChanged={reload} />
					</Tabs.Content>
					<Tabs.Content value="send" tabindex={-1}>
						<SendPanel classroomId={id} sessionId={liveState.session.id} items={liveState.items} {offline} onChanged={reload} embedded />
					</Tabs.Content>
				</Tabs.Root>
			{/key}
		</section>
	</main>
{/if}
