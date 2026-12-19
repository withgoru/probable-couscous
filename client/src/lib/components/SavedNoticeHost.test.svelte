<script lang="ts">
	import SavedNotice from './SavedNotice.svelte';
	let notice = $state<{ show(): void; clear(): void } | null>(null);
</script>

<div data-testid="host">
	<button type="button" onclick={() => notice?.show()}>show</button>
	<button type="button" onclick={() => notice?.clear()}>clear</button>
	<SavedNotice bind:this={notice} />
</div>
