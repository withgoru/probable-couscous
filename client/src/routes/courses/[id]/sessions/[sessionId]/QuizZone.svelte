<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import QuizCard from '#lib/components/QuizCard.svelte';

	// 퀴즈 구역(005). 구역 제목은 카드의 제목(h2 "퀴즈")이 맡는다.
	let {
		classroomId,
		session,
		archived,
		onChanged
	}: { classroomId: number; session: ClassSession; archived: boolean; onChanged: () => void | Promise<void> } = $props();
</script>

<QuizCard {classroomId} {session} {archived} {onChanged} />
