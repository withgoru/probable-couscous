<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, postChat } from '#lib/api.js';
	import { CHAT_MAX, chatLength, type ChatMessage, type LiveChat } from '#lib/chat.js';
	import { clockTime } from '#lib/time.js';
	import Icon from './Icon.svelte';

	// 학생 수업 화면의 '채팅' 탭(004 AC1, AC7). 글은 오래된 것부터 쌓이고 새 글은 아래에 붙는다.
	// 내 글은 오른쪽·primary 색·"(나)", 교수 글은 "교수" 이름·정보색으로 다른 학생 글과 구분한다(색만이 아니라 이름과 위치로도).
	// 글은 쓴 그대로 보인다: 글자로만 넣고 링크·HTML로 바꾸지 않는다(AC3).
	// 목록은 role="log". 채팅 탭이 열려 있을 때만 새 글을 읽는다(plan 위험 6).
	// 숨긴 내 글(T017, AC17)은 그 자리에 "교수님이 이 글을 숨겼습니다."로 남는다. 남의 숨긴 글은 목록에서 빠져 온다(chat.ts).
	// 다시 보기(T017, AC8, `replay`): 끝난 회차라 읽기만 한다. 입력 줄·읽기 전용·공개 대기 안내가 없고, 새 글 낭독 자리도 아니다.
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
		offlineNotice
	}: {
		chat: LiveChat;
		active: boolean;
		/** 보낼 곳. 다시 보기에서는 없다. */
		classroomId?: number;
		sessionId?: number;
		/** 끝난 회차 다시 보기: 읽기만 하는 목록(AC8). */
		replay?: boolean;
		offline?: boolean;
		onPosted?: (message: ChatMessage) => void;
		/** 읽기 전용으로 거절됐다. 부모가 수업 상태를 다시 받는다(바뀜 알림이 응답보다 먼저 와 엇갈렸을 수 있다) */
		onRefused?: () => void;
		/** 서버 시각과의 차이. 출석 창 등으로 이 컴포넌트가 다시 그려져도 처음 잰 값을 쓰도록 부모가 들고 있다 */
		clockSync?: { serverNow: string | null; offset: number };
		/** 연결 끊김 안내(수업 화면 맨 위)의 id. 막힌 보내기가 그 안내를 설명으로 가리킨다 */
		offlineNotice?: string;
	} = $props();
	const uid = $props.id();

	const NOTICE =
		'다른 학생에게는 닉네임으로만 보입니다. 교수님은 심각한 사안에 한해 사유를 기록하고 작성자를 확인할 수 있습니다. 채팅 내용은 참여 점수에 반영되지 않고 공개되지 않습니다.';
	// 아래 끝에서 이만큼 안이면 "맨 아래를 보는 중"으로 본다. 그때만 새 글로 따라 내려간다(위 글을 읽는 중이면 두다)
	const RANGE = `글은 1~${CHAT_MAX}자로 써 주세요.`;
	const READ_ONLY = '교수님이 채팅을 읽기 전용으로 바꿨습니다. 새 글은 쓸 수 없습니다.';
	const NOT_SENT = '글을 보내지 못했습니다. 연결을 확인하고 다시 눌러 주세요.';
	const STICK_PX = 48;
	const BUBBLE = {
		mine: 'bg-primary text-primary-foreground',
		professor: 'border border-info/50 bg-info-tint text-foreground',
		other: 'bg-muted text-foreground'
	} as const;

	// 내용 없는 항목(숨긴 내 글)은 T017에서 안내로 그린다
	const shown = $derived(chat.messages.filter((m) => typeof m.body === 'string' || (m.hidden && m.mine)));
	const HIDDEN = '교수님이 이 글을 숨겼습니다.';

	let box = $state<HTMLElement | null>(null);
	let atBottom = true;
	function onScroll() {
		if (box) atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_PX;
	}
	// 새 글이 붙으면 맨 아래를 보던 학생은 따라 내려간다. 자료 탭에 갔다 오면(닫힌 패널은 display:none이라
	// 스크롤 위치를 잃는다) 맨 아래를 보던 학생은 다시 맨 아래로 간다(리뷰)
	$effect(() => {
		void shown.length;
		if (replay || !active || !box || !atBottom) return; // 다시 보기는 처음부터 읽는다(맨 위에서 연다)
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

	// ── 입력 줄 ──
	let text = $state('');
	let error = $state('');
	let invalid = $state(false);
	let sending = false;
	// 교수가 읽기 전용으로 바꾼 직후에 보내 거절되면(409), 바뀜 알림이 오기 전이라도 안내를 보인다.
	// 채팅 상태가 새로 오면(바뀜 알림, 거절 뒤 다시 받은 상태) 그 값을 따른다. 켰다 바로 끈 알림이 응답보다 먼저 와도
	// 다시 받은 상태로 풀린다(리뷰)
	let refusedReadOnly = $state(false);
	$effect.pre(() => {
		void chat;
		refusedReadOnly = false;
	});
	const readOnly = $derived(chat.read_only || refusedReadOnly);
	const blocked = $derived(readOnly || offline);
	const length = $derived(chatLength(text));
	// 보내기와 입력이 막힌 이유(위 안내)를 화면 낭독기에서도 이어 읽게 한다(리뷰)
	const describedBy = (own: string) =>
		[own, readOnly && `${uid}-read-only`, offline && offlineNotice].filter(Boolean).join(' ') || undefined;
	const left = $derived(CHAT_MAX - length);

	// 같은 글을 연결 문제로 다시 보낼 때만 같은 누름 번호를 쓴다. 서버가 처음 글을 돌려주므로 두 번 기록되지 않는다.
	// 글을 고치거나, 보냈거나, 서버가 답했으면 새 번호다(고친 글을 같은 번호로 보내면 예전 글이 돌아온다)
	let clientKey = '';
	function newKey(): string {
		// crypto.randomUUID는 보안 연결에서만 있다. getRandomValues는 어디서나 된다(SendPanel과 같다)
		const bytes = crypto.getRandomValues(new Uint8Array(16));
		return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
	}

	// 같은 안내가 다시 나도 알림 자리가 바뀌어야 다시 읽힌다. 한 번 비우고 채운다(리뷰)
	async function showError(message: string) {
		error = '';
		await tick();
		error = message;
	}

	function onInput() {
		clientKey = '';
		error = '';
		invalid = false;
	}
	// 한글 조합을 마치는 Enter로 글이 반쯤 보내지지 않게 한다
	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (sending || blocked || classroomId === undefined || sessionId === undefined) return;
		if (length < 1 || length > CHAT_MAX) {
			invalid = true;
			await showError(RANGE);
			return;
		}
		const body = text;
		clientKey ||= newKey();
		sending = true;
		try {
			const message = await postChat(classroomId, sessionId, { body, client_key: clientKey });
			clientKey = '';
			if (text === body) text = '';
			error = '';
			onPosted(message);
		} catch (e) {
			// 연결이 끊겼거나 프록시가 5xx로 답했으면 서버가 글을 기록했는지 모른다. 같은 번호로 다시 보내게 둔다(오류 표)
			if (!(e instanceof ApiError) || e.status >= 500) {
				await showError(NOT_SENT);
				return;
			}
			clientKey = '';
			if (e.status === 409 && e.message === READ_ONLY) {
				refusedReadOnly = true; // 안내는 채팅 위 한 곳에만 보인다
				error = '';
				onRefused();
			} else {
				invalid = e.status === 422;
				await showError(e.message);
			}
		} finally {
			sending = false;
		}
	}
</script>

<div class="flex flex-col gap-3">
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
		aria-live={replay ? undefined : active ? 'polite' : 'off'}
		tabindex="0"
		class="flex max-h-[60svh] min-h-32 flex-col overflow-y-auto rounded-md border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		{#if shown.length === 0}
			<p class="m-auto text-sm text-muted-foreground">{replay ? '이 회차에는 채팅 글이 없습니다.' : '아직 글이 없습니다.'}</p>
		{:else}
			<ol class="flex flex-col gap-3.5">
				{#each shown as m (m.id)}
					{@const kind = m.author === 'professor' ? 'professor' : m.mine ? 'mine' : 'other'}
					<li data-kind={kind} class="flex flex-col gap-0.5 {kind === 'mine' ? 'items-end' : 'items-start'}">
						<span class="flex gap-1 text-xs font-medium {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">
							{#if kind === 'professor'}<span>교수</span>{:else if m.nickname}<span>{m.nickname}</span>{/if}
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
						{#if !replay && kind === 'mine' && isPending(m)}
							<span class="flex items-center gap-1 text-xs text-muted-foreground"><Icon name="clock" class="size-3.5" />곧 모두에게 보입니다</span>
						{/if}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	{#if !replay}
	<form onsubmit={submit} class="flex flex-col gap-1.5" novalidate>
		<div class="flex gap-2">
			<label for="{uid}-input" class="sr-only">채팅 입력</label>
			<input
				id="{uid}-input"
				type="text"
				bind:value={text}
				oninput={onInput}
				onkeydown={onKeydown}
				readonly={readOnly}
				autocomplete="off"
				enterkeyhint="send"
				aria-invalid={invalid || left < 0 ? 'true' : undefined}
				aria-describedby={describedBy(`${uid}-count ${uid}-error`)}
				class="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none read-only:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
			/>
			<button
				type="submit"
				aria-disabled={blocked ? 'true' : 'false'}
				aria-describedby={describedBy('')}
				class="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
			>
				<Icon name="send" class="size-4" />
				보내기
			</button>
		</div>
		<div class="flex items-start justify-between gap-3 text-xs">
			<p id="{uid}-error" role="alert" class="font-medium text-destructive-strong">{error}</p>
			<!-- 쓴 글자 수/최대(사용자 결정 2026-12-03). 넘치면 파괴색. "12/200"은 낭독이 어색해 말로 된 글을 따로 둔다 -->
			<p id="{uid}-count" data-count class="shrink-0 tabular-nums {left < 0 ? 'font-medium text-destructive-strong' : 'text-muted-foreground'}">
				<span aria-hidden="true">{length}/{CHAT_MAX}</span><span class="sr-only">{CHAT_MAX}자 중 {length}자</span>
			</p>
		</div>
	</form>
	{/if}
	<p class="text-xs text-muted-foreground">{NOTICE}</p>
</div>
