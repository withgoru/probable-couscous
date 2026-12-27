<script lang="ts">
	import { tick } from 'svelte';
	import { ApiError, createQuiz, deleteQuiz, editQuiz, fetchQuizzes, setQuizDaily, type ClassSession, type QuizInput } from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import QuizForm from '#lib/components/QuizForm.svelte';
	import QuizResult from '#lib/components/QuizResult.svelte';
	import QuizStateBadge from '#lib/components/QuizStateBadge.svelte';
	import SavedNotice from '#lib/components/SavedNotice.svelte';
	import type { Quiz } from '#lib/quiz.js';

	// 005 관리 페이지의 회차 퀴즈 카드(AC1~AC5). 회차를 바꾸면 관리 페이지가 카드를 새로 만든다({#key}).
	// 만들기는 예정·진행 중 회차만, 고치기는 그중 준비됨만, 지우기는 준비됨이면 끝난 회차에서도 된다(AC25).
	// 보관된 강좌는 볼 수만 있다. 진행 중 회차의 교수 수업 화면에는 서버가 `quiz.list`로 알린다(AC4).
	let {
		classroomId,
		session,
		archived,
		onChanged
	}: {
		classroomId: number;
		session: ClassSession;
		archived: boolean;
		/** 회차·강좌 상태를 다시 받는다(그 사이 수업이 끝났거나 강좌가 보관된 경우). */
		onChanged: () => void | Promise<void>;
	} = $props();

	const EMPTY = '이 회차에는 퀴즈가 없습니다. 퀴즈를 만들어 수업을 준비하세요.';
	const KIND = { choice: '객관식', short: '단답' } as const;
	const ONE_DAILY = '오늘의 퀴즈는 회차마다 하나입니다. 지정을 먼저 해제해 주세요.';
	const DAILY_SET_FAILED = '지정하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const DAILY_UNSET_FAILED = '해제하지 못했습니다. 네트워크 연결을 확인하고 다시 눌러 주세요.';
	const DAILY_DONE = '오늘의 퀴즈로 지정했습니다.';
	const DAILY_REMOVED = '오늘의 퀴즈 지정을 해제했습니다.';

	let quizzes = $state<Quiz[] | null>(null);
	let loadError = $state(false);
	// 열린 폼: 'new'(만들기) 또는 고치는 퀴즈 번호
	let editing = $state<'new' | number | null>(null);
	let deleting = $state<Quiz | null>(null);
	let dailyBusy = $state<number | null>(null);
	let dailyNotice = $state<string | null>(null);
	// 결과를 펼친 마감 퀴즈들(AC25). 끝난 회차·보관된 강좌에서도 된다
	let expanded = $state<number[]>([]);
	const toggle = (id: number) => (expanded = expanded.includes(id) ? expanded.filter((x) => x !== id) : [...expanded, id]);
	// 폼을 닫거나 지운 뒤 남길 안내(그 사이 다른 탭에서 열리거나 지워진 퀴즈, 끝난 회차)
	let notice = $state<string | null>(null);
	let createButton = $state<HTMLButtonElement | null>(null);
	let heading = $state<HTMLHeadingElement | null>(null);
	let list = $state<HTMLOListElement | null>(null);
	let saved = $state<{ show(): void; clear(): void } | null>(null);

	const canCreate = $derived(!archived && session.status !== 'ended');
	const canEdit = (q: Quiz) => !archived && q.state === 'ready' && session.status !== 'ended';
	const canDelete = (q: Quiz) => !archived && q.state === 'ready';
	const canToggleDaily = (q: Quiz) => !archived && q.state === 'ready' && session.status !== 'ended';
	const dailyQuizId = $derived(quizzes?.find((q) => q.daily)?.id ?? null);
	const otherDailySet = (q: Quiz) => dailyQuizId !== null && dailyQuizId !== q.id;

	async function load() {
		try {
			quizzes = await fetchQuizzes(classroomId, session.id);
			loadError = false;
		} catch {
			loadError = true;
		}
	}
	load();

	// 회차 목록의 퀴즈 수(준비 요약, 002 AC51)를 다시 받는다. 실패해도 저장은 끝났다
	const changed = () => void Promise.resolve(onChanged()).catch(() => {});

	const isConflict = (e: unknown) => e instanceof ApiError && (e.status === 409 || e.status === 404);

	/**
	 * 서버가 상태를 이유로 거절했으면(그 사이 열림·지워짐·회차 끝남·강좌 보관) 목록과 회차를 다시 받아 지금 상태를 보인다.
	 * 409는 회차·강좌가 바뀌었을 수도 있어 관리 페이지의 회차도 다시 받는다(만들기·고치기 버튼이 사라진다).
	 */
	async function refresh(e: unknown) {
		const reloads: Promise<unknown>[] = [load()];
		// 404는 다른 곳에서 지운 것이라 퀴즈 수가 달라졌다
		if (isConflict(e)) reloads.push(Promise.resolve(onChanged()).catch(() => {}));
		await Promise.all(reloads);
	}

	/** 열린 폼을 지금 상태로 더 쓸 수 없는가(T015 리뷰: 사라진 퀴즈의 폼이 남아 다른 버튼을 막았다). */
	function formGone(target: 'new' | number): boolean {
		if (target === 'new') return !canCreate;
		const q = quizzes?.find((x) => x.id === target);
		return !q || !canEdit(q);
	}

	async function save(input: QuizInput) {
		const target = editing;
		if (target === null) return;
		notice = null;
		saved?.clear();
		try {
			if (target === 'new') {
				const made = await createQuiz(classroomId, session.id, input);
				quizzes = [...(quizzes ?? []), made];
				changed();
			} else {
				const changed = await editQuiz(classroomId, session.id, target, input);
				quizzes = (quizzes ?? []).map((q) => (q.id === target ? changed : q));
			}
		} catch (e) {
			if (isConflict(e)) {
				await refresh(e);
				if (formGone(target)) {
					notice = (e as ApiError).message; // 폼은 닫고 왜 닫혔는지 카드에 남긴다
					return closeForm(target);
				}
			}
			throw e; // 폼이 칸별 오류를 보인다
		}
		await closeForm(target);
		saved?.show(); // 포커스를 돌려보낸 뒤 알린다
	}

	/** 폼을 닫고 포커스를 누른 버튼(고치기·퀴즈 만들기)으로 돌려보낸다. 그 버튼이 없어졌으면 카드 제목으로. */
	async function closeForm(target: 'new' | number | null = editing) {
		editing = null;
		await tick();
		focusBack(target, 'edit');
	}

	function focusBack(target: 'new' | number | null, action: 'edit' | 'delete') {
		const button =
			typeof target === 'number'
				? list?.querySelector<HTMLButtonElement>(`[data-quiz="${target}"] [data-action="${action}"]`)
				: createButton;
		(button ?? heading)?.focus();
	}

	async function remove() {
		const target = deleting;
		if (!target) return null;
		try {
			await deleteQuiz(classroomId, session.id, target.id);
		} catch (e) {
			// 이미 지워졌으면(다른 탭) 지운 것과 같다
			if (e instanceof ApiError && e.status === 404) {
				await load();
				changed();
				return null;
			}
			if (isConflict(e)) await refresh(e);
			return e instanceof ApiError
				? { title: e.message }
				: { title: '퀴즈를 지우지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 시도해 주세요.' };
		}
		quizzes = (quizzes ?? []).filter((q) => q.id !== target.id);
		changed();
		return null;
	}

	async function toggleDaily(target: Quiz) {
		if (dailyBusy !== null || !canToggleDaily(target)) return;
		const want = !target.daily;
		if (want && otherDailySet(target)) return;
		dailyBusy = target.id;
		notice = null;
		dailyNotice = null;
		saved?.clear();
		try {
			const updated = await setQuizDaily(classroomId, session.id, target.id, want);
			quizzes = (quizzes ?? []).map((q) => (q.id === target.id ? updated : q));
			dailyNotice = want ? DAILY_DONE : DAILY_REMOVED;
		} catch (e) {
			if (isConflict(e)) {
				await refresh(e);
				notice = (e as ApiError).message;
			} else {
				notice = e instanceof ApiError && e.status < 500 ? e.message : want ? DAILY_SET_FAILED : DAILY_UNSET_FAILED;
			}
		} finally {
			dailyBusy = null;
		}
	}
