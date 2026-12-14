<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import {
		ApiError,
		disconnectPublishRepo,
		fetchPublishAttempt,
		fetchPublishCard,
		fetchPublishRepos,
		linkPublishRepo,
		publishInstallUrl,
		type ClassSession,
		type PublishCard,
		type PublishRepo,
		type PublishVisibility
	} from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon from '#lib/components/Icon.svelte';
	import PublishRecords from '#lib/components/PublishRecords.svelte';
	import PublishSessionRow from '#lib/components/PublishSessionRow.svelte';
	import UnpublishFlow from '#lib/components/UnpublishFlow.svelte';
	import { PREPARE, PROVISIONAL, SPEC } from '#lib/publishText.js';

	// 관리 페이지의 '수업 후 공개' 카드(006 AC1~AC8, AC26). 강좌 단위이고 회차 선택과 무관하다. 학생 화면에는 없다.
	// 카드는 서버가 GitHub를 두 번 부르므로 느릴 수 있어 페이지 로드가 아니라 여기서 따로 받는다.
	// returned: GitHub에서 돌아올 때 주소에 붙는 `publish=` 값(choose, cancelled, github, not_installed, refused)
	let {
		classroomId,
		archived,
		sessions,
		returned = null,
		only = null,
		onPublish = () => {},
		onReturnedHandled = () => {},
		navigate = (url: string) => location.assign(url)
	}: {
		classroomId: number;
		archived: boolean;
		sessions: ClassSession[];
		returned?: string | null;
		/** 009 AC26. 회차 번호를 주면 회차 화면의 공개 구역 모양이다: 그 회차 한 줄만 보이고 연결·바꾸기·끊기·공개 기록은 없다(강좌의 수업 후 공개 탭에서만 한다). */
		only?: number | null;
		onPublish?: (sessionId: number, republish?: boolean) => void;
		onReturnedHandled?: () => void;
		navigate?: (url: string) => void;
	} = $props();

	let data = $state<PublishCard | null>(null);
	let loadFailed = $state(false);
	let latest = 0; // 늦게 온 이전 응답이 새 응답을 덮지 않게 한다

	async function load() {
		const mine = ++latest;
		try {
			const next = await fetchPublishCard(classroomId);
			if (mine !== latest) return;
			data = next;
			loadFailed = false;
		} catch {
			if (mine === latest) loadFailed = true;
		}
	}

	// 공개 기록은 연결을 바꾸거나 내린 뒤 다시 받는다
	let recordsVersion = $state(0);
	const refreshRecords = () => (recordsVersion += 1);

	// 내리기(AC22, AC23): 확인 창 → 시도 번호 → 1초마다 묻기 → 결과. 한 번에 한 회차만 한다
	let confirmingUnpublish = $state<number | null>(null);
	let unpublishProblem = $state<{ title: string; hint?: string } | null>(null);
	let job = $state<{ phase: 'running' | 'checking' | 'done' | 'failed'; message?: string } | null>(null);
	let alive = true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => {
		alive = false;
		clearTimeout(timer);
	});

	function startedUnpublish(sessionId: number, attemptId: number) {
		job = { phase: 'running' };
		follow(sessionId, attemptId);
	}

	// 끝난 시도(성공·실패)와 없는 시도(404)에서 멈춘다. 끊겨도 진행 문구를 두고 다시 묻는다. 타이머에서 부르므로 예외를 밖으로 내지 않는다
	async function follow(sessionId: number, attemptId: number) {
		let result: Awaited<ReturnType<typeof fetchPublishAttempt>> | null = null;
		let gone: string | null = null;
		try {
			result = await fetchPublishAttempt(classroomId, sessionId, attemptId);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) gone = e.message;
		}
		if (!alive) return;
		if (gone !== null) {
			job = { phase: 'failed', message: gone };
			return;
		}
		const state = result?.state;
		if (state === 'succeeded') {
			job = { phase: 'done' };
			refreshRecords();
			await load();
			return;
		}
		if (state === 'failed' && result?.state === 'failed') {
			job = { phase: 'failed', message: result.message };
			refreshRecords();
			await load();
			return;
		}
		if (state === 'running' || state === 'checking') job = { phase: state };
		timer = setTimeout(() => follow(sessionId, attemptId), 1000);
	}

	const installUrl = $derived(publishInstallUrl(classroomId));
	const connection = $derived(data?.connection ?? null);
	const configured = $derived(data?.configured ?? false);
	const states = $derived(new Map((data?.sessions ?? []).map((s) => [s.session_id, s])));
	const zone = $derived(only !== null);
	const shown = $derived(zone ? sessions.filter((s) => s.id === only) : sessions);
	const canChange = $derived(!zone && !archived && configured && connection !== null);
	const tabHref = $derived(`/courses/${classroomId}/publish`);

	// 연결 전에 공개를 눌렀을 때의 안내(AC8)
	let needConnect = $state(false);
	// 빈 저장소에 안내 파일을 만들었다는 알림(AC2). 연결한 직후에만 보인다
	let madeReadme = $state<string | null>(null);
	// GitHub에서 돌아온 결과
	let returnedProblem = $state<string | null>(null);
	type Choosing =
		| { phase: 'loading' }
		| { phase: 'list'; repos: PublishRepo[]; settingsUrl: string | null }
		| { phase: 'empty'; settingsUrl: string | null }
		| { phase: 'failed'; title: string; hint?: string; settingsUrl: string | null };
	let choosing = $state<Choosing | null>(null);
	let linking = $state(false);
	let linkProblem = $state<{ title: string; hint?: string } | null>(null);

	function problemOf(e: unknown, fallback: { title: string; hint?: string }) {
		return e instanceof ApiError ? { title: e.message } : fallback;
	}

	async function link(repo: PublishRepo, settingsUrl: string | null) {
		if (linking) return;
		linking = true;
		linkProblem = null;
		try {
			const linked = await linkPublishRepo(classroomId, repo.id);
			madeReadme = linked.readme_created ? linked.message : null;
			choosing = null;
			refreshRecords();
			await load();
		} catch (e) {
			linkProblem = problemOf(e, PROVISIONAL.linkFailed);
			if (choosing?.phase !== 'list') choosing = { phase: 'failed', ...linkProblem, settingsUrl };
		} finally {
			linking = false;
		}
	}

	async function choose() {
		choosing = { phase: 'loading' };
		try {
			const { repos, settings_url } = await fetchPublishRepos(classroomId);
			if (repos.length === 0) choosing = { phase: 'empty', settingsUrl: settings_url };
			else if (repos.length === 1) await link(repos[0], settings_url); // GitHub에서 고른 저장소 하나다
			else choosing = { phase: 'list', repos, settingsUrl: settings_url };
		} catch (e) {
			choosing = { phase: 'failed', ...problemOf(e, PROVISIONAL.linkFailed), settingsUrl: null };
		}
	}

	onMount(() => {
		load();
		if (!zone && returned && !archived) {
			if (returned === 'choose') choose();
			else if (returned in PROVISIONAL.returned) returnedProblem = PROVISIONAL.returned[returned];
		}
		onReturnedHandled(); // 새로 고쳐도 같은 흐름이 다시 돌지 않게 한다
	});

	let confirming = $state<'change' | 'disconnect' | null>(null);
	const CONFIRM = {
		change: { title: SPEC.change, confirm: SPEC.change, busy: PROVISIONAL.moving },
		disconnect: { title: SPEC.disconnect, confirm: SPEC.disconnect, busy: PROVISIONAL.disconnecting }
	};

	async function confirmed() {
		if (confirming === 'change') {
			navigate(installUrl);
			return null;
		}
		try {
			await disconnectPublishRepo(classroomId);
		} catch (e) {
			return problemOf(e, { title: '연결을 끊지 못했습니다.', hint: '잠시 뒤 다시 눌러 주세요.' });
		}
		madeReadme = null;
		refreshRecords();
		await load();
		return null;
	}
