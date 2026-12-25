<script lang="ts">
	import type { LiveChat } from '#lib/chat.js';
	import AssistantBadge from './AssistantBadge.svelte';

	// 하단 문구는 중립이다(사용자 결정 2026-12-21, 007 T011): 교수·조교가 숨겼거나 아직 승인하지 않은 글이 있다는 구조를 알리되 어느 쪽인지는 말하지 않는다.
	// 프로젝터 오른쪽 사이드바의 채팅(004 AC20, AC21). 퀴즈 카드 아래(없으면 사이드바 전체)를 채운다(출석코드는 배너, 010).
	// - 공개된 글만 그린다. 프로젝터에는 서버가 공개되고 숨기지 않은 글만 보내지만, 숨긴 글과 내용 없는 항목은 여기서도 거른다.
	// - 오래된 글이 위, 최근 글이 아래다. 목록은 아래에 붙고, 넘치면 오래된 글이 위로 밀려 잘린다(스크롤하지 않는다).
	// - 학생 모두가 보는 화면이라 낭독 알림 자리를 두지 않는다(퀴즈 카드와 같다). 누르는 것도 없다.
	// - 글자로만 넣는다(HTML·링크로 바꾸지 않는다, AC3). 모양은 T013에서 잰 카드(흰 카드, 말풍선 상자, 교수는 정보색).
	// - 멀리서 읽으므로 한국어는 낱말 단위로 줄을 바꾼다(break-keep). 띄어쓰기 없는 긴 글(주소 등)은 그래도 줄을 바꾼다(break-words)
	let { chat }: { chat: LiveChat } = $props();
	const uid = $props.id();

	// 1080p에서도 한 번에 보이는 글은 열 개 남짓이다. 수백 개를 다 그리지 않고 최근 것만 그린다(리뷰)
	const LIMIT = 50;
	// 서버는 공개된 글만 보낸다. 승인 대기(review)와 숨긴 글, 내용 없는 항목은 여기서도 거른다(007: 미승인 글이 새어 나오지 않게)
	const shown = $derived(chat.messages.filter((m) => typeof m.body === 'string' && !m.hidden && m.review !== 'pending').slice(-LIMIT));
</script>

<section
	aria-labelledby="{uid}-title"
	class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl bg-background text-foreground [@container(max-height:160px)]:hidden"
>
	<h2 id="{uid}-title" class="px-5 pt-4 pb-2 text-[22px] font-bold">채팅</h2>
	<div class="flex min-h-0 flex-1 flex-col justify-end overflow-hidden px-5 pb-3">
		<ol class="flex flex-col gap-3">
			{#each shown as m (m.id)}
				{@const kind = m.author === 'professor' ? 'professor' : m.author === 'assistant' ? 'assistant' : 'student'}
				<li
					data-kind={kind}
					class="flex flex-col gap-0.5 rounded-xl border px-3.5 py-2.5 {kind === 'professor'
						? 'border-info/50 bg-info-tint'
						: kind === 'assistant'
							? 'border-success/40 bg-success-tint'
							: 'border-border bg-background'}"
				>
					{#if kind === 'assistant'}
						<AssistantBadge class="text-[15px]" />
					{:else}
						<span class="text-[15px] font-semibold {kind === 'professor' ? 'text-info-text' : 'text-muted-foreground'}">{kind === 'professor' ? '교수' : m.nickname}</span>
					{/if}
					<span data-body class="text-xl leading-snug break-words break-keep whitespace-pre-wrap">{m.body}</span>
				</li>
			{/each}
		</ol>
	</div>
	<p class="border-t border-border px-5 py-3 text-sm break-keep text-muted-foreground">닉네임으로만 표시됩니다. 숨겨지거나 공개되지 않은 글은 나오지 않습니다.</p>
</section>
