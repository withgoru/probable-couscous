<script lang="ts">
	import { onDestroy, untrack } from 'svelte';
	import { ApiError, fetchLookups, LOOKUP_REASONS, type LookupRecord } from '#lib/api.js';
	import { fullDateTime } from '#lib/time.js';
	import ErrorNotice from './ErrorNotice.svelte';
	import Icon from './Icon.svelte';

	// 관리 페이지의 조회 기록(004 AC28, C6, C9). 이 강좌에서 작성자를 확인한 기록을 최근 것부터(서버 순서) 보인다.
	// 한 줄: 시각, 사유, 대상 글(회차·닉네임·내용 앞부분), 조회자. 학번·이름은 서버도 주지 않고 여기서도 그리지 않는다.
	// 고치거나 지우는 버튼은 없다(추가만 하는 기록). 작성자 확인을 시도할 때마다 부모가 version을 올리면 다시 받는다.
	let { classroomId, version = 0 }: { classroomId: number; version?: number } = $props();
	const uid = $props.id();

	const REASON = Object.fromEntries(LOOKUP_REASONS.map((r) => [r.value, r.label])) as Record<string, string>;

	let records = $state<LookupRecord[] | null>(null);
	let loadError = $state<{ title: string; hint?: string } | null>(null);
	let loading = $state(false);
	let again = false; // 받는 중에 새로 확인했으면 끝난 뒤 한 번 더 받는다(그 사이 생긴 줄을 놓치지 않게)
	let gone = false; // 카드가 사라지면(강좌를 바꾸거나 페이지를 떠남) 한 번 더 받지 않는다(리뷰)
	onDestroy(() => (gone = true));

	async function load() {
		if (loading) {
			again = true;
			return;
		}
		loading = true;
		loadError = null;
		try {
			records = await fetchLookups(classroomId);
		} catch (e) {
			loadError =
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: '조회 기록을 불러오지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 불러오기를 눌러 주세요.' };
		} finally {
			loading = false;
		}
		if (again && !gone) {
			again = false;
			load();
		}
	}

	// 처음 그릴 때와 version이 바뀔 때마다 받는다
	$effect(() => {
		void version;
		untrack(load);
	});
</script>

<section class="card gap-4 py-5" aria-labelledby="{uid}-title">
	<div class="card-header flex-row flex-wrap items-center justify-between gap-2">
		<h2 id="{uid}-title" class="card-title">조회 기록</h2>
		{#if records !== null || loadError}
			<button type="button" class="btn btn-outline" disabled={loading} onclick={() => load()}>
				<Icon name="refresh" />다시 불러오기
			</button>
		{/if}
	</div>
	<div class="card-content flex flex-col gap-3">
		<!-- 다시 받다 실패해도 지난 기록은 그대로 두고 그 위에 이유를 보인다(지우지 않는 기록이다, 리뷰) -->
		{#if loadError}
			<ErrorNotice title={loadError.title} hint={loadError.hint} />
		{/if}
		{#if records === null}
			{#if !loadError}<p role="status" class="text-sm text-muted-foreground">조회 기록을 불러오는 중…</p>{/if}
		{:else if records.length === 0}
			<p class="text-sm text-muted-foreground">이 강의실에서 작성자를 확인한 기록이 없습니다.</p>
		{:else}
			<ol class="flex flex-col">
				{#each records as record (record.id)}
					<!-- 긴 회차 이름·닉네임·로그인도 좁은 화면에서 줄을 바꾼다(리뷰) -->
					<li class="flex min-w-0 flex-wrap gap-x-3 gap-y-1 border-t py-3 text-sm break-words first:border-t-0 [&>*]:min-w-0">
						<time class="text-muted-foreground tabular-nums" datetime={record.at}>{fullDateTime(record.at)}</time>
						<span class="font-medium">{REASON[record.reason] ?? record.reason}</span>
						<span class="text-muted-foreground">
							대상 글: {record.session_title} · {record.nickname ?? '—'} · “{record.excerpt}”
						</span>
						<span class="text-muted-foreground">조회자: {record.viewer ?? '—'}</span>
					</li>
				{/each}
			</ol>
		{/if}
	</div>
</section>
