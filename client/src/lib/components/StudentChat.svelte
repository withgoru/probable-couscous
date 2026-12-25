<script lang="ts">
	import { flushSync, tick } from 'svelte';
	import type { ApiError } from '#lib/api.js';
	import { CHAT_NOTICE_LINES, type ChatMessage, type LiveChat } from '#lib/chat.js';
	import type { OlderResult } from '#lib/classLive.js';
	import { clockTime } from '#lib/time.js';
	import ChatInput from './ChatInput.svelte';
	import AssistantBadge from './AssistantBadge.svelte';
	import Icon from './Icon.svelte';

	// 학생 수업 화면의 '채팅' 탭(004 AC1, AC7). 글은 오래된 것부터 쌓이고 새 글은 아래에 붙는다.
	// 내 글은 오른쪽·primary 색·"(나)", 교수 글은 "교수" 이름·정보색으로 다른 학생 글과 구분한다(색만이 아니라 이름과 위치로도).
	// 글은 쓴 그대로 보인다: 글자로만 넣고 링크·HTML로 바꾸지 않는다(AC3).
	// 목록은 role="log". 채팅 탭이 열려 있을 때만 새 글을 읽는다(plan 위험 6).
	// 숨긴 내 글(T017, AC17, 007 AC6)은 그 자리에 "이 글이 숨겨졌습니다."로 남는다. 승인제에서 내 글은 승인될 때까지 "승인 대기 중"이 붙는다(007 AC2). 남의 숨긴 글은 목록에서 빠져 온다(chat.ts).
	// 다시 보기(T017, AC8, `replay`): 끝난 회차라 읽기만 한다. 입력 줄·읽기 전용·공개 대기 안내가 없고, 새 글 낭독 자리도 아니다.
	// 이전 글 더 보기(T032, AC34): 더 오래된 글이 있을 때(`has_more`) 목록 맨 위의 버튼으로 30개씩 위에 붙인다.
	// 불러오기는 부모가 준 onLoadOlder(classLive.loadOlder)가 하고, 이 컴포넌트는 스크롤·포커스·낭독만 맞춘다.
	// 입력 줄(T016): 보내기(AC2), 길이(AC3), 보내기 간격(AC4), 읽기 전용(AC9, AC10), 연결 끊김(C12).
	// 보낸 글은 응답으로 받은 그대로 onPosted로 넘긴다. 목록에 넣는 일은 classLive.putChat이 한다(T014)
	let {
		chat,
		active,
		classroomId,
		sessionId,
		replay = false,
		offline = false,
		onPosted = () => {},
		onRefused = () => {},
		clockSync = { serverNow: null, offset: 0 },
		offlineNotice,
		onLoadOlder,
		fill = false
	}: {
		chat: LiveChat;
		active: boolean;
		/** 보낼 곳. 다시 보기에서는 없다. */
		classroomId?: number;
		sessionId?: number;
		/** 끝난 회차 다시 보기: 읽기만 하는 목록(AC8). */
		replay?: boolean;
		offline?: boolean;
		onPosted?: (message: ChatMessage, sessionId: number) => void;
		/** 읽기 전용으로 거절됐다. 부모가 수업 상태를 다시 받는다(바뀜 알림이 응답보다 먼저 와 엇갈렸을 수 있다) */
		onRefused?: () => void;
		/** 서버 시각과의 차이. 출석 창 등으로 이 컴포넌트가 다시 그려져도 처음 잰 값을 쓰도록 부모가 들고 있다 */
		clockSync?: { serverNow: string | null; offset: number };
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 보내기가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
		/**
		 * 이전 글을 불러와 목록(chat)에 붙인다(classLive.loadOlder). 붙이기 바로 전에 beforeMerge를 부른다.
		 * 없으면(다시 보기) 버튼이 없다. 실패하면 거절한다
		 */
		onLoadOlder?: (beforeMerge: () => void) => Promise<OlderResult>;
		/**
		 * 채우기 모드(010 AC16): 상위가 높이를 주면(세로 flex 안) 목록이 남은 높이를 채우고 목록 안에서만 스크롤한다.
		 * 입력 줄과 안내는 항상 보인다. 꺼져 있으면 지금처럼 max-h 상한이다
		 */
		fill?: boolean;
	} = $props();
	const uid = $props.id();

	const NOTICE = CHAT_NOTICE_LINES.join(' '); // 007 AC13, C10
	// 아래 끝에서 이만큼 안이면 "맨 아래를 보는 중"으로 본다. 그때만 새 글로 따라 내려간다(위 글을 읽는 중이면 두다)
	const READ_ONLY = '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.';
	const STICK_PX = 48;
	const BUBBLE = {
		mine: 'bg-primary text-primary-foreground',
		professor: 'border border-info/50 bg-info-tint text-foreground',
		assistant: 'border border-success/40 bg-success-tint text-foreground',
		other: 'bg-muted text-foreground'
	} as const;

	// 내용 없는 항목(숨긴 내 글)은 T017에서 안내로 그린다
	const shown = $derived(chat.messages.filter((m) => typeof m.body === 'string' || (m.hidden && m.mine)));
	const HIDDEN = '이 글이 숨겨졌습니다.'; // 교수와 조교 어느 쪽이 숨겨도 같은 문구(007 AC6)

	let box = $state<HTMLElement | null>(null);
	let atBottom = true;
	function onScroll() {
		if (box) atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_PX;
	}
	// 새 글이 붙으면 맨 아래를 보던 학생은 따라 내려간다. 자료 탭에 갔다 오면(닫힌 패널은 display:none이라
	// 스크롤 위치를 잃는다) 맨 아래를 보던 학생은 다시 맨 아래로 간다(리뷰)
	$effect(() => {
		void shown.length;
		if (replay || !active || !box || !atBottom || prepending) return; // 다시 보기는 처음부터 읽는다(맨 위에서 연다)
		const el = box;
		void tick().then(() => (el.scrollTop = el.scrollHeight));
	});

	// ── 공개 대기(AC2) ── 내 글은 공개 시각(pending_until) 전까지 "곧 모두에게 보입니다"를 단다.
	// 기기 시계가 틀려도 맞도록 서버 시각(server_now)과의 차이로 센다. 차이는 server_now가 새로 올 때만 다시 잰다
	// (같은 server_now로 나중에 다시 재면 그동안 흐른 시간만큼 틀어진다. 다시 그려질 때도 그래서 부모가 값을 들고 있다)
	let clock = $state(Date.now());
	$effect.pre(() => {
		const sent = chat.server_now ?? null;
		if (sent === clockSync.serverNow) return;
		const server = sent ? Date.parse(sent) : NaN;
		clockSync.serverNow = sent;
		clockSync.offset = Number.isFinite(server) ? server - Date.now() : 0;
	});
	// 글 목록이 바뀌면(내 글이 막 붙음 등) 시계를 다시 읽는다. 오래 머문 뒤 보낸 글의 타이머가 옛 시각으로 잡히지 않게(리뷰)
	$effect.pre(() => {
		void chat.messages;
		clock = Date.now();
	});
	const offset = () => clockSync.offset;
	const pendingAt = (m: ChatMessage) => (m.mine && m.pending_until ? Date.parse(m.pending_until) : NaN);
	const isPending = (m: ChatMessage) => pendingAt(m) > clock + offset();
	// 가장 이른 공개 시각에 한 번 깨어 시계를 다시 읽는다
	$effect(() => {
		if (replay) return; // 다시 보기에는 공개 대기 안내가 없다
		const now = clock + offset();
		const next = Math.min(...shown.map(pendingAt).filter((at) => at > now));
		if (!Number.isFinite(next)) return;
		const timer = setTimeout(() => (clock = Date.now()), next - now + 1);
		return () => clearTimeout(timer);
	});

	// ── 이전 글 더 보기(T032, AC34) ──
	const MORE = '이전 글 더 보기';
	const MORE_FAILED = '이전 글을 불러오지 못했습니다. 다시 눌러 주세요.';
	const canLoadOlder = $derived(!replay && !!onLoadOlder && !!chat.has_more);
	let loadingOlder = $state(false);
	let olderFailed = $state(false);
	// 글이 붙는 순간에만 목록의 낭독을 끈다. 붙은 글 30개가 새 글로 한꺼번에 읽히지 않게 하고,
	// 요청하는 동안 온 새 글은 그대로 읽는다(plan 위험 10, 리뷰)
	let quiet = $state(false);
	// 붙이는 중에는 맨 아래 따라가기를 하지 않는다. 보던 자리는 아래 보정이 맞춘다(리뷰)
	let prepending = false;
	type Mark = { top: number; height: number; anchor: HTMLElement | null; anchorTop: number };

	/** 붙이기 바로 전에 잰다. 요청하는 사이 아래에 붙은 새 글은 보정에 섞이지 않는다(리뷰). */
	function measure(): Mark | null {
		if (!box) return null;
		const anchor = box.querySelector<HTMLElement>('li');
		return { top: box.scrollTop, height: box.scrollHeight, anchor, anchorTop: anchor?.getBoundingClientRect().top ?? 0 };
	}
	/** 보던 글(붙이기 전 맨 위 글)이 내려간 만큼 내려 제자리에 둔다. 그 글이 그사이 빠졌으면 늘어난 높이로 맞춘다. */
	function keepPlace(mark: Mark | null) {
		if (!box || !mark) return;
		if (mark.anchor?.isConnected) box.scrollTop += mark.anchor.getBoundingClientRect().top - mark.anchorTop;
		else box.scrollTop = mark.top + (box.scrollHeight - mark.height);
		// atBottom은 scrollTop이 바뀔 때 오는 scroll 이벤트가 다시 잰다
	}
	function mute() {
		quiet = true;
		flushSync(); // 글·안내가 들어가기 전에 낭독이 꺼져 있게
	}

	async function loadOlder() {
		if (loadingOlder || !onLoadOlder) return;
		loadingOlder = true;
		olderFailed = false;
		const marks: { at: Mark | null } = { at: null };
		try {
			const result = await onLoadOlder(() => {
				marks.at = measure();
				prepending = true;
				mute();
			});
			await tick(); // 붙은 글이 그려진 뒤
			// 버린 응답(곧 다시 받은 목록이 덮는다)·더 볼 글 없음: 그대로 둔다
			if (result === 'loaded') keepPlace(marks.at);
		} catch {
			mute(); // 목록 안의 안내가 목록 글로 한 번 더 읽히지 않게(알림으로 읽힌다)
			olderFailed = true; // 목록은 그대로다(붙이지 않았다)
		} finally {
			loadingOlder = false;
			prepending = false;
			await tick();
			quiet = false;
			// 버튼이 사라져 포커스를 잃었으면 화면에 보이는 목록 상자로 옮긴다(사용자 결정 2026-12-05).
			// 남아 있으면 버튼에, 학생이 다른 곳(입력 줄 등)으로 옮겼으면 그대로 둔다
			const lost = !document.activeElement || document.activeElement === document.body;
			// 상자는 누른 버튼을 품고 있어 이미 화면에 있다. 페이지가 상자 쪽으로 스크롤해 보던 글이 움직이지 않게 한다(실제 브라우저에서 확인)
			if (!canLoadOlder && lost) box?.focus({ preventScroll: true });
		}
	}

	// ── 입력 줄(ChatInput) ──
	// 교수가 읽기 전용으로 바꾼 직후에 보내 거절되면(409), 바뀜 알림이 오기 전이라도 안내를 보인다.
	// 채팅 상태가 새로 오면(바뀜 알림, 거절 뒤 다시 받은 상태) 그 값을 따른다. 켰다 바로 끈 알림이 응답보다 먼저 와도
	// 다시 받은 상태로 풀린다(리뷰)
	let refusedReadOnly = $state(false);
	$effect.pre(() => {
		void chat;
		refusedReadOnly = false;
	});
	const readOnly = $derived(chat.mode === 'read_only' || refusedReadOnly);
	// 보내기와 입력이 막힌 이유(위 안내)를 화면 낭독기에서도 이어 읽게 한다(리뷰)
	const blockedBy = $derived([readOnly && `${uid}-read-only`, offline && offlineNotice].filter(Boolean).join(' ') || undefined);
	function refused(e: ApiError): boolean {
		if (e.status !== 409 || e.message !== READ_ONLY) return false;
		refusedReadOnly = true; // 안내는 채팅 위 한 곳에만 보인다
		onRefused();
		return true;
	}
