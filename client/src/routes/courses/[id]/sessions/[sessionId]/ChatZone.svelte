<script lang="ts">
	import type { ClassSession } from '#lib/api.js';
	import IdentityLookupCard from '#lib/components/IdentityLookupCard.svelte';
	import LookupHistory from '#lib/components/LookupHistory.svelte';

	// 채팅 기록과 작성자 확인 구역(004). 작성자 확인은 이 회차의 글에서, 조회 기록은 강좌 전체(004 AC28)이며 확인할 때마다 다시 받는다.
	let { classroomId, session }: { classroomId: number; session: ClassSession } = $props();
	let version = $state(0);
</script>

<section class="flex flex-col gap-4" aria-labelledby="zone-chat">
	<h2 id="zone-chat" class="text-2xl font-semibold tracking-tight">채팅 기록과 작성자 확인</h2>
	<IdentityLookupCard {classroomId} {session} onAttempted={() => (version += 1)} />
	<LookupHistory {classroomId} {version} />
</section>