</script>

<section class="card min-w-0" aria-labelledby="quiz-heading">
	<div class="card-header min-w-0">
		<h2 id="quiz-heading" class="card-title text-xl" tabindex="-1" bind:this={heading}>퀴즈</h2>
	</div>
	<div class="card-content flex min-w-0 flex-col gap-4">
		{#if loadError}
			<ErrorNotice title="퀴즈를 불러오지 못했습니다." hint="네트워크 연결을 확인하고 다시 시도해 주세요." />
			<button type="button" class="btn btn-outline self-start" onclick={load}><Icon name="refresh" />다시 불러오기</button>
		{:else if quizzes === null}
			<p class="text-sm text-muted-foreground">불러오는 중…</p>
		{:else}
			{#if notice}<ErrorNotice title={notice} />{/if}
			{#if quizzes.length === 0}
				<p class="text-sm text-muted-foreground">{EMPTY}</p>
			{:else}
				{#if dailyQuizId !== null && quizzes.some((q) => canToggleDaily(q) && q.id !== dailyQuizId)}
					<p id="daily-one-hint" class="text-sm text-muted-foreground">{ONE_DAILY}</p>
				{/if}
				<ol bind:this={list} aria-label="퀴즈 목록" class="flex flex-col divide-y divide-border">
					{#each quizzes as quiz (quiz.id)}
						<li data-quiz={quiz.id} class="flex min-w-0 flex-col gap-3 py-3 first:pt-0 last:pb-0">
							{#if editing === quiz.id}
								<QuizForm {quiz} onSave={save} onCancel={() => closeForm()} />
							{:else}
								<div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
									<div class="flex min-w-0 flex-1 flex-col gap-1">
										<!-- 문제 앞부분: 화면에는 한 줄로 자르고 읽는 도구에는 전체 글이 간다. 결과를 펼치면 전체 글을 보인다 -->
										<p class="font-medium {expanded.includes(quiz.id) ? 'break-words whitespace-pre-wrap' : 'truncate'}">{quiz.prompt}</p>
										<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
											<span>{KIND[quiz.kind]}</span>
											<QuizStateBadge state={quiz.state} />
											{#if quiz.daily}
												<span data-daily-badge class="badge badge-info"><Icon name="star" class="size-3.5" />오늘의 퀴즈</span>
											{/if}
										</div>
									</div>
									{#if quiz.state === 'closed'}
										<button
											type="button"
											class="btn btn-outline flex-none"
											aria-expanded={expanded.includes(quiz.id)}
											aria-controls={expanded.includes(quiz.id) ? `quiz-result-${quiz.id}` : undefined}
											onclick={() => toggle(quiz.id)}
										>
											<!-- 글은 상태를 따른다(사용자 결정, T016) -->
											{#if expanded.includes(quiz.id)}<Icon name="nav-arrow-up" />결과 접기{:else}<Icon name="nav-arrow-down" />결과 펼치기{/if}
										</button>
									{/if}
									{#if canEdit(quiz) || canDelete(quiz) || canToggleDaily(quiz)}
										<div class="flex max-w-full min-w-0 flex-wrap gap-2">
											{#if canToggleDaily(quiz)}
												<button
													type="button"
													class="btn btn-outline min-h-11"
													data-action="daily"
													disabled={editing !== null || dailyBusy !== null || (!quiz.daily && otherDailySet(quiz))}
													aria-describedby={!quiz.daily && otherDailySet(quiz) ? 'daily-one-hint' : undefined}
													onclick={() => toggleDaily(quiz)}
												>
													{quiz.daily ? '지정 해제' : '오늘의 퀴즈로 지정'}
												</button>
											{/if}
											{#if canEdit(quiz)}
												<button type="button" class="btn btn-outline" data-action="edit" disabled={editing !== null} onclick={() => ((editing = quiz.id), (notice = null), (dailyNotice = null))}>
													고치기
												</button>
											{/if}
											{#if canDelete(quiz)}
												<button type="button" class="btn btn-outline text-destructive-strong" data-action="delete" disabled={editing !== null} onclick={() => ((deleting = quiz), (notice = null), (dailyNotice = null))}>
													지우기
												</button>
											{/if}
										</div>
									{/if}
								</div>
								{#if quiz.state === 'closed' && expanded.includes(quiz.id)}
									<!-- 펼친 결과: 실제 숫자(AC12, AC15). 막대 바탕(muted)이 보이게 칸은 카드 바탕에 테두리 -->
									<div id="quiz-result-{quiz.id}" class="rounded-lg border border-border bg-card p-4">
										<QuizResult {quiz} />
									</div>
								{/if}
							{/if}
						</li>
					{/each}
				</ol>
			{/if}
			{#if editing === 'new'}
				<QuizForm onSave={save} onCancel={() => closeForm()} />
			{:else if canCreate}
				<button type="button" class="btn btn-default self-start" bind:this={createButton} disabled={editing !== null} onclick={() => ((editing = 'new'), (notice = null), (dailyNotice = null))}>
					<Icon name="plus" />퀴즈 만들기
				</button>
			{/if}
		{/if}
		<!-- 맨 뒤에 둔다: 나타나고 사라져도 위의 줄과 버튼이 움직이지 않는다.
		     알림 영역은 처음부터 있어야 읽는 도구가 글이 바뀔 때 읽는다 -->
		<p role="status" data-daily-notice class={dailyNotice ? 'flex items-center gap-1 text-sm text-success-text' : 'sr-only'}>
			{#if dailyNotice}<Icon name="check" class="size-4 shrink-0" />{dailyNotice}{/if}
		</p>
		<SavedNotice bind:this={saved} />
	</div>
</section>

{#if deleting}
	<ConfirmDialog
		title="이 퀴즈를 지울까요?"
		description="지운 퀴즈는 되돌릴 수 없습니다."
		confirmLabel="지우기"
		busyLabel="지우는 중…"
		onConfirm={remove}
		onDone={() => {
			deleting = null;
			tick().then(() => heading?.focus()); // 지운 줄은 없으니 카드 제목으로
		}}
		onCancel={() => {
			const target = deleting;
			deleting = null;
			// 확인 창은 닫힐 때 포커스를 돌려주지 않는다(ConfirmDialog). 누른 지우기 버튼으로 돌려보낸다
			tick().then(() => focusBack(target?.id ?? null, 'delete'));
		}}
	/>
{/if}