</script>

<div class="flex flex-col gap-3 {fill ? 'h-full min-h-0' : ''}">
	<!-- 읽기 전용 안내는 바뀔 때 읽히도록 늘 있는 status 자리 안에 넣는다(AC10). 연결 끊김 안내는 수업 화면 맨 위
	     한 곳에만 있다(채팅보다 위다. 같은 안내가 두 번 보이지 않게, 사용자 결정 2026-12-03) -->
	{#if !replay}
		<div role="status" class="empty:hidden">
			{#if readOnly}
				<p id="{uid}-read-only" class="alert alert-info"><Icon name="lock" /><span>{READ_ONLY}</span></p>
			{/if}
		</div>
	{/if}
	<!-- 낭독 자리(role="log")는 바깥 상자에, 목록 의미는 안쪽 ol에 둔다(log가 ol의 역할을 덮으면 항목이 목록에서 빠진다, 리뷰).
	     스크롤 영역이라 키보드로도 들어간다(tabindex). 이름은 탭과 같은 "채팅".
	     다시 보기는 끝난 목록이라 낭독 자리가 아닌 이름 있는 영역(region)이다 -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={box}
		onscroll={onScroll}
		role={replay ? 'region' : 'log'}
		aria-label="채팅"
		aria-live={replay ? undefined : active && !quiet ? 'polite' : 'off'}
		tabindex="0"
		class="flex {fill ? 'min-h-0 flex-1' : 'max-h-[60svh] min-h-32'} flex-col overflow-y-auto rounded-md border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		<!-- 목록 맨 위. 실패 안내는 버튼 바로 아래에 둔다(plan: 버튼 옆) -->
		{#if canLoadOlder}
			<div class="mb-3 flex flex-col items-center gap-1.5">
				<button
					type="button"
					class="btn btn-outline aria-disabled:opacity-50"
					aria-disabled={loadingOlder}
					onclick={loadOlder}
				><Icon name="nav-arrow-up" />{MORE}</button>
				{#if olderFailed}
					<p role="alert" class="flex items-center gap-1.5 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="size-4" />{MORE_FAILED}</p>
				{/if}
			</div>
		{/if}
		{#if shown.length === 0}
			<p class="m-auto text-sm text-muted-foreground">{replay ? '이 회차에는 채팅 글이 없습니다.' : '아직 글이 없습니다.'}</p>
		{:else}
			<ol class="flex flex-col gap-3.5">
				{#each shown as m (m.id)}
					{@const kind = m.author === 'professor' ? 'professor' : m.author === 'assistant' ? 'assistant' : m.mine ? 'mine' : 'other'}
					<li data-kind={kind} class="flex flex-col gap-0.5 {kind === 'mine' ? 'items-end' : 'items-start'}">
						<span class="flex gap-1 text-xs font-medium {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">
							{#if kind === 'professor'}<span>교수</span>{:else if kind === 'assistant'}<AssistantBadge />{:else if m.nickname}<span>{m.nickname}</span>{/if}
							{#if kind === 'mine'}<span>(나)</span>{/if}
							{#if m.at}<span aria-hidden="true">·</span><time datetime={m.at}>{clockTime(m.at)}</time>{/if}
						</span>
						<!-- 항목은 숨김·복원에도 같은 자리에 남고 안만 바뀐다(새 글로 다시 읽히지 않게, T015 리뷰) -->
						{#if m.hidden}
							<p data-hidden class="flex max-w-[17.5rem] items-center gap-1.5 rounded-2xl border border-dashed border-input px-3.5 py-2.5 text-sm text-muted-foreground">
								<Icon name="eye-closed" class="size-4" />{HIDDEN}
							</p>
						{:else}
							<p data-body class="max-w-[17.5rem] rounded-2xl px-3.5 py-2.5 text-sm break-words whitespace-pre-wrap {BUBBLE[kind]}">{m.body}</p>
						{/if}
						{#if !replay && kind === 'mine' && m.review === 'pending' && !m.hidden}
							<!-- 승인제(007 AC2): 교수·조교가 승인하면 사라진다. 색만이 아니라 아이콘과 글로(AC31) -->
							<span data-review class="flex items-center gap-1 text-xs font-medium text-warning-text"><Icon name="clock" class="size-3.5" />승인 대기 중</span>
						{:else if !replay && kind === 'mine' && isPending(m)}
							<span class="flex items-center gap-1 text-xs text-muted-foreground"><Icon name="clock" class="size-3.5" />곧 모두에게 보입니다</span>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	{#if !replay}
	<ChatInput {classroomId} {sessionId} {readOnly} {offline} describedBy={blockedBy} {onPosted} onRefused={refused} />
	{/if}
	<p class="text-xs text-muted-foreground">{NOTICE}</p>
</div>
