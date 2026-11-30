<script lang="ts">
	import { ApiError, downloadAttendanceCsv } from '#lib/api.js';
	import Icon from './Icon.svelte';

	// 관리 페이지의 출석부 내려받기(003 AC24, T025). 강좌 전체를 CSV 하나로 받는다(회차와 상관없다).
	// 받아서 저장하는 방식이라(링크가 아니라) 실패하면 이유를 이 자리에 보인다. 보관된 강좌도 받는다(정리 전에 받아 둔다).
	let { classroomId }: { classroomId: number } = $props();

	// 브라우저(사파리, 일부 파이어폭스)는 누른 뒤에 파일 주소를 읽는다. 바로 치우면 빈 파일이 되므로 넉넉히 기다린다
	const REVOKE_AFTER_MS = 30_000;

	type Notice = { ok: boolean; title: string; hint?: string };
	let busy = $state(false);
	let notice = $state<Notice | null>(null);

	/** 받은 파일을 브라우저의 내려받기로 넘긴다. 임시 링크는 바로 치우고 파일 주소는 나중에 치운다. */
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
			const { blob, fileName } = await downloadAttendanceCsv(classroomId);
			save(blob, fileName);
			// 저장 창에서 취소했는지는 알 수 없으니, 받은 것까지만 말한다
			notice = { ok: true, title: '출석부 파일을 받았습니다.', hint: '내려받기 폴더를 확인해 주세요.' };
		} catch (e) {
			if (e instanceof ApiError)
				notice = { ok: false, title: e.message, hint: e.status >= 500 ? '잠시 뒤 다시 눌러 주세요.' : undefined };
			else
				notice = {
					ok: false,
					title: '출석부를 내려받지 못했습니다.',
					hint: '네트워크 연결을 확인하고 다시 눌러 주세요.'
				};
		} finally {
			busy = false;
		}
	}
</script>

<section class="card gap-3 py-5" aria-labelledby="attendance-book-title">
	<div class="card-header">
		<h2 id="attendance-book-title" class="card-title">출석부</h2>
		<p class="text-sm text-muted-foreground">
			학생마다 한 줄로 받습니다(학번, 이름, 시작한 회차별 출석/결석, 출석 횟수). 엑셀에서 열 수 있습니다. 이메일은
			넣지 않습니다.
		</p>
	</div>
	<div class="card-content flex flex-col gap-3">
		<button
			type="button"
			class="btn btn-outline self-start aria-disabled:opacity-50"
			aria-disabled={busy}
			aria-busy={busy}
			onclick={download}
		>
			<Icon name="download" class="size-4" />출석부 내려받기(CSV)
		</button>
		<!-- 자리는 늘 두고 글만 넣는다(받는 중도 여기서 알린다) -->
		<div role="status" class="text-sm">
			{#if busy}
				<p class="text-muted-foreground">내려받는 중…</p>
			{:else if notice}
				<p class="flex flex-wrap items-center gap-1" data-tone={notice.ok ? 'success' : 'error'}>
					<Icon
						name={notice.ok ? 'check' : 'warning-circle'}
						class="size-4 {notice.ok ? 'text-success-text' : 'text-destructive-strong'}"
					/>
					<span class={notice.ok ? 'text-success-text' : 'text-destructive-strong'}>{notice.title}</span>
					{#if notice.hint}<span class="text-muted-foreground">{notice.hint}</span>{/if}
				</p>
			{/if}
		</div>
	</div>
</section>
