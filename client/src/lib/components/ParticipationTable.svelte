<script lang="ts">
	import type { ParticipationStudent } from '#lib/api.js';

	// 008 T026: 참여 점수 표(AC8, AC16, AC17, AC19, AC20, AC34).
	// 정확히 8열: 학번, 이름, 출석, 결석, 면제된 결석, 참여 점수, 오늘의 퀴즈 응답, 응답률.
	// 서버가 만든 문자열을 그대로 보여 준다(클라이언트 재계산 금지). 낮은 점수 색 강조·순위·점수 정렬은 두지 않는다.
	// 10초마다 다시 받는 표이므로 aria-live를 쓰지 않는다(AC34).
	let {
		started,
		dailyOpened,
		students
	}: {
		started: number;
		dailyOpened: number;
		students: ParticipationStudent[];
	} = $props();
</script>

{#if students.length === 0}
	<p class="text-sm text-muted-foreground">수강생이 없습니다. 수강생 탭에서 명단을 올려 주세요.</p>
{:else}
	<!-- 좁은 화면에서는 표만 가로로 스크롤한다. 키보드로 스크롤하려면 이 영역이 초점을 받아야 한다(WCAG 2.1.1) -->
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		role="region"
		aria-label="참여 점수 표"
		tabindex="0"
		class="relative min-w-0 overflow-x-auto rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
	>
		<table class="w-full min-w-[44rem] border-collapse text-sm">
			<thead>
				<tr class="border-b border-border bg-muted/50 text-left">
					<th scope="col" class="h-11 px-3 font-medium whitespace-nowrap">학번</th>
					<th scope="col" class="h-11 px-3 font-medium whitespace-nowrap">이름</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">출석</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">결석</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">면제된 결석</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">참여 점수</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">오늘의 퀴즈 응답</th>
					<th scope="col" class="h-11 px-3 text-right font-medium whitespace-nowrap">응답률</th>
				</tr>
			</thead>
			<tbody class="divide-y divide-border">
				{#each students as s (s.roster_entry_id)}
					<tr class="h-11">
						<td class="h-11 px-3 whitespace-nowrap tabular-nums">{s.student_no}</td>
						<td class="h-11 px-3 whitespace-nowrap">{s.name}</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">{s.attended} / {started}</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">{s.absent}</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">{s.exempted}</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">
							{#if s.score === null}
								<span aria-hidden="true">-</span><span class="sr-only">미산정</span>
							{:else}
								{s.score}점
							{/if}
						</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">
							{#if dailyOpened === 0}
								<span aria-hidden="true">-</span><span class="sr-only">미산정</span>
							{:else}
								{s.daily_answered} / {dailyOpened}
							{/if}
						</td>
						<td class="h-11 px-3 text-right whitespace-nowrap tabular-nums">
							{#if s.daily_rate === null}
								<span aria-hidden="true">-</span><span class="sr-only">미산정</span>
							{:else}
								{s.daily_rate}%
							{/if}
						</td>
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
{/if}
