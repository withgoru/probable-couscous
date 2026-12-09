<script lang="ts">
	import { shortChoices, type ShownQuiz } from '#lib/quiz.js';
	import Icon from './Icon.svelte';
	import PublicQuizResult from './PublicQuizResult.svelte';

	// 프로젝터 오른쪽 사이드바의 퀴즈 카드(005 AC21~AC24, T022). 출석코드 카드 아래, 채팅 위에 있다.
	// - 학생 모두가 보는 화면이라 버튼·입력·낭독 알림 자리가 없다(AC24). 조작은 교수 화면에서만 한다.
	// - 열림: "퀴즈", 문제, 선택지(정답 표시 없음), "응답 N명". 마감: "마감되었습니다"와 응답 인원.
	// - 결과: 문제와 정답·보호한 결과(`PublicQuizResult`, 학생 카드와 같은 값). 상태 문구는 줄이고(사용자 결정), 객관식에는 응답 인원을 함께 보인다
	//   (T011 결정: 결과 보이기 뒤에도 프로젝터에 응답 인원이 간다). 단답은 결과가 "응답 N명"을 이미 보인다.
	// - 응답 인원을 아직 모르면(`count` null) 그 줄을 그리지 않는다. 가짜 0명도 쓰지 않는다.
	// - 선택지가 모두 짧으면 두 칸, 하나라도 길면 한 칸에 두 줄까지만 보인다(T013 사용자 결정). 자른 글은 CSS로만 가려
	//   화면 낭독기에는 전체 글이 간다.
	// - 밝은 카드(채팅 카드와 같다): 어두운 사이드바 위에서 정답·막대 색의 대비를 지킨다. 줄어들지 않는다(채팅이 남는 높이를 쓴다).
	let { quiz }: { quiz: ShownQuiz } = $props();
	const uid = $props.id();

	const resultView = $derived(quiz.state === 'closed' && quiz.result_shown && !!quiz.result);
	const grid = $derived(shortChoices(quiz.choices.map((c) => c.label)));
	const count = $derived(quiz.count ?? null);
</script>

<section aria-labelledby="{uid}-title" class="flex w-full flex-none flex-col gap-3 rounded-2xl bg-background p-6 text-foreground">
	<h2 id="{uid}-title" class="text-[22px] font-bold">퀴즈</h2>
	<!-- 결과를 보일 때는 정답과 결과가 잘리지 않는 것이 문제 글 전체보다 중요하다(최대 300자). 여섯 줄까지만 보이고 전체 글은 화면 낭독기에 간다 -->
	<p data-quiz-prompt class="text-xl leading-snug font-medium break-words break-keep {resultView ? 'line-clamp-6' : ''}">{quiz.prompt}</p>
	{#if resultView}
		<PublicQuizResult {quiz} large />
		{#if quiz.kind === 'choice' && count !== null}<p class="text-xl tabular-nums">응답 {count}명</p>{/if}
	{:else}
		{#if quiz.kind === 'choice'}
			<ul role="list" class="grid gap-2 {grid ? 'grid-cols-2' : 'grid-cols-1'}">
				{#each quiz.choices as choice, i (choice.id)}
					<li class="flex items-start gap-2 rounded-xl border border-border px-3 py-2 text-xl leading-snug">
						<span aria-hidden="true" class="flex-none font-semibold text-muted-foreground tabular-nums">{i + 1}</span>
						<span data-choice-label class="min-w-0 break-words break-keep {grid ? '' : 'line-clamp-2'}">{choice.label}</span>
					</li>
				{/each}
			</ul>
		{/if}
		<div class="flex flex-col gap-1 text-xl">
			{#if quiz.state === 'closed'}<p class="flex items-center gap-2 font-semibold"><Icon name="lock" class="size-6" />마감되었습니다</p>{/if}
			{#if count !== null}<p class="tabular-nums">응답 {count}명</p>{/if}
		</div>
	{/if}
</section>
