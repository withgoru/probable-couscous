<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import DeckSection from '#lib/components/DeckSection.svelte';
	import SessionPdfCard from '#lib/components/SessionPdfCard.svelte';

	// 자료 구역(AC25): 슬라이드 묶음, 슬라이드 PDF, 보충 자료. 동작은 002 그대로다.
	let {
		classroomId,
		session,
		archived,
		onChanged
	}: { classroomId: number; session: ClassSession; archived: boolean; onChanged: () => void | Promise<void> } = $props();
</script>

<section class="flex flex-col gap-3" aria-labelledby="zone-materials">
	<h2 id="zone-materials" class="text-2xl font-semibold tracking-tight">자료</h2>
	<p class="text-sm text-muted-foreground">올리거나 바꾸면 바로 저장됩니다.</p>
	<DeckSection {classroomId} {session} {onChanged} />
	<!-- 준비 요약의 PDF 줄이 오는 자리(002 AC51) -->
	<div id="zone-pdf" tabindex="-1" class="card rounded-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none">
		<div class="card-content">
			<SessionPdfCard {classroomId} sessionId={session.id} sessionStatus={session.status} title={session.title} editable={!archived} initialPdf={session.pdf ?? null} {onChanged} />
		</div>
	</div>
</section>
