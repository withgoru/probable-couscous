<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { ApiError, addChatWord, fetchChatWords, removeChatWord, type ChatWord } from '#lib/api.js';
	import { chatLength } from '#lib/chat.js';
	import Icon from './Icon.svelte';

	// 강좌 설정 탭의 채팅 금칙어(007 AC14, T014). 교수 전용. 낱말을 추가·삭제하면 진행 중인 수업에도 바로 적용된다(AC17).
	// - 서버가 정한 규칙(2~50자, 중복, 100개, 보관된 강좌)의 문구는 서버 것을 그대로 보인다. 2~50자는 서버와 같은 규칙으로 먼저 걸러 요청을 아낀다.
	// - 낱말이 거절돼도 입력은 남는다(C12). 알림 자리(status, alert)는 늘 두고 글만 바꾼다(낭독).
	// - 보관된 강좌는 목록만 보인다(서버도 쓰기를 409로 거절한다).
	let { classroomId, archived = false }: { classroomId: number; archived?: boolean } = $props();
	const uid = $props.id();

	const MAX_WORDS = 100;
	const BAD_LENGTH = '금칙어는 2~50자로 입력해 주세요.';
	const LOAD_FAILED = '금칙어 목록을 불러오지 못했습니다. 네트워크 연결을 확인하고 다시 불러와 주세요.';
	const ADD_FAILED = '추가하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const REMOVE_FAILED = '삭제하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';

	let words = $state<ChatWord[] | null>(null);
	let loadError = $state(false);
	let text = $state('');
	let error = $state('');
	let notice = $state('');
	let busy = $state(false);
	let input = $state<HTMLInputElement | null>(null);

	async function load() {
		loadError = false;
		try {
			words = await fetchChatWords(classroomId);
		} catch {
			loadError = true;
		}
	}
	onMount(load);

	// 같은 안내가 다시 나도 알림 자리가 바뀌어야 다시 읽힌다. 한 번 비우고 채운다
	async function show(kind: 'error' | 'notice', message: string) {
		if (kind === 'error') {
			error = '';
			notice = '';
			await tick();
			error = message;
		} else {
			error = '';
			notice = '';
			await tick();
			notice = message;
		}
	}
	const failure = (e: unknown, fallback: string) => (e instanceof ApiError && e.status < 500 ? e.message : fallback);

	function onInput() {
		error = '';
		notice = '';
	}

	async function add(event: SubmitEvent) {
		event.preventDefault();
		if (busy || archived) return;
		const length = chatLength(text);
		if (length < 2 || length > 50) return void show('error', BAD_LENGTH);
		busy = true;
		try {
			const added = await addChatWord(classroomId, text.trim());
			words = [...(words ?? []), added];
			text = '';
			await show('notice', '금칙어를 추가했습니다.');
		} catch (e) {
			await show('error', failure(e, ADD_FAILED));
		} finally {
			busy = false;
			input?.focus();
		}
	}

	async function remove(word: ChatWord) {
		if (busy || archived) return;
		busy = true;
		try {
			await removeChatWord(classroomId, word.id);
			words = (words ?? []).filter((w) => w.id !== word.id);
			await show('notice', '금칙어를 삭제했습니다.');
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				words = (words ?? []).filter((w) => w.id !== word.id); // 이미 지워졌다
				await show('notice', '이미 삭제된 금칙어입니다.');
			} else {
				await show('error', failure(e, REMOVE_FAILED));
			}
		} finally {
			busy = false;
			await tick();
			input?.focus(); // 누른 버튼이 사라지므로 초점을 입력으로 옮긴다(C14)
		}
	}
</script>

<section class="card min-w-0 gap-3 py-5" aria-labelledby="{uid}-title">
	<div class="card-header">
		<h2 id="{uid}-title" class="card-title">채팅 금칙어</h2>
		<p class="text-sm text-muted-foreground">
			학생이 보내는 글에 이 낱말이 들어 있으면 보내지지 않습니다. 대소문자는 구분하지 않고, 추가·삭제는 진행 중인 수업에도 바로 적용됩니다.
			이미 보낸 글에는 적용하지 않습니다.
		</p>
	</div>
	<div class="card-content flex min-w-0 flex-col gap-3">
		{#if !archived}
			<form onsubmit={add} class="flex min-w-0 flex-col gap-1.5" novalidate>
				<div class="flex min-w-0 gap-2">
					<label for="{uid}-word" class="sr-only">금칙어</label>
					<input
						id="{uid}-word"
						type="text"
						bind:this={input}
						bind:value={text}
						oninput={onInput}
						autocomplete="off"
						placeholder="낱말 (2~50자)"
						aria-invalid={error ? 'true' : undefined}
						aria-describedby="{uid}-hint {uid}-error"
						class="h-11 w-full min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-destructive-strong"
					/>
					<button type="submit" class="btn btn-default shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-60" aria-disabled={busy || undefined}>
						<Icon name="plus" />추가
					</button>
				</div>
				<p id="{uid}-hint" class="text-xs text-muted-foreground">앞뒤 공백은 빼고, 2자 이상 50자 이하로 씁니다. 강좌마다 최대 {MAX_WORDS}개입니다.</p>
				<!-- role="alert"가 아니라 aria-live: 설정 탭에는 다른 알림 자리도 있고 이 자리는 늘 비어 있다 -->
				<p id="{uid}-error" data-words-error aria-live="assertive" class="flex items-center gap-1 text-sm font-medium text-destructive-strong empty:hidden">{error}</p>
			</form>
		{:else}
			<p class="flex items-center gap-1.5 text-sm text-muted-foreground"><Icon name="lock" class="size-4" />보관된 강좌라 목록만 볼 수 있습니다.</p>
		{/if}
		<div role="status" class="text-sm text-success-text empty:hidden">{notice}</div>

		{#if loadError}
			<div class="flex flex-wrap items-center gap-3">
				<p role="alert" class="flex items-center gap-1 text-sm font-medium text-destructive-strong"><Icon name="warning-circle" class="size-4" />{LOAD_FAILED}</p>
				<button type="button" class="btn btn-outline" onclick={load}><Icon name="refresh" />다시 불러오기</button>
			</div>
		{:else if words === null}
			<p class="text-sm text-muted-foreground">불러오는 중…</p>
		{:else}
			<p class="text-sm font-medium tabular-nums" data-count>{words.length}/{MAX_WORDS}</p>
			{#if words.length === 0}
				<p class="text-sm text-muted-foreground">등록된 금칙어가 없습니다.</p>
			{/if}
			<ul aria-label="등록된 금칙어" class="flex flex-col gap-1.5">
				{#each words as w (w.id)}
					<li class="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border px-3 py-1">
						<span class="min-w-0 flex-1 break-words break-all">{w.word}</span>
						{#if !archived}
							<button
								type="button"
								class="btn btn-ghost shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-60"
								aria-label={`삭제: ${w.word}`}
								aria-disabled={busy || undefined}
								onclick={() => remove(w)}><Icon name="xmark" class="size-4" />삭제</button
							>
						{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</section>
