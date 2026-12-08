<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { ApiError, runQuiz } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import OpenQuiz from '#lib/components/OpenQuiz.svelte';
	import QuizStateBadge from '#lib/components/QuizStateBadge.svelte';
	import type { ProfessorQuizLive, Quiz } from '#lib/quiz.js';

	// 005 교수 수업 화면의 퀴즈 탭(AC7~AC10). 목록은 수업 연결이 준 값(`live`·`quiz.list`·`quiz.tally`)을 그대로 그린다.
	// 열기는 확인 없이 바로, 마감은 확인 창을 거친다. 결과는 서버가 `quiz.list`로 알려 목록이 바뀐다
	let {
		classroomId,
		sessionId,
		quiz,
		offline,
		onChanged
	}: {
		classroomId: number;
		sessionId: number;
		/** 없으면(이전 서버, 받는 중) 빈 목록으로 본다. */
		quiz: ProfessorQuizLive | undefined;
		/** 연결이 끊겼다. 버튼은 `offline-notice`(페이지의 연결 안내)를 가리킨다(004와 같음). */
		offline: boolean;
		/** 서버가 거절했다. 그 사이 바뀐 상태를 다시 받는다. */
		onChanged: () => void;
	} = $props();

	const KIND = { choice: '객관식', short: '단답' } as const;
	const EMPTY = '이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.';
	const OTHER_OPEN = '열린 퀴즈를 먼저 마감해 주세요.'; // AC8, 서버의 409 문구와 같다

	const quizzes = $derived<Quiz[]>(quiz?.quizzes ?? []);
	const anyOpen = $derived(quizzes.some((q) => q.state === 'open'));
	const anyReady = $derived(quizzes.some((q) => q.state === 'ready'));

	let opening = $state<number | null>(null);
	/** 서버가 연 퀴즈. 목록(`quiz.list`)이 열림으로 바뀔 때까지 여는 중으로 보고 다른 열기를 막는다(늦은 알림 사이의 409).
	 *  바뀌면 그 줄의 마감으로 초점을 옮긴다. 목록이 끝내 오지 않아도 다시 연결하면 수업 상태를 통째로 받아 풀린다. */
	let opened = $state<number | null>(null);
	/** `otherOpen`: 열린 퀴즈 때문에 거절됐다. 다시 받은 목록에 열린 퀴즈가 보였다가(`seen`) 없어지면(마감) 안내를 걷는다.
	 *  거절 직후의 목록은 아직 그 퀴즈를 모를 수 있어 처음부터 '열린 퀴즈 없음'으로 걷지 않는다. */
	let problem = $state<{ title: string; hint?: string; otherOpen?: { seen: boolean } } | null>(null);
	let list = $state<HTMLOListElement>();
	/** 마감 확인 창을 연 퀴즈. 창을 연 때 정한다. */
	let confirming = $state<number | null>(null);
	/** 서버가 마감한 퀴즈. 목록이 마감으로 바뀔 때까지 마감하는 중으로 둔다(늦은 알림 사이의 두 번째 마감 창). */
	let closingId = $state<number | null>(null);
	const stateOf = (id: number) => quizzes.find((q) => q.id === id)?.state;

	/** 누른 버튼이 사라지거나 창이 닫히면 초점이 body로 빠진다. 그 줄의 마감(없으면 줄)으로 옮긴다.
	 *  그 사이 교수가 다른 곳(채팅, 수업 끝내기 등)으로 옮긴 초점은 가져오지 않는다. */
	function focusQuiz(id: number) {
		tick().then(() => {
			const here = document.activeElement;
			const row = list?.querySelector<HTMLElement>(`[data-quiz="${id}"]`);
			if (here && here !== document.body && !row?.contains(here)) return;
			(row?.querySelector<HTMLElement>('[data-action="close"]') ?? row)?.focus();
		});
	}

	function dismiss() {
		const id = confirming;
		confirming = null;
		if (id !== null) focusQuiz(id);
	}

	/** 마지막으로 마감에 성공한 퀴즈. 앞 퀴즈의 늦은 응답이 다음 퀴즈의 확인 창을 닫지 않게 한다. */
	let succeeded: number | null = null;
	async function close() {
		const id = confirming;
		if (id === null) return null;
		try {
			await runQuiz(classroomId, sessionId, id, 'close');
		} catch (e) {
			if (stateOf(id) !== 'closed') {
				if (e instanceof ApiError && e.status < 500) {
					onChanged();
					return { title: e.message };
				}
				return { title: '퀴즈를 마감하지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
			}
		}
		closingId = id;
		succeeded = id;
		return null;
	}

	// 초점이 마감에 있는데 다른 곳에서 마감됐으면(다른 기기, 수업 종료) 버튼이 사라지기 전에 알아 두고 줄로 옮긴다
	$effect.pre(() => {
		for (const q of quizzes) q.state; // 목록이 바뀔 때마다 본다
		untrack(() => {
			const button = document.activeElement?.closest<HTMLElement>('[data-action="close"]');
			const row = button && list?.contains(button) ? button.closest<HTMLElement>('[data-quiz]') : null;
			if (!row) return;
			const id = Number(row.dataset.quiz);
			if (stateOf(id) !== 'open') focusQuiz(id);
		});
	});

	// 마감이 목록에 반영되면 마감 버튼이 사라진다. 그 줄로 초점을 옮긴다
	$effect(() => {
		if (closingId === null || stateOf(closingId) === 'open') return;
		const id = closingId;
		closingId = null;
		focusQuiz(id);
	});

	// 확인 창을 연 사이 다른 곳에서 마감됐다(다른 기기, 수업 종료)
	$effect(() => {
		if (confirming !== null && stateOf(confirming) !== 'open') dismiss();
	});

	const blocked = $derived(offline || anyOpen || opening !== null || opened !== null);
	const describedBy = (...ids: (string | false)[]) => ids.filter(Boolean).join(' ') || undefined;

	async function open(target: Quiz) {
		if (blocked) return;
		opening = target.id;
		problem = null;
		try {
			await runQuiz(classroomId, sessionId, target.id, 'open');
			opened = target.id;
		} catch (e) {
			if (quizzes.find((q) => q.id === target.id)?.state === 'open') {
				opened = target.id; // 서버는 열었고 응답만 끊겼다(목록이 먼저 왔다)
			} else if (e instanceof ApiError && e.status < 500) {
				problem = { title: e.message, otherOpen: e.status === 409 && e.message === OTHER_OPEN ? { seen: false } : undefined };
				onChanged(); // 그 사이 다른 퀴즈가 열렸거나, 지워졌거나, 수업이 끝났다
			} else {
				problem = { title: '퀴즈를 열지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
			}
		} finally {
			opening = null;
		}
	}

	// 열기가 사라지면 초점이 body로 빠진다. 연 퀴즈의 마감으로 옮긴다(응답과 목록 중 무엇이 먼저 와도)
	$effect(() => {
		if (opened === null) return;
		const target = quizzes.find((q) => q.id === opened);
		if (!target) {
			opened = null;
			return;
		}
		if (target.state === 'ready') return;
		const id = opened;
		opened = null;
		focusQuiz(id);
	});

	$effect(() => {
		const other = problem?.otherOpen;
		if (!other) return;
		if (anyOpen) other.seen = true;
		else if (other.seen) problem = null;
	});
</script>

<div class="flex flex-col gap-3">
	<h2 class="sr-only">퀴즈</h2>
	{#if problem}<ErrorNotice title={problem.title} hint={problem.hint} />{/if}
	{#if quizzes.length === 0}
		<p class="text-sm text-muted-foreground">{EMPTY}</p>
	{:else}
		{#if anyOpen && anyReady}
			<p id="quiz-other-open" class="text-sm text-muted-foreground">{OTHER_OPEN}</p>
		{/if}
		<ol bind:this={list} aria-label="퀴즈 목록" class="flex flex-col divide-y divide-border">
			{#each quizzes as item (item.id)}
				<li data-quiz={item.id} tabindex="-1" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 outline-none first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
					<div class="flex min-w-0 flex-1 flex-col gap-1">
						<!-- 문제 앞부분: 화면에는 한 줄로 자르고 읽는 도구에는 전체 글이 간다. 열린 퀴즈는 전체를 보인다 -->
						<p class={item.state === 'open' ? 'break-words font-medium whitespace-pre-wrap' : 'truncate font-medium'}>{item.prompt}</p>
						<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>{KIND[item.kind]}</span>
							<QuizStateBadge state={item.state} />
						</div>
					</div>
					{#if item.state === 'ready'}
						<button
							type="button"
							class="btn btn-default flex-none aria-disabled:opacity-50"
							aria-disabled={blocked}
							aria-describedby={describedBy(offline && 'offline-notice', anyOpen && 'quiz-other-open')}
							onclick={() => open(item)}
						>
							{opening === item.id || opened === item.id ? '여는 중…' : '열기'}
						</button>
					{:else if item.state === 'open'}
						<button
							type="button"
							data-action="close"
							class="btn btn-default flex-none aria-disabled:opacity-50"
							aria-disabled={offline || closingId === item.id}
							aria-describedby={describedBy(offline && 'offline-notice')}
							onclick={() => {
								if (!offline && closingId !== item.id) confirming = item.id;
							}}
						>
							{closingId === item.id ? '마감하는 중…' : '마감'}
						</button>
						<div class="w-full">
							<OpenQuiz quiz={item} connected={quiz?.connected ?? 0} />
						</div>
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
</div>

{#if confirming !== null}
	<ConfirmDialog
		title="퀴즈를 마감할까요?"
		description="이후에는 답을 받지 않습니다."
		confirmLabel="마감"
		busyLabel="마감하는 중…"
		tone="default"
		onConfirm={close}
		onDone={() => {
			if (confirming === succeeded) dismiss();
		}}
		onCancel={dismiss}
	/>
{/if}
