<script lang="ts">
	// 005 단답의 묶은 답과 개수(AC15). 묶음과 순서는 서버가 정한 대로 그린다. 닉네임은 없다(AC14).
	// `scroll`(교수 수업 화면): 답이 많으면(최대 200) 안에서 스크롤한다(사용자 결정, T018). 키보드로 스크롤하게 Tab 정지점이고,
	// 여기서 Space는 슬라이드를 넘기지 않는다(`data-scroll-region`). 여러 퀴즈를 펼치면 상자가 여럿이라 landmark(region)가
	// 아니라 group이다. 관리 페이지는 모두 보인다(사용자 결정, T016).
	let { groups, scroll = false }: { groups: { text: string; count: number }[]; scroll?: boolean } = $props();
</script>

{#snippet rows(label: string | undefined)}
	<ul role="list" aria-label={label} class="flex flex-col divide-y divide-border text-sm">
		{#each groups as group (group.text)}
			<li class="flex items-baseline gap-3 py-1.5">
				<span class="min-w-0 flex-1 break-words">{group.text}</span>
				<span class="flex-none tabular-nums">{group.count}명</span>
			</li>
		{/each}
	</ul>
{/snippet}

{#if scroll}
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div role="group" aria-label="들어온 답" tabindex="0" data-scroll-region class="max-h-[min(40vh,20rem)] overflow-y-auto rounded-md border border-border px-3 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
		{@render rows(undefined)}
	</div>
{:else}
	{@render rows('들어온 답')}
{/if}
