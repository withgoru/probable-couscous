<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { ApiError, fetchPublishRecords, type PublishRecord } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import { publishDateTime, recordKindLabel, selectionCount } from '#lib/publishFormat.js';
	import { PREPARE, PROVISIONAL, RECORDS } from '#lib/publishText.js';

	// 공개 기록(006 AC24, AC25): 강좌의 연결·공개·다시 공개·내리기 시도를 최신이 위로 보인다. 실패한 시도와 결과 없는 시도도 있다.
	// 읽기만 한다. 지우거나 고치는 버튼이 없고 학생 정보도 없다(C6, C7). 보관된 강좌에서도 보인다.
	// version이 바뀌면(연결을 바꾸거나 내린 뒤) 다시 받는다.
	let { classroomId, version = 0 }: { classroomId: number; version?: number } = $props();

	let records = $state<PublishRecord[] | null>(null);
	let problem = $state<string | null>(null);
	let alive = true;
	let latest = 0; // 늦게 온 이전 응답이 새 응답을 덮지 않게 한다

	async function load() {
		const mine = ++latest;
		try {
			const next = await fetchPublishRecords(classroomId);
			if (!alive || mine !== latest) return;
			if (!Array.isArray(next)) throw new TypeError('records'); // 모양이 틀린 응답은 실패로 본다(목록이 화면을 깨지 않게)
			records = next;
			problem = null;
		} catch (e) {
			if (!alive || mine !== latest) return;
			problem = e instanceof ApiError ? e.message : PROVISIONAL.recordsFailed;
		}
	}

	onMount(() => () => {
		alive = false;
	});
	$effect(() => {
		void version;
		untrack(load);
	});

	const linkOf = (r: PublishRecord) => {
		if (r.result.state === 'failed') return null;
		if (r.commit_url) return r.commit_url;
		return r.kind === 'connect' || r.kind === 'disconnect' || r.kind === 'change' ? r.repo_url : null;
	};
</script>

<div class="flex flex-col">
	<h3 class="pb-2 text-sm font-semibold">{RECORDS.title}</h3>
	{#if problem}
		<div role="alert" class="alert alert-destructive">
			<Icon name="warning-circle" />
			<div class="alert-description">{problem}</div>
		</div>
	{:else if records !== null && records.length === 0}
		<p class="border-t py-3 text-sm text-muted-foreground">{PROVISIONAL.recordsEmpty}</p>
	{:else if records !== null}
		<ul class="flex flex-col">
			{#each records as r, i (i)}
				{@const count = selectionCount(r.selection)}
				{@const link = linkOf(r)}
				<li class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t py-3 text-sm">
					<span class="tabular-nums text-muted-foreground">{publishDateTime(r.at)}</span>
					<span class="badge badge-outline" data-testid="record-kind">{recordKindLabel(r.kind)}</span>
					<span class="font-medium break-words">{r.session_title ?? RECORDS.noSession}</span>
					{#if r.kind === 'change' && r.previous_repo}
						<span class="font-mono text-xs break-all">{r.previous_repo} → {r.repo}</span>
					{:else if r.session_id === null}
						<span class="font-mono text-xs break-all">{r.repo}</span>
					{/if}
					{#if count > 0}<span class="text-muted-foreground">항목 {count}개</span>{/if}
					{#if r.result.state === 'succeeded'}
						<span class="inline-flex items-center gap-1 text-success-text"><Icon name="check" class="size-4" />{RECORDS.ok}</span>
					{:else if r.result.state === 'failed'}
						<span class="inline-flex items-center gap-1 text-destructive-strong"
							><Icon name="warning-circle" class="size-4" />{RECORDS.failedPrefix}{r.result.message ?? ''}</span
						>
					{:else}
						<span class="inline-flex items-center gap-1 text-warning-text"><Icon name="clock" class="size-4" />{PROVISIONAL.recordRunning}</span>
					{/if}
					{#if link}
						<a href={link} target="_blank" rel="noopener noreferrer" class="btn btn-link ml-auto h-11 px-0"
							>{PREPARE.viewRepo}<span class="sr-only"> (새 탭에서 열림)</span></a
						>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</div>
