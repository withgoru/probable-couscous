<script lang="ts">
	import { onDestroy, onMount, untrack } from 'svelte';
	import { ApiError, fetchPublishAttempt, fetchPublishPreview, startPublish, type PublishAttempt, type PublishPreview, type PublishVisibility } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import { fileSize } from '#lib/publishFormat.js';
	import {
		blockMessage,
		buildSelection,
		checkKey,
		initialChecks,
		itemKind,
		itemPreviewText,
		itemTitle,
		pdfPicked,
		quizPreviewText,
		quizTitle,
		summarize,
		type Checks
	} from '#lib/publishPrepare.js';
	import { forgetAttempt, rememberAttempt } from '#lib/publishAttemptStore.js';
	import { PREPARE, PROVISIONAL, SPEC } from '#lib/publishText.js';

	// 공개 준비 화면(006 AC9~AC15, AC18). 관리 페이지 안의 전용 구역이다. 올릴 것을 고르고 확인한 뒤 시도를 만든다.
	// 공개하기를 누르면 시도 번호를 받고(202) 1초마다 그 시도를 물어 "공개하는 중…" → "공개했습니다." / 실패 문구로 바꾼다(T024).
	// resumeAttemptId가 있으면(새로고침) 미리보기를 받지 않고 그 시도를 이어서 보인다.
	let {
		classroomId,
		sessionId,
		sessionTitle,
		onBack,
		backLabel = PREPARE.back,
		onStarted = () => {},
		resumeAttemptId = null,
		republish = false
	}: {
		classroomId: number;
		sessionId: number;
		sessionTitle: string;
		onBack: () => void;
		/** 돌아가는 버튼의 글. 관리 페이지가 기본이고 수업 후 공개 탭은 자기 이름을 넘긴다 */
		backLabel?: string;
		onStarted?: (attemptId: number) => void;
		resumeAttemptId?: number | null;
		/** 다시 공개로 열었는지. 미리보기를 받기 전에도 제목이 맞게 한다. 받은 뒤에는 서버의 값을 쓴다. */
		republish?: boolean;
	} = $props();

	let preview = $state<PublishPreview | null>(null);
	let loadProblem = $state<{ title: string; hint?: string; status?: number } | null>(null);
	let checks = $state<Checks>({});
	let pdfConfirmed = $state(false);
	let acked = $state(false);
	let opened = $state<Record<string, boolean>>({});
	// idle → starting(요청 중) → running(올리는 중) / checking(결과 확인 중) → done(성공) 또는 idle(실패, 다시 누를 수 있다)
	let phase = $state<'idle' | 'starting' | 'running' | 'checking' | 'done'>('idle');
	let doneUrl = $state<string | null>(null);
	let failure = $state<string | null>(null);
	let resuming = $state(untrack(() => resumeAttemptId !== null));
	let alive = true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let problem = $state<{ title: string; hint?: string; warn: boolean } | null>(null);
	let heading: HTMLHeadingElement;

	onDestroy(() => {
		alive = false;
		clearTimeout(timer);
	});

	function loadPreview() {
		fetchPublishPreview(classroomId, sessionId).then(
			(p) => {
				preview = p;
				checks = initialChecks(p);
			},
			(e) => {
				loadProblem = e instanceof ApiError ? { title: e.message } : PROVISIONAL.prepareLoadFailed;
			}
		);
	}

	onMount(() => {
		heading.focus();
		if (resumeAttemptId !== null) {
			phase = 'running';
			follow(resumeAttemptId);
		} else loadPreview();
	});

	// 시도를 1초마다 묻는다. 네트워크가 잠시 끊겨도 진행 문구를 지키고 다시 묻는다. 끝난 시도(성공·실패)와 없는 시도(404)에서 멈춘다.
	async function follow(attemptId: number) {
		let result: PublishAttempt | null = null;
		let gone: string | null = null;
		try {
			result = await fetchPublishAttempt(classroomId, sessionId, attemptId);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) gone = e.message;
		}
		if (!alive) return;
		if (gone !== null) {
			end(null);
			problem = { title: gone, warn: false };
			return;
		}
		// 응답이 없거나 모양이 틀려도(undefined 등) 진행 문구를 지키고 다시 묻는다. 타이머에서 부르므로 예외를 밖으로 내지 않는다
		const state = result?.state;
		if (state !== 'succeeded' && state !== 'failed') {
			if (state === 'running' || state === 'checking') phase = state;
			timer = setTimeout(() => follow(attemptId), 1000);
			return;
		}
		end(result as PublishAttempt);
	}

	function end(result: PublishAttempt | null) {
		forgetAttempt(classroomId, sessionId);
		if (result?.state === 'succeeded') {
			phase = 'done';
			doneUrl = result.folder_url ?? result.commit_url;
		} else {
			phase = 'idle';
			failure = result?.state === 'failed' ? result.message : null;
		}
		if (resuming) {
			resuming = false;
			if (result?.state !== 'succeeded') loadPreview(); // 이어 보던 시도가 끝났으면 다시 고를 수 있게 미리보기를 받는다
		}
	}

	const sum = $derived(preview ? summarize(preview, checks) : null);
	const reason = $derived(preview ? blockMessage(preview, checks, pdfConfirmed) : null);
	const busy = $derived(phase !== 'idle');
	const off = $derived(preview === null || preview.blocked !== null || reason !== null || !acked || busy);
	const again = $derived(preview ? preview.republish : republish);
	const ackText = $derived(
		again ? PREPARE.ack.replace('어렵습니다. ', `어렵습니다. ${PREPARE.ackAgain} `) : PREPARE.ack
	);
	const vis = $derived(preview ? SPEC.visibility[preview.repo.visibility as PublishVisibility] : '');

	function toggle(kind: 'items' | 'pdf' | 'deck' | 'quizzes', id: number) {
		const key = checkKey(kind, id);
		checks[key] = !checks[key];
		if (kind === 'pdf') pdfConfirmed = false; // PDF를 다시 체크하면 다시 확인해야 한다(AC12)
	}

	async function publish() {
		if (off || preview === null) return;
		phase = 'starting'; // 두 번 눌러도 한 번만 보낸다(AC17)
		problem = null;
		failure = null;
		try {
			const { attempt_id } = await startPublish(classroomId, sessionId, {
				selection: buildSelection(preview, checks),
				snapshot: preview.snapshot,
				confirmed: acked,
				pdf_notes_confirmed: pdfPicked(preview, checks) && pdfConfirmed
			});
			phase = 'running';
			rememberAttempt(classroomId, sessionId, attempt_id);
			onStarted(attempt_id);
			follow(attempt_id);
		} catch (e) {
			phase = 'idle';
			problem =
				e instanceof ApiError
					? { title: e.message, warn: e.status === 409 }
					: { ...PROVISIONAL.startFailed, warn: false };
		}
	}

	const sections = [
		{ kind: 'items', title: PREPARE.sections.items },
		{ kind: 'pdf', title: PREPARE.sections.pdf },
		{ kind: 'deck', title: PREPARE.sections.deck },
		{ kind: 'quizzes', title: PREPARE.sections.quizzes }
	] as const;

	type Row = {
		id: number;
		title: string;
		meta: string;
		preview: string;
		warning: string | null;
		blocked: string | null;
		pdf: boolean;
		isNew: boolean;
	};
	function rows(p: PublishPreview, kind: (typeof sections)[number]['kind']): Row[] {
		const base = (c: {
			id: number;
			warning: string | null;
			blocked: string | null;
			is_new: boolean;
			needs_notes_confirmation?: boolean;
		}) => ({
			id: c.id,
			isNew: preview?.republish === true && c.is_new,
			warning: c.warning,
			blocked: c.blocked,
			pdf: c.needs_notes_confirmation === true
		});
		if (kind === 'items')
			return p.items.candidates.map((c) => ({
				...base(c),
				title: itemTitle(c.preview),
				meta: itemKind(c.preview),
				preview: itemPreviewText(c.preview)
			}));
		if (kind === 'pdf')
			return p.pdf.candidates.map((c) => {
				const range =
					typeof c.preview.first_page === 'number'
						? c.preview.last_page
							? `${c.preview.first_page}~${c.preview.last_page}쪽`
							: `${c.preview.first_page}쪽~끝`
						: null;
				const size = c.preview.size_bytes === null ? null : fileSize(c.preview.size_bytes);
				const parts = ['슬라이드 PDF', range, size].filter(Boolean);
				return {
					...base(c),
					title: c.preview.name,
					meta: parts.join(' · '),
					preview: `파일 이름 ${c.preview.name}${range ? ` · 쪽 범위 ${range}` : ''}${size ? ` · 크기 ${size}` : ''}`
				};
			});
		if (kind === 'deck')
			return p.deck.candidates.map((c) => ({
				...base(c),
				title: c.preview.name,
				meta: c.blocked ? '슬라이드 묶음' : `슬라이드 묶음 · 파일 ${c.preview.file_count}개 · ${fileSize(c.preview.size_bytes)}`,
				preview: `묶음 이름 ${c.preview.name} · 슬라이드 ${c.preview.slide_count}장 · 파일 ${c.preview.file_count}개 · 크기 ${fileSize(c.preview.size_bytes)}\n묶음 그대로 올라갑니다. 발표자 노트는 올라가지 않습니다.`
			}));
		return p.quizzes.candidates.map((c) => ({
			...base(c),
			title: quizTitle(c.preview),
			meta: '퀴즈 결과',
			preview: quizPreviewText(c.preview)
		}));
	}
