<script lang="ts">
	import { useAssistantRoom } from '#lib/assistantRoom.js';
	import Layout from './+layout.svelte';

	let { data }: { data: { classroomId: number | null } } = $props();
</script>

{#snippet probe()}
	{@const room = useAssistantRoom()}
	<main data-testid="child">
		<h1>화면</h1>
		<p data-testid="room-status">{room.snapshot?.status ?? 'none'}:{room.classroomId}:{room.live ? 'live' : 'nolive'}</p>
	</main>
{/snippet}

<Layout {data}>{@render probe()}</Layout>
