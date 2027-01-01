<script lang="ts">
	import { onMount, tick } from 'svelte';
	import {
		ApiError,
		disconnectSlidevSourceRepo,
		fetchSlidevSource,
		fetchSlidevSourceRepos,
		linkSlidevSourceRepo,
		previewSlidevSourceSync,
		runSlidevSourceSync,
		slidevSourceInstallUrl,
		type SlidevSourceCardData,
		type SlidevSourceConnectionStatus,
		type SlidevSourceRepo,
		type SlidevSyncAction,
		type SlidevSyncPreview,
		type SlidevSyncResult
	} from '#lib/api.js';
	import ConfirmDialog from '#lib/components/ConfirmDialog.svelte';
	import ErrorNotice from '#lib/components/ErrorNotice.svelte';
	import Icon, { type IconName } from '#lib/components/Icon.svelte';
	import { dateTime } from '#lib/time.js';

	// 012 T011: Slidev 소스 저장소 연동·미리 보기·비파괴 동기화 카드(설정 탭).
	let {
		classroomId,
		archived = false,
		returned = null,
		onReturnedHandled = () => {},
		onSynced = () => {},
		navigate = (url: string) => location.assign(url)
	}: {
		classroomId: number;
		archived?: boolean;
		returned?: string | null;
		onReturnedHandled?: () => void;
		onSynced?: () => void | Promise<void>;
		navigate?: (url: string) => void;
	} = $props();

	const RETURNED_MESSAGES: Record<string, string> = {
		cancelled: 'GitHub 연결을 취소했습니다. 다시 연결하려면 소스 저장소 연결 버튼을 눌러 주세요.',
		github: 'GitHub에서 연결을 마치지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
		not_installed: '이 도구가 설치된 저장소가 없습니다. GitHub에서 저장소를 먼저 선택해 주세요.',
		refused: '이 강좌에는 소스 저장소를 연결할 수 없습니다. 보관된 강좌이거나 권한이 없는 강좌일 수 있습니다.'
	};

	const VISIBILITY_TEXT: Record<SlidevSourceRepo['visibility'], string> = {
		public: '공개',
		private: '비공개',
		unknown: '공개 여부 확인 불가'
	};

	const CONNECTION_BADGE: Record<SlidevSourceConnectionStatus, { text: string; icon: IconName; cls: string }> = {
		connected: { text: '연결됨', icon: 'check', cls: 'badge-success' },
		permission: { text: '권한 필요', icon: 'warning-circle', cls: 'badge-warning' },
		unreachable: { text: '접근 불가', icon: 'warning-circle', cls: 'badge-destructive' },
		unknown: { text: '확인 필요', icon: 'info-circle', cls: 'badge-secondary' }
	};

	const ACTION_META: Record<SlidevSyncAction, { text: string; icon: IconName; cls: string }> = {
		added: { text: '추가', icon: 'plus', cls: 'badge-info' },
		updated: { text: '갱신', icon: 'refresh', cls: 'badge-info' },
		deferred_live: { text: '수업 중 보류', icon: 'clock', cls: 'badge-warning' },
		deferred_pdf: { text: 'PDF 보류', icon: 'clock', cls: 'badge-warning' },
		blocked_notes: { text: '노트 검출 차단', icon: 'warning-circle', cls: 'badge-destructive' },
		blocked_invalid: { text: '형식 오류 차단', icon: 'warning-circle', cls: 'badge-destructive' },
		unchanged: { text: '변경 없음', icon: 'check', cls: 'badge-secondary' }
	};

	const RUN_STATUS_META: Record<'ok' | 'partial' | 'failed', { text: string; icon: IconName; cls: string }> = {
		ok: { text: '성공', icon: 'check', cls: 'badge-success' },
		partial: { text: '일부 반영', icon: 'warning-circle', cls: 'badge-warning' },
		failed: { text: '실패', icon: 'warning-circle', cls: 'badge-destructive' }
	};

	const ERROR_KIND_TEXT: Record<string, string> = {
		actions_permission: 'Actions 읽기 권한 필요',
		no_access: '저장소 접근 불가',
		app_key: 'GitHub 앱 설정 확인 필요',
		rate_limit: 'GitHub 요청 한도 초과',
		no_artifact: '산출물 없음',
		no_sessions: '회차 없음',
		manifest: '매니페스트 오류',
		too_large: '산출물 크기 초과',
		expired: '산출물 보관 기간 만료',
		archived: '강좌 보관됨',
		link_changed: '저장소 연결 변경됨',
		bad_zip: 'zip 형식 오류',
		duplicate_entry: '중복 zip 항목',
		path_traversal: '안전하지 않은 zip 경로',
		symlink: '심볼릭 링크 포함',
		too_many_files: '파일 수 초과',
		compression_ratio: '압축 비율 초과'
	};
	const errorKindLabel = (kind: string) => ERROR_KIND_TEXT[kind] ?? '실행 실패';

	let alive = true;
	let data = $state<SlidevSourceCardData | null>(null);
	let loadFailed = $state(false);
	let latest = 0;

	type Choosing =
		| { phase: 'loading' }
		| { phase: 'list'; repos: SlidevSourceRepo[]; settingsUrl: string | null }
		| { phase: 'empty'; settingsUrl: string | null }
		| { phase: 'failed'; title: string; hint?: string; settingsUrl: string | null };
	let choosing = $state<Choosing | null>(null);
	let linking = $state(false);
	let returnedProblem = $state<string | null>(null);

	let busy = $state<'preview' | 'sync' | null>(null);
	let actionProblem = $state<{ title: string; hint?: string } | null>(null);
	let notice = $state<string | null>(null);
	let preview = $state<SlidevSyncPreview | null>(null);
	let lastResult = $state<SlidevSyncResult | null>(null);

	let confirming = $state<'change' | 'disconnect' | null>(null);
	let heading = $state<HTMLHeadingElement | null>(null);
	let changeButton = $state<HTMLButtonElement | null>(null);
	let disconnectButton = $state<HTMLButtonElement | null>(null);

	const installUrl = $derived(slidevSourceInstallUrl(classroomId));
	const connection = $derived(data?.connection ?? null);
	const configured = $derived(data?.configured ?? false);
	const canManage = $derived(!archived && configured && connection !== null);
	const shownReport = $derived(lastResult ?? preview);
	const isSyncReport = $derived(lastResult !== null);

	const problemOf = (e: unknown, fallback: { title: string; hint?: string }) =>
		e instanceof ApiError ? { title: e.message } : fallback;

	async function load() {
		const mine = ++latest;
		try {
			const next = await fetchSlidevSource(classroomId);
			if (!alive || mine !== latest) return;
			data = next;
			loadFailed = false;
		} catch {
			if (alive && mine === latest) loadFailed = true;
		}
	}

	async function linkRepo(repo: SlidevSourceRepo, settingsUrl: string | null) {
		if (linking) return;
		linking = true;
		actionProblem = null;
		notice = null;
		try {
			await linkSlidevSourceRepo(classroomId, repo.id);
			if (!alive) return;
			choosing = null;
			preview = null;
			lastResult = null;
			notice = `${repo.name} 저장소를 연결했습니다.`;
			await load();
		} catch (e) {
			if (!alive) return;
			actionProblem = problemOf(e, { title: '저장소를 연결하지 못했습니다.', hint: '잠시 뒤 다시 시도해 주세요.' });
			if (choosing?.phase !== 'list') choosing = { phase: 'failed', ...actionProblem, settingsUrl };
		} finally {
			if (alive) linking = false;
		}
	}

	async function startChoose() {
		choosing = { phase: 'loading' };
		actionProblem = null;
		try {
			const { repos, settings_url } = await fetchSlidevSourceRepos(classroomId);
			if (!alive) return;
			if (repos.length === 0) choosing = { phase: 'empty', settingsUrl: settings_url };
			else if (repos.length === 1) await linkRepo(repos[0], settings_url);
			else choosing = { phase: 'list', repos, settingsUrl: settings_url };
		} catch (e) {
			if (!alive) return;
			choosing = {
				phase: 'failed',
				...problemOf(e, { title: '연결 가능한 저장소 목록을 불러오지 못했습니다.', hint: '잠시 뒤 다시 시도해 주세요.' }),
				settingsUrl: null
			};
		}
	}

	async function runPreview() {
		if (busy || !canManage) return;
		busy = 'preview';
		actionProblem = null;
		notice = null;
		lastResult = null;
		try {
			const next = await previewSlidevSourceSync(classroomId);
			if (!alive) return;
			preview = next;
			notice = '동기화 미리 보기를 불러왔습니다. 아직 변경된 내용은 없습니다.';
		} catch (e) {
			if (!alive) return;
			preview = null;
			actionProblem = problemOf(e, { title: '동기화 미리 보기를 불러오지 못했습니다.', hint: '잠시 뒤 다시 시도해 주세요.' });
		} finally {
			if (alive) busy = null;
		}
	}

	async function runSync() {
		if (busy || !canManage) return;
		busy = 'sync';
		actionProblem = null;
		notice = null;
		try {
			const result = await runSlidevSourceSync(classroomId);
			if (!alive) return;
			lastResult = result;
			preview = null;
			const meta = RUN_STATUS_META[result.run.status];
			notice = `동기화를 마쳤습니다(${meta.text}).`;
			await load();
			void Promise.resolve(onSynced()).catch(() => {});
		} catch (e) {
			if (!alive) return;
			actionProblem = problemOf(e, { title: '동기화를 실행하지 못했습니다.', hint: '잠시 뒤 다시 시도해 주세요.' });
			await load();
		} finally {
			if (alive) busy = null;
		}
	}

	async function onConfirm() {
		if (confirming === 'change') {
			navigate(installUrl);
			return null;
		}
		try {
			await disconnectSlidevSourceRepo(classroomId);
		} catch (e) {
			return problemOf(e, { title: '연결을 끊지 못했습니다.', hint: '잠시 뒤 다시 시도해 주세요.' });
		}
		if (!alive) return null;
		preview = null;
		lastResult = null;
		actionProblem = null;
		notice = '소스 저장소 연결을 끊었습니다. 기존 회차와 슬라이드는 유지됩니다.';
		await load();
		return null;
	}

	/** 확인 창은 초점을 돌려주지 않는다. 누른 버튼으로, 연결을 끊어 버튼이 사라졌으면 카드 제목으로 옮긴다. */
	async function closeConfirm(done: boolean) {
		const was = confirming;
		confirming = null;
		await tick();
		if (was === 'change') changeButton?.focus();
		else if (done) heading?.focus();
		else disconnectButton?.focus();
	}

	onMount(() => {
		alive = true;
		void load();
		if (returned && !archived) {
			if (returned === 'choose') void startChoose();
			else if (returned in RETURNED_MESSAGES) returnedProblem = RETURNED_MESSAGES[returned];
		}
		onReturnedHandled();
		return () => {
			alive = false;
		};
	});