</script>

<section class="card" aria-labelledby={zone ? undefined : 'publish-title'} aria-label={zone ? SPEC.title : undefined}>
	{#if !zone}<div class="card-header">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<h2 id="publish-title" class="card-title flex items-center gap-2 text-xl">
				<Icon name="git-branch" />{SPEC.title}
			</h2>
			{#if canChange}
				<div class="flex flex-wrap gap-2">
					<button type="button" class="btn btn-outline" onclick={() => (confirming = 'change')}>{SPEC.change}</button>
					<button
						type="button"
						class="btn btn-outline border-destructive text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
						onclick={() => (confirming = 'disconnect')}>{SPEC.disconnect}</button
					>
				</div>
			{/if}
		</div>
	</div>{/if}
	<div class="card-content flex flex-col gap-4">
		{#if loadFailed && !data}
			<ErrorNotice title={PROVISIONAL.loadFailed.title} hint={PROVISIONAL.loadFailed.hint} />
		{/if}

		{#if returnedProblem}
			<ErrorNotice title={returnedProblem} />
		{/if}

		{#if data && !data.configured}
			<div role="status" class="alert alert-warning">
				<Icon name="warning-circle" />
				<div class="alert-description">{data.message}</div>
			</div>
		{:else if zone && data && connection === null && !archived}
			<p class="text-sm">
				저장소가 연결되어 있지 않습니다. <a href={tabHref} class="inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none">수업 후 공개 탭</a>에서 연결하세요.
			</p>
		{:else if zone}
			<!-- 연결된 저장소의 상태와 바꾸기·끊기는 수업 후 공개 탭에 있다 -->
		{:else if data && connection === null && !archived}
			<p class="text-sm">{SPEC.intro}</p>
			{#if choosing === null}
				<div>
					<a href={installUrl} data-sveltekit-reload class="btn btn-default"><Icon name="github" />{SPEC.connect}</a>
				</div>
			{/if}
		{:else if connection}
			<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
				<Icon name="github" />
				<span class="font-mono text-sm font-medium break-all">{connection.repo}</span>
				{#if connection.status === 'connected'}
					<span class="badge badge-success"><Icon name="check" />{SPEC.connected}</span>
				{:else if connection.status === 'unreachable'}
					<span class="badge badge-destructive"><Icon name="warning-circle" />{SPEC.unreachable}</span>
				{/if}
			</div>
			{#if connection.status === 'connected'}
				{@const vis = connection.visibility as PublishVisibility}
				<p class="flex items-center gap-2 text-sm">
					<Icon
						name={vis === 'public' ? 'eye' : vis === 'private' ? 'lock' : 'warning-circle'}
						class={vis === 'unknown' ? 'size-4 text-warning-text' : 'size-4 text-muted-foreground'}
					/>{SPEC.visibility[vis]}
				</p>
			{:else if connection.message}
				<div role="alert" class={`alert ${connection.status === 'unreachable' ? 'alert-destructive' : 'alert-warning'}`}>
					<Icon name="warning-circle" />
					<div class="alert-description">{connection.message}</div>
				</div>
			{/if}
		{/if}

		{#if madeReadme && !archived}
			<div role="status" class="alert alert-info">
				<Icon name="info-circle" />
				<div class="alert-description">{madeReadme}</div>
			</div>
		{/if}

		{#if archived}
			<div role="status" class="alert alert-info">
				<Icon name="info-circle" />
				<div class="alert-description">{SPEC.archived}</div>
			</div>
		{/if}

		{#if choosing?.phase === 'loading' || linking}
			<p role="status" class="text-sm text-muted-foreground">{PROVISIONAL.linking}</p>
		{/if}
		{#if choosing?.phase === 'list'}
			{@const list = choosing}
			<ul class="flex flex-col" aria-label={SPEC.connect}>
				{#each list.repos as repo (repo.id)}
					<li class="flex flex-wrap items-center gap-x-3 gap-y-2 border-t py-3 first:border-t-0">
						<span class="font-mono text-sm font-medium break-all">{repo.name}</span>
						<span class="text-sm text-muted-foreground">{SPEC.visibility[repo.visibility]}</span>
						<button
							type="button"
							class="btn btn-default ml-auto"
							disabled={linking}
							aria-label={`${SPEC.connect}: ${repo.name}`}
							onclick={() => link(repo, list.settingsUrl)}>{SPEC.connect}</button
						>
					</li>
				{/each}
			</ul>
			{#if linkProblem}<ErrorNotice title={linkProblem.title} hint={linkProblem.hint} />{/if}
		{:else if choosing?.phase === 'empty'}
			<div role="alert" class="alert alert-destructive">
				<Icon name="warning-circle" />
				<div class="flex flex-col gap-0.5">
					<div class="alert-title">{PROVISIONAL.noRepos}</div>
					<div class="alert-description">
						{PROVISIONAL.noReposHint}
						{#if choosing.settingsUrl}
							<a href={choosing.settingsUrl} target="_blank" rel="noopener noreferrer" class="underline"
								>{PROVISIONAL.settingsLink}<span class="sr-only"> (새 탭에서 열림)</span></a
							>
						{/if}
					</div>
				</div>
			</div>
		{:else if choosing?.phase === 'failed'}
			<ErrorNotice title={choosing.title} hint={choosing.hint} />
			<div class="flex flex-wrap gap-2">
				<a href={installUrl} data-sveltekit-reload class="btn btn-default"><Icon name="github" />{SPEC.connect}</a>
				{#if choosing.settingsUrl}
					<a href={choosing.settingsUrl} target="_blank" rel="noopener noreferrer" class="btn btn-outline"
						>{PROVISIONAL.settingsLink}<span class="sr-only"> (새 탭에서 열림)</span></a
					>
				{/if}
			</div>
		{/if}

		{#if needConnect && !archived && connection === null && configured && zone}
			<div role="status" class="alert alert-info">
				<Icon name="info-circle" />
				<div class="alert-description">
					{SPEC.needConnect} <a href={tabHref} class="inline-flex min-h-11 items-center rounded-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none">수업 후 공개 탭</a>으로 가세요.
				</div>
			</div>
		{:else if needConnect && !archived && connection === null && configured}
			<div role="status" class="alert alert-info">
				<Icon name="info-circle" />
				<div class="flex flex-col items-start gap-2">
					<div class="alert-description">{SPEC.needConnect}</div>
					<a href={installUrl} data-sveltekit-reload class="btn btn-default"><Icon name="github" />{SPEC.connect}</a>
				</div>
			</div>
		{/if}

		<!-- 내리기 진행과 결과: 한 곳에서 한 번 낭독된다 -->
		{#if unpublishProblem}
			<ErrorNotice title={unpublishProblem.title} hint={unpublishProblem.hint} />
		{/if}
		<div role="status" class="flex flex-col gap-3 empty:hidden">
			{#if job?.phase === 'running'}
				<div class="alert alert-info">
					<Icon name="refresh" />
					<div class="alert-description">{PROVISIONAL.unpublishing}</div>
				</div>
			{:else if job?.phase === 'checking'}
				<div class="alert alert-warning">
					<Icon name="clock" />
					<div class="alert-description">{PREPARE.checking}</div>
				</div>
			{:else if job?.phase === 'done'}
				<div class="alert alert-success">
					<Icon name="check" />
					<div class="alert-description">{PROVISIONAL.unpublished}</div>
				</div>
			{:else if job?.phase === 'failed'}
				<div class="alert alert-destructive">
					<Icon name="warning-circle" />
					<div class="alert-description">{job.message}</div>
				</div>
			{/if}
		</div>

		<!-- 회차 행: 공개 상태, 공개 버튼, 슬라이드 PDF -->
		<div class="flex flex-col">
			{#if !zone}<h3 class="pb-2 text-sm font-semibold">{SPEC.sessions}</h3>{/if}
			<ul class="flex flex-col">
				{#each shown as session (session.id)}
					<PublishSessionRow
						{classroomId}
						{session}
						card={data ? (states.get(session.id) ?? null) : null}
						{connection}
						{configured}
						{archived}
						{onPublish}
						onRepublish={(id) => onPublish(id, true)}
						onUnpublish={(id) => {
							unpublishProblem = null;
							job = null;
							confirmingUnpublish = id;
						}}
						busy={confirmingUnpublish !== null || (job !== null && (job.phase === 'running' || job.phase === 'checking'))}
						showPdf={!zone}
						onNeedConnect={() => (needConnect = true)}
					/>
				{/each}
			</ul>
		</div>

		{#if data?.configured && !zone}
			<PublishRecords {classroomId} version={recordsVersion} />
		{/if}
	</div>
</section>

{#if confirmingUnpublish !== null}
	{@const target = confirmingUnpublish}
	<UnpublishFlow
		{classroomId}
		sessionId={target}
		sessionTitle={sessions.find((x) => x.id === target)?.title ?? ''}
		onStarted={(attemptId) => startedUnpublish(target, attemptId)}
		onClose={() => (confirmingUnpublish = null)}
		onProblem={(p) => (unpublishProblem = p)}
	/>
{/if}

{#if confirming}
	{@const text = CONFIRM[confirming]}
	<ConfirmDialog
		title={text.title}
		description={SPEC.confirmBreak}
		confirmLabel={text.confirm}
		busyLabel={text.busy}
		onConfirm={confirmed}
		onDone={() => (confirming = null)}
		onCancel={() => (confirming = null)}
	/>
{/if}
