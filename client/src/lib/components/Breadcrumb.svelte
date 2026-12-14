<script lang="ts">
	// 이동 경로(009 AC1~AC3). 마지막 칸이 지금 화면이고 링크가 아니다. 나머지는 그 단계로 가는 링크다.
	// 이름이 길면 눈에만 줄이고(글은 그대로 DOM에 있어 보조 기술은 전체를 읽는다) 마우스를 올리면 title로,
	// 초점을 두면 펼쳐져서 전체 이름이 보인다. 좁은 폭에서는 끝의 두 칸(한 단계 위 링크와 현재 칸)만 남기고 앞쪽을 숨긴다.
	// 칸 수가 늘어도 이 규칙이 그대로 적용된다(확장 지점).
	// switcher가 참인 칸(009 AC9, 강좌 칸)은 넘겨받은 switcher 조각으로 대신 그린다. 링크인지 현재 칸인지는 조각이 정한다.
	type Step = { label: string; href?: string; switcher?: boolean };
	let { steps, switcher }: { steps: Step[]; switcher?: import('svelte').Snippet<[Step]> } = $props();

	const last = $derived(steps.length - 1);
</script>

<nav aria-label="이동 경로" class="min-w-0">
	<ol class="flex min-w-0 items-center gap-1 text-sm">
		{#each steps as step, i (i)}
			<li class="min-w-0 items-center gap-1 {i < last - 1 ? 'hidden sm:flex' : 'flex'}">
				{#if step.switcher && switcher}
					{@render switcher(step)}
				{:else if i < last && step.href}
					<a
						href={step.href}
						title={step.label}
						class="inline-block min-h-11 max-w-[12rem] truncate rounded-md py-2.5 text-primary underline-offset-4 hover:underline focus-visible:max-w-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none sm:max-w-[16rem]"
					>{step.label}</a>
				{:else}
					<span
						title={step.label}
						aria-current={i === last ? 'page' : undefined}
						class="inline-block max-w-[12rem] truncate font-semibold text-foreground sm:max-w-[20rem]"
					>{step.label}</span>
				{/if}
				{#if i < last}
					<span data-separator aria-hidden="true" class="text-muted-foreground">/</span>
				{/if}
			</li>
		{/each}
	</ol>
</nav>
