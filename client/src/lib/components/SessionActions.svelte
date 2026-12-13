<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, deleteSession, renameSession, type ClassSession } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import UnsavedDialog from '#lib/components/UnsavedDialog.svelte';
	import { unsavedGuard } from '#lib/unsavedGuard.svelte.js';

	// 회차 한 개의 이름 바꾸기와 삭제(002 AC4, 009 AC27). 삭제는 서버가 `can_delete`로 알려 주는 한 번도 시작하지 않은 회차에서만 켜진다.
	// 바꾼 뒤에는 onChanged로 목록을 다시 받게 하고, 지운 뒤에는 onDeleted로 알린다(부르는 쪽이 회차 목록으로 보낸다)
	let {
		classroomId,
		session,
		onChanged,
		onDeleted
	}: {
		classroomId: number;
		session: ClassSession;
		onChanged: () => void | Promise<void>;
		onDeleted: () => void | Promise<void>;
	} = $props();

	const TITLE_MAX = 40; // 서버의 회차 이름 상한과 같다
	const REASON = '수업을 시작한 회차는 지울 수 없습니다.';

	let renaming = $state<{ title: string } | null>(null);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let confirmingDelete = $state(false);
	let titleInput = $state<HTMLInputElement | null>(null);
	const blank = $derived(!renaming || renaming.title.trim() === '');

	// 고친 이름이 남아 있으면 나갈 때 묻는다
	const guard = unsavedGuard(() => renaming !== null && renaming.title !== session.title);

	async function open() {
		renaming = { title: session.title };
		error = null;
		await tick();
		titleInput?.focus();
		titleInput?.select();
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!renaming || blank || saving) return;
		saving = true;
		error = null;
		try {
			await renameSession(classroomId, session.id, renaming.title.trim());
			renaming = null;
			await onChanged();
		} catch (e) {
			error =
				e instanceof ApiError ? e.message : '이름을 저장하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.';
		} finally {
			saving = false;
		}
	}

	async function remove() {
		try {
			await deleteSession(classroomId, session.id);
		} catch (e) {
			return e instanceof ApiError
				? { title: e.message }
				: { title: '회차를 삭제하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
		confirmingDelete = false;
		await onChanged();
		await onDeleted();
		return null;
	}
</script>

<div class="flex flex-col gap-3">
	{#if !renaming}
		<div class="flex flex-wrap items-center gap-2">
			<button type="button" class="btn btn-outline" onclick={open}>이름 바꾸기</button>
			<button
				type="button"
				class="btn btn-outline border-destructive text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
				disabled={!session.can_delete}
				aria-describedby={session.can_delete ? undefined : `session-delete-reason-${session.id}`}
				onclick={() => (confirmingDelete = true)}>삭제</button
			>
		</div>
		{#if !session.can_delete}
			<p id="session-delete-reason-{session.id}" class="text-sm text-muted-foreground">{REASON}</p>
		{/if}
	{:else}
		<form class="card" onsubmit={submit}>
			<div class="card-content flex flex-col gap-2">
				<label for="session-title-{session.id}" class="label">회차 이름</label>
				<input
					id="session-title-{session.id}"
					type="text"
					class="input"
					bind:this={titleInput}
					bind:value={renaming.title}
					maxlength={TITLE_MAX}
					aria-describedby={[blank ? 'session-rename-hint' : null, error ? 'session-rename-error' : null].filter(Boolean).join(' ') || undefined}
				/>
				{#if blank}
					<p id="session-rename-hint" class="text-sm text-muted-foreground">회차 이름을 입력해 주세요.</p>
				{/if}
				{#if error}<div id="session-rename-error"><ErrorNotice title={error} /></div>{/if}
				<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<button type="button" class="btn btn-outline" disabled={saving} onclick={() => (renaming = null)}>취소</button>
					<button type="submit" class="btn btn-default" disabled={blank || saving}>{saving ? '저장하는 중…' : '저장'}</button>
				</div>
			</div>
		</form>
	{/if}
</div>

<UnsavedDialog {guard} />

{#if confirmingDelete}
	<ConfirmDialog
		title={`${session.title} 회차를 삭제할까요?`}
		description="올린 슬라이드도 함께 지워집니다."
		confirmLabel="삭제"
		busyLabel="삭제하는 중…"
		onConfirm={remove}
		onDone={() => (confirmingDelete = false)}
		onCancel={() => (confirmingDelete = false)}
	/>
{/if}
