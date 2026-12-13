<script lang="ts">
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import type { UnsavedGuard } from '#lib/unsavedGuard.svelte.js';

	// 저장하지 않은 입력이 있는 폼에서 이동하려 할 때 묻는 창. `unsavedGuard`가 막아 둔 이동을 이어 가거나(나가기) 접는다(취소).
	// 초점은 취소에 있다(Enter를 잘못 눌러도 입력이 사라지지 않게, ConfirmDialog의 기본).
	let { guard }: { guard: Pick<UnsavedGuard, 'pending' | 'stay' | 'leave'> } = $props();

	async function leave() {
		try {
			await guard.leave();
		} catch {
			// 이동하지 못하면(내려받기 실패 등) 창을 닫고 화면에 그대로 둔다. 입력은 남아 있어 다시 시도할 수 있다
		}
		return null;
	}
</script>

{#if guard.pending}
	<ConfirmDialog
		title="입력한 내용이 사라집니다. 나갈까요?"
		description="저장하지 않은 입력은 나가면 되돌릴 수 없습니다."
		confirmLabel="나가기"
		busyLabel="이동하는 중…"
		tone="default"
		onConfirm={leave}
		onDone={() => {}}
		onCancel={() => guard.stay()}
	/>
{/if}
