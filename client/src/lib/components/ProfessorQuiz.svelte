<script lang="ts">
	import { tick, untrack } from 'svelte';
	import { ApiError, runQuiz } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import OpenQuiz from '#lib/components/OpenQuiz.svelte';
	import QuizResult from '#lib/components/QuizResult.svelte';
	import QuizStateBadge from '#lib/components/QuizStateBadge.svelte';
	import type { ProfessorQuizLive, Quiz, QuizState } from '#lib/quiz.js';

	// 005 교수 수업 화면의 퀴즈 탭(AC7~AC10, AC12~AC15). 목록은 수업 연결이 준 값(`live`·`quiz.list`·`quiz.tally`)을, 지금
	// 프로젝터·학생 화면에 있는 퀴즈는 `quiz.shown`을 그대로 그린다. 열기·결과 보이기·내리기는 바로, 마감은 확인 창을 거친다
	let {
		classroomId,
		sessionId,
		quiz,
		offline,
		onChanged,
		assistant = false
	}: {
		classroomId: number;
		sessionId: number;
		/** 없으면(이전 서버, 받는 중) 빈 목록으로 본다. */
		quiz: ProfessorQuizLive | undefined;
		/** 연결이 끊겼다. 버튼은 `offline-notice`(페이지의 연결 안내)를 가리킨다(004와 같음). */
		offline: boolean;
		/** 서버가 거절했다. 그 사이 바뀐 상태를 다시 받는다. */
		onChanged: () => void;
		/** 조교 화면(007 AC25, AC28): 열기·마감·결과는 같고, 만들기·고치기는 교수 전용이라 안내도 그렇게 하지 않는다. */
		assistant?: boolean;
	} = $props();

	const KIND = { choice: '객관식', short: '단답' } as const;
	const EMPTY = $derived(assistant ? '이 회차에는 준비된 퀴즈가 없습니다.' : '이 회차에는 퀴즈가 없습니다. 관리 페이지에서 만들 수 있습니다.');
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
	let problem = $state<{ title: string; hint?: string; otherOpen?: { seen: boolean }; unsent?: { id: number; action: 'show' | 'dismiss' } } | null>(null);
	let list = $state<HTMLOListElement>();
	/** 마감 확인 창을 연 퀴즈. 창을 연 때 정한다. */
	let confirming = $state<number | null>(null);
	/** 서버가 마감한 퀴즈. 목록이 마감으로 바뀔 때까지 마감하는 중으로 둔다(늦은 알림 사이의 두 번째 마감 창). */
	let closingId = $state<number | null>(null);
	const stateOf = (id: number) => quizzes.find((q) => q.id === id)?.state;

	/** 펼친 결과. 방금 마감한 퀴즈만 남기고(사용자 결정), 화면에 올린 마감 퀴즈를 더한다. 접고 펴는 것은 교수가 한다. */
	let expanded = $state<number[]>([]);
	const seen = new Map<number, QuizState>();
	let lastShown: number | null = null;
	$effect.pre(() => {
		const now = quizzes.map((q) => ({ id: q.id, state: q.state }));
		const shownId = quiz?.shown?.id ?? null;
		untrack(() => {
			// 전에 본 상태가 마감이 아니었으면 방금 마감이다(열림 알림을 놓치고 다시 받으면 준비됨에서 바로 올 수 있다)
			const justClosed = now.filter((q) => q.state === 'closed' && seen.has(q.id) && seen.get(q.id) !== 'closed').map((q) => q.id);
			if (justClosed.length) expanded = justClosed;
			if (shownId !== lastShown && shownId !== null && stateOf(shownId) === 'closed' && !expanded.includes(shownId)) expanded = [...expanded, shownId];
			lastShown = shownId;
			for (const q of now) seen.set(q.id, q.state);
		});
	});
	const toggle = (id: number) => (expanded = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id]);

	const isShown = (id: number) => quiz?.shown?.id === id;
	const resultShown = (id: number) => isShown(id) && quiz?.shown?.result_shown === true;

	/** 보내는 중인 결과 보이기·내리기. 하나씩만 보낸다. */
	let acting = $state<number | null>(null);
	// 여는 중(`quiz.list` 전)에도 보이기를 막는다. 그 사이 누르면 409다
	const showBlocked = (id: number) => offline || anyOpen || opening !== null || opened !== null || acting !== null || resultShown(id);
	const dismissBlocked = (id: number) => offline || acting !== null || !isShown(id);

	/** 교수가 누른 보이기·내리기의 성공을 한 번 읽는다(화면에는 배지가 있다). 다른 기기에서 바뀐 것은 읽지 않는다. */
	let announcement = $state('');
	const DONE = { show: '결과를 공개했습니다.', dismiss: '화면에서 내렸습니다.' } as const;
	const reflected = (id: number, action: 'show' | 'dismiss') => (action === 'show' ? resultShown(id) : !isShown(id));

	async function run(id: number, action: 'show' | 'dismiss') {
		if (action === 'show' ? showBlocked(id) : dismissBlocked(id)) return;
		acting = id;
		problem = null;
		announcement = '';
		try {
			await runQuiz(classroomId, sessionId, id, action);
			announcement = DONE[action];
		} catch (e) {
			if (reflected(id, action)) {
				announcement = DONE[action]; // 서버는 했고 응답만 끊겼다(`quiz.shown`이 먼저 왔다)
			} else if (e instanceof ApiError && e.status < 500) {
				problem = { title: e.message, otherOpen: e.status === 409 && e.message === OTHER_OPEN ? { seen: false } : undefined };
				onChanged();
			} else {
				problem = {
					title: action === 'show' ? '결과를 보이지 못했습니다.' : '퀴즈를 내리지 못했습니다.',
					hint: '네트워크 연결을 확인하고 다시 시도해 주세요.',
					unsent: { id, action } // `quiz.shown`이 뒤늦게 반영을 알리면 걷는다
				};
			}
		} finally {
			acting = null;
		}
	}

	// 응답만 끊겨 실패로 보였는데 화면 상태가 뒤늦게 바뀌었다
	$effect(() => {
		const unsent = problem?.unsent;
		if (!unsent || !reflected(unsent.id, unsent.action)) return;
		problem = null;
		announcement = DONE[unsent.action];
	});

	/** 누른 버튼이 사라지거나 창이 닫히면 초점이 body로 빠진다. 그 줄의 마감·결과 접기(없으면 줄)로 옮긴다.
	 *  마감 뒤 결과 보이기에 두면 슬라이드를 넘기려던 Space·Enter 한 번에 결과가 공개된다(사용자 결정, T019).
	 *  그 사이 교수가 다른 곳(채팅, 수업 끝내기 등)으로 옮긴 초점은 가져오지 않는다. */
	function focusQuiz(id: number) {
		tick().then(() => {
			const here = document.activeElement;
			const row = list?.querySelector<HTMLElement>(`[data-quiz="${id}"]`);
			if (here && here !== document.body && !row?.contains(here)) return;
			(row?.querySelector<HTMLElement>('[data-action="close"], [data-action="toggle"]') ?? row)?.focus();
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

	// 초점이 마감이나 답 상자에 있는데 목록이 바뀌어 사라지면(다른 곳에서 마감, 수업 종료, 접힘) 알아 두고 옮긴다
	$effect.pre(() => {
		for (const q of quizzes) q.state; // 목록이 바뀔 때마다 본다
		untrack(() => {
			const held = document.activeElement?.closest<HTMLElement>('[data-action="close"], [data-scroll-region]');
			const row = held && list?.contains(held) ? held.closest<HTMLElement>('[data-quiz]') : null;
			if (!held || !row) return;
			const id = Number(row.dataset.quiz);
			tick().then(() => {
				if (!held.isConnected) focusQuiz(id);
			});
		});
	});

	// 마감이 목록에 반영되면 마감 버튼이 사라진다. 그 줄의 결과 보이기로 초점을 옮긴다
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
	<p role="status" class="sr-only">{announcement}</p>
	{#if problem}<ErrorNotice title={problem.title} hint={problem.hint} />{/if}
	{#if quizzes.length === 0}
		<p class="text-sm text-muted-foreground">{EMPTY}</p>
	{:else}
		{#if anyOpen && quizzes.some((q) => q.state !== 'open')}
			<p id="quiz-other-open" class="text-sm text-muted-foreground">{OTHER_OPEN}</p>
		{/if}
		<ol bind:this={list} aria-label="퀴즈 목록" class="flex flex-col divide-y divide-border">
			{#each quizzes as item (item.id)}
				<li data-quiz={item.id} tabindex="-1" class="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 outline-none first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
					<div class="flex min-w-0 flex-1 flex-col gap-1">
						<!-- 문제 앞부분: 화면에는 한 줄로 자르고 읽는 도구에는 전체 글이 간다. 열린 퀴즈는 전체를 보인다 -->
						<p class={item.state === 'open' || expanded.includes(item.id) ? 'break-words font-medium whitespace-pre-wrap' : 'truncate font-medium'}>{item.prompt}</p>
						<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							<span>{KIND[item.kind]}</span>
							<QuizStateBadge state={item.state} />
							{#if item.daily}
								<span data-daily-badge class="badge badge-info"><Icon name="star" class="size-3.5" />오늘의 퀴즈</span>
							{/if}
							<!-- 지금 프로젝터·학생 화면에 카드가 있다. 다른 기기에서 바뀌어도 읽어 알리지 않는다 -->
							{#if isShown(item.id)}
								<span class="badge badge-outline"><Icon name="presentation" class="size-3.5" />{resultShown(item.id) ? '결과 공개' : '화면에 표시'}</span>
							{/if}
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
					{:else}
						{@const open = expanded.includes(item.id)}
						<div class="flex w-full flex-wrap gap-2">
							<button
								type="button"
								data-action="show"
								class="btn btn-default aria-disabled:opacity-50"
								aria-disabled={showBlocked(item.id)}
								aria-describedby={describedBy(offline && 'offline-notice', anyOpen && 'quiz-other-open')}
								onclick={() => run(item.id, 'show')}
							>
								결과 보이기
							</button>
							<button
								type="button"
								class="btn btn-outline aria-disabled:opacity-50"
								aria-disabled={dismissBlocked(item.id)}
								aria-describedby={describedBy(offline && 'offline-notice')}
								onclick={() => run(item.id, 'dismiss')}
							>
								내리기
							</button>
							<button type="button" data-action="toggle" class="btn btn-outline ml-auto" aria-expanded={open} aria-controls={open ? `live-quiz-result-${item.id}` : undefined} onclick={() => toggle(item.id)}>
								<Icon name={open ? 'nav-arrow-up' : 'nav-arrow-down'} class="size-4" />{open ? '결과 접기' : '결과 펼치기'}
							</button>
						</div>
						{#if open}
							<div id="live-quiz-result-{item.id}" class="w-full">
								<QuizResult quiz={item} scroll />
							</div>
						{/if}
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
