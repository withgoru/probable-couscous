<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { ApiError, type QuizInput } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import type { Quiz, QuizKind } from '#lib/quiz.js';

	// 005 관리 페이지의 퀴즈 만들기·고치기 폼(AC2, AC3). 글의 정리와 검사는 서버가 한다(앞뒤 공백, 같은 선택지).
	// 거절은 서버가 준 칸(`field`)과 몇째 선택지(`index`)에 그대로 보인다. 저장에 실패해도 쓴 글은 남는다.
	let {
		quiz,
		onSave,
		onCancel
	}: {
		/** 고치기면 그 퀴즈, 만들기면 없음. */
		quiz?: Quiz;
		/** 저장. 거절하면 ApiError를 던진다. */
		onSave: (input: QuizInput) => Promise<void>;
		onCancel: () => void;
	} = $props();

	const MIN = 2;
	const MAX = 5;
	// 글자 수는 서버가 센다(정리·NFC 뒤 코드 포인트). maxlength로 자르면 붙여 넣은 긴 글이 말없이 잘려 저장된다(AC3, T015 리뷰)
	const SHORT_NOTE = '단답은 채점하지 않습니다. 답은 교수 화면에만 나열됩니다.';

	// 칸마다 고정 키를 둔다. 칸을 빼도 남은 칸의 입력 상태(포커스·글)가 섞이지 않는다
	let nextKey = 0;
	const row = (label = '') => ({ key: nextKey++, label });
	// 폼은 열릴 때 한 번 채운다(고치는 동안 바뀐 목록이 쓰던 글을 덮지 않는다)
	const initial = untrack(() => quiz);
	const firstRows =
		initial && initial.kind === 'choice' && initial.choices.length >= MIN
			? initial.choices.map((c) => row(c.label))
			: [row(), row()];
	let kind = $state<QuizKind>(initial?.kind ?? 'choice');
	let prompt = $state(initial?.prompt ?? '');
	let rows = $state(firstRows);
	let correctKey = $state<number | null>(
		initial ? (firstRows[initial.choices.findIndex((c) => c.correct)]?.key ?? null) : null
	);

	let saving = $state(false);
	// 선택지 오류는 칸 키로 기억한다. 위 칸을 빼도 오류가 다른 칸으로 옮겨 가지 않는다(T015 리뷰)
	type Problem = { field: string | null; key: number | null; message: string };
	let problem = $state<Problem | null>(null);
	let promptBox = $state<HTMLTextAreaElement | null>(null);
	let form = $state<HTMLFormElement | null>(null);

	const uid = `quiz-form-${Math.random().toString(36).slice(2, 8)}`;
	const at = (field: string, key: number | null = null) =>
		problem && problem.field === field && problem.key === key ? problem.message : null;
	const promptError = $derived(at('prompt'));
	const correctError = $derived(at('correct'));
	// 선택지 수 오류(칸 번호 없음)는 선택지 묶음에 보인다
	const choicesError = $derived(at('choices'));
	const generalError = $derived(problem && !['prompt', 'choices', 'correct'].includes(problem.field ?? '') ? problem.message : null);

	$effect(() => {
		promptBox?.focus();
	});

	function add() {
		if (rows.length < MAX) rows.push(row());
	}

	function remove(key: number) {
		if (rows.length <= MIN) return;
		rows = rows.filter((r) => r.key !== key);
		if (correctKey === key) correctKey = null;
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (saving) return;
		saving = true;
		problem = null;
		const input: QuizInput =
			kind === 'short'
				? { kind, prompt }
				: { kind, prompt, choices: rows.map((r) => r.label), correct: correctIndex() };
		try {
			await onSave(input);
		} catch (e) {
			if (e instanceof ApiError) {
				const index = typeof e.data?.index === 'number' ? e.data.index : null;
				// 서버의 index는 보낸 선택지의 자리다. 지금 그 자리의 칸 키로 바꿔 둔다
				const key = e.field === 'choices' && index !== null ? (rows[index]?.key ?? null) : null;
				problem = { field: e.field ?? null, key, message: e.message };
			} else {
				problem = { field: null, key: null, message: '퀴즈를 저장하지 못했습니다. 네트워크 연결을 확인하고 다시 시도해 주세요.' };
			}
		} finally {
			saving = false;
		}
		if (problem) await focusProblem();
	}

	/** 거절된 칸으로 포커스를 옮긴다. 오류 글은 나타날 때 role="alert"로 읽히고, 칸에도 aria-describedby로 걸린다. */
	async function focusProblem() {
		await tick();
		const p = problem;
		if (!p || !form) return;
		const target =
			p.field === 'prompt'
				? promptBox
				: p.field === 'choices'
					? (form.querySelector<HTMLInputElement>(`[data-choice-key="${p.key}"]`) ??
						form.querySelector<HTMLInputElement>('[data-choice-key]'))
					: p.field === 'correct'
						? form.querySelector<HTMLInputElement>(`input[name="${uid}-correct"]`)
						: null;
		target?.focus();
	}

	function correctIndex(): number | null {
		const i = rows.findIndex((r) => r.key === correctKey);
		return i < 0 ? null : i;
	}
