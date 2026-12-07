<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, runQuiz } from '#lib/api.js';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import QuizStateBadge from '#lib/components/QuizStateBadge.svelte';
	import type { ProfessorQuizLive, Quiz } from '#lib/quiz.js';

	// 005 교수 수업 화면의 퀴즈 탭(AC7, AC8). 목록은 수업 연결이 준 값(`live`·`quiz.list`)을 그대로 그린다.
	// 열기는 확인 없이 바로 연다. 연 결과는 서버가 `quiz.list`로 알려 목록이 바뀐다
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
	 *  바뀌면 그 줄로 초점을 옮긴다. 목록이 끝내 오지 않아도 다시 연결하면 수업 상태를 통째로 받아 풀린다. */
	let opened = $state<number | null>(null);
	/** `otherOpen`: 열린 퀴즈 때문에 거절됐다. 다시 받은 목록에 열린 퀴즈가 보였다가(`seen`) 없어지면(마감) 안내를 걷는다.
	 *  거절 직후의 목록은 아직 그 퀴즈를 모를 수 있어 처음부터 '열린 퀴즈 없음'으로 걷지 않는다. */
	let problem = $state<{ title: string; hint?: string; otherOpen?: { seen: boolean } } | null>(null);
	let list = $state<HTMLOListElement>();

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

	// 열기가 사라지면 초점이 body로 빠진다. 연 퀴즈의 줄로 옮긴다(응답과 목록 중 무엇이 먼저 와도)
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
		tick().then(() => {
			// 그 사이 교수가 다른 곳(채팅, 수업 끝내기 등)으로 옮긴 초점은 가져오지 않는다
			const here = document.activeElement;
			if (here && here !== document.body && !list?.contains(here)) return;
			list?.querySelector<HTMLElement>(`[data-quiz="${id}"]`)?.focus();
		});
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
				<li data-quiz={item.id} tabindex="-1" class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md py-3 outline-none first:pt-0 last:pb-0 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
					<div class="flex min-w-0 flex-1 flex-col gap-1">
						<!-- 문제 앞부분: 화면에는 한 줄로 자르고 읽는 도구에는 전체 글이 간다 -->
						<p class="truncate font-medium">{item.prompt}</p>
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
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
</div>