</script>

<section class="flex flex-col gap-6" aria-labelledby="prep-title">
	<!-- 기본 체크 상자는 box-shadow 링을 그리지 않아 체크 상자마다 2px 실선 outline으로 포커스를 보인다(C14) -->
	<div class="flex flex-wrap items-center gap-3">
		<button type="button" class="btn btn-outline" onclick={onBack}><Icon name="nav-arrow-left" />{backLabel}</button>
		<h2 id="prep-title" bind:this={heading} tabindex="-1" class="text-2xl font-bold tracking-tight">
			{again ? PREPARE.again : PREPARE.titleFirst} · {sessionTitle}
		</h2>
	</div>

	{#if loadProblem}
		<div role="alert" class="alert alert-destructive">
			<Icon name="warning-circle" />
			<div class="flex flex-col gap-0.5">
				<div class="alert-title">{loadProblem.title}</div>
				{#if loadProblem.hint}<div class="alert-description">{loadProblem.hint}</div>{/if}
			</div>
		</div>
	{:else if resuming || (preview === null && phase === 'done')}
		{@render progress()}
	{:else if preview === null}
		<p role="status" class="text-sm text-muted-foreground">{PROVISIONAL.prepareLoading}</p>
	{:else}
		{#if preview.blocked}
			<div role="alert" class="alert alert-warning">
				<Icon name="warning-circle" />
				<div class="alert-description">{preview.blocked}</div>
			</div>
		{/if}

		{#each sections as sec (sec.kind)}
			{@const section = preview[sec.kind]}
			{@const list = rows(preview, sec.kind)}
			<section class="card" aria-labelledby={`prep-${sec.kind}`}>
				<div class="card-header"><h3 id={`prep-${sec.kind}`} class="card-title">{sec.title}</h3></div>
				<div class="card-content flex flex-col">
					{#if list.length === 0}
						<p class="text-sm text-muted-foreground">{section.empty_message}</p>
					{/if}
					{#if sec.kind === 'deck' && section.message}
						<div class="alert alert-warning mb-3">
							<Icon name="warning-circle" />
							<div class="alert-description">{section.message}</div>
						</div>
					{/if}
					{#if list.length > 0}
						<ul class="flex flex-col">
							{#each list as row (row.id)}
								{@const key = checkKey(sec.kind, row.id)}
								{@const regionId = `prep-view-${sec.kind}-${row.id}`}
								<li class="flex flex-col gap-2 border-t py-2 first:border-t-0">
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
										<label class="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-sm font-medium">
											<input
												type="checkbox"
												class="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
												checked={checks[key] === true}
												disabled={row.blocked !== null || busy}
												onchange={() => toggle(sec.kind, row.id)}
											/>
											<span class="flex min-w-0 flex-col">
												<span class="flex flex-wrap items-center gap-x-2 gap-y-1">
													<span class="break-words">{row.title}</span>
													{#if row.isNew}<span class="badge badge-info">{PREPARE.newItem}</span>{/if}
												</span>
												<span class="text-xs font-normal text-muted-foreground">{row.meta}</span>
											</span>
										</label>
										{#if row.blocked === null}
											<button
												type="button"
												class="btn btn-ghost"
												aria-expanded={opened[key] === true}
												aria-controls={regionId}
												aria-label={`${opened[key] ? PREPARE.previewClose : PREPARE.preview}: ${row.title}`}
												onclick={() => (opened[key] = !opened[key])}
											>
												{opened[key] ? PREPARE.previewClose : PREPARE.preview}
											</button>
										{/if}
									</div>
									{#if row.warning}
										<p class="flex items-center gap-2 text-sm text-warning-text">
											<Icon name="warning-circle" class="size-4" />{row.warning}
										</p>
									{/if}
									{#if row.blocked}
										<p class="flex items-center gap-2 text-sm text-warning-text">
											<Icon name="lock" class="size-4" />{row.blocked}
										</p>
									{/if}
									{#if opened[key]}
										<pre id={regionId} class="rounded-md border bg-muted/50 p-3 text-xs break-words whitespace-pre-wrap">{row.preview}</pre>
									{/if}
									{#if row.pdf && checks[key] === true}
										<label class="flex min-h-11 items-center gap-3 rounded-md border border-warning/50 bg-warning-tint p-3 text-sm font-medium text-warning-text">
											<input
												type="checkbox"
												class="size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
												bind:checked={pdfConfirmed}
												disabled={busy}
											/>{PREPARE.pdfConfirm}
										</label>
									{/if}
								</li>
							{/each}
						</ul>
					{/if}
				</div>
			</section>
		{/each}

		<section class="card" aria-labelledby="prep-summary">
			<div class="card-header"><h3 id="prep-summary" class="card-title">{PREPARE.summary}</h3></div>
			<div class="card-content flex flex-col gap-4">
				<div class="flex flex-col gap-1 text-sm">
					<span class="font-mono font-medium break-all">{preview.repo.name} · published/</span>
					<span class="text-muted-foreground">{vis}</span>
					{#if sum}
						<span class="tabular-nums">항목 {sum.count}개 · 파일 {sum.files}개 · {sum.bytes === 0 ? '0KB' : fileSize(sum.bytes)}</span>
					{/if}
				</div>
				{#if reason}
					<p id="prep-block" class="flex items-center gap-2 text-sm text-destructive-strong">
						<Icon name="warning-circle" class="size-4" />{reason}
					</p>
				{/if}
				<label class="flex min-h-11 items-start gap-3 text-sm font-medium">
					<input type="checkbox" class="mt-3 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring" bind:checked={acked} disabled={busy} />
					<span class="py-3">{ackText}</span>
				</label>
				<div class="flex flex-wrap items-center gap-3">
					<button
						type="button"
						class="btn btn-default btn-lg"
						disabled={off}
						aria-describedby={reason ? 'prep-block' : undefined}
						onclick={publish}>{PREPARE.publish}</button
					>
					<button type="button" class="btn btn-outline btn-lg" onclick={onBack}>{PREPARE.cancel}</button>
				</div>
				{@render progress()}
				{#if problem}
					<div role="alert" class={`alert ${problem.warn ? 'alert-warning' : 'alert-destructive'}`}>
						<Icon name="warning-circle" />
						<div class="flex flex-col gap-0.5">
							<div class="alert-title">{problem.title}</div>
							{#if problem.hint}<div class="alert-description">{problem.hint}</div>{/if}
						</div>
					</div>
				{/if}
			</div>
		</section>
	{/if}
</section>

{#snippet progress()}
	<!-- 진행과 결과는 이 한 곳에서 한 번 낭독된다(AC16). 실패 문구도 이 안에 있어 따로 알리지 않는다 -->
	<div role="status" class="flex flex-col gap-3">
		{#if phase === 'running' || phase === 'starting'}
			<div class="alert alert-info">
				<Icon name="refresh" />
				<div class="alert-description">{PREPARE.running}</div>
			</div>
		{:else if phase === 'checking'}
			<div class="alert alert-warning">
				<Icon name="clock" />
				<div class="alert-description">{PREPARE.checking}</div>
			</div>
		{:else if phase === 'done'}
			<div class="alert alert-success">
				<Icon name="check" />
				<div class="flex flex-wrap items-center gap-x-4 gap-y-1">
					<span class="alert-description">{PREPARE.done}</span>
					{#if doneUrl}
						<a href={doneUrl} target="_blank" rel="noopener noreferrer" class="btn btn-link h-11 px-0"
							>{PREPARE.viewRepo}<span class="sr-only"> (새 탭에서 열림)</span></a
						>
					{/if}
				</div>
			</div>
		{:else if failure}
			<div class="alert alert-destructive">
				<Icon name="warning-circle" />
				<div class="alert-description">{failure}</div>
			</div>
		{/if}
	</div>
{/snippet}