</script>

<section class="card min-w-0 gap-4" aria-labelledby="slidev-source-title">
	<div class="card-header min-w-0">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 bind:this={heading} id="slidev-source-title" tabindex="-1" class="card-title flex items-center gap-2">
				<Icon name="github" />Slidev 소스 저장소
			</h2>
			{#if canManage}
				<div class="flex flex-wrap gap-2">
					<button
						bind:this={changeButton}
						type="button"
						class="btn btn-outline min-h-11"
						disabled={busy !== null}
						onclick={() => (confirming = 'change')}
					>
						저장소 바꾸기
					</button>
					<button
						bind:this={disconnectButton}
						type="button"
						class="btn btn-outline min-h-11 border-destructive text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
						disabled={busy !== null}
						onclick={() => (confirming = 'disconnect')}
					>
						연결 끊기
					</button>
				</div>
			{/if}
		</div>
		<p class="card-description">
			읽기 전용 권한으로 GitHub Actions의 수업용 묶음 산출물(<code>classroom-decks</code>)만 가져옵니다. 저장소에 커밋하거나 파일을 바꾸지 않습니다.
		</p>
		<p class="text-xs text-muted-foreground">본인이 쓰기 권한을 가진 저장소만 표시됩니다. 수업 후 공개 저장소와 별도로 연결할 수 있습니다.</p>
	</div>

	<div class="card-content flex min-w-0 flex-col gap-4">
		{#if loadFailed && !data}
			<ErrorNotice title="Slidev 소스 저장소 정보를 불러오지 못했습니다." hint="잠시 뒤 페이지를 다시 열어 주세요." />
		{/if}
		{#if returnedProblem}
			<ErrorNotice title={returnedProblem} />
		{/if}
		{#if notice}
			<p role="status" class="flex items-center gap-1.5 text-sm text-success-text">
				<Icon name="check" class="size-4 shrink-0" />{notice}
			</p>
		{/if}
		{#if actionProblem}
			<ErrorNotice title={actionProblem.title} hint={actionProblem.hint} />
		{/if}

		{#if data && !data.configured}
			<div role="status" class="alert alert-warning">
				<Icon name="warning-circle" />
				<div class="alert-description">{data.message}</div>
			</div>
		{:else if choosing?.phase === 'loading'}
			<p class="text-sm text-muted-foreground" role="status">연결 가능한 저장소 목록을 불러오는 중…</p>
		{:else if choosing?.phase === 'empty'}
			<div role="status" class="alert alert-info">
				<Icon name="info-circle" />
				<div class="flex flex-col gap-2">
					<p class="alert-title">연결할 수 있는 저장소가 없습니다.</p>
					<p class="alert-description">본인이 쓰기 권한을 가진 저장소만 표시됩니다. GitHub 앱 설치 설정에서 저장소를 추가한 뒤 다시 시도해 주세요.</p>
					<div class="flex flex-wrap gap-2">
						{#if choosing.settingsUrl}
							<a href={choosing.settingsUrl} class="btn btn-outline min-h-11" target="_blank" rel="noreferrer">GitHub 설치 설정</a>
						{/if}
						<button type="button" class="btn btn-outline min-h-11" onclick={() => (choosing = null)}>닫기</button>
					</div>
				</div>
			</div>
		{:else if choosing?.phase === 'failed'}
			<ErrorNotice title={choosing.title} hint={choosing.hint} />
			<div>
				<button type="button" class="btn btn-outline min-h-11" onclick={() => (choosing = null)}>닫기</button>
			</div>
		{:else if choosing?.phase === 'list'}
			<div class="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
				<p class="text-sm font-medium">연결할 소스 저장소를 고르세요.</p>
				<p class="text-xs text-muted-foreground">본인이 쓰기 권한을 가진 저장소만 표시됩니다.</p>
				<ul class="flex flex-col divide-y divide-border" aria-label="연결 가능한 저장소">
					{#each choosing.repos as repo (repo.id)}
						<li class="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
							<div class="min-w-0 flex-1">
								<p class="break-all text-sm font-medium">{repo.name}</p>
								<p class="text-xs text-muted-foreground">{VISIBILITY_TEXT[repo.visibility]}</p>
							</div>
							<button
								type="button"
								class="btn btn-default min-h-11"
								disabled={linking}
								onclick={() => void linkRepo(repo, choosing?.phase === 'list' ? choosing.settingsUrl : null)}
							>
								연결
							</button>
						</li>
					{/each}
				</ul>
				<div class="pt-1">
					<button type="button" class="btn btn-outline min-h-11" disabled={linking} onclick={() => (choosing = null)}>취소</button>
				</div>
			</div>
		{:else if data && connection === null}
			{#if archived}
				<p class="text-sm text-muted-foreground">보관된 강좌에서는 소스 저장소를 새로 연결하거나 동기화할 수 없습니다.</p>
			{:else}
				<div class="flex flex-wrap items-center gap-2">
					<a href={installUrl} data-sveltekit-reload class="btn btn-default min-h-11">
						<Icon name="github" />소스 저장소 연결
					</a>
				</div>
			{/if}
		{:else if connection}
			{@const badge = CONNECTION_BADGE[connection.status]}
			<div class="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3">
				<div class="flex flex-wrap items-center gap-2">
					<span class="break-all font-mono text-sm font-medium">{connection.repo}</span>
					<span class="badge {badge.cls}">
						<Icon name={badge.icon} class="size-3.5" />{badge.text}
					</span>
				</div>
				{#if connection.message}
					<ErrorNotice title={connection.message} hint="연동이 되지 않아도 회차 화면에서 직접 zip으로 올릴 수 있습니다." />
				{/if}
				{#if (connection.status === 'permission' || connection.status === 'unreachable') && data?.settings_url}
					<div>
						<a href={data.settings_url} class="btn btn-outline min-h-11" target="_blank" rel="noreferrer">
							GitHub 설치 설정
						</a>
					</div>
				{/if}
				{#if !archived}
					<div class="flex flex-wrap gap-2">
						<button type="button" class="btn btn-outline min-h-11" disabled={busy !== null} onclick={() => void runPreview()}>
							<Icon name="eye" class="size-4" />{busy === 'preview' ? '미리 보는 중…' : '동기화 미리 보기'}
						</button>
						<button type="button" class="btn btn-default min-h-11" disabled={busy !== null} onclick={() => void runSync()}>
							<Icon name="refresh" class="size-4" />{busy === 'sync' ? '동기화하는 중…' : '동기화하기'}
						</button>
					</div>
				{:else}
					<p class="text-sm text-muted-foreground">보관된 강좌에서는 동기화를 실행할 수 없습니다. 기록만 볼 수 있습니다.</p>
				{/if}
			</div>
		{/if}

		{#if shownReport}
			<div class="flex min-w-0 flex-col gap-3 rounded-md border border-border p-3" aria-label={isSyncReport ? '동기화 결과' : '동기화 미리 보기'}>
				<div class="flex flex-wrap items-center justify-between gap-2">
					<h3 class="text-sm font-semibold">{isSyncReport ? '동기화 결과' : '동기화 미리 보기'}</h3>
					{#if shownReport.commit_sha}
						<span class="font-mono text-xs text-muted-foreground">커밋 {shownReport.commit_sha.slice(0, 7)}</span>
					{/if}
				</div>
				<p class="text-xs text-muted-foreground tabular-nums">
					추가 {shownReport.counts.added} · 갱신 {shownReport.counts.updated} · 보류 {shownReport.counts.deferred} · 차단 {shownReport.counts.blocked} · 변경 없음 {shownReport.counts.unchanged}
				</p>
				{#if shownReport.items.length === 0}
					<p class="text-sm text-muted-foreground">표시할 회차 항목이 없습니다.</p>
				{:else}
					<ul class="flex min-w-0 flex-col divide-y divide-border">
						{#each shownReport.items as item (`${item.source_key}-${item.action}`)}
							{@const meta = ACTION_META[item.action]}
							<li class="flex min-w-0 flex-col gap-1 py-2 first:pt-0 last:pb-0">
								<div class="flex flex-wrap items-center gap-2">
									<span class="badge {meta.cls}">
										<Icon name={meta.icon} class="size-3.5" />{meta.text}
									</span>
									<span class="break-all text-sm font-medium">{item.title}</span>
									<span class="break-all font-mono text-xs text-muted-foreground">{item.source_key}</span>
								</div>
								{#if item.message}
									<p class="text-xs text-muted-foreground">{item.message}</p>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}

		{#if data}
			<div class="flex min-w-0 flex-col gap-2">
				<h3 class="text-sm font-semibold">동기화 기록</h3>
				{#if data.runs.length === 0}
					<p class="text-sm text-muted-foreground">아직 동기화 기록이 없습니다.</p>
				{:else}
					<ul class="flex min-w-0 flex-col divide-y divide-border rounded-md border border-border px-3" aria-label="동기화 기록">
						{#each data.runs as run (run.id)}
							{@const meta = RUN_STATUS_META[run.status]}
							<li class="flex min-w-0 flex-col gap-1 py-2.5">
								<div class="flex flex-wrap items-center gap-2">
									<span class="badge {meta.cls}">
										<Icon name={meta.icon} class="size-3.5" />{meta.text}
									</span>
									<span class="text-xs text-muted-foreground">{dateTime(run.created_at)}</span>
									{#if run.commit_sha}
										<span class="font-mono text-xs text-muted-foreground">{run.commit_sha.slice(0, 7)}</span>
									{/if}
								</div>
								<p class="text-xs text-muted-foreground tabular-nums">
									추가 {run.added_count} · 갱신 {run.updated_count} · 보류 {run.deferred_count} · 차단 {run.blocked_count}{#if run.error_kind}{` · 오류 ${errorKindLabel(run.error_kind)}`}{/if}
								</p>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/if}
	</div>
</section>

{#if confirming}
	<ConfirmDialog
		title={confirming === 'change' ? '소스 저장소를 바꿀까요?' : '소스 저장소 연결을 끊을까요?'}
		description={confirming === 'change'
			? '새 소스 저장소를 고르러 GitHub로 이동합니다. 기존 회차와 올린 슬라이드는 그대로 남습니다.'
			: '연결을 끊어도 기존 회차와 올린 슬라이드, 수업 기록은 지워지지 않습니다.'}
		confirmLabel={confirming === 'change' ? '저장소 바꾸기' : '연결 끊기'}
		busyLabel={confirming === 'change' ? '이동하는 중…' : '연결을 끊는 중…'}
		tone={confirming === 'disconnect' ? 'destructive' : 'default'}
		{onConfirm}
		onDone={() => void closeConfirm(true)}
		onCancel={() => void closeConfirm(false)}
	/>
{/if}
