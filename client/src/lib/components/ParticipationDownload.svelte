<script lang="ts">
	import { ApiError, downloadParticipationCsv } from '#lib/api.js';
	import Icon from './Icon.svelte';

	// 008 T028: 참여 점수 CSV 내려받기(AC21, AC23, AC34). AttendanceDownload와 같은 받아서 저장하기 방식이다.
	// 수강생 0명·보관된 강좌에서도 받을 수 있다.
	let { classroomId }: { classroomId: number } = $props();

	const REVOKE_AFTER_MS = 30_000;
	const NETWORK_FAILED = '내려받지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';

	type Notice = { ok: boolean; text: string };
	let busy = $state(false);
	let notice = $state<Notice | null>(null);

	function save(blob: Blob, fileName: string) {
		const url = URL.createObjectURL(blob);
		const link = document.createElement('a');
		link.href = url;
		link.download = fileName;
		link.hidden = true;
		document.body.append(link);
		try {
			link.click();
		} finally {
			link.remove();
			setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS);
		}
	}

	async function download() {
		if (busy) return;
		busy = true;
		notice = null;
		try {
			const { blob, fileName } = await downloadParticipationCsv(classroomId);
			save(blob, fileName);
			notice = { ok: true, text: '참여 점수 파일을 받았습니다. 내려받기 폴더를 확인해 주세요.' };
		} catch (e) {
			notice = {
				ok: false,
				text: e instanceof ApiError && e.status < 500 ? e.message : NETWORK_FAILED
			};
		} finally {
			busy = false;
		}
	}
</script>

<div class="flex min-w-0 flex-col items-start gap-2">
	<button
		type="button"
		class="btn btn-outline min-h-11 aria-disabled:opacity-50"
		aria-disabled={busy}
		aria-busy={busy}
		onclick={download}
	>
		<Icon name="download" class="size-4" />참여 점수 CSV 내려받기
	</button>
	<div role="status" class="text-sm empty:hidden">
		{#if busy}
			<p class="text-muted-foreground">내려받는 중…</p>
		{:else if notice}
			<p class="flex flex-wrap items-center gap-1" data-tone={notice.ok ? 'success' : 'error'}>
				<Icon
					name={notice.ok ? 'check' : 'warning-circle'}
					class="size-4 {notice.ok ? 'text-success-text' : 'text-destructive-strong'}"
				/>
				<span class={notice.ok ? 'text-success-text' : 'text-destructive-strong'}>{notice.text}</span>
			</p>
		{/if}
	</div>
</div>
