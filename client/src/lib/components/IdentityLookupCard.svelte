<script lang="ts">
	import { onMount, tick } from 'svelte';
	import {
		ApiError,
		fetchSessionChat,
		lookupAuthor,
		LOOKUP_REASONS,
		type LookupReason,
		type LookupResult,
		type SessionChatRow
	} from '#lib/api.js';
	import { clockTime } from '#lib/time.js';
	import ConfirmDialog from './ConfirmDialog.svelte';
	import ErrorNotice from './ErrorNotice.svelte';
	import Icon from './Icon.svelte';

	// 회차 화면의 작성자 확인(004 AC23~AC27, C9). 페이지 위에서 고른 회차의 학생 글에서 하나를 고르고, 정해진 사유를 고른 뒤,
	// 확인 창을 거쳐 그 글을 쓴 학생 한 명의 학번·이름을 본다. 서버가 조회 기록을 먼저 남긴 뒤에야 결과를 준다.
	// - 결과는 이 카드의 상태에만 있다. 다른 글이나 사유를 고르면 지우고, 회차를 바꾸거나 페이지를 떠나면(카드가 새로 그려짐) 남지 않는다.
	// - 다시 보려면 다시 확인한다(다시 기록된다). 이메일은 받지도 보이지도 않는다(C11).
	// - 회차가 바뀌면 부모가 새로 그린다({#key}). 그래서 고른 글과 결과가 다른 회차로 넘어가지 않는다.
	let {
		classroomId,
		session,
		onAttempted = () => {}
	}: {
		classroomId: number;
		session: { id: number; title: string };
		/** 확인 창에서 확인을 눌러 요청이 끝났다(성공·실패 모두). 서버는 기록을 먼저 남기므로 실패해도 조회 기록을 다시 받게 한다(T025) */
		onAttempted?: () => void;
	} = $props();
	const uid = $props.id();

	const NOTICE =
		'심각한 사안에 한해 사용합니다. 모든 조회는 사유와 함께 기록되며 지울 수 없습니다. 채팅 내용은 참여 점수에 반영되지 않습니다.';
	const FAILED = '작성자를 확인하지 못했습니다. 다시 시도해 주세요.';

	let rows = $state<SessionChatRow[] | null>(null);
	let loadError = $state<{ title: string; hint?: string } | null>(null);
	let loading = $state(false);

	let messageId = $state<number | null>(null);
	let reason = $state<LookupReason | ''>('');
	let confirming = $state(false);
	let result = $state<(LookupResult & { nickname: string }) | null>(null);
	let lookupButton = $state<HTMLButtonElement | null>(null);
	// 받은 결과는 창이 닫히고 초점이 돌아온 뒤에 보인다(낭독이 초점 이동과 겹쳐 끊기지 않게, 리뷰)
	let incoming: (LookupResult & { nickname: string }) | null = null;

	const target = $derived(rows?.find((r) => r.id === messageId) ?? null);
	const ready = $derived(target !== null && reason !== '');

	async function load() {
		if (loading) return; // 받는 중에 다시 누르면 겹쳐 받지 않는다
		loading = true;
		loadError = null;
		try {
			rows = await fetchSessionChat(classroomId, session.id);
		} catch (e) {
			loadError =
				e instanceof ApiError && e.status < 500
					? { title: e.message }
					: { title: '글 목록을 불러오지 못했습니다.', hint: '네트워크 연결을 확인하고 다시 불러오기를 눌러 주세요.' };
		} finally {
			loading = false;
		}
	}
	onMount(load);

	// 고른 것이 바뀌면 지난 결과를 지운다(AC27): 한 번에 글 하나의 작성자 한 명만 보인다
	function pickMessage(id: number) {
		messageId = id;
		result = null;
	}
	function pickReason(value: string) {
		reason = value as LookupReason | '';
		result = null;
	}

	// 확인 창을 열면 지난 결과를 지운다. 다시 확인하다 실패하거나 취소해도 예전 결과가 남지 않는다(리뷰, AC27)
	function open() {
		result = null;
		incoming = null;
		confirming = true;
	}

	// 확인 창이 닫히면 초점을 확인 버튼으로 돌려놓고, 받은 결과를 바로 아래의 상태 자리에 넣는다
	async function close() {
		confirming = false;
		await tick(); // 창이 사라진 뒤에(그동안 바깥은 막혀 있다) 옮긴다
		lookupButton?.focus();
		result = incoming;
		incoming = null;
	}

	async function lookup() {
		if (!target || reason === '') return { title: FAILED };
		const picked = target;
		try {
			const found = await lookupAuthor(classroomId, { message_id: picked.id, reason });
			incoming = { student_no: found.student_no, name: found.name, removed: found.removed, nickname: picked.nickname };
			return null;
		} catch (e) {
			return { title: FAILED, hint: e instanceof ApiError && e.status < 500 ? e.message : undefined };
		} finally {
			onAttempted();
		}
	}
