<script lang="ts">
	import type { PublishConnection, PublishSessionState } from '#lib/api.js';
	import Icon from '#lib/components/Icon.svelte';
	import SessionPdfLine from '#lib/components/SessionPdfLine.svelte';
	import { publishDate } from '#lib/publishFormat.js';
	import { UNPUBLISH } from '#lib/publishText.js';

	// 수업 후 공개 카드의 회차 한 줄(006 AC8): 공개 상태, 공개 버튼, 슬라이드 PDF 줄.
	// card가 null이면 공개 상태를 아직 모르는 것이다(불러오는 중이거나 실패). 그때도 PDF는 다룰 수 있다
	let {
		classroomId,
		session,
		card,
		connection,
		configured,
		archived,
		onPublish,
		onRepublish = () => {},
		onUnpublish = () => {},
		busy = false,
		showPdf = true,
		onNeedConnect
	}: {
		classroomId: number;
		session: { id: number; title: string; status: 'scheduled' | 'live' | 'ended' };
		card: PublishSessionState | null;
		connection: PublishConnection | null;
		configured: boolean;
		archived: boolean;
		onPublish: (sessionId: number) => void;
		onRepublish?: (sessionId: number) => void;
		onUnpublish?: (sessionId: number) => void;
		/** 이 강좌의 회차 하나를 내리는 중이면 다시 공개·내리기를 막는다. */
		busy?: boolean;
		/** 회차 화면의 공개 구역은 PDF를 자료 구역에서 다루므로 숨긴다. */
		showPdf?: boolean;
		onNeedConnect: () => void;
	} = $props();

	const ended = $derived(session.status === 'ended');
	const state = $derived(card?.state ?? null);
	const link = $derived(card?.folder_url ?? card?.commit_url ?? null);
	const canPublish = $derived(!archived && ended && state === 'none');
	// 접근 불가(AC4)와 설정 없음은 누를 수 없다. GitHub를 확인하지 못한 때(unknown)는 준비 화면이 이유를 알린다
	const canAct = $derived(!archived && state === 'published');
	const disabled = $derived(!configured || connection?.status === 'unreachable');
	const hint = $derived(
		archived || ended
			? ''
			: state === 'none'
				? '수업이 끝난 뒤 공개할 수 있습니다.'
				: state === 'published'
					? UNPUBLISH.hintAgain
					: ''
	);

	function publish() {
		if (connection === null) onNeedConnect();
		else onPublish(session.id);
	}
</script>

<li class="flex flex-col gap-3 border-t py-3">
	<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
		<span class="min-w-32 text-sm font-medium break-words">{session.title}</span>
		{#if state === 'none'}
			<span class="badge badge-secondary">공개 안 함</span>
		{:else if state === 'published'}
			<span class="badge badge-success"
				><Icon name="check" />공개됨{card?.last_published_at ? ` · ${publishDate(card.last_published_at)}` : ''}</span
			>
		{:else if state === 'publishing'}
			<span class="badge badge-info"><Icon name="refresh" />공개 중</span>
		{:else if state === 'checking'}
			<span class="badge badge-warning"><Icon name="clock" />확인 중</span>
		{/if}
		{#if state === 'published' && link && connection}
			<a href={link} target="_blank" rel="noopener noreferrer" class="btn btn-link h-11 px-0"
				>저장소에서 보기<span class="sr-only"> (새 탭에서 열림)</span></a
			>
		{/if}
		{#if canPublish}
			<div class="ml-auto flex flex-wrap gap-2">
				<button type="button" class="btn btn-default" {disabled} aria-label={`공개: ${session.title}`} onclick={publish}>공개</button>
			</div>
		{/if}
		{#if canAct}
			<div class="ml-auto flex flex-wrap gap-2">
				{#if ended}
					<button
						type="button"
						class="btn btn-outline"
						disabled={disabled || busy}
						aria-label={`${UNPUBLISH.republishButton}: ${session.title}`}
						onclick={() => onRepublish(session.id)}>{UNPUBLISH.republishButton}</button
					>
				{/if}
				<button
					type="button"
					class="btn btn-outline border-destructive text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
					disabled={disabled || busy}
					aria-label={`${UNPUBLISH.button}: ${session.title}`}
					onclick={() => onUnpublish(session.id)}>{UNPUBLISH.button}</button
				>
			</div>
		{/if}
	</div>
	{#if hint}<p class="text-sm text-muted-foreground">{hint}</p>{/if}
	{#if state === 'checking'}
		<p role="status" class="flex items-center gap-2 text-sm text-warning-text">
			<Icon name="refresh" class="size-4" />공개 결과를 확인하는 중…
		</p>
	{/if}
	{#if showPdf}
		<SessionPdfLine {classroomId} sessionId={session.id} title={session.title} editable={!archived} />
	{/if}
</li>
