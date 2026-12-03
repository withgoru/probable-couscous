<script lang="ts">
	import { tick } from 'svelte';
	import type { LiveChat } from '#lib/chat.js';
	import { clockTime } from '#lib/time.js';

	// 학생 수업 화면의 '채팅' 탭(004 AC1, AC7). 글은 오래된 것부터 쌓이고 새 글은 아래에 붙는다.
	// 내 글은 오른쪽·primary 색·"(나)", 교수 글은 "교수" 이름·정보색으로 다른 학생 글과 구분한다(색만이 아니라 이름과 위치로도).
	// 글은 쓴 그대로 보인다: 글자로만 넣고 링크·HTML로 바꾸지 않는다(AC3).
	// 목록은 role="log". 채팅 탭이 열려 있을 때만 새 글을 읽는다(plan 위험 6). 입력 줄은 T016, 숨긴 내 글 안내는 T017.
	let { chat, active }: { chat: LiveChat; active: boolean } = $props();

	const NOTICE =
		'다른 학생에게는 닉네임으로만 보입니다. 교수님은 심각한 사안에 한해 사유를 기록하고 작성자를 확인할 수 있습니다. 채팅 내용은 참여 점수에 반영되지 않고 공개되지 않습니다.';
	// 아래 끝에서 이만큼 안이면 "맨 아래를 보는 중"으로 본다. 그때만 새 글로 따라 내려간다(위 글을 읽는 중이면 두다)
	const STICK_PX = 48;
	const BUBBLE = {
		mine: 'bg-primary text-primary-foreground',
		professor: 'border border-info/50 bg-info-tint text-foreground',
		other: 'bg-muted text-foreground'
	} as const;

	// 내용 없는 항목(숨긴 내 글)은 T017에서 안내로 그린다
	const shown = $derived(chat.messages.filter((m) => typeof m.body === 'string'));

	let box = $state<HTMLElement | null>(null);
	let atBottom = true;
	function onScroll() {
		if (box) atBottom = box.scrollHeight - box.scrollTop - box.clientHeight <= STICK_PX;
	}
	// 새 글이 붙으면 맨 아래를 보던 학생은 따라 내려간다. 자료 탭에 갔다 오면(닫힌 패널은 display:none이라
	// 스크롤 위치를 잃는다) 맨 아래를 보던 학생은 다시 맨 아래로 간다(리뷰)
	$effect(() => {
		void shown.length;
		if (!active || !box || !atBottom) return;
		const el = box;
		void tick().then(() => (el.scrollTop = el.scrollHeight));
	});
</script>

<div class="flex flex-col gap-3">
	<!-- 낭독 자리(role="log")는 바깥 상자에, 목록 의미는 안쪽 ol에 둔다(log가 ol의 역할을 덮으면 항목이 목록에서 빠진다, 리뷰).
	     스크롤 영역이라 키보드로도 들어간다(tabindex). 이름은 탭과 같은 "채팅" -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={box}
		onscroll={onScroll}
		role="log"
		aria-label="채팅"
		aria-live={active ? 'polite' : 'off'}
		tabindex="0"
		class="flex max-h-[60svh] min-h-32 flex-col overflow-y-auto rounded-md border border-border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		{#if shown.length === 0}
			<p class="m-auto text-sm text-muted-foreground">아직 글이 없습니다.</p>
		{:else}
			<ol class="flex flex-col gap-3.5">
				{#each shown as m (m.id)}
					{@const kind = m.author === 'professor' ? 'professor' : m.mine ? 'mine' : 'other'}
					<li data-kind={kind} class="flex flex-col gap-0.5 {kind === 'mine' ? 'items-end' : 'items-start'}">
						<span class="flex gap-1 text-xs font-medium {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">
							<span>{kind === 'professor' ? '교수' : m.nickname}</span>
							{#if kind === 'mine'}<span>(나)</span>{/if}
							{#if m.at}<span aria-hidden="true">·</span><time datetime={m.at}>{clockTime(m.at)}</time>{/if}
						</span>
						<p data-body class="max-w-[17.5rem] rounded-2xl px-3.5 py-2.5 text-sm break-words whitespace-pre-wrap {BUBBLE[kind]}">{m.body}</p>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	<p class="text-xs text-muted-foreground">{NOTICE}</p>
</div>
