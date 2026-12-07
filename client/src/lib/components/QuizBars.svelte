<script lang="ts">
	// 005 결과 막대 하나(plan '화면'). 교수 화면·관리 페이지(실제 숫자)와 학생·프로젝터(보호한 값)가 함께 쓴다.
	// 값은 숫자 글로 읽히고 막대는 꾸밈이다(AC30). 정답은 색과 함께 아이콘과 "정답" 글로 보인다.
	// 막대 색은 바탕(muted)과 3:1 이상: 정답 success, 나머지 info-text(info #3e92cc는 2.99:1이라 쓰지 않는다, T014 리뷰).
	import { barText, type BarRow } from '#lib/quiz.js';
	import Icon from './Icon.svelte';

	let { rows, label, large = false }: { rows: BarRow[]; label: string; large?: boolean } = $props();
</script>

{#if rows.length}
	<!-- role="list": 목록 표시를 없앤 ul은 Safari VoiceOver가 목록으로 읽지 않는다 -->
	<ul role="list" aria-label={label} class="flex flex-col {large ? 'gap-3 text-xl' : 'gap-2 text-sm'}">
		{#each rows as row (row.key)}
			<li data-correct={row.correct ? 'true' : 'false'} class="flex flex-col gap-1">
				<div class="flex items-baseline gap-2">
					<span class="min-w-0 break-words break-keep">{row.label}</span>
					{#if row.correct}
						<span class="inline-flex flex-none items-center gap-1 font-semibold text-success-text">
							<Icon name="check" class={large ? 'size-5' : 'size-4'} />정답
						</span>
					{/if}
					<span class="ml-auto flex-none tabular-nums">{barText(row)}</span>
				</div>
				<div aria-hidden="true" class="overflow-hidden rounded-full bg-muted {large ? 'h-3' : 'h-2'}">
					<div data-bar class="h-full rounded-full {row.correct ? 'bg-success' : 'bg-info-text'}" style="width: {row.percent}%"></div>
				</div>
			</li>
		{/each}
	</ul>
{/if}
