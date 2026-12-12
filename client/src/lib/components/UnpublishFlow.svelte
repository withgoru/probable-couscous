<script lang="ts">
	import { onMount } from 'svelte';
	import { ApiError, fetchUnpublishInfo, startUnpublish, type UnpublishInfo } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import { PROVISIONAL, UNPUBLISH } from '#lib/publishText.js';

	// 내리기 확인(006 AC22). 서버가 주는 저장소·폴더·지울 파일 수를 확인 문구 아래에 보이고, 확인하면 내리기를 시작한다.
	// 지금 내릴 수 없으면(보관, 다른 화면에서 공개 중, 공개 안 함) 창을 열지 않고 이유를 onProblem으로 알린다.
	// 진행과 결과는 부른 쪽(카드)이 시도 번호로 보인다.
	type Problem = { title: string; hint?: string };
	let {
		classroomId,
		sessionId,
		onStarted,
		onClose,
		onProblem
	}: {
		classroomId: number;
		sessionId: number;
		sessionTitle: string;
		onStarted: (attemptId: number) => void;
		onClose: () => void;
		onProblem: (problem: Problem) => void;
	} = $props();

	let info = $state<UnpublishInfo | null>(null);
	let alive = true;

	onMount(() => {
		load();
		return () => {
			alive = false; // 닫힌 뒤에 늦게 온 응답은 아무것도 부르지 않는다
		};
	});

	async function load() {
		let next: UnpublishInfo;
		try {
			next = await fetchUnpublishInfo(classroomId, sessionId);
		} catch (e) {
			if (!alive) return;
			onProblem(e instanceof ApiError ? { title: e.message } : PROVISIONAL.unpublishLoadFailed);
			onClose();
			return;
		}
		if (!alive) return;
		if (next.blocked) {
			onProblem({ title: next.blocked });
			onClose();
			return;
		}
		info = next;
	}

	async function confirmed(): Promise<Problem | null> {
		try {
			const { attempt_id } = await startUnpublish(classroomId, sessionId);
			if (alive) onStarted(attempt_id);
			return null;
		} catch (e) {
			return e instanceof ApiError ? { title: e.message } : PROVISIONAL.unpublishStartFailed;
		}
	}
</script>

{#if info}
	<ConfirmDialog
		title={UNPUBLISH.title}
		description={UNPUBLISH.confirm}
		confirmLabel={UNPUBLISH.button}
		busyLabel={PROVISIONAL.unpublishing}
		onConfirm={confirmed}
		onDone={onClose}
		onCancel={onClose}
	>
		<dl class="flex flex-col gap-1 rounded-md border bg-muted/50 p-3 text-sm">
			<div class="flex flex-wrap gap-x-2">
				<dt class="text-muted-foreground">{PROVISIONAL.unpublishDetail.repo}</dt>
				<dd class="font-mono font-medium break-all">{info.repo}</dd>
			</div>
			{#if info.folder}
				<div class="flex flex-wrap gap-x-2">
					<dt class="text-muted-foreground">{PROVISIONAL.unpublishDetail.folder}</dt>
					<dd class="font-mono font-medium break-all">{info.folder}</dd>
				</div>
			{/if}
			<div class="flex flex-wrap gap-x-2">
				<dt class="text-muted-foreground">{PROVISIONAL.unpublishDetail.files}</dt>
				<dd class="font-medium tabular-nums">최대 {info.file_count}개</dd>
			</div>
		</dl>
	</ConfirmDialog>
{/if}
