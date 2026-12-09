<script lang="ts">
	import { bandLabel, isChoicePublic, protectedRows, type ShownQuiz } from '#lib/quiz.js';
	import Icon from './Icon.svelte';
	import QuizBars from './QuizBars.svelte';

	// 005 학생·프로젝터에 보이는 결과(AC19, AC22, AC24). 서버가 보호 규칙(C4)을 거쳐 보낸 값을 그대로 그린다.
	// 학생 카드(T021)와 프로젝터 카드(T022)가 함께 쓴다. 내 답과 맞음·틀림은 학생 카드가 따로 그린다(프로젝터에는 내 답이 없다).
	// 객관식 결과에는 응답 인원이 없다(AC20). 어떤 값이 비었는지로 경우를 가른다:
	//   모두 비었다 → 응답 0명 / 분포만 비었다 → 10명 미만 / 분포가 있다 → 막대(정답이 "기타"에 합쳐지면 정답률이 구간)
	// 정답은 막대가 가리지 못하는 경우가 있어 늘 따로 보인다(아이콘과 "정답" 글).
	let { quiz, large = false }: { quiz: ShownQuiz; large?: boolean } = $props();

	const result = $derived(quiz.result);
	const rows = $derived(protectedRows(quiz));
	const correctLabel = $derived(
		result && isChoicePublic(result) ? (quiz.choices.find((c) => c.id === result.correct_choice_id)?.label ?? '') : ''
	);
	const rate = $derived.by(() => {
		if (!result || !isChoicePublic(result)) return null;
		if (result.correct_percent !== null) return `${result.correct_percent}%`;
		return result.correct_band === null ? null : bandLabel(result.correct_band);
	});
</script>

{#if result}
	<div class="flex flex-col {large ? 'gap-4 text-xl' : 'gap-3 text-sm'}">
		{#if isChoicePublic(result)}
			<p data-quiz-correct class="flex items-start gap-1.5 font-semibold text-success-text">
				<Icon name="check" class="mt-0.5 shrink-0 {large ? 'size-6' : 'size-4'}" />
				<span class="min-w-0 break-words">정답: {correctLabel}</span>
			</p>
			{#if rows}
				<QuizBars {rows} label="선택지별 결과" {large} />
			{:else if rate === null}
				<p class="text-muted-foreground">응답이 없습니다.</p>
			{:else}
				<p>응답이 10명 미만이라 선택지 분포는 보이지 않습니다.</p>
			{/if}
			{#if rate !== null}<p class="font-medium">정답률 {rate}</p>{/if}
		{:else if result.total === 0}
			<p class="text-muted-foreground">응답이 없습니다.</p>
		{:else}
			<p class="font-medium tabular-nums">응답 {result.total}명</p>
		{/if}
	</div>
{/if}
