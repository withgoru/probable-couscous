<script lang="ts">
	import { tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { ApiError, approveChat, hideChat, restoreChat } from '#lib/api.js';
	import type { ChatMessage, LiveChat } from '#lib/chat.js';
	import { clockTime } from '#lib/time.js';
	import ChatInput from './ChatInput.svelte';
	import AssistantBadge from './AssistantBadge.svelte';
	import ErrorNotice from './ErrorNotice.svelte';
	import Icon from './Icon.svelte';

	// 교수 수업 화면 오른쪽 카드의 '채팅' 탭(004 AC12, AC13, AC19). 학생 화면과 같은 글 목록이다(오래된 것부터, 새 글은 아래).
	// 교수 화면에는 공개 전 글과 숨긴 글도 온다(classLive, 교수 보기). 학생 글은 저장되는 순간 나타나고(chat.created)
	// 공개 시각까지 "N초 뒤 공개"를 단다. 남은 초는 1초마다 바뀌므로 낭독 자리 밖에 두고, 대기 중이라는 것만 글로 한 번 읽힌다(AC33).
	// 글에는 닉네임만 그린다. 학번·이름·이메일은 받지도 그리지도 않는다(AC19, C7).
	// 학생 글마다 숨김, 숨긴 글에는 숨김 표시와 복원·원문 펼치기(T019, AC15, AC16, AC18). 스위치는 T021.
	// 승인제(007): 승인 대기 글(review='pending')에는 "승인 대기" 표시와 승인 버튼이 숨김과 함께 보인다(AC2, AC4).
	// 승인은 확인 없이 바로 바꿔 보이고, 서버가 승인을 알리면(chat.created, 새 seq) 같은 번호 글이 맨 아래로 옮겨진다.
	// 입력 줄(T020, AC14)은 학생과 같은 ChatInput이다. 교수 글은 서버가 "교수"로 공개 대기 없이 바로 모두에게 보내고,
	// 속도 제한·읽기 전용을 적용하지 않는다. 그래서 여기서는 읽기 전용이어도 막지 않는다.
	let {
		chat,
		active,
		classroomId,
		sessionId,
		offline = false,
		offlineNotice,
		onPosted = () => {},
		clockSync = { serverNow: null, offset: 0 },
		assistant = false
	}: {
		chat: LiveChat;
		active: boolean;
		classroomId: number;
		sessionId: number;
		/** 연결이 끊겼다. 보내지 않는다(글은 남는다) */
		offline?: boolean;
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 보내기가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
		/** 보낸 글(응답)과 보낸 회차. 목록에 넣는 일은 부모가 classLive.putChat으로 한다 */
		onPosted?: (message: ChatMessage, sessionId: number) => void;
		/** 서버 시각과의 차이. 다시 그려져도 처음 잰 값을 쓰도록 부모가 들고 있다(StudentChat과 같다). */
		clockSync?: { serverNow: string | null; offset: number };
		/** 조교 화면(007 AC25, AC28). 같은 글 목록과 승인·숨김·복원이다. 신원 조회는 교수 전용이라 안내하지 않는다(C9). */
		assistant?: boolean;
	} = $props();

	const uid = $props.id();
	const NOTICE = $derived(
		assistant
			? '학생에게는 닉네임으로만 보입니다. 이 화면에는 실명이 표시되지 않습니다.'
			: '학생에게는 닉네임으로만 보입니다. 이 화면에도 실명은 표시되지 않으며, 신원 조회는 관리 페이지에서만 가능합니다.'
	);
	const STICK_PX = 48;
	const BUBBLE = {
		professor: 'border border-info/50 bg-info-tint text-foreground',
		assistant: 'border border-success/40 bg-success-tint text-foreground',
		student: 'bg-muted text-foreground'
	} as const;

	// ── 숨김·복원(AC15, AC18) ── 누르면 확인 없이 바로 바꿔 보이고(서버 알림을 기다리지 않는다) 요청을 보낸다.
	// 바꿔 보인 값(wanted)은 그 글의 서버 상태가 같아지거나 그 글이 새로 오면(다른 창의 숨김·복원, 다시 받기) 지운다.
	// 이미 그 상태여서 서버가 알리지 않는 경우에도 다음에 오는 서버 상태를 덮지 않는다. 실패하면 지우고 이유를 보인다
	const wanted = new SvelteMap<number, { hidden: boolean; base: ChatMessage | undefined }>();
	const busy = new SvelteMap<number, true>();
	const failed = new SvelteMap<number, { title: string; hint?: string }>();
	const opened = new SvelteMap<number, true>(); // 원문을 펼친 숨긴 글
	// 바꿔 보인 승인(AC4). 그 글이 서버에서 새로 오면(승인 알림, 다시 받기) 지운다
	const approved = new SvelteMap<number, { base: ChatMessage | undefined }>();

	const messages = $derived(
		chat.messages
			.filter((m) => typeof m.body === 'string')
			.map((m) => {
				const want = wanted.get(m.id);
				const shown = want ? { ...m, hidden: want.hidden } : m;
				return approved.has(m.id) && shown.review === 'pending' ? { ...shown, review: 'approved' as const } : shown;
			})
	);
	$effect.pre(() => {
		for (const m of chat.messages) {
			const want = wanted.get(m.id);
			if (want && (m !== want.base || want.hidden === (m.hidden === true))) wanted.delete(m.id);
			const ok = approved.get(m.id);
			if (ok && m !== ok.base) approved.delete(m.id);
		}
	});

	const rows = new Map<number, HTMLElement>();
	function trackRow(el: HTMLElement, id: number) {
		rows.set(id, el);
		return { destroy: () => rows.get(id) === el && rows.delete(id) };
	}
	/**
	 * 그 글 줄에서 지금 보이는 숨김·복원 버튼으로 초점을 옮긴다(바뀐 뒤 초점을 잃지 않게, C14).
	 * `onlyIfLost`면 초점이 그 줄 안에 있었거나 사라졌을 때만 옮긴다(늦게 온 실패가 다른 곳에 간 초점을 빼앗지 않게).
	 */
	async function focusAction(id: number, onlyIfLost = false) {
		const row = rows.get(id);
		const at = document.activeElement;
		const lost = !at || at === document.body || !!row?.contains(at);
		await tick();
		if (onlyIfLost && !lost && document.activeElement !== document.body) return;
		rows.get(id)?.querySelector<HTMLElement>('[data-moderate]')?.focus();
	}

	async function moderate(m: ChatMessage, hide: boolean) {
		if (busy.has(m.id)) return;
		busy.set(m.id, true);
		failed.delete(m.id);
		wanted.set(m.id, { hidden: hide, base: chat.messages.find((x) => x.id === m.id) });
		opened.delete(m.id);
		void focusAction(m.id);
		try {
			await (hide ? hideChat : restoreChat)(classroomId, sessionId, m.id);
		} catch (e) {
			wanted.delete(m.id);
			failed.set(
				m.id,
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: hide ? '숨기지 못했습니다.' : '복원하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' }
			);
			void focusAction(m.id, true);
		} finally {
			busy.delete(m.id);
		}
	}

	async function approve(m: ChatMessage) {
		if (busy.has(m.id)) return;
		busy.set(m.id, true);
		failed.delete(m.id);
		approved.set(m.id, { base: chat.messages.find((x) => x.id === m.id) });
		void focusAction(m.id); // 승인 버튼이 사라지므로 같은 줄의 숨김으로 초점을 옮긴다(C14)
		try {
			await approveChat(classroomId, sessionId, m.id);
		} catch (e) {
			approved.delete(m.id);
			failed.set(
				m.id,
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: '승인하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' }
			);
			void focusAction(m.id, true);
		} finally {
			busy.delete(m.id);
		}
	}

	// 숨김·복원 버튼의 읽는 이름: "닉네임, 글 앞부분". 짧은 같은 글이 여럿이어도 겹치지 않게 닉네임을 넣고(사용자 결정),
	// 글 전체(최대 200자)를 읽지 않게 앞부분만 쓴다(보내기 칸의 거두기와 같다)
	const LABEL_MAX = 40;
	const label = (m: ChatMessage) => {
		const text = (m.body ?? '').trim();
		return `${m.nickname}, ${text.length > LABEL_MAX ? `${text.slice(0, LABEL_MAX)}…` : text}`;
	};

	// ── 스크롤: 맨 아래를 보던 교수는 새 글을 따라 내려간다(StudentChat과 같다) ──
	let box = $state<HTMLElement | null>(null);
	let atBottom = true;
	function onScroll() {
		if (box) atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_PX;
	}
	$effect(() => {
		void messages.length;
		if (!active || !box || !atBottom) return;
		const el = box;
		void tick().then(() => (el.scrollTop = el.scrollHeight));
	});

	// ── 공개 대기 남은 초(AC13) ── 서버 시각(server_now)과 기기 시계의 차이로 센다. 차이는 server_now가 새로 올 때만 잰다
	let clock = $state(Date.now());
	$effect.pre(() => {
		const sent = chat.server_now ?? null;
		if (sent === clockSync.serverNow) return;
		const server = sent ? Date.parse(sent) : NaN;
		clockSync.serverNow = sent;
		clockSync.offset = Number.isFinite(server) ? server - Date.now() : 0;
	});
	// 글 목록이 바뀌면 시계를 다시 읽는다(오래 머문 뒤 온 글도 5초부터 센다)
	$effect.pre(() => {
		void chat.messages;
		clock = Date.now();
	});
	// 숨긴 글은 공개되지 않으므로 남은 초를 세지 않는다(AC16). 공개 전에 복원하면 그때 공개된다(AC18)
	const pendingAt = (m: ChatMessage) => (m.author === 'student' && !m.hidden && m.pending_until ? Date.parse(m.pending_until) : NaN);
	/** 공개까지 남은 초(올림). 대기 중이 아니면 0. */
	const secondsLeft = (m: ChatMessage) => {
		const left = pendingAt(m) - (clock + clockSync.offset);
		return left > 0 ? Math.ceil(left / 1000) : 0;
	};
	// 남은 초가 바뀌는 가장 이른 때에 깨어 시계를 다시 읽고, 바로 다음 깰 때를 잡는다(화면이 다시 그려지기를 기다리지 않는다).
	// 대기 글이 없으면 타이머를 걸지 않는다. 글 목록이 바뀌면 새로 잡는다
	$effect(() => {
		const list = messages;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = () => {
			const now = Date.now() + clockSync.offset;
			const waits = list
				.map(pendingAt)
				.filter((at) => at > now)
				.map((at) => (at - now) % 1000 || 1000);
			if (waits.length === 0) return;
			timer = setTimeout(() => {
				clock = Date.now();
				schedule();
			}, Math.min(...waits));
		};
		schedule();
		return () => clearTimeout(timer);
	});

	const initial = (m: ChatMessage) => (m.author === 'professor' ? '교' : m.author === 'assistant' ? '조' : [...(m.nickname ?? '?')][0]);