</script>

{#snippet fieldError(id: string, message: string | null)}
	{#if message}
		<p {id} role="alert" class="flex items-start gap-1.5 text-sm text-destructive-strong">
			<Icon name="warning-circle" class="mt-0.5 size-4 flex-none" />{message}
		</p>
	{/if}
{/snippet}

<form bind:this={form} aria-label={quiz ? '퀴즈 고치기' : '새 퀴즈'} class="flex flex-col gap-4 rounded-lg border border-border p-4" onsubmit={submit}>
	<!-- 라디오 묶음은 fieldset·legend(plan C14). 화살표 키로 고르는 것은 브라우저 기본 동작이다 -->
	<fieldset class="flex flex-col gap-2">
		<legend class="label mb-2">유형</legend>
		<div class="flex flex-wrap gap-x-6">
			{#each [['choice', '객관식'], ['short', '단답']] as [value, label] (value)}
				<label class="flex min-h-11 cursor-pointer items-center gap-2 font-medium">
					<input type="radio" name="{uid}-kind" class="size-5 flex-none accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" {value} bind:group={kind} />{label}
				</label>
			{/each}
		</div>
	</fieldset>

	<div class="flex flex-col gap-2">
		<label for="{uid}-prompt" class="label">문제</label>
		<textarea
			id="{uid}-prompt"
			class="textarea min-h-20"
			bind:this={promptBox}
			bind:value={prompt}
			aria-invalid={promptError ? 'true' : undefined}
			aria-describedby={promptError ? `${uid}-prompt-error` : undefined}
		></textarea>
		{@render fieldError(`${uid}-prompt-error`, promptError)}
	</div>

	{#if kind === 'choice'}
		<div class="flex flex-col gap-2">
			<span id="{uid}-choices" class="label">선택지</span>
			<ol class="flex flex-col gap-2" aria-labelledby="{uid}-choices">
				{#each rows as choice, i (choice.key)}
					{@const error = at('choices', choice.key)}
					<li class="flex flex-col gap-1">
						<div class="flex items-center gap-2">
							<input
								type="text"
								class="input min-w-0 flex-1"
								aria-label="선택지 {i + 1}"
								bind:value={choice.label}
								data-choice-key={choice.key}
								aria-invalid={error ? 'true' : undefined}
								aria-describedby={error ? `${uid}-choice-${choice.key}-error` : undefined}
							/>
							{#if rows.length > MIN}
								<button type="button" class="btn btn-ghost btn-icon flex-none" aria-label="선택지 {i + 1} 빼기" onclick={() => remove(choice.key)}>
									<Icon name="xmark" />
								</button>
							{/if}
						</div>
						{@render fieldError(`${uid}-choice-${choice.key}-error`, error)}
					</li>
				{/each}
			</ol>
			{@render fieldError(`${uid}-choices-error`, choicesError)}
			{#if rows.length < MAX}
				<button type="button" class="btn btn-outline self-start" onclick={add}><Icon name="plus" />선택지 추가</button>
			{/if}
		</div>

		<fieldset class="flex flex-col gap-2">
			<legend class="label mb-2">정답</legend>
			<div class="flex flex-col">
				{#each rows as choice, i (choice.key)}
					<!-- 긴 선택지도 라디오가 첫 줄에 붙는다. 누르는 높이는 44px 이상(C14) -->
					<label class="flex min-h-11 cursor-pointer items-start gap-2 py-2.5 font-medium">
						<input type="radio" name="{uid}-correct" class="mt-0.5 size-5 flex-none accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" value={choice.key} bind:group={correctKey} aria-describedby={correctError ? `${uid}-correct-error` : undefined} />
						<span class="break-words break-keep">{i + 1}{choice.label.trim() ? `. ${choice.label}` : ''}</span>
					</label>
				{/each}
			</div>
			{@render fieldError(`${uid}-correct-error`, correctError)}
		</fieldset>
	{:else}
		<p class="text-sm text-muted-foreground">{SHORT_NOTE}</p>
	{/if}

	{#if generalError}
		<p role="alert" class="flex items-start gap-2 text-sm text-destructive-strong">
			<Icon name="warning-circle" class="mt-0.5 size-4 flex-none" />{generalError}
		</p>
	{/if}

	<div class="flex flex-wrap gap-2">
		<button type="submit" class="btn btn-default" disabled={saving}>{saving ? '저장하는 중…' : '저장'}</button>
		<button type="button" class="btn btn-outline" onclick={onCancel}>취소</button>
	</div>
</form>
