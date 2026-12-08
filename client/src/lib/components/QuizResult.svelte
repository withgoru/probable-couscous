<script lang="ts">
	// 005 퀴즈의 실제 숫자 결과(교수만 본다). 관리 페이지 펼치기(AC25)와 교수 수업 화면(T019)이 함께 쓴다.
	// 객관식: 선택지별 수·비율 막대와 정답 표시, 응답 인원, 정답률(AC12). 단답: 묶은 답과 개수, 응답 인원(AC15).
	// 닉네임은 없다(AC14). 묶음 순서는 서버가 정한 대로(많은 것부터) 그리고, 관리 페이지에서는 모두 보인다(사용자 결정, T016).
	// 표기: "응답 30명", "정답률 40%", 단답 묶음 "서울 … 3명"(사용자 결정, T016).
	import { isChoiceResult, realRows, type Quiz } from '#lib/quiz.js';
	import QuizBars from './QuizBars.svelte';
	import ShortGroups from './ShortGroups.svelte';

	/** `scroll`: 단답 목록을 상자 안에서 스크롤한다(교수 수업 화면). */
	let { quiz, scroll = false }: { quiz: Quiz; scroll?: boolean } = $props();

	const result = $derived(quiz.result);
</script>

{#if result}
	{#if result.total === 0}
		<p class="text-sm text-muted-foreground">응답이 없습니다.</p>
	{:else if isChoiceResult(result)}
		<div class="flex flex-col gap-3">
			<p class="flex flex-wrap gap-x-4 text-sm font-medium tabular-nums">
				<span>응답 {result.total}명</span>
				{#if result.correct_percent !== null}<span>정답률 {result.correct_percent}%</span>{/if}
			</p>
			<QuizBars rows={realRows(quiz)} label="선택지별 결과" />
		</div>
	{:else}
		<div class="flex flex-col gap-3">
			<p class="text-sm font-medium tabular-nums">응답 {result.total}명</p>
			<ShortGroups groups={result.groups} {scroll} />
		</div>
	{/if}
{/if}
