<script lang="ts">
	import { untrack } from 'svelte';
	import { ApiError, setAbsenceExemption } from '#lib/api.js';
	import Icon from './Icon.svelte';

	// 008 T029: 강좌 설정 탭의 결석 자동 면제 횟수 카드(AC24~AC26, AC34).
	// AttendanceSettings와 같은 구조로 0~100 정수를 엄격 검증한다. 보관된 강좌에서도 보고 바꿀 수 있다.
	// 390px 리눅스 폰트 환경에서 가로 넘침이 없도록 카드·폼·입력에 min-w-0 / w-full을 건다.
	let {
		classroomId,
		limit,
		archived = false
	}: {
		classroomId: number;
		limit: number | undefined;
		archived?: boolean;
	} = $props();

	const BAD_LIMIT = '0 이상 100 이하의 정수로 입력해 주세요.';
	const NETWORK = '저장하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const uid = $props.id();

	let saved = $state(untrack(() => limit ?? 2));
	let draft = $state(untrack(() => String(limit ?? 2)));
	let busy = $state(false);
	let fieldError = $state<string | null>(null);
	let notice = $state<{ ok: boolean; text: string } | null>(null);

	let lastProp = untrack(() => limit ?? 2);
	$effect(() => {
		const next = limit ?? 2;
		untrack(() => {
			if (next === lastProp || busy) return;
			lastProp = next;
			saved = next;
			draft = String(next);
			fieldError = null;
		});
	});

	function parseLimit(raw: string): number | null {
		const trimmed = raw.trim();
		if (!/^\d+$/.test(trimmed)) return null;
		const parsed = Number(trimmed);
		if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100) return null;
		return parsed;
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (busy) return;
		notice = null;
		const parsed = parseLimit(draft);
		if (parsed === null) {
			fieldError = BAD_LIMIT;
			return;
		}
		fieldError = null;
		busy = true;
		try {
			saved = await setAbsenceExemption(classroomId, parsed);
			draft = String(saved);
			notice = { ok: true, text: '저장했습니다.' };
		} catch (e) {
			if (e instanceof ApiError && e.status === 422) {
				fieldError = e.message;
			} else {
				draft = String(saved);
				notice = { ok: false, text: e instanceof ApiError && e.status < 500 ? e.message : NETWORK };
			}
		} finally {
			busy = false;
		}
	}
</script>

<section class="card min-w-0 gap-3 py-5" aria-labelledby="{uid}-title">
	<div class="card-header min-w-0">
		<h2 id="{uid}-title" class="card-title">결석 자동 면제 횟수</h2>
		<p class="text-sm text-muted-foreground">
			{#if archived}
				보관된 강좌입니다. 값을 바꾸면 이 강좌의 참여 점수와 이후 받는 CSV, 새 학기 복제에 반영됩니다.
			{:else}
				결석 수에서 이 횟수만큼은 참여 점수에서 결석으로 치지 않습니다. 이미 지난 회차에도 적용됩니다.
			{/if}
		</p>
	</div>
	<div class="card-content min-w-0">
		<form class="flex min-w-0 flex-col gap-3" onsubmit={submit} novalidate>
			<div class="flex min-w-0 flex-col gap-2">
				<label for="{uid}-input" class="label">면제 횟수 (0~100)</label>
				<div class="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
					<input
						id="{uid}-input"
						type="text"
						inputmode="numeric"
						class="input min-h-11 w-full min-w-0 flex-1"
						bind:value={draft}
						oninput={() => {
							fieldError = null;
							notice = null;
						}}
						aria-invalid={fieldError ? 'true' : undefined}
						aria-describedby={fieldError ? `${uid}-error` : undefined}
					/>
					<button type="submit" class="btn btn-outline min-h-11 shrink-0" disabled={busy}>
						{busy ? '저장하는 중…' : '저장'}
					</button>
				</div>
				{#if fieldError}
					<p id="{uid}-error" role="alert" class="flex items-start gap-1.5 text-sm font-medium text-destructive-strong">
						<Icon name="warning-circle" class="mt-0.5 size-4 shrink-0" />{fieldError}
					</p>
				{/if}
			</div>
			<div role="status" class="text-sm empty:hidden">
				{#if busy}
					<p class="text-muted-foreground">저장하는 중…</p>
				{:else if notice}
					<p class="flex items-center gap-1 {notice.ok ? 'text-success-text' : 'text-destructive-strong'}">
						<Icon name={notice.ok ? 'check' : 'warning-circle'} class="size-4 shrink-0" />{notice.text}
					</p>
				{/if}
			</div>
		</form>
	</div>
</section>