</script>

<div class="flex flex-col gap-3">
	<!-- 모드 줄(AC12, 007 AC1): 자유=정보색, 승인제·읽기 전용=경고색. 색만이 아니라 아이콘과 글로 -->
	{#if chat.mode === 'approval'}
		<div data-chat-mode class="alert alert-warning">
			<Icon name="shield-check" />
			<div class="flex flex-col gap-0.5"><span class="font-medium">승인제</span><span class="break-keep">교수·조교가 승인한 글만 다른 학생과 프로젝터에 보입니다</span></div>
		</div>
	{:else if chat.mode === 'read_only'}
		<div data-chat-mode class="alert alert-warning">
			<Icon name="lock" />
			<div class="flex flex-col gap-0.5"><span class="font-medium">읽기 전용</span><span class="break-keep">학생은 새 글을 쓸 수 없고 기존 글만 볼 수 있습니다</span></div>
		</div>
	{:else}
		<div data-chat-mode class="alert alert-info">
			<Icon name="chat-bubble" />
			<div class="flex flex-col gap-0.5"><span class="font-medium">자유 모드</span><span class="break-keep">학생이 닉네임으로 자유롭게 씁니다</span></div>
		</div>
	{/if}
	<!-- 낭독 자리(role="log")는 바깥 상자에, 목록 의미는 안쪽 ol에 둔다(StudentChat과 같다). 스크롤 영역이라 키보드로도 들어간다.
	     data-scroll-region: 여기서 Space는 슬라이드가 아니라 목록을 넘긴다(수업 화면의 slideKey) -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={box}
		onscroll={onScroll}
		role="log"
		aria-label="채팅"
		aria-live={active ? 'polite' : 'off'}
		aria-relevant="additions"
		tabindex="0"
		data-scroll-region
		class="flex max-h-[min(55vh,32rem)] min-h-32 flex-col overflow-y-auto rounded-md border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		{#if messages.length === 0}
			<p class="m-auto text-sm text-muted-foreground">아직 글이 없습니다.</p>
		{:else}
			<ol class="flex flex-col gap-3">
				{#each messages as m (m.id)}
					{@const kind = m.author === 'professor' ? 'professor' : m.author === 'assistant' ? 'assistant' : 'student'}
					{@const left = secondsLeft(m)}
					{@const error = failed.get(m.id)}
					<li data-kind={kind} class="flex flex-col gap-1.5" use:trackRow={m.id}>
						{#if kind === 'student' && m.hidden}
							<!-- 숨김 표시(AC15): 같은 항목 안에서 바꾼다. 색만이 아니라 아이콘과 글로(AC33). 원문은 펼쳐 볼 수 있다 -->
							<div data-hidden class="flex flex-wrap items-start gap-2 rounded-md border border-dashed border-input p-2.5">
								<Icon name="eye-closed" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
								<div class="flex min-w-0 flex-1 flex-col gap-0.5">
									<span id="{uid}-hidden-{m.id}" class="text-sm font-semibold break-keep text-muted-foreground">숨김 처리됨 · {m.nickname}</span>
									<span class="text-xs break-keep text-muted-foreground">학생에게 보이지 않습니다. 원문은 보존됩니다.</span>
								</div>
								<button
									type="button"
									data-moderate
									class="btn btn-outline shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
									aria-label={`복원: ${label(m)}`}
									aria-disabled={busy.has(m.id) || undefined}
									onclick={() => moderate(m, false)}><Icon name="undo" />복원</button
								>
								<div class="flex w-full flex-col items-start gap-1.5">
									<button
										type="button"
										class="btn btn-ghost h-11 px-2 text-sm"
										aria-expanded={opened.has(m.id)}
										aria-controls="{uid}-original-{m.id}"
										aria-describedby="{uid}-hidden-{m.id}"
										onclick={() => (opened.has(m.id) ? opened.delete(m.id) : opened.set(m.id, true))}
										><Icon name="nav-arrow-down" class="size-4 transition-transform {opened.has(m.id) ? 'rotate-180' : ''}" />원문 보기</button
									>
									<div id="{uid}-original-{m.id}" class="w-full">
										{#if opened.has(m.id)}
											<p class="max-w-full rounded-2xl bg-muted px-3.5 py-2 text-sm break-words whitespace-pre-wrap text-foreground">{m.body}</p>
										{/if}
									</div>
								</div>
							</div>
						{:else}
							<div class="flex gap-2.5">
								<span
									aria-hidden="true"
									class="flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold {kind === 'professor'
										? 'bg-info-tint text-info-text'
										: kind === 'assistant'
											? 'bg-success-tint text-success-text'
											: 'bg-muted text-muted-foreground'}">{initial(m)}</span
								>
								<div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
									<span class="flex flex-wrap items-center gap-1 text-xs font-medium {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">
										{#if kind === 'assistant'}<AssistantBadge />{:else}<span>{kind === 'professor' ? '교수' : m.nickname}</span>{/if}
										{#if m.at}<span aria-hidden="true">·</span><time datetime={m.at}>{clockTime(m.at)}</time>{/if}
									</span>
									<p data-body class="max-w-full rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap {BUBBLE[kind]}">{m.body}</p>
									{#if kind === 'student' && m.review === 'pending'}
										<!-- 승인 대기(007 AC2): 색만이 아니라 아이콘과 글로. 공개 시각 카운트다운은 없다 -->
										<span data-review class="flex items-center gap-1 text-xs font-medium text-warning-text"><Icon name="clock" class="size-3.5" />승인 대기</span>
									{/if}
									{#if left > 0}
										<span data-pending class="flex items-center gap-1 text-xs text-muted-foreground">
											<span class="sr-only">공개 대기</span>
											<span aria-hidden="true" class="flex items-center gap-1"><Icon name="clock" class="size-3.5" />{left}초 뒤 공개</span>
										</span>
									{/if}
								</div>
								{#if kind === 'student'}
								<div class="flex shrink-0 flex-col items-stretch gap-1">
								{#if m.review === 'pending'}
									<!-- 승인(007 AC4): 확인 없이 바로. 승인 대기 글에만 -->
									<button
										type="button"
										data-approve
										class="btn btn-outline shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
										aria-label={`승인: ${label(m)}`}
										aria-disabled={busy.has(m.id) || undefined}
										onclick={() => approve(m)}><Icon name="check" class="size-4" />승인</button
									>
								{/if}
									<!-- 숨김(AC15): 확인 없이 바로. 교수 글에는 없다 -->
									<button
										type="button"
										data-moderate
										class="btn btn-ghost shrink-0 px-2.5 text-muted-foreground hover:text-foreground aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
										aria-label={`숨김: ${label(m)}`}
										aria-disabled={busy.has(m.id) || undefined}
										onclick={() => moderate(m, true)}><Icon name="eye-closed" class="size-4" />숨김</button
									>
								</div>
								{/if}
							</div>
						{/if}
						{#if error}<ErrorNotice title={error.title} hint={error.hint} />{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	<ChatInput {classroomId} {sessionId} {offline} describedBy={offline ? offlineNotice : undefined} {onPosted} />
	<p class="text-xs text-muted-foreground">{NOTICE}</p>
</div>
