<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import DeckSection from '#lib/components/DeckSection.svelte';

	// 자료 구역(AC25): 슬라이드 묶음, 슬라이드 PDF, 보충 자료. 동작은 002 그대로다.
	let { classroomId, session, onChanged }: { classroomId: number; session: ClassSession; onChanged: () => void | Promise<void> } = $props();
</script>

<section class="flex flex-col gap-3" aria-labelledby="zone-materials">
	<h2 id="zone-materials" class="text-2xl font-semibold tracking-tight">자료</h2>
	<DeckSection {classroomId} {session} {onChanged} />
</section>
