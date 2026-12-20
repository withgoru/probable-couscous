<script lang="ts">
	import { invalidate } from '$app/navigation';
	import type { Classroom } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import UnarchiveDialog, { EXPIRED } from '#lib/components/UnarchiveDialog.svelte';
	import { tick } from 'svelte';

	// 보관된 강좌 화면 위의 배너(009 AC17). 보관된 강좌는 기록만 볼 수 있고, 보관 후 6개월 안이면 다시 열 수 있다(001 AC52, AC53).
	// 다시 열면 강좌 정보를 다시 받아(app:sessions) 배너와 꺼진 쓰기 버튼이 함께 사라진다.
	let { classroom }: { classroom: Classroom } = $props();

	let asking = $state(false);
	let opener = $state<HTMLButtonElement | null>(null);

	async function done() {
		asking = false;
		await invalidate('app:sessions');
	}
	async function cancel() {
		asking = false;
		await tick();
		opener?.focus();
	}
</script>

{#if classroom.status === 'archived'}
	<div class="mx-auto max-w-5xl px-6 pt-4 sm:px-8">
		<div role="status" class="alert alert-info">
			<Icon name="lock" />
			<div class="flex flex-wrap items-center justify-between gap-3">
				<div class="flex flex-col gap-0.5">
					<div class="alert-title">보관된 강좌입니다. 기록만 볼 수 있습니다.</div>
					{#if classroom.can_unarchive === false}<div class="text-sm">{EXPIRED}</div>{/if}
				</div>
				{#if classroom.can_unarchive === true}
					<button bind:this={opener} type="button" class="btn btn-outline" aria-haspopup="dialog" onclick={() => (asking = true)}>다시 열기</button>
				{/if}
			</div>
		</div>
	</div>
	{#if asking}
		<UnarchiveDialog {classroom} onDone={done} onCancel={cancel} />
	{/if}
{/if}
