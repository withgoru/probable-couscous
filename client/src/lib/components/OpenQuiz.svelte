<script lang="ts">
	// 005 교수 화면의 열린 퀴즈 숫자(AC9, 교수만). 선택지마다 지금의 최종 답 수와 정답 표시, 단답은 묶은 답(AC15처럼).
	// 닉네임은 없다(AC14). 숫자는 `quiz.tally`로 자주 바뀌므로 live region이 아니다.
	import { isChoiceResult, tallyRows, type Quiz } from '#lib/quiz.js';
	import QuizBars from './QuizBars.svelte';
	import ShortGroups from './ShortGroups.svelte';

	let { quiz, connected }: { quiz: Quiz; connected: number } = $props();

	const result = $derived(quiz.result);
	const groups = $derived(result && !isChoiceResult(result) ? result.groups : []);
</script>

<div class="flex flex-col gap-3">
	<p class="text-sm font-medium tabular-nums">응답 {result?.total ?? 0}명 / 접속 {connected}명</p>
	{#if quiz.kind === 'choice'}
		<QuizBars rows={tallyRows(quiz)} label="선택지별 답" />
	{:else if groups.length}
		<ShortGroups {groups} scroll />
	{/if}
</div>
