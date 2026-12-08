<script lang="ts">
	// 005 교수 화면의 열린 퀴즈 숫자(AC9, 교수만). 선택지마다 지금의 최종 답 수와 정답 표시, 단답은 묶은 답(AC15처럼).
	// 닉네임은 없다(AC14). 숫자는 `quiz.tally`로 자주 바뀌므로 live region이 아니다.
	import { isChoiceResult, tallyRows, type Quiz } from '#lib/quiz.js';
	import QuizBars from './QuizBars.svelte';

	let { quiz, connected }: { quiz: Quiz; connected: number } = $props();

	const result = $derived(quiz.result);
	const groups = $derived(result && !isChoiceResult(result) ? result.groups : []);
</script>

<div class="flex flex-col gap-3">
	<p class="text-sm font-medium tabular-nums">응답 {result?.total ?? 0}명 / 접속 {connected}명</p>
	{#if quiz.kind === 'choice'}
		<QuizBars rows={tallyRows(quiz)} label="선택지별 답" />
	{:else if groups.length}
		<!-- 답이 많으면(최대 200) 안에서 스크롤한다(사용자 결정, T018). 키보드로 스크롤하게 Tab 정지점이다 -->
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<div role="region" aria-label="들어온 답" tabindex="0" data-scroll-region class="max-h-[min(40vh,20rem)] overflow-y-auto rounded-md border border-border px-3 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
			<ul role="list" class="flex flex-col divide-y divide-border text-sm">
				{#each groups as group (group.text)}
					<li class="flex items-baseline gap-3 py-1.5">
						<span class="min-w-0 flex-1 break-words">{group.text}</span>
						<span class="flex-none tabular-nums">{group.count}명</span>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</div>
