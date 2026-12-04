<script lang="ts">
	import { tick } from 'svelte';
	import type { ChatMessage, LiveChat } from '#lib/chat.js';
	import { clockTime } from '#lib/time.js';
	import Icon from './Icon.svelte';

	// 교수 수업 화면 오른쪽 카드의 '채팅' 탭(004 AC12, AC13, AC19). 학생 화면과 같은 글 목록이다(오래된 것부터, 새 글은 아래).
	// 교수 화면에는 공개 전 글과 숨긴 글도 온다(classLive, 교수 보기). 학생 글은 저장되는 순간 나타나고(chat.created)
	// 공개 시각까지 "N초 뒤 공개"를 단다. 남은 초는 1초마다 바뀌므로 낭독 자리 밖에 두고, 대기 중이라는 것만 글로 한 번 읽힌다(AC33).
	// 글에는 닉네임만 그린다. 학번·이름·이메일은 받지도 그리지도 않는다(AC19, C7).
	// 숨김·복원은 T019, 입력 줄은 T020, 스위치는 T021.
	let {
		chat,
		active,
		clockSync = { serverNow: null, offset: 0 }
	}: {
		chat: LiveChat;
		active: boolean;
		/** 서버 시각과의 차이. 다시 그려져도 처음 잰 값을 쓰도록 부모가 들고 있다(StudentChat과 같다). */
		clockSync?: { serverNow: string | null; offset: number };
	} = $props();

	const NOTICE = '학생에게는 닉네임으로만 보입니다. 이 화면에도 실명은 표시되지 않으며, 신원 조회는 관리 페이지에서만 가능합니다.';
	const STICK_PX = 48;
	const BUBBLE = {
		professor: 'border border-info/50 bg-info-tint text-foreground',
		student: 'bg-muted text-foreground'
	} as const;

	const messages = $derived(chat.messages.filter((m) => typeof m.body === 'string'));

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
	const pendingAt = (m: ChatMessage) => (m.author === 'student' && m.pending_until ? Date.parse(m.pending_until) : NaN);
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

	const initial = (m: ChatMessage) => (m.author === 'professor' ? '교' : [...(m.nickname ?? '?')][0]);
</script>

<div class="flex flex-col gap-3">
	<!-- 모드 줄(AC12): 자유=정보색, 읽기 전용=경고색. 색만이 아니라 아이콘과 글로 -->
	{#if chat.read_only}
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
	<!-- 낭독 자리(role="log")는 바깥 상자에, 목록 의미는 안쪽 ol에 둔다(StudentChat과 같다). 스크롤 영역이라 키보드로도 들어간다 -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={box}
		onscroll={onScroll}
		role="log"
		aria-label="채팅"
		aria-live={active ? 'polite' : 'off'}
		tabindex="0"
		class="flex max-h-[min(55vh,32rem)] min-h-32 flex-col overflow-y-auto rounded-md border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		{#if messages.length === 0}
			<p class="m-auto text-sm text-muted-foreground">아직 글이 없습니다.</p>
		{:else}
			<ol class="flex flex-col gap-3">
				{#each messages as m (m.id)}
					{@const kind = m.author === 'professor' ? 'professor' : 'student'}
					{@const left = secondsLeft(m)}
					<li data-kind={kind} class="flex gap-2.5">
						<span
							aria-hidden="true"
							class="flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold {kind === 'professor'
								? 'bg-info-tint text-info-text'
								: 'bg-muted text-muted-foreground'}">{initial(m)}</span
						>
						<div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
							<span class="flex flex-wrap items-center gap-1 text-xs font-medium {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">
								<span>{kind === 'professor' ? '교수' : m.nickname}</span>
								{#if m.at}<span aria-hidden="true">·</span><time datetime={m.at}>{clockTime(m.at)}</time>{/if}
							</span>
							<p data-body class="max-w-full rounded-2xl px-3.5 py-2 text-sm break-words whitespace-pre-wrap {BUBBLE[kind]}">{m.body}</p>
							{#if left > 0}
								<span data-pending class="flex items-center gap-1 text-xs text-muted-foreground">
									<span class="sr-only">공개 대기</span>
									<span aria-hidden="true" class="flex items-center gap-1"><Icon name="clock" class="size-3.5" />{left}초 뒤 공개</span>
								</span>
							{/if}
						</div>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	<p class="text-xs text-muted-foreground">{NOTICE}</p>
</div>
