<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, createSession, type ClassSession } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import UnsavedDialog from '#lib/components/UnsavedDialog.svelte';
	import { unsavedGuard } from '#lib/unsavedGuard.svelte.js';

	// 새 회차 이름 폼(009 T011, 002 AC2). 회차 탭과 옛 관리 페이지의 SessionPicker가 함께 쓴다.
	// 만든 뒤에는 onCreated가 목록을 다시 받는다. 입력 중 나가려 하면 묻는다(protect를 끄면 묻지 않는다).
	let {
		classroomId,
		onCreated,
		onCancel,
		protect = true
	}: {
		classroomId: number;
		onCreated: (created: ClassSession) => void | Promise<void>;
		onCancel: () => void;
		protect?: boolean;
	} = $props();

	const TITLE_MAX = 40; // 서버의 회차 이름 상한과 같다

	let title = $state('');
	let saving = $state(false);
	let done = $state(false);
	let error = $state<string | null>(null);
	let input = $state<HTMLInputElement | null>(null);
	const blank = $derived(title.trim() === '');

	const guard = unsavedGuard(() => protect && !done && title.trim() !== '');

	$effect(() => {
		tick().then(() => input?.focus());
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (blank || saving) return;
		saving = true;
		error = null;
		try {
			const created = await createSession(classroomId, title.trim());
			done = true;
			await onCreated(created);
		} catch (e) {
			error =
				e instanceof ApiError ? e.message : '회차를 저장하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.';
		} finally {
			saving = false;
		}
	}
</script>

<form class="card" onsubmit={submit}>
	<div class="card-content flex flex-col gap-2">
		<label for="session-title" class="label">회차 이름</label>
		<input
			id="session-title"
			type="text"
			class="input"
			bind:this={input}
			bind:value={title}
			maxlength={TITLE_MAX}
			placeholder="예: 3주차 1회차"
			aria-describedby={[blank ? 'session-title-hint' : null, error ? 'session-title-error' : null]
				.filter(Boolean)
				.join(' ') || undefined}
		/>
		{#if blank}
			<p id="session-title-hint" class="text-sm text-muted-foreground">회차 이름을 입력해 주세요.</p>
		{/if}
		{#if error}<div id="session-title-error"><ErrorNotice title={error} /></div>{/if}
		<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
			<button type="button" class="btn btn-outline" disabled={saving} onclick={onCancel}>취소</button>
			<button type="submit" class="btn btn-default" disabled={blank || saving}>{saving ? '만드는 중…' : '만들기'}</button>
		</div>
	</div>
</form>

<UnsavedDialog {guard} />