</script>

<section class="card gap-5 py-5" aria-labelledby="{uid}-title">
	<div class="card-header">
		<h2 id="{uid}-title" class="card-title flex items-center gap-2"><Icon name="key" />작성자 확인</h2>
		<p class="card-description">{NOTICE}</p>
	</div>
	<div class="card-content flex flex-col gap-5">
		<div class="flex flex-col gap-2">
			<!-- 진행 중인 회차는 글이 계속 늘어난다. 실시간으로 받지 않으니 다시 불러오기를 늘 둔다(리뷰) -->
			<div class="flex flex-wrap items-center justify-between gap-2">
				<span id="{uid}-messages" class="label">1. 대상 글 ({session.title})</span>
				{#if rows !== null || loadError}
					<button type="button" class="btn btn-outline" disabled={loading} onclick={load}>
						<Icon name="refresh" />다시 불러오기
					</button>
				{/if}
			</div>
			{#if loadError}
				<ErrorNotice title={loadError.title} hint={loadError.hint} />
			{:else if rows === null}
				<p class="text-sm text-muted-foreground">글 목록을 불러오는 중…</p>
			{:else if rows.length === 0}
				<p class="text-sm text-muted-foreground">이 회차에는 학생이 쓴 글이 없습니다.</p>
			{:else}
				<!-- 글이 많으면 이 안에서 스크롤한다. 라디오가 초점을 받으므로 키보드로도 옮겨 다닌다 -->
				<div role="radiogroup" aria-labelledby="{uid}-messages" class="flex max-h-80 flex-col gap-2 overflow-y-auto p-1">
					{#each rows as row (row.id)}
						<label
							class="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border px-3 py-2 has-[:checked]:border-primary has-[:checked]:bg-accent"
						>
							<input
								type="radio"
								name="{uid}-message"
								class="mt-0.5 size-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring"
								value={row.id}
								checked={messageId === row.id}
								onchange={() => pickMessage(row.id)}
							/>
							<span class="flex min-w-0 flex-col gap-0.5">
								<span class="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
									<span>{row.nickname} · <time datetime={row.at}>{clockTime(row.at)}</time></span>
									{#if row.hidden}<span class="badge badge-outline">숨김</span>{/if}
									{#if row.review === 'pending'}<span class="badge badge-warning"><Icon name="clock" />미승인</span>{/if}
								</span>
								<span class="text-sm break-words whitespace-pre-wrap">{row.body}</span>
							</span>
						</label>
					{/each}
				</div>
			{/if}
		</div>

		<div class="flex flex-col gap-2">
			<label for="{uid}-reason" class="label">2. 사유 (목록에서만 선택)</label>
			<div class="relative">
				<select
					id="{uid}-reason"
					class="select"
					aria-describedby="{uid}-reason-note"
					value={reason}
					onchange={(e) => pickReason(e.currentTarget.value)}
				>
					<option value="">사유를 선택하세요</option>
					{#each LOOKUP_REASONS as option (option.value)}
						<option value={option.value}>{option.label}</option>
					{/each}
				</select>
				<Icon name="nav-arrow-down" class="pointer-events-none absolute top-3.5 right-3 size-4 text-muted-foreground" />
			</div>
			<p id="{uid}-reason-note" class="text-xs text-muted-foreground">
				단순한 욕설, 수업 방해, 교수에 대한 비판은 사유 목록에 없습니다.
			</p>
		</div>

		<button
			bind:this={lookupButton}
			type="button"
			class="btn btn-outline h-12 border-destructive text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
			disabled={!ready}
			onclick={open}
		>
			<Icon name="shield-check" />작성자 확인 (기록됩니다)
		</button>

		<!-- 자리는 늘 두고 결과만 넣는다 -->
		<div role="status">
			{#if result}
				<div data-lookup-result class="alert alert-warning">
					<Icon name="info-circle" />
					<div class="flex flex-col gap-0.5">
						<div class="alert-title">조회 결과 · {result.nickname}</div>
						<div class="alert-description flex flex-wrap items-center gap-x-2">
							<span><span class="font-mono">{result.student_no}</span> · {result.name}</span>
							{#if result.removed}<span class="badge badge-outline">명단에서 빠진 학생</span>{/if}
						</div>
					</div>
				</div>
			{/if}
		</div>
	</div>
</section>

{#if confirming}
	<ConfirmDialog
		title="작성자를 확인할까요?"
		description="이 조회는 기록되며 지울 수 없습니다."
		confirmLabel="작성자 확인"
		busyLabel="확인하는 중…"
		tone="destructive"
		onConfirm={lookup}
		onDone={close}
		onCancel={close}
	/>
{/if}
