<script lang="ts">
	import { onMount } from 'svelte';
	import { ApiError, type Classroom } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import UnsavedDialog from '#lib/components/UnsavedDialog.svelte';
	import { unsavedGuard } from '#lib/unsavedGuard.svelte.js';

	// 새로 만들기와 복제가 같은 폼을 쓴다. 무엇을 보낼지(save)와 처음 채울 값은 부르는 쪽이 정한다
	let {
		title,
		description,
		initialName = '',
		initialSection = '',
		requireMaterials = false,
		save,
		onCreated,
		onCancel
	}: {
		title: string;
		description: string;
		initialName?: string;
		initialSection?: string;
		/** 복제 폼에서만 켜진다(011 T015, AC25). 미리 고르지 않고 선택 전에는 만들기를 막는다. */
		requireMaterials?: boolean;
		save: (input: { name: string; section_name: string | null; materials?: 'include' | 'exclude' }) => Promise<Classroom>;
		onCreated: (c: Classroom) => void | Promise<void>;
		onCancel: () => void;
	} = $props();

	// 서버의 길이 상한과 같다(강좌 이름 100자, 분반 이름 50자)
	const NAME_MAX = 100;
	const SECTION_MAX = 50;

	// 폼을 열 때마다 새로 만들어지므로(부르는 쪽이 key를 바꾼다) 처음 값만 필요하다
	// svelte-ignore state_referenced_locally
	let name = $state(initialName);
	// svelte-ignore state_referenced_locally
	let section = $state(initialSection);
	let materials = $state<'include' | 'exclude' | null>(null);
	let saving = $state(false);
	let error = $state<string | null>(null);
	let nameInput: HTMLInputElement;
	let saved = $state(false); // 저장한 뒤에는 입력이 남아 있어도 묻지 않는다

	// 처음 값에서 바뀐 입력이 있고 아직 저장하지 않았을 때만 나가기 전에 묻는다(009 오류와 예외)
	// svelte-ignore state_referenced_locally
	const guard = unsavedGuard(() => !saved && (name !== initialName || section !== initialSection || (requireMaterials && materials !== null)));

	const blank = $derived(name.trim() === '');
	const missingMaterials = $derived(requireMaterials && materials === null);
	const disabled = $derived(blank || missingMaterials || saving);
	const describedBy = $derived([blank ? 'name-hint' : null, error ? 'create-error' : null].filter(Boolean).join(' '));

	onMount(() => {
		nameInput.focus();
		if (name !== '') nameInput.select(); // 채워진 이름은 바로 고쳐 쓸 수 있게 선택해 둔다
	});

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (disabled) return;
		saving = true;
		error = null;
		try {
			const payload: { name: string; section_name: string | null; materials?: 'include' | 'exclude' } = {
				name: name.trim(),
				section_name: section.trim() === '' ? null : section.trim()
			};
			if (requireMaterials && materials !== null) payload.materials = materials;
			const created = await save(payload);
			saved = true;
			await onCreated(created);
		} catch (e) {
			// 서버가 준 안내(ApiError)는 그대로, 연결 문제는 해결 방법과 함께 알려 준다
			error =
				e instanceof ApiError
					? e.message
					: '강좌를 만들지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.';
		} finally {
			saving = false;
		}
	}
</script>

<form id="create-form" class="card" onsubmit={submit}>
	<div class="card-header">
		<h2 class="card-title">{title}</h2>
		<p class="card-description">{description}</p>
	</div>
	<div class="card-content grid grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-4">
		<div class="flex flex-col gap-2">
			<label for="classroom-name" class="label">강좌 이름</label>
			<input
				id="classroom-name"
				type="text"
				class="input"
				bind:this={nameInput}
				bind:value={name}
				maxlength={NAME_MAX}
				placeholder="강좌 이름을 입력하세요"
				aria-describedby={describedBy || undefined}
			/>
			{#if blank}
				<!-- 만들기를 누를 수 없는 이유. 입력 칸과 연결해 읽어 주는 도구도 전달한다 -->
				<p id="name-hint" class="text-sm text-muted-foreground">강좌 이름을 입력해 주세요.</p>
			{/if}
		</div>
		<div class="flex flex-col gap-2">
			<label for="classroom-section" class="label">분반 이름 (선택)</label>
			<input
				id="classroom-section"
				type="text"
				class="input"
				bind:value={section}
				maxlength={SECTION_MAX}
				placeholder="예: 월수반"
			/>
		</div>
	</div>
	{#if requireMaterials}
		<fieldset class="card-content flex flex-col gap-2 pt-0" aria-describedby={missingMaterials ? 'materials-hint' : undefined}>
			<legend class="label mb-1">복제할 자료</legend>
			<label class="flex min-h-11 items-center gap-2 text-sm">
				<input type="radio" name="materials" value="exclude" class="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" bind:group={materials} />
				자료 제외(템플릿만)
			</label>
			<label class="flex min-h-11 items-center gap-2 text-sm">
				<input type="radio" name="materials" value="include" class="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" bind:group={materials} />
				자료 포함(전체 복사한 뒤 수정)
			</label>
			{#if missingMaterials}
				<p id="materials-hint" class="text-sm text-muted-foreground">복제할 자료 포함 여부를 골라 주세요.</p>
			{/if}
		</fieldset>
	{/if}
	{#if error}
		<p id="create-error" role="alert" class="card-content flex items-start gap-2 text-sm text-destructive-strong">
			<Icon name="warning-circle" class="size-4 mt-0.5" />{error}
		</p>
	{/if}
	<div class="card-footer">
		<button type="submit" class="btn btn-default" {disabled} aria-describedby={missingMaterials ? 'materials-hint' : undefined}>
			{saving ? '만드는 중…' : '만들기'}
		</button>
		<button type="button" class="btn btn-outline" onclick={onCancel}>취소</button>
	</div>
</form>
<UnsavedDialog {guard} />
